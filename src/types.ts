import { z } from 'zod';

export const ChecklistSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().describe('short id like R1, R2'),
      requirement: z.string().describe('one checkable requirement in plain words'),
      quote: z.string().describe('the exact sentence from the rules this comes from'),
      kind: z.enum(['repo', 'video', 'window', 'demo', 'text', 'other']),
    })
  ),
  submissionWindow: z
    .object({ start: z.string(), end: z.string() })
    .nullable()
    .describe('ISO dates of the build/submission window if the rules state one, else null'),
});
export type Checklist = z.infer<typeof ChecklistSchema>;

/** Collectors the reviewer may ask for once, when a verdict is unknown for lack of a fact. */
export const FOLLOW_UPS = ['readme_text', 'commits_in_window', 'demo_page_text'] as const;
export type FollowUp = (typeof FOLLOW_UPS)[number];

export const ReviewSchema = z.object({
  verdicts: z.array(
    z.object({
      id: z.string(),
      verdict: z.enum(['pass', 'flag', 'unknown']),
      reason: z.string(),
      evidence: z.array(z.string()).describe('ids of evidence facts used, e.g. E3'),
    })
  ),
  summary: z.string().describe('three sentences for the organizer'),
  moreEvidence: z
    .array(z.enum(FOLLOW_UPS))
    .describe('extra collectors to run when an item is unknown only for lack of a fact they would provide; empty if none'),
});
export type Review = z.infer<typeof ReviewSchema>;

export type Submission = {
  title: string;
  description: string;
  repoUrl?: string;
  videoUrl?: string;
  demoUrl?: string;
};

export type Fact = { id: string; source: 'github' | 'video' | 'demo' | 'text'; text: string };

/** One step of a run, as shown in the "Run trace" panel. */
export type TraceStep = {
  step: string;
  input: string;
  output: string;
  ms: number;
  /** What code changed after the step (guardrail corrections). */
  changes?: string[];
  skipped?: boolean;
};

/**
 * full: rules agent, evidence, reviewer agent and guardrails all ran.
 * evidence-only: no model key on this server, so only the evidence collectors ran. No verdicts are made up.
 */
export type Report = {
  mode: 'full' | 'evidence-only';
  checklist: Checklist | null;
  facts: Fact[];
  review: Review | null;
  guardrailNotes: string[];
  timings: Record<string, number>;
  trace: TraceStep[];
  /** Facts that code itself reads as a problem (private repo, dead demo...). Not a verdict on any rule. */
  problems: string[];
  ranAt: string;
  /** Set when the server answered from its cache or fell back to evidence only; shown to the user as is. */
  note?: string;
  cached?: boolean;
};

/** What the pipeline needs from a model. The real one calls Claude; tests use a scripted one. */
export type Model = {
  extractChecklist(rules: string): Promise<Checklist>;
  review(input: { checklist: Checklist; facts: Fact[]; submission: Submission }): Promise<Review>;
};
