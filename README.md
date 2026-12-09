# Entry Check

**Try it without signing in:** open https://entry-check-nu.vercel.app, paste any GitHub repository into "Try your own repo", and get a live check with cited evidence in about 20 seconds.

Hackathon organizers have to check every submission against the rules before judging: is the repo public, was it built inside the window, is the video public and short enough, does the demo answer. Entry Check does that first pass and shows its evidence, so a person can decide in seconds.

Live: https://entry-check-nu.vercel.app

- The page opens on a saved report from a real run, labeled with its exact time in UTC.
- "Try your own repo" at the top: paste a GitHub link and the full check runs live.
- Every result ends with a message the organizer can send the team (copy, or open it in your email app), and a link that carries the whole result inside the address, so nothing is stored on the server.
- Batch results download as a judging list CSV with a status per entry.
- The third saved example is this project checked against the SLAY HACKS rules (sections 5 and 8, quoted).
- AI verdicts need `ANTHROPIC_API_KEY` on the server. Without it, or past the daily AI budget, the result says so and shows only the evidence that was actually collected. Nothing is filled in.

## How it works

```
rules text ──► Rules agent (Claude) ──► checklist (each item quotes its rule)
                                              │
submission ─► Evidence collectors (code, parallel)          │
              GitHub API · YouTube oEmbed + watch page (length) · demo URL  ──► numbered facts E1..En
                                              │
                         Reviewer agent (Claude) ──► pass / flag / unknown per item, citing fact ids
                                              │   └─ unknown for lack of a fact? it may ask once for
                                              │      README text · commits inside the window · demo page text
                                              │      ──► follow-up collectors ──► reviewer looks again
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
- Tool-augmented review: when a verdict is unknown only because a fact is missing, the reviewer names the collector it needs (`readme_text`, `commits_in_window`, `demo_page_text`). The pipeline runs those once, adds the new facts, and the reviewer looks again. Asks are ignored when nothing is unknown, and there is never a second round.
- Every report carries a run trace: each step's input summary, output, time, and what the guardrails changed. The UI shows it under "Run trace".
- Batch mode: paste a CSV (`title,description,repo,video,demo`, up to 10 rows) to get one row per entry with fact count, problems found by code and verdict counts. Without a key the verdict columns say "not run", never 0.

## Failure modes

| What fails | What the user sees | Where |
|---|---|---|
| No `ANTHROPIC_API_KEY` on the server | Evidence is collected live; verdicts are marked "not run". Saved real reports stay available. | `src/pipeline.ts`, `src/server.ts` |
| Same rules and submission checked again within 6 hours | The earlier result is returned and labeled "not a new run"; identical requests in flight share one run. No model cost. | `src/core.ts` |
| Daily AI budget reached (150 model runs per server instance per day, `MODEL_RUNS_PER_DAY`) | The check still runs, evidence only, with a note saying why. Limits are per instance, so the hard cap on spend is the Anthropic account's spend limit. | `src/core.ts` |
| Claude API 429 or 529 | Up to 4 attempts with exponential backoff, then an error message | `src/claude.ts` `withRetry` |
| Model refuses or runs out of output | The check stops with a clear error, no partial verdicts | `src/claude.ts` |
| Model cites a fact that does not exist, or none | Verdict becomes unknown; the change is listed in the run trace | `src/pipeline.ts` `applyGuardrails` |
| GitHub rate limit or private repository | Reported as a fact, the rest of the run continues | `src/evidence.ts` |
| YouTube video private, or its length unreadable | Reported as a fact ("could not be opened", "length could not be read") | `src/evidence.ts` |
| Demo down or slow | "answers with HTTP 503 (not reachable)" or a timeout fact after 8 s | `src/evidence.ts` |
| Too many checks from one IP | HTTP 429 "Hourly limit reached" (10 AI checks or 60 evidence-only checks per hour; a batch row counts as one) | `src/core.ts` |
| Bad input (non-https link, rules over 20,000 characters, CSV over 10 rows) | HTTP 400 with the reason | `src/core.ts` |
| Reviewer still unsure after the follow-up | The verdict stays unknown; the trace shows what was asked and what came back | `src/pipeline.ts` |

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

### Checking the tests

`bash scripts/mutation-check.sh` breaks each guardrail on purpose (pass or flag without evidence, invented evidence ids, missing verdicts, the follow-up round) and confirms the tests fail. Result on 2026-12-09: 4 of 4 killed.

## Layout

- `src/evidence.ts` evidence collectors
- `src/claude.ts` rules agent and reviewer agent
- `src/pipeline.ts` orchestration, guardrails and run trace
- `src/batch.ts` CSV batch mode
- `public/report-text.js` team message and judging list CSV (shared by the page and the tests)
- `src/core.ts` HTTP API and static UI (`public/`), `src/local.ts` local runner, `src/server.ts` Vercel entry

Built with the Anthropic TypeScript SDK (Claude Opus 5.5), Hono and Zod. MIT license.
