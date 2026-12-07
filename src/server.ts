import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { claudeModel } from './claude';
import { runCheck } from './pipeline';
import type { Fetch } from './evidence';
import type { Model, Submission } from './types';

const MAX_RULES = 40_000;
const PER_HOUR = Number(process.env.CHECKS_PER_HOUR ?? 20);

export const makeApp = (model: Model, fetchImpl: Fetch = fetch) => {
  const app = new Hono();
  const hits = new Map<string, number[]>();

  app.post('/api/check', async (c) => {
    const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= PER_HOUR) return c.json({ error: 'Hourly limit reached, try later.' }, 429);
    hits.set(ip, [...recent, now]);

    const body = await c.req.json<{ rules?: unknown; submission?: Partial<Submission> }>().catch(() => null);
    const rules = typeof body?.rules === 'string' ? body.rules.trim() : '';
    const s = body?.submission ?? {};
    if (rules.length < 50) return c.json({ error: 'Paste the hackathon rules (at least a few sentences).' }, 400);
    if (rules.length > MAX_RULES) return c.json({ error: `Rules are too long (max ${MAX_RULES} characters).` }, 400);
    const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    const submission: Submission = {
      title: str(s.title, 200) || 'Untitled',
      description: str(s.description, 20_000),
      repoUrl: str(s.repoUrl, 500) || undefined,
      videoUrl: str(s.videoUrl, 500) || undefined,
      demoUrl: str(s.demoUrl, 500) || undefined,
    };
    for (const u of [submission.repoUrl, submission.videoUrl, submission.demoUrl]) {
      if (u && !/^https:\/\//i.test(u)) return c.json({ error: 'Links must start with https://' }, 400);
    }
    try {
      return c.json(await runCheck({ model, fetch: fetchImpl, githubToken: process.env.GITHUB_TOKEN }, rules, submission));
    } catch (e) {
      console.error(e);
      return c.json({ error: e instanceof Error ? e.message : 'Check failed' }, 502);
    }
  });

  app.get('/health', (c) => c.json({ ok: true }));
  app.use('/*', serveStatic({ root: './public' }));
  return app;
};

if (process.argv[1]?.endsWith('server.ts')) {
  const port = Number(process.env.PORT ?? 8787);
  serve({ fetch: makeApp(claudeModel()).fetch, port });
  console.log(`Entry Check on http://localhost:${port}`);
}
