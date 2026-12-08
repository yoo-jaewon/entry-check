import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { ChecklistSchema, ReviewSchema, type Model } from './types.js';

const MODEL = 'claude-opus-5-5';

const RULES_SYSTEM = `You turn hackathon rules into a checklist an organizer can verify for one submission.
Only include requirements a submission can meet or miss (repository, video, demo, build window, description content, required technology).
Skip judging criteria, prizes and legal boilerplate. Quote the rule sentence each item comes from.`;

const REVIEW_SYSTEM = `You check one hackathon submission against a checklist, using only the numbered evidence facts.
For each checklist item answer pass, flag or unknown.
- pass or flag must cite the evidence ids (E1, E2...) that show it. If no fact shows it, answer unknown.
- Never guess from the project's topic or quality. You are checking eligibility, not judging.
- flag means a human should look; it is not a disqualification.
- Rules about what the description explains or which language it uses are checked against the quoted description fact.
Write the summary field as three short, complete sentences for the organizer: overall result, what needs a human look, what could not be checked.
moreEvidence: if an item is unknown only because a fact is missing that one of these collectors would provide, list the collector; otherwise leave it empty.
- readme_text: the README text itself (setup instructions, what the project does, disclosed dependencies)
- commits_in_window: how many commits are dated inside the build window
- demo_page_text: the demo page title and opening text
If the evidence already includes a follow-up fact, do not ask for it again.`;

const RETRYABLE = new Set([429, 529]);

/**
 * Retries rate limits (429) and overload (529) with exponential backoff and jitter.
 * Honors a retry-after header when the API sends one. Any other error is thrown at once.
 */
export const withRetry = async <T>(
  call: () => Promise<T>,
  opts: { tries?: number; baseMs?: number; maxMs?: number; sleep?: (ms: number) => Promise<void>; random?: () => number; onRetry?: (status: number, waitMs: number) => void } = {}
): Promise<T> => {
  const { tries = 4, baseMs = 1000, maxMs = 20_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), random = Math.random, onRetry } = opts;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (e) {
      const status = (e as { status?: unknown }).status;
      if (typeof status !== 'number' || !RETRYABLE.has(status) || attempt >= tries) throw e;
      const header = Number((e as { headers?: { get?: (k: string) => string | null } }).headers?.get?.('retry-after'));
      const backoff = baseMs * 2 ** (attempt - 1) * (0.5 + random() / 2);
      const wait = Math.min(maxMs, Number.isFinite(header) && header > 0 ? header * 1000 : backoff);
      onRetry?.(status, wait);
      await sleep(wait);
    }
  }
};

/** Claude-backed model. Credentials come from the environment (ANTHROPIC_API_KEY or an `ant auth login` profile). */
export const claudeModel = (client = new Anthropic({ maxRetries: 0 })): Model => {
  const ask = async <T>(system: string, user: string, format: ReturnType<typeof zodOutputFormat>) => {
    const res = await withRetry(() => client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format },
      system,
      messages: [{ role: 'user', content: user }],
    }), { onRetry: (status, ms) => console.warn(`Claude API ${status}, retrying in ${Math.round(ms)} ms`) });
    if (res.stop_reason === 'refusal') throw new Error('The model declined this request.');
    if (res.stop_reason === 'max_tokens') throw new Error('The model ran out of output room.');
    if (!res.parsed_output) throw new Error('The model returned no structured output.');
    return res.parsed_output as T;
  };
  return {
    extractChecklist: (rules) =>
      ask(RULES_SYSTEM, `<rules>\n${rules}\n</rules>`, zodOutputFormat(ChecklistSchema)),
    review: ({ checklist, facts, submission }) =>
      ask(
        REVIEW_SYSTEM,
        [
          '<checklist>',
          ...checklist.items.map((i) => `${i.id}: ${i.requirement}`),
          checklist.submissionWindow ? `Build window: ${checklist.submissionWindow.start} to ${checklist.submissionWindow.end}` : '',
          '</checklist>',
          '<evidence>',
          ...facts.map((f) => `${f.id} [${f.source}] ${f.text}`),
          '</evidence>',
          '<submission_description>',
          `Title: ${submission.title}`,
          submission.description,
          '</submission_description>',
        ].join('\n'),
        zodOutputFormat(ReviewSchema)
      ),
  };
};
