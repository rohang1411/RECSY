/**
 * Drift in live Q&A traffic: the last week against the four weeks before it (Plan 35 WP-16).
 *
 * Contents: `DRIFT_MIN_SAMPLE`, `DRIFT_LIMIT`, `findDrift` and `readDriftWindows`.
 *
 * Notes: four rates that need no model: abstentions, answers with an unsupported claim, thumbs down, and questions
 * written mostly outside the Latin alphabet (a rough language-mix signal). A rate alarms when both windows are
 * large enough and it moved by more than the limit. The limits are starting choices, not calibrated values.
 *
 * Used by: `src/services/ops/alert-rules.ts`.
 */
import { sql } from 'drizzle-orm';

import type { AppQueryDb } from '@/services/db/client';

export const DRIFT_MIN_SAMPLE = 50;
/** Largest absolute change in a rate that is still treated as noise. */
export const DRIFT_LIMIT = 0.15;

const RATES = ['abstention', 'unsupported', 'thumbsDown', 'nonLatin'] as const;

export type DriftWindow = { readonly total: number } & Record<(typeof RATES)[number], number>;

export function findDrift(recent: DriftWindow, baseline: DriftWindow): string[] {
  if (recent.total < DRIFT_MIN_SAMPLE || baseline.total < DRIFT_MIN_SAMPLE) return [];
  return RATES.filter(
    (rate) => Math.abs(recent[rate] / recent.total - baseline[rate] / baseline.total) > DRIFT_LIMIT,
  );
}

export async function readDriftWindows(
  db: AppQueryDb,
): Promise<{ recent: DriftWindow; baseline: DriftWindow }> {
  const rows = (await db.execute(sql`
    SELECT q.created_at >= now() - interval '7 days' AS recent,
           count(*)::int AS total,
           count(*) FILTER (WHERE q.is_abstention)::int AS abstention,
           count(*) FILTER (WHERE q.unsupported_claim_count > 0)::int AS unsupported,
           count(*) FILTER (WHERE f.rating = 'down')::int AS "thumbsDown",
           count(*) FILTER (
             WHERE char_length(regexp_replace(q.query, '[^\\u0020-\\u024F]', '', 'g')) * 2 < char_length(q.query)
           )::int AS "nonLatin"
      FROM chat_queries q
      LEFT JOIN chat_feedback f ON f.query_id = q.id
     WHERE q.created_at >= now() - interval '35 days'
     GROUP BY 1
  `)) as unknown as (DriftWindow & { recent: boolean })[];
  const empty: DriftWindow = {
    total: 0,
    abstention: 0,
    unsupported: 0,
    thumbsDown: 0,
    nonLatin: 0,
  };
  return {
    recent: rows.find((r) => r.recent) ?? empty,
    baseline: rows.find((r) => !r.recent) ?? empty,
  };
}
