/**
 * Content hashing for ingest deduplication.
 *
 * `content_hash` is the gate that decides whether a re-fetch is a no-op.
 * The hash MUST be stable across:
 *   - URL tracking-param differences,
 *   - whitespace normalisation,
 *   - byte-for-byte equality of the extracted body.
 *
 * Adapters call this on the canonical body text (post extraction, post
 * normalisation), not on the raw HTTP response.
 */
import { createHash } from 'node:crypto';

/** sha256 hex of the input string. Lower-case, 64-char. */
export function hashContent(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Version of the chunk-identity scheme. Bump it only when chunking changes in a way that
 * should deliberately give every chunk a new identity (Plan 35 WP-05).
 * The SQL backfill in `drizzle/migrations/0021_stable_chunk_ids.sql` uses the same value.
 */
export const CHUNK_HASH_VERSION = 'v1';

export interface ChunkIdentityInput {
  readonly sourceId: string;
  readonly phoneId: string;
  /** Chunk text without the contextual preamble. */
  readonly rawExcerpt: string;
  /** 0 for the first chunk with this exact excerpt in the source, 1 for the next, and so on. */
  readonly occurrence?: number;
}

/**
 * Content address of a chunk: `sha256(source | phone | version | occurrence | excerpt)`.
 * The phone is part of the identity because a comparison source stores one copy of an
 * excerpt per phone it covers. The preamble is not: changing it must not change identity.
 */
export function chunkContentHash(input: ChunkIdentityInput): string {
  return hashContent(
    `${input.sourceId}|${input.phoneId}|${CHUNK_HASH_VERSION}|${input.occurrence ?? 0}|${input.rawExcerpt}`,
  );
}

/** Hashes a list of chunks of one source, numbering repeated identical excerpts. */
export function chunkContentHashes(
  sourceId: string,
  entries: readonly { readonly phoneId: string; readonly rawExcerpt: string }[],
): string[] {
  const seen = new Map<string, number>();
  return entries.map((e) => {
    const key = `${e.phoneId}\u0000${e.rawExcerpt}`;
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return chunkContentHash({ sourceId, phoneId: e.phoneId, rawExcerpt: e.rawExcerpt, occurrence });
  });
}
