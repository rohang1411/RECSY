/**
 * Sentence-aligned, token-bounded text chunking.
 *
 * Strategy:
 *   1. Pre-split on hard paragraph boundaries (blank lines).
 *   2. Within each paragraph, split on sentence terminators (.!?;) followed
 *      by whitespace + uppercase, keeping the terminator with the sentence.
 *   3. Greedy-pack sentences into windows of `targetTokens` (default 400). A
 *      "sentence" longer than that (spec tables, comment dumps) is cut between words.
 *   4. Add `overlapTokens` of trailing-sentence overlap (default 60) so
 *      cross-chunk context isn't lost at retrieval time, never at the cost of the size limit.
 *
 * Token counts use `gpt-tokenizer`'s default (cl100k_base). This is the same
 * tokenizer GPT-4 / 4o use; it differs from Gemini's tokenizer by maybe 5–10%
 * for English text. For chunk sizing that's well within tolerances.
 *
 * Pure functions only — no I/O, no LLM, no DB. Trivially testable.
 */
import { encode } from 'gpt-tokenizer';

export interface ChunkingOptions {
  /** Most tokens per chunk. Only a tiny last piece joined to its neighbour, or one unbroken word, exceeds it. */
  readonly targetTokens?: number;
  /** Overlap, in tokens, between consecutive chunks. */
  readonly overlapTokens?: number;
  /** Minimum tokens per chunk (chunks shorter than this are merged forward). */
  readonly minTokens?: number;
}

export interface SentenceSpan {
  readonly text: string;
  readonly tokens: number;
}

export interface TextChunk {
  readonly text: string;
  readonly tokens: number;
  /** Index within the produced chunk array. */
  readonly index: number;
}

const DEFAULT_TARGET_TOKENS = 400;
const DEFAULT_OVERLAP_TOKENS = 60;
const DEFAULT_MIN_TOKENS = 60;

/** Count tokens for a string. Cheap; safe to call inside hot loops. */
export function countTokens(text: string): number {
  if (!text) return 0;
  return encode(text).length;
}

/**
 * Split a body of text into sentence spans, preserving terminators.
 * The regex is intentionally simple — this is content extraction, not NLP.
 */
export function splitSentences(text: string): SentenceSpan[] {
  if (!text.trim()) return [];

  const out: SentenceSpan[] = [];
  // Split on blank lines first so we never merge sentences across paragraphs.
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const para of paragraphs) {
    // Sentence-ish split. Captures ".!?;" followed by whitespace.
    // Negative lookbehind avoids splitting on common abbreviations
    // (Mr., Dr., e.g., i.e., etc.) that immediately precede a sentence start.
    const parts = para
      .replace(/\s+/g, ' ')
      .split(/(?<![A-Z][a-z]\.|[A-Z]\.|e\.g\.|i\.e\.|etc\.)([.!?;])\s+(?=[A-Z0-9“"\(])/);
    // The split keeps the punctuation in its own group, so reassemble pairs.
    let buffer = '';
    for (let i = 0; i < parts.length; i++) {
      const piece = parts[i] ?? '';
      buffer += piece;
      const isTerminator = /^[.!?;]$/.test(piece);
      const isLast = i === parts.length - 1;
      if (isTerminator || isLast) {
        const sentence = buffer.trim();
        if (sentence) {
          out.push({ text: sentence, tokens: countTokens(sentence) });
        }
        buffer = '';
      }
    }
    if (buffer.trim()) {
      out.push({ text: buffer.trim(), tokens: countTokens(buffer.trim()) });
    }
  }

  return out;
}

/** Cuts a sentence longer than `max` tokens between words. */
function splitAtWords(sentence: SentenceSpan, max: number): SentenceSpan[] {
  if (sentence.tokens <= max) return [sentence];
  const parts: string[][] = [[]];
  let tokens = 0;
  for (const word of sentence.text.split(' ')) {
    const size = countTokens(` ${word}`);
    if (tokens + size > max && parts.at(-1)!.length > 0) {
      parts.push([]);
      tokens = 0;
    }
    parts.at(-1)!.push(word);
    tokens += size;
  }
  return parts.map((words) => {
    const text = words.join(' ');
    return { text, tokens: countTokens(text) };
  });
}

/**
 * Pack sentences into token-bounded chunks with overlap.
 *
 * Properties:
 *   - Empty input → empty output.
 *   - A sentence longer than the target is cut between words.
 *   - Last chunk may be shorter than `minTokens` if the entire input is short.
 */
export function chunkText(text: string, options: ChunkingOptions = {}): TextChunk[] {
  const target = options.targetTokens ?? DEFAULT_TARGET_TOKENS;
  const overlap = options.overlapTokens ?? DEFAULT_OVERLAP_TOKENS;
  const minTokens = options.minTokens ?? DEFAULT_MIN_TOKENS;

  if (overlap >= target) {
    throw new Error(`overlapTokens (${overlap}) must be less than targetTokens (${target}).`);
  }

  const sentences = splitSentences(text).flatMap((s) => splitAtWords(s, target));
  if (sentences.length === 0) return [];

  const total = (spans: readonly SentenceSpan[]) => spans.reduce((sum, s) => sum + s.tokens, 0);
  // `carried` counts the leading sentences repeated from the chunk before.
  const windows: { spans: SentenceSpan[]; carried: number }[] = [{ spans: [], carried: 0 }];

  for (const sentence of sentences) {
    const current = windows.at(-1)!;
    if (current.spans.length > 0 && total(current.spans) + sentence.tokens > target) {
      // Carry a sliding overlap of the trailing sentences, as far as the new sentence leaves room.
      const carry: SentenceSpan[] = [];
      for (let i = current.spans.length - 1; i >= 0 && total(carry) < overlap; i--) {
        const s = current.spans[i]!;
        if (total(carry) + s.tokens + sentence.tokens > target) break;
        carry.unshift(s);
      }
      windows.push({ spans: [...carry, sentence], carried: carry.length });
    } else {
      current.spans.push(sentence);
    }
  }

  // Join a tiny last chunk to the one before, without repeating what they share.
  if (windows.length >= 2 && total(windows.at(-1)!.spans) < minTokens) {
    const last = windows.pop()!;
    windows.at(-1)!.spans.push(...last.spans.slice(last.carried));
  }

  return windows.map((w, index) => ({
    text: w.spans.map((s) => s.text).join(' '),
    tokens: total(w.spans),
    index,
  }));
}

/**
 * Metadata for constructing an Anthropic-style contextual chunk preamble (WP-04).
 * Eliminates cross-entity contamination in tech reviews that compare multiple devices.
 */
export interface ContextualChunkHeader {
  readonly phoneBrand: string;
  readonly phoneModel: string;
  readonly sourceCreator: string;
  readonly sourceType: string;
  readonly primarySubject: string;
  readonly temporalOffset?: string;
}

/** Version tag stored in `chunks.embedding_version` for vectors made from preamble plus raw excerpt. */
export const CHUNK_EMBEDDING_VERSION = 'ctx-template-v1';

export function formatContextualPreamble(header: ContextualChunkHeader): string {
  return [
    `[TARGET PHONE: ${header.phoneBrand} ${header.phoneModel}]`,
    `[SOURCE: ${header.sourceCreator} (${header.sourceType})]`,
    `[PRIMARY SUBJECT: ${header.primarySubject}]`,
    header.temporalOffset ? `[VIDEO TIMESTAMP: ${header.temporalOffset}]` : '',
    '---',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildContextualizedChunk(
  rawExcerpt: string,
  header: ContextualChunkHeader,
): { contextualChunkText: string; rawExcerpt: string; preamble: string } {
  const preamble = formatContextualPreamble(header);
  const contextualChunkText = `${preamble}\n${rawExcerpt}`.trim();
  return { contextualChunkText, rawExcerpt, preamble };
}

/**
 * Remove a stored template preamble from chunk text written before Plan 35 WP-20, for rows that have no
 * `raw_excerpt`. Text without the `[TARGET PHONE: ...]` header is returned unchanged.
 */
export function stripLegacyPreamble(text: string): string {
  if (!text.startsWith('[TARGET PHONE:')) return text;
  const sep = text.indexOf('\n---\n');
  if (sep === -1) return text;
  return text.slice(sep + '\n---\n'.length).trim();
}

/** What `pnpm ingest:reembed` needs to rebuild one chunk's embedding input. */
export interface ReembedRow {
  readonly text: string;
  readonly rawExcerpt: string | null;
  readonly contextualPreamble: string | null;
  readonly startTs: number | null;
  readonly phoneBrand: string;
  readonly phoneModel: string;
  readonly sourceAuthor: string | null;
  readonly sourceChannel: string | null;
  readonly sourceType: string;
  readonly sourceTitle: string;
}

/**
 * The raw excerpt, the preamble and the embedding input for a chunk. A stored preamble is kept as it is (so a
 * chunk that already has one only changes version); a missing one is rebuilt from the phone and source.
 */
export function buildReembedInput(row: ReembedRow): {
  rawExcerpt: string;
  preamble: string;
  embeddingText: string;
} {
  const rawExcerpt = (row.rawExcerpt ?? stripLegacyPreamble(row.text)).trim();
  const preamble =
    row.contextualPreamble ??
    formatContextualPreamble({
      phoneBrand: row.phoneBrand,
      phoneModel: row.phoneModel,
      sourceCreator: row.sourceAuthor ?? row.sourceChannel ?? 'Reviewer',
      sourceType: row.sourceType,
      primarySubject: row.sourceTitle,
      temporalOffset:
        row.startTs != null
          ? `${Math.floor(row.startTs / 60)}:${String(row.startTs % 60).padStart(2, '0')}`
          : undefined,
    });
  return { rawExcerpt, preamble, embeddingText: `${preamble}\n${rawExcerpt}`.trim() };
}
