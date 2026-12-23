/**
 * The online eval review queue: pick cases from live traffic, list them, record a verdict (Plan 35 WP-16).
 *
 * Contents: `STRATA`, `sampleForReview`, `listReviewItems`, `recordVerdict` and `reviewedCases`.
 *
 * Notes: no LLM call. The queue stores references only, so deleting history deletes the queue rows too. Sampling is
 * random within each stratum and a case is queued once. Turns of deleted sessions are never listed or exported.
 *
 * Used by: `src/app/api/internal/jobs/route.ts`, `src/app/api/internal/eval/review-queue/route.ts`,
 * `scripts/eval-online.ts`.
 */
import { sql, type SQL } from 'drizzle-orm';

import { LEGACY_SIMILARITY_THRESHOLD } from '@/services/chat/abstention-model';
import type { AppQueryDb } from '@/services/db/client';

/** How many new cases each stratum may add per run. Kept small: one person reviews them. */
export const DEFAULT_PER_STRATUM = 5;

const queryStratum = (where: SQL) => ({ kind: 'query' as const, where });
const turnStratum = (where: SQL) => ({ kind: 'turn' as const, where });

export const STRATA = {
  wrong_spec: queryStratum(
    sql`EXISTS (SELECT 1 FROM chat_feedback f WHERE f.query_id = q.id AND f.reason = 'wrong_spec')`,
  ),
  thumbs_down: queryStratum(
    sql`EXISTS (SELECT 1 FROM chat_feedback f WHERE f.query_id = q.id AND f.rating = 'down')`,
  ),
  abstained_despite_evidence: queryStratum(
    sql`q.is_abstention AND q.max_retrieval_similarity >= ${LEGACY_SIMILARITY_THRESHOLD}`,
  ),
  unsupported_claims: queryStratum(sql`q.unsupported_claim_count > 0`),
  answered: queryStratum(sql`NOT q.is_abstention`),
  abstained: queryStratum(sql`q.is_abstention`),
  pick_dismissed: turnStratum(
    sql`EXISTS (SELECT 1 FROM recommendation_feedback f
                 WHERE f.turn_id = t.id AND f.event IN ('thumbs_down', 'dismiss'))`,
  ),
  recommended: turnStratum(sql`t.intent = 'recommend'`),
} as const;

export type Stratum = keyof typeof STRATA;

export async function sampleForReview(
  db: AppQueryDb,
  options: { readonly days?: number; readonly perStratum?: number } = {},
): Promise<Record<Stratum, number>> {
  const days = options.days ?? 1;
  const limit = options.perStratum ?? DEFAULT_PER_STRATUM;
  const added = {} as Record<Stratum, number>;

  // Order matters: a case lands in the first stratum that matches it, so the signals come before the random ones.
  for (const [name, stratum] of Object.entries(STRATA) as [Stratum, (typeof STRATA)[Stratum]][]) {
    const insert =
      stratum.kind === 'query'
        ? sql`
            INSERT INTO eval_review_queue (query_id, stratum)
            SELECT q.id, ${name} FROM chat_queries q
             WHERE q.created_at >= now() - make_interval(days => ${days})
               AND ${stratum.where}
               AND NOT EXISTS (SELECT 1 FROM eval_review_queue e WHERE e.query_id = q.id)
             ORDER BY random() LIMIT ${limit}
            ON CONFLICT DO NOTHING
            RETURNING id`
        : sql`
            INSERT INTO eval_review_queue (turn_id, stratum)
            SELECT t.id, ${name} FROM recommendation_turns t
              JOIN recommendation_sessions s ON s.id = t.session_id
             WHERE t.created_at >= now() - make_interval(days => ${days})
               AND s.status IN ('active', 'archived')
               AND ${stratum.where}
               AND NOT EXISTS (SELECT 1 FROM eval_review_queue e WHERE e.turn_id = t.id)
             ORDER BY random() LIMIT ${limit}
            ON CONFLICT DO NOTHING
            RETURNING id`;
    added[name] = ((await db.execute(insert)) as unknown as unknown[]).length;
  }
  return added;
}

export interface ReviewItem {
  readonly id: string;
  readonly stratum: string;
  readonly kind: 'answer' | 'recommendation';
  readonly phoneSlug: string | null;
  readonly question: string;
  /** The answer text, or the recommended phones. */
  readonly response: string;
  readonly verdict: string | null;
  readonly tag: string | null;
}

async function selectItems(db: AppQueryDb, filter: SQL, limit: number): Promise<ReviewItem[]> {
  return (await db.execute(sql`
    SELECT e.id, e.stratum, e.verdict, e.tag,
           CASE WHEN e.query_id IS NULL THEN 'recommendation' ELSE 'answer' END AS kind,
           p.slug AS "phoneSlug",
           COALESCE(q.query, t.user_message) AS question,
           COALESCE(
             q.answer,
             (SELECT string_agg(rp.brand || ' ' || rp.model, ', ')
                FROM phones rp WHERE rp.id = ANY (t.candidate_phone_ids)),
             t.clarifying_question,
             ''
           ) AS response
      FROM eval_review_queue e
      LEFT JOIN chat_queries q ON q.id = e.query_id
      LEFT JOIN phones p ON p.id = q.phone_id
      LEFT JOIN recommendation_turns t ON t.id = e.turn_id
      LEFT JOIN recommendation_sessions s ON s.id = t.session_id
     WHERE (e.turn_id IS NULL OR s.status IN ('active', 'archived'))
       AND ${filter}
     ORDER BY e.created_at, e.id
     LIMIT ${limit}
  `)) as unknown as ReviewItem[];
}

/** Cases still waiting for a verdict, oldest first. */
export function listReviewItems(db: AppQueryDb, limit = 50): Promise<ReviewItem[]> {
  return selectItems(db, sql`e.verdict IS NULL`, limit);
}

/** Cases judged good or bad, for export. */
export function reviewedCases(db: AppQueryDb, limit = 5_000): Promise<ReviewItem[]> {
  return selectItems(db, sql`e.verdict IN ('good', 'bad')`, limit);
}

export async function recordVerdict(
  db: AppQueryDb,
  input: { readonly id: string; readonly verdict: 'good' | 'bad' | 'skip'; readonly tag?: string },
): Promise<boolean> {
  const rows = (await db.execute(sql`
    UPDATE eval_review_queue
       SET verdict = ${input.verdict}, tag = ${input.tag ?? null}, reviewed_at = now()
     WHERE id = ${input.id}::uuid
    RETURNING id
  `)) as unknown as unknown[];
  return rows.length > 0;
}
