/**
 * Collects the production Q&A stream into a record of what the user was shown.
 *
 * Contents: `collectAnswer`, `AnswerRecord` and `RetrievedPassage`.
 *
 * Notes: Plan 35 WP-12. The eval must run the same streaming entry point as `/api/ask`
 * (`runPhoneQnaStream`), not the buffered path, and it must score the text the user actually saw: the
 * concatenated `delta` events. The `final` event's text is kept beside it, so a difference between the two shows
 * up in the report instead of hiding. Timing uses an injected clock. A stream that throws becomes a record with
 * `error` set (the caller decides whether to publish a run with errors); nothing is retried here. Records hold
 * answer text and passage text, so they belong in the private store, never the repo.
 *
 * Used by: `scripts/eval-answers.ts` and `src/services/eval/answers/answer-metrics.ts`.
 */
import type { QnaStreamEvent } from '@/services/chat/answer-stream';

export interface RetrievedPassage {
  readonly chunkId: string;
  readonly sourceId: string;
  readonly text: string;
}

export interface AnswerRecord {
  readonly queryId: string;
  readonly phoneSlug: string;
  /** Concatenated `delta` events: what the user saw. */
  readonly shownText: string;
  /** Text of the `final` event, or null when the stream ended without one. */
  readonly finalText: string | null;
  readonly firstDeltaMs: number | null;
  readonly totalMs: number;
  readonly deltaCount: number;
  readonly model: string | null;
  readonly isAbstention: boolean;
  readonly abstentionReason: string | null;
  readonly citationRepairs: number;
  readonly unsupportedClaimCount: number | null;
  readonly entailmentScore: number | null;
  /** Sentences the user sees marked as unverified; null in records made before Plan 35 WP-23. */
  readonly unverifiedSentenceCount?: number | null;
  readonly passages: readonly RetrievedPassage[];
  readonly error: string | null;
  readonly generatedAt: string;
}

export async function collectAnswer(
  meta: { queryId: string; phoneSlug: string },
  events: AsyncIterable<QnaStreamEvent>,
  now: () => number = () => performance.now(),
  clock: () => Date = () => new Date(),
): Promise<AnswerRecord> {
  const start = now();
  let shown = '';
  let deltas = 0;
  let firstDeltaMs: number | null = null;
  let final: Extract<QnaStreamEvent, { type: 'final' }>['result'] | null = null;
  let error: string | null = null;
  try {
    for await (const ev of events) {
      if (ev.type === 'delta') {
        if (firstDeltaMs === null) firstDeltaMs = now() - start;
        shown += ev.text;
        deltas += 1;
      } else if (ev.type === 'final') {
        final = ev.result;
      }
    }
  } catch (e) {
    error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : String(e).slice(0, 300);
  }
  return {
    queryId: meta.queryId,
    phoneSlug: meta.phoneSlug,
    shownText: shown,
    finalText: final?.text ?? null,
    firstDeltaMs,
    totalMs: now() - start,
    deltaCount: deltas,
    model: final?.model ?? null,
    isAbstention: final?.isAbstention ?? false,
    abstentionReason: final?.abstentionReason ?? null,
    citationRepairs: final?.citationRepairs ?? 0,
    unsupportedClaimCount: final?.unsupportedClaimCount ?? null,
    entailmentScore: final?.entailmentScore ?? null,
    unverifiedSentenceCount: final?.unverifiedSentences?.length ?? null,
    passages:
      final?.retrieval.chunks.map((c) => ({
        chunkId: c.chunkId,
        sourceId: c.sourceId,
        text: c.text,
      })) ?? [],
    error,
    generatedAt: clock().toISOString(),
  };
}
