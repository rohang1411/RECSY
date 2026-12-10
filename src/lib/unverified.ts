/**
 * Marks answer sentences the server could not verify against their cited source (Plan 35 WP-23).
 *
 * Contents: `SENTENCE_SPLIT`, `stripCitationTags`, `markUnverified`, type `AnswerSegment`.
 *
 * Notes: pure string helpers shared by the server checks and the browser. The server reports flagged sentences with
 * citation tags removed and whitespace collapsed; `markUnverified` finds the same sentences in the raw streamed text
 * (which still has the tags) by splitting it the way the server does and comparing the cleaned forms.
 *
 * Used by: `src/services/chat/support-check.ts`, `src/app/p/[slug]/phone-chat.tsx`.
 */

/** The sentence boundary used by the consistency check and the support check. */
export const SENTENCE_SPLIT = /(?<=[.!?])\s+/;

const TAG_RE = /\[c:[0-9a-f-]+\]/gi;

/** Removes citation tags and collapses whitespace, matching how flagged sentences are reported. */
export function stripCitationTags(s: string): string {
  return s
    .replace(TAG_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface AnswerSegment {
  readonly text: string;
  readonly unverified: boolean;
}

/** Splits `text` into consecutive segments, flagging those whose cleaned sentence is in `unverified`. */
export function markUnverified(text: string, unverified: readonly string[]): AnswerSegment[] {
  if (unverified.length === 0) return [{ text, unverified: false }];
  const wanted = new Set(unverified);
  const segments: AnswerSegment[] = [];
  const re = /\s+/g;
  let start = 0;
  let m: RegExpExecArray | null;
  const pieces: string[] = [];
  // Cut after sentence-ending punctuation, keeping the whitespace with the preceding sentence.
  while ((m = re.exec(text)) !== null) {
    const before = text[m.index - 1];
    if (before === '.' || before === '!' || before === '?') {
      const end = m.index + m[0].length;
      pieces.push(text.slice(start, end));
      start = end;
    }
  }
  if (start < text.length) pieces.push(text.slice(start));
  for (const piece of pieces) {
    const flagged = wanted.has(stripCitationTags(piece));
    const last = segments[segments.length - 1];
    if (last && last.unverified === flagged) {
      segments[segments.length - 1] = { text: last.text + piece, unverified: flagged };
    } else {
      segments.push({ text: piece, unverified: flagged });
    }
  }
  return segments;
}
