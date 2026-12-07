import { collectFacts, type Fetch } from './evidence.js';
import type { Model, Report, Review, Submission } from './types.js';

/**
 * Orchestration: rules agent and evidence collectors run in parallel, then the reviewer agent,
 * then code guardrails that the model cannot talk its way around.
 */
export const runCheck = async (
  deps: { model: Model; fetch: Fetch; githubToken?: string },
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

  const [checklist, facts] = await Promise.all([
    time('rulesAgent', deps.model.extractChecklist(rules)),
    time('evidence', collectFacts(deps.fetch, submission, deps.githubToken)),
  ]);
  const raw = await time('reviewerAgent', deps.model.review({ checklist, facts, submission }));
  const { review, notes } = applyGuardrails(raw, checklist.items.map((i) => i.id), new Set(facts.map((f) => f.id)));
  return { checklist, facts, review, guardrailNotes: notes, timings };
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
