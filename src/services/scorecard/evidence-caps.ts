/**
 * Caps on how much of one phone's scorecard evidence can come from a single voice or a paid source.
 *
 * Purpose: a scorecard should not be one reviewer's opinion repeated across eight passages, and sponsored material
 *   should not carry the same weight as an independent review (Plan 35 WP-27).
 * Contents: `capEvidence`, which reorders and trims a ranked list of retrieved chunks.
 * Notes: the input order is kept (it is relevance order). Sponsored chunks are limited hard. The per-creator cap is a
 *   preference: when the other chunks cannot fill the target count, capped-out chunks come back in relevance order,
 *   because a thin scorecard from few sources is better labelled than empty. Only the sponsored cap is never relaxed.
 * Used by: src/services/scorecard/agent.ts.
 */
import type { RetrievedChunk } from '../retrieval/types';

export const MAX_SPONSORED_CHUNKS = 1;
/** Share of the target count one creator may fill. */
export const MAX_CREATOR_SHARE = 0.4;

/** Stable key for "who is speaking": channel, then author, then the web host. */
export function creatorKey(chunk: RetrievedChunk): string {
  const { channel, author, url } = chunk.source;
  const name = (channel ?? author ?? '').trim().toLowerCase();
  if (name) return `name:${name}`;
  try {
    return `host:${new URL(url).hostname.replace(/^www\./, '')}`;
  } catch {
    return `source:${chunk.sourceId}`;
  }
}

export function isSponsoredChunk(chunk: RetrievedChunk): boolean {
  return chunk.metadata?.sponsored === true;
}

export interface EvidenceCapResult {
  readonly chunks: RetrievedChunk[];
  readonly droppedSponsored: number;
  /** Chunks that were skipped for a creator cap and not needed to fill the target. */
  readonly droppedByCreator: number;
}

export function capEvidence(
  chunks: readonly RetrievedChunk[],
  targetCount = 8,
  opts: { readonly maxSponsored?: number; readonly maxCreatorShare?: number } = {},
): EvidenceCapResult {
  const maxSponsored = opts.maxSponsored ?? MAX_SPONSORED_CHUNKS;
  const perCreator = Math.max(
    1,
    Math.ceil(targetCount * (opts.maxCreatorShare ?? MAX_CREATOR_SHARE)),
  );

  const kept: RetrievedChunk[] = [];
  const overCreatorCap: RetrievedChunk[] = [];
  const creatorCount = new Map<string, number>();
  let sponsored = 0;
  let droppedSponsored = 0;

  for (const chunk of chunks) {
    if (isSponsoredChunk(chunk)) {
      if (sponsored >= maxSponsored) {
        droppedSponsored += 1;
        continue;
      }
    }
    const key = creatorKey(chunk);
    if ((creatorCount.get(key) ?? 0) >= perCreator) {
      overCreatorCap.push(chunk);
      continue;
    }
    creatorCount.set(key, (creatorCount.get(key) ?? 0) + 1);
    if (isSponsoredChunk(chunk)) sponsored += 1;
    kept.push(chunk);
  }

  // Backfill from the creator-capped chunks only while the list is short, in relevance order.
  const originalIndex = new Map(chunks.map((c, i) => [c.chunkId, i] as const));
  const backfill: RetrievedChunk[] = [];
  for (const chunk of overCreatorCap) {
    if (kept.length + backfill.length >= targetCount) break;
    if (isSponsoredChunk(chunk) && sponsored >= maxSponsored) {
      droppedSponsored += 1;
      continue;
    }
    if (isSponsoredChunk(chunk)) sponsored += 1;
    backfill.push(chunk);
  }
  const merged = [...kept, ...backfill].sort(
    (a, b) => (originalIndex.get(a.chunkId) ?? 0) - (originalIndex.get(b.chunkId) ?? 0),
  );
  return {
    chunks: merged,
    droppedSponsored,
    droppedByCreator: overCreatorCap.length - backfill.length,
  };
}
