import { collectFacts, followUpFacts, type Fetch } from './evidence.js';
import type { Fact, Model, Report, Review, Submission, TraceStep } from './types.js';

/** Facts that mean something a person should look at, read by code alone (no model). */
const PROBLEM = /is not public|not a GitHub repository|could not be opened publicly|not reachable|could not be reached|^No (repository|video|live demo) link was given/i;
export const codeProblems = (facts: Fact[]) => facts.filter((f) => PROBLEM.test(f.text)).map((f) => f.id);

const count = (r: Review) => {
  const n = (k: string) => r.verdicts.filter((v) => v.verdict === k).length;
  return `${n('pass')} pass, ${n('flag')} flag, ${n('unknown')} unknown`;
};

const factSummary = (facts: Fact[]) => {
  const by = (k: Fact['source']) => facts.filter((f) => f.source === k).length;
  return `${facts.length} facts (github ${by('github')}, video ${by('video')}, demo ${by('demo')}, text ${by('text')})`;
};

/**
 * Orchestration: rules agent and evidence collectors run in parallel, then the reviewer agent,
 * then code guardrails that the model cannot talk its way around.
 * Without a model (no key on the server) only the evidence collectors run, and the report says so.
 */
export const runCheck = async (
  deps: { model?: Model; fetch: Fetch; githubToken?: string; now?: () => Date },
  rules: string,
  submission: Submission
): Promise<Report> => {
  const timings: Record<string, number> = {};
  const time = async <T>(name: string, p: Promise<T>) => {
    const t = Date.now();
    try {
      return await p;
    } finally {
      timings[name] = Date.now() - t;
    }
  };
  const ranAt = (deps.now?.() ?? new Date()).toISOString();
  const links = (['repoUrl', 'videoUrl', 'demoUrl'] as const).map((k) => `${k.replace('Url', '')}: ${submission[k] ? 'given' : 'none'}`).join(', ');

  if (!deps.model) {
    const facts = await time('evidence', collectFacts(deps.fetch, submission, deps.githubToken));
    const skip = (step: string): TraceStep => ({ step, input: '', output: 'Skipped: no model key on this server.', ms: 0, skipped: true });
    return {
      mode: 'evidence-only',
      checklist: null,
      facts,
      review: null,
      guardrailNotes: [],
      timings,
      problems: codeProblems(facts),
      ranAt,
      trace: [
        skip('Rules agent'),
        { step: 'Evidence collectors', input: links, output: factSummary(facts), ms: timings.evidence! },
        skip('Reviewer agent'),
        skip('Guardrails'),
      ],
    };
  }

  const [checklist, facts] = await Promise.all([
    time('rulesAgent', deps.model.extractChecklist(rules)),
    time('evidence', collectFacts(deps.fetch, submission, deps.githubToken)),
  ]);
  const first = await time('reviewerAgent', deps.model.review({ checklist, facts, submission }));
  const trace: TraceStep[] = [
    { step: 'Rules agent', input: `rules text, ${rules.length} characters`, output: `${checklist.items.length} checklist items`, ms: timings.rulesAgent! },
    { step: 'Evidence collectors', input: links, output: factSummary(facts), ms: timings.evidence! },
    { step: 'Reviewer agent', input: `${checklist.items.length} items, ${facts.length} facts`, output: `${count(first)} (before guardrails)`, ms: timings.reviewerAgent! },
  ];

  // One follow-up round: when the reviewer says a verdict is unknown for lack of a fact a collector can fetch,
  // fetch it and let the reviewer look again. Asks are ignored unless something is actually unknown.
  let raw = first;
  const asks = [...new Set(first.moreEvidence ?? [])];
  const unknowns = first.verdicts.filter((v) => v.verdict === 'unknown').length;
  if (asks.length && unknowns) {
    const more = await time('followUp', followUpFacts(deps.fetch, submission, asks, checklist.submissionWindow, deps.githubToken));
    const added = more.map((x, i) => ({ ...x, id: `E${facts.length + i + 1}` }));
    facts.push(...added);
    trace.push({ step: 'Follow-up evidence', input: `reviewer asked for: ${asks.join(', ')} (${unknowns} unknown)`, output: `${added.length} new facts: ${added.map((a) => a.id).join(', ')}`, ms: timings.followUp! });
    raw = await time('reviewerAgent2', deps.model.review({ checklist, facts, submission }));
    trace.push({ step: 'Reviewer agent, second look', input: `${checklist.items.length} items, ${facts.length} facts`, output: `${count(raw)} (before guardrails)`, ms: timings.reviewerAgent2! });
  }

  const t = Date.now();
  const { review, notes } = applyGuardrails(raw, checklist.items.map((i) => i.id), new Set(facts.map((f) => f.id)));
  timings.guardrails = Date.now() - t;
  trace.push({ step: 'Guardrails', input: `${raw.verdicts.length} verdicts`, output: count(review), ms: timings.guardrails, changes: notes });
  return {
    mode: 'full',
    checklist,
    facts,
    review,
    guardrailNotes: notes,
    timings,
    problems: codeProblems(facts),
    ranAt,
    trace,
  };
};

/**
 * - A pass or flag must cite at least one real evidence id; otherwise it becomes unknown.
 * - Invented evidence ids are dropped.
 * - Every checklist item gets exactly one verdict; missing ones are added as unknown.
 */
export const applyGuardrails = (review: Review, itemIds: string[], factIds: Set<string>) => {
  const notes: string[] = [];
  const byId = new Map<string, Review['verdicts'][number]>();
  for (const v of review.verdicts) {
    if (!itemIds.includes(v.id)) {
      notes.push(`Dropped a verdict for unknown item ${v.id}.`);
      continue;
    }
    if (byId.has(v.id)) {
      notes.push(`Dropped a duplicate verdict for ${v.id}.`);
      continue;
    }
    const real = v.evidence.filter((e) => factIds.has(e));
    if (real.length < v.evidence.length) notes.push(`${v.id}: removed evidence ids that do not exist.`);
    if (v.verdict !== 'unknown' && real.length === 0) {
      notes.push(`${v.id}: "${v.verdict}" had no real evidence, set to unknown.`);
      byId.set(v.id, { ...v, verdict: 'unknown', evidence: [], reason: `${v.reason} (no supporting evidence)` });
      continue;
    }
    byId.set(v.id, { ...v, evidence: real });
  }
  for (const id of itemIds) {
    if (!byId.has(id)) {
      notes.push(`${id}: reviewer gave no verdict, set to unknown.`);
      byId.set(id, { id, verdict: 'unknown', reason: 'Not reviewed.', evidence: [] });
    }
  }
  const verdicts = itemIds.map((id) => byId.get(id)!);
  let summary = review.summary?.trim() ?? '';
  if (summary.length < 30) {
    const n = (k: string) => verdicts.filter((v) => v.verdict === k).length;
    summary = `${n('pass')} of ${verdicts.length} rules pass with cited evidence. ${n('flag')} need a human look. ${n('unknown')} could not be checked from the evidence.`;
    notes.push('Reviewer summary was empty or too short, replaced with a count summary.');
  }
  return { review: { ...review, verdicts, summary }, notes };
};
