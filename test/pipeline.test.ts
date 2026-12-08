import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyGuardrails, runCheck } from '../src/pipeline.js';
import { collectFacts, parseRepo, parseYouTubeLength, formatLength } from '../src/evidence.js';
import { withRetry } from '../src/claude.js';
import { parseCsv, rowsToSubmissions, type BatchRow } from '../src/batch.js';
import { teamMessage, batchStatus, judgingCsv } from '../public/report-text.js';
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
  if (url === 'https://api.github.com/repos/acme/bot/commits?per_page=1&since=2026-12-01T00%3A00%3A00.000Z&until=2026-12-31T23%3A59%3A59.999Z')
    return json([{}], { headers: { link: '<https://api.github.com/repos/acme/bot/commits?per_page=1&page=2>; rel="last"' } });
  if (url.startsWith('https://www.youtube.com/oembed')) return json({ title: 'Bot demo', author_name: 'acme' });
  if (url === 'https://www.youtube.com/watch?v=abc') return new Response('<script>var x={"videoDetails":{"lengthSeconds":"161"}}</script>');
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
  assert.match(all, /Video is 2:41 long \(161 seconds/);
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
      moreEvidence: [],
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
    moreEvidence: [],
    verdicts: [
      { id: 'R1', verdict: 'pass', reason: 'public', evidence: [facts[0]!.id] },
      { id: 'R2', verdict: 'flag', reason: 'demo down', evidence: [facts.find((f) => f.source === 'demo')!.id] },
    ],
  }),
};

void test('pipeline end to end with a scripted model', async () => {
  const r = await runCheck({ model: scripted, fetch: fakeFetch }, 'rules', submission);
  assert.deepEqual(r.review!.verdicts.map((v) => v.verdict), ['pass', 'flag']);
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

void test('video length is read from the public page, or reported as unreadable', () => {
  assert.equal(parseYouTubeLength('{"lengthSeconds":"213"}'), 213);
  assert.equal(parseYouTubeLength('<meta itemprop="duration" content="PT3M34S">'), 214);
  assert.equal(parseYouTubeLength('<html>consent page</html>'), null);
  assert.equal(formatLength(61), '1:01');
  assert.equal(formatLength(3725), '1:02:05');
});

void test('no model key: evidence is still collected for real, verdicts are absent, not invented', async () => {
  const r = await runCheck({ fetch: fakeFetch }, '', submission);
  assert.equal(r.mode, 'evidence-only');
  assert.equal(r.review, null);
  assert.equal(r.checklist, null);
  assert.ok(r.facts.length >= 8);
  // The dead demo is reported by code as a problem, by fact id.
  assert.deepEqual(r.problems.map((id) => r.facts.find((f) => f.id === id)!.source), ['demo']);
  assert.deepEqual(r.trace.map((t) => [t.step, Boolean(t.skipped)]), [
    ['Rules agent', true],
    ['Evidence collectors', false],
    ['Reviewer agent', true],
    ['Guardrails', true],
  ]);
});

void test('no model key: the HTTP API answers 200 with evidence, and rules are optional', async () => {
  const app = makeApp(undefined, fakeFetch);
  const cfg = (await (await app.request('/api/config')).json()) as { live: boolean };
  assert.equal(cfg.live, false);
  const res = await app.request('/api/check', { method: 'POST', body: JSON.stringify({ rules: '', submission }) });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { mode: string; facts: unknown[]; review: unknown };
  assert.equal(body.mode, 'evidence-only');
  assert.equal(body.review, null);
  assert.ok(body.facts.length > 0);
});

void test('run trace records each step and what the guardrails changed', async () => {
  const sloppy: Model = { ...scripted, review: async () => ({ summary: 'ok', moreEvidence: [], verdicts: [{ id: 'R1', verdict: 'pass', reason: 'trust me', evidence: [] }] }) };
  const r = await runCheck({ model: sloppy, fetch: fakeFetch }, 'rules', submission);
  assert.deepEqual(r.trace.map((t) => t.step), ['Rules agent', 'Evidence collectors', 'Reviewer agent', 'Guardrails']);
  assert.equal(r.trace[2]!.output, '1 pass, 0 flag, 0 unknown (before guardrails)');
  assert.equal(r.trace[3]!.output, '0 pass, 0 flag, 2 unknown');
  assert.ok(r.trace[3]!.changes!.some((c) => c.includes('R1') && c.includes('no real evidence')));
});

const apiError = (status: number) => Object.assign(new Error(`status ${status}`), { status });

void test('Claude calls retry 429 and 529 with exponential backoff, and nothing else', async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  const script = [apiError(429), apiError(529)];
  let calls = 0;
  const ok = await withRetry(async () => {
    calls++;
    const e = script.shift();
    if (e) throw e;
    return 'done';
  }, { sleep, random: () => 1, baseMs: 100 });
  assert.equal(ok, 'done');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [100, 200]);

  // A bad request is not retried.
  let badCalls = 0;
  await assert.rejects(withRetry(async () => { badCalls++; throw apiError(400); }, { sleep }), /status 400/);
  assert.equal(badCalls, 1);

  // Overload that never clears gives up after `tries`.
  let busy = 0;
  await assert.rejects(withRetry(async () => { busy++; throw apiError(529); }, { sleep, tries: 4 }), /status 529/);
  assert.equal(busy, 4);
});

void test('batch: CSV with quotes and a header becomes submissions; without a key verdict counts are null', async () => {
  const csv = 'title,description,repo,video,demo\n"Bot, v2","Says ""hi""\nand more",https://github.com/acme/bot,https://www.youtube.com/watch?v=abc,https://bot.example.com\nEmpty,,,,\n';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 3);
  const subs = rowsToSubmissions(rows);
  assert.equal(subs.length, 2);
  assert.equal(subs[0]!.title, 'Bot, v2');
  assert.equal(subs[0]!.description, 'Says "hi"\nand more');
  assert.equal(subs[1]!.repoUrl, undefined);

  const app = makeApp(undefined, fakeFetch);
  const res = await app.request('/api/batch', { method: 'POST', body: JSON.stringify({ csv }) });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { mode: string; rows: { title: string; repoUrl?: string; facts: number; problems: string[]; flag: number | null }[] };
  assert.equal(body.mode, 'evidence-only');
  assert.deepEqual(body.rows.map((r) => [r.title, r.problems.length, r.flag]), [['Bot, v2', 1, null], ['Empty', 3, null]]);
  assert.ok(body.rows[0]!.facts > body.rows[1]!.facts);
  // Rows keep their links so the judging list CSV can carry them.
  assert.equal(body.rows[0]!.repoUrl, 'https://github.com/acme/bot');
});

void test('team message lists what to fix: problem facts without a key, flags and unknowns with one', async () => {
  const ev = await runCheck({ fetch: fakeFetch }, '', submission);
  const m1 = teamMessage(ev, submission);
  assert.match(m1, /^Hi Bot team,/);
  assert.match(m1, /- Live demo answers with HTTP 503 \(not reachable\)\./);
  assert.doesNotMatch(m1, /publicly viewable/);

  const full = await runCheck({ model: scripted, fetch: fakeFetch }, 'rules', submission);
  const m2 = teamMessage(full, submission);
  assert.match(m2, /- Working live demo: demo down/);
  assert.doesNotMatch(m2, /Public repository/);

  const clean = teamMessage({ ...ev, problems: [] }, submission);
  assert.match(clean, /Nothing needs to change/);
});

void test('judging list CSV: status keeps "not run" apart from "no problems", and quotes cells', () => {
  const base: BatchRow = { title: 'A, b', facts: 5, problems: [], pass: null, flag: null, unknown: null, repoUrl: 'https://github.com/a/b' };
  assert.equal(batchStatus(base), 'no code problems, AI verdicts not run');
  assert.equal(batchStatus({ ...base, problems: ['No video link was given.'] }), 'needs a look');
  assert.equal(batchStatus({ ...base, pass: 3, flag: 1, unknown: 0 }), 'needs a look');
  assert.equal(batchStatus({ ...base, pass: 3, flag: 0, unknown: 1 }), 'ready for judging');
  assert.equal(batchStatus({ ...base, error: 'boom' }), 'error');
  const csv = judgingCsv([base]).trim().split('\n');
  assert.equal(csv[0], 'title,repo,video,demo,facts,problems,pass,flag,unknown,status');
  assert.equal(csv[1], '"A, b",https://github.com/a/b,,,5,,not run,not run,not run,"no code problems, AI verdicts not run"');
});

void test('follow-up loop: an unknown verdict makes the reviewer ask once for more evidence, and the trace shows it', async () => {
  const seen: number[] = [];
  const asking: Model = {
    extractChecklist: async () => ({
      items: [{ id: 'R1', requirement: 'Built during the window', quote: 'q', kind: 'window' }],
      submissionWindow: { start: '2026-12-01', end: '2026-12-31' },
    }),
    review: async ({ facts }) => {
      seen.push(facts.length);
      const inWindow = facts.find((f) => f.text.includes('inside the build window'));
      return inWindow
        ? { summary: 'Built in the window per the commit count.', moreEvidence: ['commits_in_window'], verdicts: [{ id: 'R1', verdict: 'pass', reason: '2 commits in window', evidence: [inWindow.id] }] }
        : { summary: 'Cannot tell yet.', moreEvidence: ['commits_in_window', 'readme_text', 'readme_text'], verdicts: [{ id: 'R1', verdict: 'unknown', reason: 'need commits', evidence: [] }] };
    },
  };
  const r = await runCheck({ model: asking, fetch: fakeFetch }, 'rules', submission);
  assert.equal(seen.length, 2, 'reviewer runs twice, not more');
  assert.equal(seen[1]! - seen[0]!, 2, 'two distinct follow-up facts added');
  assert.ok(r.facts.some((f) => f.text === 'Default branch has 2 commit(s) dated inside the build window 2026-12-01 to 2026-12-31.'));
  assert.ok(r.facts.some((f) => f.text.startsWith('README text (verbatim): "# Bot')));
  assert.deepEqual(r.review!.verdicts.map((v) => v.verdict), ['pass']);
  assert.deepEqual(r.trace.map((t) => t.step), ['Rules agent', 'Evidence collectors', 'Reviewer agent', 'Follow-up evidence', 'Reviewer agent, second look', 'Guardrails']);
  assert.match(r.trace[3]!.input, /commits_in_window, readme_text \(1 unknown\)/);

  // Asks are ignored when nothing is unknown: no extra round.
  const calls: number[] = [];
  const eager: Model = { ...scripted, review: async (x) => (calls.push(1), { ...(await scripted.review(x)), moreEvidence: ['readme_text'] }) };
  const r2 = await runCheck({ model: eager, fetch: fakeFetch }, 'rules', submission);
  assert.equal(calls.length, 1);
  assert.ok(!r2.trace.some((t) => t.step === 'Follow-up evidence'));
});

void test('cost guards: identical checks come from the cache, and past the daily budget only evidence is collected', async () => {
  let reviews = 0;
  const counting: Model = { ...scripted, review: async (x) => (reviews++, scripted.review(x)) };
  let clock = Date.parse('2026-12-10T00:00:00Z');
  const app = makeApp(counting, fakeFetch, { now: () => clock, modelRunsPerDay: 2 });
  const post = async (title: string) =>
    (await (await app.request('/api/check', { method: 'POST', headers: { 'x-forwarded-for': title }, body: JSON.stringify({ rules: 'x'.repeat(60), submission: { ...submission, title } }) })).json()) as {
      mode: string; cached?: boolean; note?: string;
    };
  const a = await post('A');
  const again = await post('A');
  assert.equal(reviews, 1, 'second identical check did not call the model');
  assert.equal(again.cached, true);
  assert.match(again.note!, /not a new run/);
  assert.equal((await post('B')).mode, 'full');
  const c = await post('C');
  assert.equal(reviews, 2);
  assert.equal(c.mode, 'evidence-only');
  assert.match(c.note!, /daily limit of AI runs/);
  assert.equal(a.mode, 'full');
  // Next day the budget resets; after 6 hours the cache expires.
  clock += 24 * 3_600_000;
  assert.equal((await post('D')).mode, 'full');
  assert.equal((await post('A')).cached, undefined);
});
