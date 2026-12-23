/**
 * Turns reviewed cases into anonymized eval candidates (Plan 35 WP-16, owner decision D8).
 *
 * Contents: `toEvalCandidates`.
 *
 * Notes: only the question, the phone, the stratum and the verdict leave the database. The question is scrubbed of
 * emails, links, handles and numbers; no answer text and no id of a person, session or query is kept. A question
 * that is too short after scrubbing is dropped. Scrubbing is pattern-based, so a name typed into a question can
 * survive: the output belongs in the private eval store, and the owner reads it before using it.
 *
 * Used by: `scripts/eval-online.ts`.
 */
import { scrubQuery } from '@/services/eval/gold/query-set';

import type { ReviewItem } from './review-queue';

export interface EvalCandidate {
  readonly task: 'qa' | 'recommendation';
  readonly text: string;
  readonly phones: readonly string[];
  readonly verdict: string;
  readonly tag: string | null;
  readonly stratum: string;
}

export function toEvalCandidates(items: readonly ReviewItem[]): EvalCandidate[] {
  return items.flatMap((item) => {
    const scrubbed = scrubQuery(item.question);
    if (!scrubbed.keep || !item.verdict) return [];
    return [
      {
        task: item.kind === 'answer' ? ('qa' as const) : ('recommendation' as const),
        text: scrubbed.text,
        phones: item.phoneSlug ? [item.phoneSlug] : [],
        verdict: item.verdict,
        tag: item.tag,
        stratum: item.stratum,
      },
    ];
  });
}
