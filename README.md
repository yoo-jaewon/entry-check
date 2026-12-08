# Entry Check

**Try it without signing in:** https://entry-check-nu.vercel.app opens on a saved real report; press Check entry to collect live evidence for any submission.

Hackathon organizers have to check every submission against the rules before judging: is the repo public, was it built inside the window, is the video public and short enough, does the demo answer. Entry Check does that first pass and shows its evidence, so a person can decide in seconds.

Live: https://entry-check-nu.vercel.app

- The page opens on a saved report from a real full run, labeled with its date.
- "Try your own repo" at the top: paste a GitHub link, get live evidence in a few seconds.
- Check entry always runs the evidence collectors live (GitHub, YouTube, demo) on whatever you paste.
- Every result ends with a message the organizer can send the team (what to fix, built only from the report). Batch results download as a judging list CSV with a status per entry.
- The third saved example is this project checked against the SLAY HACKS rules (sections 5 and 8, quoted).
- AI verdicts (rules agent and reviewer agent) run only when the server has `ANTHROPIC_API_KEY`. Without it the result says so and shows only the evidence that was actually collected. Nothing is filled in.

## How it works

```
rules text ──► Rules agent (Claude) ──► checklist (each item quotes its rule)
                                              │
submission ─► Evidence collectors (code, parallel)          │
              GitHub API · YouTube oEmbed + watch page (length) · demo URL  ──► numbered facts E1..En
                                              │
                         Reviewer agent (Claude) ──► pass / flag / unknown per item, citing fact ids
                                              │
                         Guardrails (code) ──► uncited verdicts become unknown,
                                               invented fact ids are dropped,
                                               every item gets exactly one verdict
```

- Agents return structured output (Zod schemas), so the code never parses free text.
- Facts are collected by code, not by the model. The model can only judge facts it was given and must cite them.
- Three states, never two: pass, flag (a human should look) and unknown (no evidence). Nothing is auto-disqualified.
- Each collector fails on its own (timeouts, GitHub rate limit, private repo) and reports that as a fact instead of crashing the run.
- The HTTP API validates input, accepts only https links and limits checks per hour per IP.
- A placeholder or empty summary from the model is replaced by a count summary computed in code.
- The description is quoted as its own fact, so rules about what it must explain can be cited.
- The model call opts into server-side refusal fallbacks, retries 429 and 529 with exponential backoff (honoring retry-after), and stops cleanly on refusal or truncation.
- Every report carries a run trace: each step's input summary, output, time, and what the guardrails changed. The UI shows it under "Run trace".
- Batch mode: paste a CSV (`title,description,repo,video,demo`, up to 10 rows) to get one row per entry with fact count, problems found by code and verdict counts. Without a key the verdict columns say "not run", never 0.

## Failure modes

| What fails | What the user sees | Where |
|---|---|---|
| No `ANTHROPIC_API_KEY` on the server | Evidence is collected live; verdicts are marked "not run, no model key". Saved real reports stay available. | `src/pipeline.ts`, `src/server.ts` |
| Claude API 429 or 529 | Up to 4 attempts with exponential backoff, then an error message | `src/claude.ts` `withRetry` |
| Model refuses or runs out of output | The check stops with a clear error, no partial verdicts | `src/claude.ts` |
| Model cites a fact that does not exist, or none | Verdict becomes unknown; the change is listed in the run trace | `src/pipeline.ts` `applyGuardrails` |
| GitHub rate limit or private repository | Reported as a fact, the rest of the run continues | `src/evidence.ts` |
| YouTube video private, or its length unreadable | Reported as a fact ("could not be opened", "length could not be read") | `src/evidence.ts` |
| Demo down or slow | "answers with HTTP 503 (not reachable)" or a timeout fact after 8 s | `src/evidence.ts` |
| Too many checks from one IP | HTTP 429 "Hourly limit reached" (20 model runs or 60 evidence-only runs per hour) | `src/core.ts` |
| Bad input (non-https link, rules too long, CSV over 10 rows) | HTTP 400 with the reason | `src/core.ts` |

## Third-party components

| Component | Used for |
|---|---|
| [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript) (Claude Opus 5.5) | Rules agent and reviewer agent, structured output |
| [Hono](https://hono.dev) | HTTP API and static UI, Vercel entry |
| [Zod](https://zod.dev) | Output schemas for both agents |
| [GitHub REST API](https://docs.github.com/en/rest) | Repository visibility, dates, commits, README, license |
| [YouTube oEmbed](https://oembed.com) and the public watch page | Whether a video is public, its title and length |

No other service is called. Only public data is read.

## Run

```
npm install
# optional: ANTHROPIC_API_KEY (verdicts) and GITHUB_TOKEN (higher rate limit) in a .env file
npm start                          # http://localhost:8787, reads .env if present; evidence-only without a key
npm test                           # pipeline, collectors, guardrails, retry, batch and API with a scripted model
npx tsx scripts/evidence-live.ts https://github.com/owner/repo [videoUrl] [demoUrl]   # collectors only, no key needed
npx tsx src/cli.ts rules.txt submission.json                                          # one check from the command line
```

## Layout

- `src/evidence.ts` evidence collectors
- `src/claude.ts` rules agent and reviewer agent
- `src/pipeline.ts` orchestration, guardrails and run trace
- `src/batch.ts` CSV batch mode
- `public/report-text.js` team message and judging list CSV (shared by the page and the tests)
- `src/core.ts` HTTP API and static UI (`public/`), `src/local.ts` local runner, `src/server.ts` Vercel entry

Built with the Anthropic TypeScript SDK (Claude Opus 5.5), Hono and Zod. MIT license.
