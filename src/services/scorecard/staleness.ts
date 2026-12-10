/**
 * Scorecard Staleness Guard
 *
 * Computes chunk fingerprints to avoid wasting LLM calls on phones
 * whose active chunk corpus hasn't changed since the last complete scorecard run.
 *
 * Plan 35 WP-25: the fingerprint that decides "unchanged" also covers the scoring model and the extraction
 * prompt (`computeScorecardFingerprint`), so changing either re-scores instead of keeping scores made by
 * the old setup.
 */
import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { ASPECT_NAMES } from '@/lib/constants';
import type { AppDb } from '@/services/db/client';

export async function computeChunkFingerprint(db: AppDb, phoneId: string): Promise<string> {
  const result = await db.execute<{ fingerprint: string }>(
    sql`SELECT md5(string_agg(coalesce(c.content_hash, c.id::text), ',' ORDER BY coalesce(c.content_hash, c.id::text))) AS fingerprint
        FROM chunks c
        JOIN sources s ON s.id = c.source_id
        WHERE c.phone_id = ${phoneId}
          AND s.status = 'active'
          AND c.status = 'active'`,
  );

  return result[0]?.fingerprint || '';
}

/** What produced a score: the model that was asked and a hash of the extraction prompt template. */
export interface ScorerIdentity {
  readonly model: string;
  readonly promptHash: string;
}

/**
 * Folds the scorer into a chunk fingerprint. An empty chunk fingerprint (no active chunks) stays empty, because
 * the scorecard treats it as "nothing to score".
 */
export function combineFingerprint(chunkFingerprint: string, scorer: ScorerIdentity): string {
  if (chunkFingerprint === '') return '';
  return createHash('sha256')
    .update(`${chunkFingerprint}|${scorer.model}|${scorer.promptHash}`)
    .digest('hex')
    .slice(0, 32);
}

/** The fingerprint the scorecard compares: active chunks plus the scoring model and prompt. */
export async function computeScorecardFingerprint(
  db: AppDb,
  phoneId: string,
  scorer: ScorerIdentity,
): Promise<string> {
  return combineFingerprint(await computeChunkFingerprint(db, phoneId), scorer);
}

/**
 * Returns the latest fingerprint only when every current scorecard aspect
 * succeeded for that same fingerprint and the current `aspects` row still
 * exists. A single successful aspect is not enough to skip the whole phone.
 */
export async function getLastScorecardFingerprint(
  db: AppDb,
  phoneId: string,
): Promise<string | null> {
  const result = await db.execute<{ chunk_fingerprint: string }>(
    sql`
      WITH latest_defs AS (
        SELECT DISTINCT ON (aspect) id, aspect
        FROM aspect_definitions
        ORDER BY aspect, version DESC
      )
      SELECT sr.chunk_fingerprint
      FROM scorecard_runs sr
      JOIN latest_defs ld ON ld.aspect = sr.aspect
      JOIN aspects a
        ON a.phone_id = sr.phone_id
       AND a.aspect_definition_id = ld.id
      WHERE sr.phone_id = ${phoneId}
        AND sr.status = 'success'
        AND sr.chunk_fingerprint IS NOT NULL
        AND sr.chunk_fingerprint <> ''
      GROUP BY sr.chunk_fingerprint
      HAVING count(DISTINCT sr.aspect) >= ${ASPECT_NAMES.length}
      ORDER BY max(sr.started_at) DESC
      LIMIT 1
    `,
  );

  return result[0]?.chunk_fingerprint ?? null;
}

export async function getCompletedAspectsForFingerprint(
  db: AppDb,
  phoneId: string,
  fingerprint: string,
): Promise<ReadonlySet<(typeof ASPECT_NAMES)[number]>> {
  if (fingerprint.length === 0) return new Set();

  const result = await db.execute<{ aspect: (typeof ASPECT_NAMES)[number] }>(
    sql`
      WITH latest_defs AS (
        SELECT DISTINCT ON (aspect) id, aspect
        FROM aspect_definitions
        ORDER BY aspect, version DESC
      )
      SELECT DISTINCT sr.aspect
      FROM scorecard_runs sr
      JOIN latest_defs ld ON ld.aspect = sr.aspect
      JOIN aspects a
        ON a.phone_id = sr.phone_id
       AND a.aspect_definition_id = ld.id
      WHERE sr.phone_id = ${phoneId}
        AND sr.status = 'success'
        AND sr.chunk_fingerprint = ${fingerprint}
    `,
  );

  return new Set(result.map((r) => r.aspect));
}
