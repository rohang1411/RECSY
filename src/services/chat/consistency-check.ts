/**
 * Numeric consistency check and lexical overlap check for cited sentences (Plan 31 WP-06, renamed in Plan 35 WP-23).
 *
 * Contents: `checkSentenceConsistency`, `checkAnswerConsistency`, types `ConsistencyClass`, `SentenceConsistencyResult`,
 * `ConsistencyCheckResult`, `FlaggedSentence`.
 *
 * Notes: this is not natural-language inference. For each sentence carrying a citation tag it (1) compares every
 * number, by value and unit, with the numbers of the cited chunk (`numeric-quantities.ts`), and (2) measures how many
 * of the sentence's content words appear in the cited chunk. The sources are English, so for an answer in another
 * language only the numbers are compared: its words cannot appear in them. A failed check strips the tag (buffered path) or
 * flags the sentence (streaming path, which has already shown it). Real support checking, where a model reads the
 * sentence and its sources, is `support-check.ts`. A sentence that cites several chunks is checked against all of
 * them together. The result fields keep their old names (`entailmentScore`,
 * `unsupportedClaims`) because they are stored in `chat_queries`; read them as consistency scores.
 *
 * Used by: `src/services/chat/answer.ts`, `src/services/chat/answer-stream.ts`.
 */

import { stripCitationTags } from '@/lib/unverified';

import { extractCitationIds } from './citations';
import { extractQuantities, findUnsupportedQuantities } from './numeric-quantities';

export type ConsistencyClass = 'CONSISTENT' | 'WEAK' | 'CONFLICT';

export interface SentenceConsistencyResult {
  readonly sentence: string;
  readonly chunkId: string;
  readonly classification: ConsistencyClass;
  readonly score: number;
  readonly reason?: string;
}

/** A sentence the check could not confirm, for the inline marker. `sentence` has citation tags removed. */
export interface FlaggedSentence {
  readonly sentence: string;
  readonly reason: string;
}

export interface ConsistencyCheckResult {
  /** Sentences with at least one failed citation, without citation tags, in answer order, without duplicates. */
  readonly flaggedSentences: readonly FlaggedSentence[];
  readonly verifiedText: string;
  readonly supportedClaims: number;
  readonly unsupportedClaims: number;
  readonly entailmentScore: number; // 0.0 to 1.0
  readonly details: readonly SentenceConsistencyResult[];
}

const stripTags = stripCitationTags;

interface ChunkPremise {
  readonly chunkId: string;
  readonly text: string;
}

/** Word-overlap share below which a source is unrelated to a sentence. */
const WEAK_OVERLAP = 0.25;

const STOP_WORDS = new Set([
  'the',
  'is',
  'at',
  'which',
  'on',
  'and',
  'a',
  'an',
  'in',
  'it',
  'to',
  'for',
  'of',
  'with',
  'this',
  'that',
  'has',
]);

/** Words that make up a good part of any English prose and next to none of other languages'. */
const ENGLISH_FUNCTION_WORDS = new Set(
  'the and of is it its with for this that but are has from not than be can you your'.split(' '),
);
const MIN_ENGLISH_SHARE = 0.08;
/** Too few words to judge the language; treated as English, which keeps the stricter check. */
const MIN_WORDS_TO_JUDGE = 8;

/** Whether an answer is written in English, the language of the sources. */
export function looksEnglish(text: string): boolean {
  const words =
    stripTags(text)
      .toLowerCase()
      .match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];
  if (words.length < MIN_WORDS_TO_JUDGE) return true;
  const hits = words.filter((w) => ENGLISH_FUNCTION_WORDS.has(w)).length;
  return hits / words.length >= MIN_ENGLISH_SHARE;
}

/** "5.000" and "6,7" as written in much of Europe, rewritten the English way. */
const englishNumbers = (s: string) =>
  s
    .replace(/(?<![\d.,])\d{1,3}(?:\.\d{3})+(?![\d])/g, (n) => n.replace(/\./g, ''))
    .replace(/(\d),(\d{1,2})(?![\d])/g, '$1.$2');

/** Share of the sentence's content words found in the premise; 1 when it has none. Both are lowercase. */
function wordOverlap(sentence: string, premise: string): number {
  const tokens = sentence
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
  if (tokens.length === 0) return 1;
  return tokens.filter((t) => premise.includes(t)).length / tokens.length;
}

/**
 * Evaluates sentence-level entailment against cited chunk premise.
 */
export function checkSentenceConsistency(
  sentence: string,
  premiseText: string,
  compareWords = true,
): { classification: ConsistencyClass; score: number; reason?: string } {
  const sClean = sentence.toLowerCase().trim();
  const sWithoutTags = sClean.replace(/\[c:[0-9a-f-]+\]/gi, '').trim();
  const pClean = premiseText.toLowerCase().trim();

  // 1. Numerical consistency: every number in the sentence must be supported by a number in the
  // cited source, compared by value and unit (never by substring). See numeric-quantities.ts.
  let unsupported = findUnsupportedQuantities(sWithoutTags, pClean);
  if (unsupported.length > 0 && !compareWords) {
    unsupported = findUnsupportedQuantities(englishNumbers(sWithoutTags), pClean);
  }
  if (unsupported.length > 0) {
    return {
      classification: 'CONFLICT',
      score: 0.1,
      reason: `numerical_mismatch (${unsupported[0]!.raw} not found in cited source)`,
    };
  }

  // 2. Lexical term overlap
  if (!compareWords) return { classification: 'CONSISTENT', score: 1 };
  const overlapRatio = wordOverlap(sWithoutTags, pClean);

  if (overlapRatio >= 0.5) {
    return { classification: 'CONSISTENT', score: Math.min(1.0, 0.6 + overlapRatio * 0.4) };
  }

  if (overlapRatio >= WEAK_OVERLAP) {
    return {
      classification: 'WEAK',
      score: 0.4,
      reason: 'insufficient_premise_overlap',
    };
  }

  return {
    classification: 'CONFLICT',
    score: 0.1,
    reason: 'unrelated_premise',
  };
}

/**
 * Whether one cited source backs any part of a sentence: it has one of the sentence's numbers, or enough of
 * its words. Used only for sentences that their cited sources support together.
 */
function contributes(sentence: string, premise: string, compareWords: boolean): boolean {
  if (!compareWords) return true;
  const claim = stripTags(sentence).toLowerCase();
  const numbers = extractQuantities(claim);
  const missing = findUnsupportedQuantities(claim, premise.toLowerCase());
  if (missing.length < numbers.length) return true;
  return wordOverlap(claim, premise.toLowerCase()) >= WEAK_OVERLAP;
}

/**
 * Runs full post-generation NLI entailment gate across all cited sentences in text.
 */
export function checkAnswerConsistency(
  text: string,
  chunks: readonly ChunkPremise[],
): ConsistencyCheckResult {
  const chunksById = new Map<string, string>();
  for (const c of chunks) {
    chunksById.set(c.chunkId.toLowerCase(), c.text);
  }

  const compareWords = looksEnglish(text);

  // Extract sentences
  const sentenceSpans = text.split(/(?<=[.!?])\s+/);
  const details: SentenceConsistencyResult[] = [];
  const flagged = new Map<string, string>();
  const flag = (sentence: string, reason: string) => {
    const clean = stripTags(sentence);
    if (clean && !flagged.has(clean)) flagged.set(clean, reason);
  };
  let supportedClaims = 0;
  let unsupportedClaims = 0;
  let runningScoreTotal = 0;
  let evaluatedSentenceCount = 0;

  let verifiedText = text;

  for (const sent of sentenceSpans) {
    const citationIds = extractCitationIds(sent);
    if (citationIds.length === 0) continue;

    const cited = citationIds.map((raw) => {
      const id = raw.toLowerCase();
      return { id, premise: chunksById.get(id) };
    });
    // A sentence is read against everything it cites: an answer often takes one number from one source and
    // the next from another, and checking each source alone flagged such sentences although they are supported.
    const premises = cited.flatMap((c) => (c.premise === undefined ? [] : [c.premise]));
    const whole =
      premises.length > 0
        ? checkSentenceConsistency(sent, premises.join('\n'), compareWords)
        : null;

    for (const { id, premise } of cited) {
      evaluatedSentenceCount++;

      if (premise === undefined) {
        // Tag references non-existent chunk in context
        unsupportedClaims++;
        flag(sent, 'phantom_chunk_id');
        details.push({
          sentence: sent,
          chunkId: id,
          classification: 'CONFLICT',
          score: 0.0,
          reason: 'phantom_chunk_id',
        });
        // Strip invalid citation tag from verifiedText
        verifiedText = verifiedText.replace(new RegExp(`\\[c:${id}\\]`, 'gi'), '');
        continue;
      }

      // When the cited sources together support the sentence, only a citation that adds nothing is rejected.
      const res =
        whole!.classification === 'CONSISTENT' && contributes(sent, premise, compareWords)
          ? whole!
          : checkSentenceConsistency(sent, premise, compareWords);
      runningScoreTotal += res.score;

      if (res.classification === 'CONSISTENT') {
        supportedClaims++;
      } else {
        unsupportedClaims++;
        if (whole!.classification !== 'CONSISTENT') flag(sent, whole!.reason ?? 'inconsistent');
        // Strip unentailed citation
        verifiedText = verifiedText.replace(new RegExp(`\\[c:${id}\\]`, 'gi'), '');
      }

      details.push({
        sentence: sent,
        chunkId: id,
        classification: res.classification,
        score: res.score,
        reason: res.reason,
      });
    }
  }

  // Clean up any double spaces caused by stripped tags
  verifiedText = verifiedText.replace(/\s{2,}/g, ' ').trim();

  const entailmentScore =
    evaluatedSentenceCount > 0
      ? Math.round((runningScoreTotal / evaluatedSentenceCount) * 1000) / 1000
      : 1.0;

  return {
    flaggedSentences: [...flagged].map(([sentence, reason]) => ({ sentence, reason })),
    verifiedText,
    supportedClaims,
    unsupportedClaims,
    entailmentScore,
    details,
  };
}
