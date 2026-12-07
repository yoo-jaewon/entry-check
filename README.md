# Entry Check

Hackathon organizers have to check every submission against the rules before judging: is the repo public, was it built inside the window, is the video public and short enough, does the demo answer. Entry Check does that first pass and shows its evidence, so a person can decide in seconds.

Live: https://entry-check-nu.vercel.app (saved reports from real runs are one click away; live checks run when the deployment has a model key)

## How it works

```
rules text ──► Rules agent (Claude) ──► checklist (each item quotes its rule)
                                              │
submission ─► Evidence collectors (code, parallel)          │
              GitHub API · YouTube oEmbed · demo URL  ──► numbered facts E1..En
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
- The model call opts into server-side refusal fallbacks and stops cleanly on refusal or truncation.

## Run

```
npm install
# put ANTHROPIC_API_KEY (and optionally GITHUB_TOKEN) in a .env file, or export them
npm start                          # http://localhost:8787, reads .env if present
npm test                           # pipeline, collectors, guardrails and API with a scripted model
npx tsx scripts/evidence-live.ts https://github.com/owner/repo [videoUrl] [demoUrl]   # collectors only, no key needed
npx tsx src/cli.ts rules.txt submission.json                                          # one check from the command line
```

## Layout

- `src/evidence.ts` evidence collectors
- `src/claude.ts` rules agent and reviewer agent
- `src/pipeline.ts` orchestration and guardrails
- `src/core.ts` HTTP API and static UI (`public/`), `src/local.ts` local runner, `src/server.ts` Vercel entry

Built with the Anthropic TypeScript SDK (Claude Opus 5.5), Hono and Zod. MIT license.
