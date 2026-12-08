import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { runCheck } from './pipeline.js';
import { parseCsv, rowsToSubmissions, runBatch } from './batch.js';
import type { Fetch } from './evidence.js';
import type { Model, Report, Submission } from './types.js';

const MAX_RULES = 20_000;
// Model runs cost money; evidence-only runs are plain HTTP fetches, so they get a looser limit.
const PER_HOUR = Number(process.env.CHECKS_PER_HOUR ?? 10);
/** Model runs per server instance per day; past it, checks still run but collect evidence only. */
const MODEL_RUNS_PER_DAY = Number(process.env.MODEL_RUNS_PER_DAY ?? 150);
const CACHE_MS = 6 * 3_600_000;
const CACHE_MAX = 300;
const EVIDENCE_PER_HOUR = Number(process.env.EVIDENCE_CHECKS_PER_HOUR ?? 60);
const MAX_BATCH = 10;

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const clean = (s: Partial<Submission>): Submission => ({
  title: str(s.title, 200) || 'Untitled',
  description: str(s.description, 20_000),
  repoUrl: str(s.repoUrl, 500) || undefined,
  videoUrl: str(s.videoUrl, 500) || undefined,
  demoUrl: str(s.demoUrl, 500) || undefined,
});
const badLink = (s: Submission) => [s.repoUrl, s.videoUrl, s.demoUrl].some((u) => u && !/^https:\/\//i.test(u));

/** model is undefined when the server has no key: then only evidence is collected, and every response says so. */
export const makeApp = (
  model: Model | undefined,
  fetchImpl: Fetch = fetch,
  { now = Date.now, modelRunsPerDay = MODEL_RUNS_PER_DAY }: { now?: () => number; modelRunsPerDay?: number } = {}
) => {
  const app = new Hono();
  // Same rules and same submission within 6 hours: answer from the cache instead of paying for the model again.
  // Identical requests in flight share one run.
  const cache = new Map<string, { at: number; report: Promise<Report> }>();
  let day = '';
  let modelRuns = 0;
  const check = (rules: string, submission: Submission): Promise<Report> => {
    const key = createHash('sha256').update(JSON.stringify([rules, submission])).digest('hex');
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_MS) return hit.report.then((r) => ({ ...r, cached: true, note: `Same rules and submission were checked at ${r.ranAt}; this is that result, not a new run.` }));
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) (day = today), (modelRuns = 0);
    const useModel = model && modelRuns < modelRunsPerDay;
    if (useModel) modelRuns++;
    const report = runCheck({ ...deps, model: useModel ? model : undefined }, rules, submission).then((r) =>
      model && !useModel ? { ...r, note: 'This server reached its daily limit of AI runs, so only evidence was collected. Try again tomorrow, or run it locally.' } : r
    );
    cache.set(key, { at: now(), report });
    report.catch(() => cache.delete(key));
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    return report;
  };
  const live = Boolean(model);
  app.get('/api/config', (c) => c.json({ live, mode: live ? 'full' : 'evidence-only' }));
  const hits = new Map<string, number[]>();
  /** Spends n checks from this IP's hourly budget; false when over the limit. */
  const spend = (ip: string, n: number) => {
    const now = Date.now();
    const limit = live ? PER_HOUR : EVIDENCE_PER_HOUR;
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length + n > limit) return false;
    hits.set(ip, [...recent, ...Array(n).fill(now)]);
    return true;
  };
  const ipOf = (h?: string) => h?.split(',')[0]?.trim() || 'local';
  const readRules = (v: unknown): string | { error: string } => {
    const rules = typeof v === 'string' ? v.trim() : '';
    // Rules are only read by the rules agent, so without a model they are optional.
    if (live && rules.length < 50) return { error: 'Paste the hackathon rules (at least a few sentences).' };
    if (rules.length > MAX_RULES) return { error: `Rules are too long (max ${MAX_RULES} characters).` };
    return rules;
  };
  const deps = { model, fetch: fetchImpl, githubToken: process.env.GITHUB_TOKEN };

  app.post('/api/check', async (c) => {
    if (!spend(ipOf(c.req.header('x-forwarded-for')), 1)) return c.json({ error: 'Hourly limit reached, try later.' }, 429);
    const body = await c.req.json<{ rules?: unknown; submission?: Partial<Submission> }>().catch(() => null);
    const rules = readRules(body?.rules);
    if (typeof rules !== 'string') return c.json(rules, 400);
    const submission = clean(body?.submission ?? {});
    if (badLink(submission)) return c.json({ error: 'Links must start with https://' }, 400);
    try {
      return c.json(await check(rules, submission));
    } catch (e) {
      console.error(e);
      return c.json({ error: e instanceof Error ? e.message : 'Check failed' }, 502);
    }
  });

  app.post('/api/batch', async (c) => {
    const body = await c.req.json<{ rules?: unknown; csv?: unknown }>().catch(() => null);
    const rules = readRules(body?.rules);
    if (typeof rules !== 'string') return c.json(rules, 400);
    const subs = rowsToSubmissions(parseCsv(typeof body?.csv === 'string' ? body.csv.slice(0, 200_000) : '')).map(clean);
    if (!subs.length) return c.json({ error: 'Paste at least one CSV row: title,description,repo,video,demo' }, 400);
    if (subs.length > MAX_BATCH) return c.json({ error: `At most ${MAX_BATCH} rows per batch.` }, 400);
    const bad = subs.findIndex(badLink);
    if (bad >= 0) return c.json({ error: `Row ${bad + 1}: links must start with https://` }, 400);
    if (!spend(ipOf(c.req.header('x-forwarded-for')), subs.length)) return c.json({ error: 'Hourly limit reached, try later.' }, 429);
    return c.json({ mode: live ? 'full' : 'evidence-only', rows: await runBatch((sub) => check(rules, sub), subs) });
  });

  app.get('/health', (c) => c.json({ ok: true }));
  app.use('/*', serveStatic({ root: './public' }));
  return app;
};
