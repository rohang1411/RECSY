/**
 * The excerpts of one source that count as evidence for another phone.
 *
 * Contents: `secondaryChunkRows`.
 * Notes: a comparison review is stored once under its main phone. Another phone gets copies of only the excerpts
 * that name it, reusing their vectors. Every code path that links a second phone builds its rows here, so the rule
 * for "names it" cannot differ between them.
 * Used by: `writer.ts`.
 */
import type { chunks } from '@/services/db/schema';

import { matchAliases, type AliasRow } from './agents/alias-match';

type ChunkRow = typeof chunks.$inferInsert;

export function secondaryChunkRows(input: {
  /** The main phone's chunks, with their vectors. */
  readonly primaryRows: readonly ChunkRow[];
  readonly phoneId: string;
  /** Aliases of every phone, not only this one: a longer name must be able to claim its own mention. */
  readonly aliases: readonly AliasRow[];
  readonly primarySlug: string;
}): ChunkRow[] {
  const { primaryRows, phoneId, aliases, primarySlug } = input;
  return primaryRows
    .filter((row) =>
      matchAliases(row.rawExcerpt ?? row.text, aliases, { maxPhones: Infinity }).some(
        (match) => match.phoneId === phoneId,
      ),
    )
    .map((row) => ({
      sourceId: row.sourceId,
      phoneId,
      chunkIndex: row.chunkIndex,
      text: row.rawExcerpt ?? row.text,
      rawExcerpt: row.rawExcerpt ?? row.text,
      contextualPreamble: `[COMPARISON EXCERPT: Comparing ${primarySlug} vs Secondary Reference]`,
      embeddingVersion: row.embeddingVersion,
      startTs: row.startTs,
      endTs: row.endTs,
      anchor: row.anchor,
      tokens: row.tokens,
      embedding: row.embedding,
      embeddingModel: row.embeddingModel,
      metadata: {
        ...((row.metadata ?? {}) as Record<string, unknown>),
        role: 'secondary',
        comparisonPrimarySubject: primarySlug,
      },
    }));
}
