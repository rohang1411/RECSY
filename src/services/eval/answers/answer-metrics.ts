/**
 * Deterministic answer-quality measures on collected answers.
 *
 * Contents: `analyzeAnswer`, `summarizeAnswers`, `declined` and the `AnswerAnalysis` and `AnswerSummary` types.
 *
 * Notes: Plan 35 WP-12. Everything here is computed without a judge, from the shown text and the retrieved
 * passages, so it is free to run and repeatable. It does not measure whether a cited passage truly supports a
 * sentence; that needs a judge (the next WP-12 step) and a judge validated on owner-labelled sentences.
 * - `declined`: the system abstained (`isAbstention`) or the answer carries no citation tag at all. The system
 *   prompt requires a tag on every substantive claim, so an answer with none asserts nothing supported. It is a
 *   proxy: a model that answers without tags is counted as declining.
 * - Abstention precision, recall and false-abstain rate use answerable and unanswerable questions only.
 *   Adversarial questions are reported separately because declining is not always the right behavior for them.
 * - Phantom citation: a tag in the shown text whose chunk is not among the retrieved passages.
 * - Numeric support: each number-with-unit in a sentence must appear in the passages the sentence cites (all
 *   retrieved passages when it cites none). This is string presence, not unit-normalized correctness.
 * Proportions get Wilson 95% intervals; means get a seeded bootstrap interval.
 *
 * Used by: `scripts/eval-answers.ts`.
 */
import { extractCitationIds } from '@/services/chat/citations';

import {
  extractNumericalEntities,
  splitIntoSentences,
  verifyNumericalStringPresence,
} from '../metrics/alce';
import { wilsonInterval } from '../run-record';
import { aggregate, type Aggregate, type UnitScore } from '../retrieval/score';
import type { AnswerRecord } from './collect';

export interface AnswerAnalysis {
  readonly queryId: string;
  readonly errored: boolean;
  readonly declined: boolean;
  readonly sentences: number;
  /** Share of sentences with at least one citation tag; null when the answer declined or has no sentence. */
  readonly citationCoverage: number | null;
  readonly phantomCitations: number;
  readonly sentencesWithUnsupportedNumbers: number;
  readonly numericSentences: number;
  readonly shownDiffersFromFinal: boolean;
  /** Sentences shown with the unverified marker; null when the record predates the marker. */
  readonly unverifiedSentences: number | null;
  readonly firstDeltaMs: number | null;
}

export const declined = (r: AnswerRecord): boolean =>
  r.isAbstention || extractCitationIds(r.shownText).length === 0;

export function analyzeAnswer(r: AnswerRecord): AnswerAnalysis {
  const retrieved = new Map(r.passages.map((p) => [p.chunkId.toLowerCase(), p.text]));
  const isDeclined = declined(r);
  const cited = extractCitationIds(r.shownText);
  const phantom = cited.filter((id) => !retrieved.has(id)).length;
  const sentences = isDeclined ? [] : splitIntoSentences(r.shownText);
  let covered = 0;
  let numericSentences = 0;
  let badNumeric = 0;
  const allTexts = [...retrieved.values()];
  for (const s of sentences) {
    const ids = extractCitationIds(s);
    if (ids.length > 0) covered += 1;
    if (extractNumericalEntities(s).length > 0) {
      numericSentences += 1;
      const texts = ids.length > 0 ? ids.flatMap((id) => retrieved.get(id) ?? []) : allTexts;
      if (!verifyNumericalStringPresence(s, texts).passed) badNumeric += 1;
    }
  }
  return {
    queryId: r.queryId,
    errored: r.error !== null,
    declined: isDeclined,
    sentences: sentences.length,
    citationCoverage: sentences.length > 0 ? covered / sentences.length : null,
    phantomCitations: phantom,
    sentencesWithUnsupportedNumbers: badNumeric,
    numericSentences,
    shownDiffersFromFinal: r.finalText !== null && r.finalText !== r.shownText,
    unverifiedSentences: r.unverifiedSentenceCount ?? null,
    firstDeltaMs: r.firstDeltaMs,
  };
}

export type Answerability = 'answerable' | 'unanswerable' | 'adversarial';

export interface Proportion {
  readonly successes: number;
  readonly n: number;
  readonly value: number | null;
  readonly ci95: [number, number] | null;
}

const proportion = (successes: number, n: number): Proportion =>
  n === 0
    ? { successes, n, value: null, ci95: null }
    : { successes, n, value: successes / n, ci95: wilsonInterval(successes, n) };

export interface AnswerSummary {
  readonly answers: number;
  readonly errors: number;
  readonly abstentionPrecision: Proportion;
  readonly abstentionRecall: Proportion;
  readonly falseAbstainRate: Proportion;
  readonly adversarialDeclineRate: Proportion;
  /** Answers (not declined) with at least one phantom citation tag in the shown text. */
  readonly phantomCitationAnswers: Proportion;
  /** Answers (not declined) with at least one sentence whose numbers are missing from its passages. */
  readonly unsupportedNumberAnswers: Proportion;
  readonly shownDiffersFromFinal: Proportion;
  /** Answers (not declined) that carry at least one unverified marker; records without the field are left out. */
  readonly markedAnswers: Proportion;
  readonly citationCoverage: Aggregate | null;
  readonly firstDeltaMs: { p50: number; p95: number; n: number } | null;
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
};

/** Summarize analyzed answers; answers with an error are counted and left out of every rate. */
export function summarizeAnswers(
  analyses: readonly AnswerAnalysis[],
  answerability: ReadonlyMap<string, Answerability>,
): AnswerSummary {
  const ok = analyses.filter((a) => !a.errored);
  const of = (kind: Answerability) => ok.filter((a) => answerability.get(a.queryId) === kind);
  const answerable = of('answerable');
  const unanswerable = of('unanswerable');
  const adversarial = of('adversarial');
  const scored = [...answerable, ...unanswerable];
  const declinedAll = scored.filter((a) => a.declined);
  const answered = ok.filter((a) => !a.declined);
  const coverage: UnitScore[] = answered
    .filter((a) => a.citationCoverage !== null)
    .map((a) => ({ unitId: a.queryId, values: { coverage: a.citationCoverage } }));
  const markable = answered.filter((a) => a.unverifiedSentences !== null);
  const delays = ok.map((a) => a.firstDeltaMs).filter((x): x is number => x !== null);
  return {
    answers: analyses.length,
    errors: analyses.length - ok.length,
    abstentionPrecision: proportion(
      declinedAll.filter((a) => answerability.get(a.queryId) === 'unanswerable').length,
      declinedAll.length,
    ),
    abstentionRecall: proportion(
      unanswerable.filter((a) => a.declined).length,
      unanswerable.length,
    ),
    falseAbstainRate: proportion(answerable.filter((a) => a.declined).length, answerable.length),
    adversarialDeclineRate: proportion(
      adversarial.filter((a) => a.declined).length,
      adversarial.length,
    ),
    phantomCitationAnswers: proportion(
      answered.filter((a) => a.phantomCitations > 0).length,
      answered.length,
    ),
    unsupportedNumberAnswers: proportion(
      answered.filter((a) => a.sentencesWithUnsupportedNumbers > 0).length,
      answered.length,
    ),
    shownDiffersFromFinal: proportion(ok.filter((a) => a.shownDiffersFromFinal).length, ok.length),
    markedAnswers: proportion(
      markable.filter((a) => (a.unverifiedSentences ?? 0) > 0).length,
      markable.length,
    ),
    citationCoverage: aggregate(coverage).coverage ?? null,
    firstDeltaMs:
      delays.length > 0
        ? { p50: pct(delays, 0.5), p95: pct(delays, 0.95), n: delays.length }
        : null,
  };
}
