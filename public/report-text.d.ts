import type { Report, Submission } from '../src/types.js';
import type { BatchRow } from '../src/batch.js';
export function teamMessage(r: Pick<Report, 'facts' | 'review' | 'checklist' | 'problems'>, sub?: Partial<Submission>): string;
export function batchStatus(row: BatchRow): string;
export function judgingCsv(rows: BatchRow[]): string;
