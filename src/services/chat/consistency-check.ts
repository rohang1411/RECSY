/**
 * Numeric consistency check and lexical overlap check for cited sentences (Plan 31 WP-06, renamed in Plan 35 WP-23).
 *
 * Contents: `checkSentenceConsistency`, `checkAnswerConsistency`, types `ConsistencyClass`, `SentenceConsistencyResult`,
 * `ConsistencyCheckResult`, `FlaggedSentence`.
 *
 * Notes: this is not natural-language inference. For each sentence carrying a citation tag it (1) compares every
 * number, by value and unit, with the numbers of the cited chunk (`numeric-quantities.ts`), and (2) measures how many
 * of the sentence's content words appear in the cited chunk. A failed check strips the tag (buffered path) or
 * flags the sentence (streaming path, which has already shown it). Real support checking, where a model reads the
 * sentence and its sources, is `support-check.ts`. The result fields keep their old names (`entailmentScore`,
 * `unsupportedClaims`) because they are stored in `chat_queries`; read them as consistency scores.
 *
 * Used by: `src/services/chat/answer.ts`, `src/services/chat/answer-stream.ts`.
 */

import { stripCitationTags } from '@/lib/unverified';

import { extractCitationIds } from './citations';
import { findUnsupportedQuantities } from './numeric-quantities';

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

/**
 * Evaluates sentence-level entailment against cited chunk premise.
 */
export function checkSentenceConsistency(
  sentence: string,
  premiseText: string,
): { classification: ConsistencyClass; score: number; reason?: string } {
  const sClean = sentence.toLowerCase().trim();
  const sWithoutTags = sClean.replace(/\[c:[0-9a-f-]+\]/gi, '').trim();
  const pClean = premiseText.toLowerCase().trim();

  // 1. Numerical consistency: every number in the sentence must be supported by a number in the
  // cited source, compared by value and unit (never by substring). See numeric-quantities.ts.
  const unsupported = findUnsupportedQuantities(sWithoutTags, pClean);
  if (unsupported.length > 0) {
    return {
      classification: 'CONFLICT',
      score: 0.1,
      reason: `numerical_mismatch (${unsupported[0]!.raw} not found in cited source)`,
    };
  }

  // 2. Lexical term overlap
  const stopWords = new Set([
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
  const sTokens = sWithoutTags
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopWords.has(w));

  if (sTokens.length === 0) {
    return { classification: 'CONSISTENT', score: 1.0 };
  }

  let matches = 0;
  for (const token of sTokens) {
    if (pClean.includes(token)) {
      matches++;
    }
  }

  const overlapRatio = matches / sTokens.length;

  if (overlapRatio >= 0.5) {
    return { classification: 'CONSISTENT', score: Math.min(1.0, 0.6 + overlapRatio * 0.4) };
  }

  if (overlapRatio >= 0.25) {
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

    for (const rawId of citationIds) {
      const id = rawId.toLowerCase();
      evaluatedSentenceCount++;
      const premise = chunksById.get(id);

      if (!premise) {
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

      const res = checkSentenceConsistency(sent, premise);
      runningScoreTotal += res.score;

      if (res.classification === 'CONSISTENT') {
        supportedClaims++;
      } else {
        unsupportedClaims++;
        flag(sent, res.reason ?? 'inconsistent');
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
