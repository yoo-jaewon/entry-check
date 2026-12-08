import { runCheck } from './pipeline.js';
import type { Fetch } from './evidence.js';
import type { Model, Submission } from './types.js';

/** Minimal CSV: commas, double-quoted fields with "" escapes, newlines inside quotes. */
export const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell), rows.push(row), (row = []), (cell = '');
    } else cell += ch;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
};

/** Columns: title, description, repo, video, demo. A header row starting with "title" is skipped. */
export const rowsToSubmissions = (rows: string[][]): Submission[] => {
  const body = rows[0]?.[0]?.trim().toLowerCase() === 'title' ? rows.slice(1) : rows;
  return body.map(([title = '', description = '', repo = '', video = '', demo = '']) => ({
    title: title.trim() || 'Untitled',
    description: description.trim(),
    repoUrl: repo.trim() || undefined,
    videoUrl: video.trim() || undefined,
    demoUrl: demo.trim() || undefined,
  }));
};

export type BatchRow = {
  title: string;
  repoUrl?: string;
  videoUrl?: string;
  demoUrl?: string;
  facts: number;
  problems: string[];
  pass: number | null;
  flag: number | null;
  unknown: number | null;
  error?: string;
};

/** Runs each submission through the same pipeline, a few at a time. Without a model, verdict counts are null (not zero). */
export const runBatch = async (deps: { model?: Model; fetch: Fetch; githubToken?: string }, rules: string, subs: Submission[], parallel = 3) => {
  const out: BatchRow[] = new Array(subs.length);
  let next = 0;
  const worker = async () => {
    while (next < subs.length) {
      const i = next++;
      const s = subs[i]!;
      try {
        const r = await runCheck(deps, rules, s);
        const n = (k: string) => (r.review ? r.review.verdicts.filter((v) => v.verdict === k).length : null);
        out[i] = {
          title: s.title,
          repoUrl: s.repoUrl,
          videoUrl: s.videoUrl,
          demoUrl: s.demoUrl,
          facts: r.facts.length,
          problems: r.problems.map((id) => r.facts.find((f) => f.id === id)!.text),
          pass: n('pass'),
          flag: n('flag'),
          unknown: n('unknown'),
        };
      } catch (e) {
        out[i] = { title: s.title, repoUrl: s.repoUrl, videoUrl: s.videoUrl, demoUrl: s.demoUrl, facts: 0, problems: [], pass: null, flag: null, unknown: null, error: e instanceof Error ? e.message : String(e) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, subs.length) }, worker));
  return out;
};
