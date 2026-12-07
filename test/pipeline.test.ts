import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyGuardrails, runCheck } from '../src/pipeline.js';
import { collectFacts, parseRepo } from '../src/evidence.js';
import { makeApp } from '../src/core.js';
import type { Model } from '../src/types.js';

const json = (body: unknown, init: ResponseInit & { headers?: Record<string, string> } = {}) =>
  new Response(JSON.stringify(body), { status: 200, ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } });

/** Fake internet: one public repo with 3 commits, one public video, one dead demo. */
const fakeFetch = async (url: string): Promise<Response> => {
  if (url === 'https://api.github.com/repos/acme/bot')
    return json({ created_at: '2026-12-03T00:00:00Z', pushed_at: '2026-12-20T00:00:00Z', language: 'TypeScript', license: { spdx_id: 'MIT' } });
  if (url === 'https://api.github.com/repos/acme/bot/commits?per_page=1')
    return json([{}], { headers: { link: '<https://api.github.com/repos/acme/bot/commits?per_page=1&page=3>; rel="last"' } });
  if (url === 'https://api.github.com/repos/acme/bot/commits?per_page=1&page=3') return json([{ commit: { author: { date: '2026-12-03T10:00:00Z' } } }]);
  if (url === 'https://api.github.com/repos/acme/bot/readme') return new Response('# Bot\n\nnpm install && npm start');
  if (url.startsWith('https://www.youtube.com/oembed')) return json({ title: 'Bot demo', author_name: 'acme' });
  if (url === 'https://bot.example.com') return new Response('nope', { status: 503 });
  return new Response('not found', { status: 404 });
};

const submission = {
  title: 'Bot',
  description: 'An agent that answers support tickets.',
  repoUrl: 'https://github.com/acme/bot',
  videoUrl: 'https://www.youtube.com/watch?v=abc',
  demoUrl: 'https://bot.example.com',
};

void test('parseRepo', () => {
  assert.deepEqual(parseRepo('https://github.com/acme/bot.git'), { owner: 'acme', repo: 'bot' });
  assert.equal(parseRepo('https://gitlab.com/a/b'), null);
});

void test('evidence collectors report what they actually found', async () => {
  const facts = await collectFacts(fakeFetch, submission);
  const all = facts.map((f) => f.text).join('\n');
  assert.match(all, /acme\/bot is public\. Created 2026-12-03/);
  assert.match(all, /3 commit\(s\)/);
  assert.match(all, /First commit is dated 2026-12-03T10:00:00Z/);
  assert.match(all, /includes run or install commands/);
  assert.match(all, /publicly viewable: "Bot demo"/);
  assert.match(all, /Live demo answers with HTTP 503 \(not reachable\)/);
  // The description is quoted as its own fact so rules about its content can be cited.
  assert.ok(facts.some((f) => f.source === 'text' && f.text.includes(`"${submission.description.trim()}"`)));
  assert.deepEqual(facts.map((f) => f.id), facts.map((_, i) => `E${i + 1}`));
});

void test('a private repo is reported, not assumed', async () => {
  const facts = await collectFacts(fakeFetch, { ...submission, repoUrl: 'https://github.com/acme/secret' });
  assert.match(facts[0]!.text, /not public or does not exist/);
});

void test('guardrails: uncited pass becomes unknown, fake ids dropped, missing items filled', () => {
  const { review, notes } = applyGuardrails(
    {
      summary: 's',
      verdicts: [
        { id: 'R1', verdict: 'pass', reason: 'repo ok', evidence: ['E1'] },
        { id: 'R2', verdict: 'pass', reason: 'looks fine', evidence: ['E99'] },
        { id: 'R9', verdict: 'flag', reason: 'made up', evidence: ['E1'] },
      ],
    },
    ['R1', 'R2', 'R3'],
    new Set(['E1', 'E2'])
  );
  assert.deepEqual(review.verdicts.map((v) => [v.id, v.verdict]), [['R1', 'pass'], ['R2', 'unknown'], ['R3', 'unknown']]);
  assert.equal(notes.length, 5);
  // A placeholder summary is replaced with counts the organizer can trust.
  assert.equal(review.summary, '1 of 3 rules pass with cited evidence. 0 need a human look. 2 could not be checked from the evidence.');
});

const scripted: Model = {
  extractChecklist: async () => ({
    items: [
      { id: 'R1', requirement: 'Public repository', quote: 'q1', kind: 'repo' },
      { id: 'R2', requirement: 'Working live demo', quote: 'q2', kind: 'demo' },
    ],
    submissionWindow: null,
  }),
  review: async ({ facts }) => ({
    summary: 'ok',
    verdicts: [
      { id: 'R1', verdict: 'pass', reason: 'public', evidence: [facts[0]!.id] },
      { id: 'R2', verdict: 'flag', reason: 'demo down', evidence: [facts.find((f) => f.source === 'demo')!.id] },
    ],
  }),
};

void test('pipeline end to end with a scripted model', async () => {
  const r = await runCheck({ model: scripted, fetch: fakeFetch }, 'rules', submission);
  assert.deepEqual(r.review.verdicts.map((v) => v.verdict), ['pass', 'flag']);
  assert.ok(r.timings.rulesAgent >= 0 && r.timings.reviewerAgent >= 0);
});

void test('HTTP API validates input and returns the report', async () => {
  const app = makeApp(scripted, fakeFetch);
  const bad = await app.request('/api/check', { method: 'POST', body: JSON.stringify({ rules: 'short' }) });
  assert.equal(bad.status, 400);
  const http = await app.request('/api/check', {
    method: 'POST',
    body: JSON.stringify({ rules: 'x'.repeat(60), submission: { ...submission, demoUrl: 'http://insecure.example' } }),
  });
  assert.equal(http.status, 400);
  const ok = await app.request('/api/check', { method: 'POST', body: JSON.stringify({ rules: 'x'.repeat(60), submission }) });
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { review: { verdicts: unknown[] } };
  assert.equal(body.review.verdicts.length, 2);
});
