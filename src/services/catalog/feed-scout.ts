/**
 * Stage phones that trusted channels talk about and the catalog does not have yet.
 *
 * Contents: `scoutCandidate` and `stageUncatalogedPhones`.
 *
 * Notes: a video title says that a phone is being talked about, not when it launched. No launch date is written
 * here; the enrichment step takes one only from a source that states it.
 *
 * Used by: `scripts/source-watch.ts`, `scripts/creator-watch.ts`.
 */
import type { getDb } from '@/services/db/client';
import { catalogCandidates, phones } from '@/services/db/schema';
import {
  extractCandidatePhonesFromTitle,
  type ExtractedPhoneCandidate,
} from '@/services/ingest/adapters/youtube-channel';

import { catalogExactModelKey } from './candidate-policy';
import { buildCanonicalKey, canonicalBrandModel } from './identity';

export interface ScoutVideo {
  readonly url: string;
  readonly videoId?: string;
  readonly title: string;
  readonly publishedAt: string | null;
  readonly creator: string;
}

/** The `catalog_candidates` row for one phone named in one video. */
export function scoutCandidate(video: ScoutVideo, found: ExtractedPhoneCandidate) {
  // Titles say "OnePlus 15" for the model too; stored as brand plus model that reads "OnePlus OnePlus 15".
  const { brand, model } = canonicalBrandModel(found.brand, found.model);
  const canonicalKey = buildCanonicalKey({
    brand,
    model,
    launchDate: String(found.year),
  });
  const publishedAt = video.publishedAt ?? undefined;
  const name = `${brand} ${model}`;
  return {
    stableKey: `creator_watch:${canonicalKey}`,
    sourceKey: 'creator_watch',
    sourceType: 'youtube',
    externalId: video.videoId ?? video.url,
    sourceUrl: video.url,
    candidateTitle: name,
    rawCandidateJson: {
      title: video.title,
      url: video.url,
      videoId: video.videoId,
      publishedAt,
      creatorHandle: video.creator,
    },
    normalizedIdentityJson: { brand, model, aliases: [name] },
    canonicalKey,
    decision: 'pending_review' as const,
    status: 'discovered' as const,
    confidence: '0.85',
    claimsJson: {
      brand,
      model,
      title: video.title,
      videoUrl: video.url,
      creatorHandle: video.creator,
      publishedAt,
      discoveredAt: new Date().toISOString(),
    },
  };
}

/** A video about a phone that may never exist under that name is not a sighting of it. */
const SPECULATIVE_TITLE = /\b(?:leak(?:s|ed)?|rumou?r(?:s|ed)?|concept|renders?|is testing)\b/i;

export async function stageUncatalogedPhones(
  db: ReturnType<typeof getDb>,
  videos: readonly ScoutVideo[],
  options: { readonly dryRun?: boolean; readonly log?: (line: string) => void } = {},
): Promise<number> {
  // Archived phones are known too: staging one again would bring back a removed duplicate.
  const existingPhones = await db.select({ brand: phones.brand, model: phones.model }).from(phones);
  const existingCandidates = await db
    .select({ identity: catalogCandidates.normalizedIdentityJson })
    .from(catalogCandidates);
  const known = new Set(
    [...existingPhones, ...existingCandidates.map((row) => row.identity)].flatMap((row) => {
      const { brand, model } = (row ?? {}) as { brand?: unknown; model?: unknown };
      return typeof brand === 'string' && typeof model === 'string'
        ? [catalogExactModelKey(brand, model)]
        : [];
    }),
  );

  let staged = 0;
  for (const video of videos) {
    if (SPECULATIVE_TITLE.test(video.title)) continue;
    for (const found of extractCandidatePhonesFromTitle(
      video.title,
      video.publishedAt ?? undefined,
    )) {
      const key = catalogExactModelKey(found.brand, found.model);
      if (known.has(key)) continue;
      known.add(key);
      const row = scoutCandidate(video, found);
      staged += 1;
      options.log?.(
        `  [new-phone] ${row.candidateTitle} (${row.canonicalKey}) from ${video.creator}: ${video.title}`,
      );
      if (!options.dryRun) await db.insert(catalogCandidates).values(row).onConflictDoNothing();
    }
  }
  return staged;
}
