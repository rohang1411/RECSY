/**
 * Short citation IDs: the model writes `[c:1]` and the server turns it back into the chunk ID (Plan 35 WP-40).
 *
 * Contents: `UNKNOWN_CHUNK_ID`, `createShortIdExpander` and `expandShortIds`.
 *
 * Notes: used only when `CHAT_SHORT_CITATION_IDS` is true. Numbers are 1-based positions in the retrieved list. A
 * number with no chunk becomes an ID that exists nowhere, so the citation guard strips and counts it like any other
 * invented ID. Text that is not a short tag passes through unchanged, so expanding twice is harmless.
 *
 * Used by: `answer.ts`, `answer-stream.ts`.
 */
export const UNKNOWN_CHUNK_ID = '00000000-0000-0000-0000-000000000000';

const SHORT_TAG = /\[c:(\d{1,3})\]/gi;
/** A short tag that may still be arriving: "[", "[c", "[c:" or "[c:12". */
const PARTIAL_TAG = /\[(?:c(?::\d{0,3})?)?$/i;

export function expandShortIds(text: string, chunkIds: readonly string[]): string {
  return text.replace(
    SHORT_TAG,
    (_, n: string) => `[c:${chunkIds[Number(n) - 1] ?? UNKNOWN_CHUNK_ID}]`,
  );
}

/** The same expansion over a stream, holding back a tag split across deltas. */
export function createShortIdExpander(chunkIds: readonly string[]) {
  let held = '';
  return {
    push(delta: string): string {
      held += delta;
      const partial = PARTIAL_TAG.exec(held);
      const cut = partial ? partial.index : held.length;
      const ready = held.slice(0, cut);
      held = held.slice(cut);
      return expandShortIds(ready, chunkIds);
    },
    flush(): string {
      const rest = expandShortIds(held, chunkIds);
      held = '';
      return rest;
    },
  };
}
