/**
 * User feedback on answers and recommendation picks (Plan 35 WP-43).
 *
 * Contents: `submitAnswerFeedback` and `submitPickFeedback`.
 *
 * Notes: both return false when the target does not exist or belongs to someone else, so the route cannot be used
 * to probe ids. An anonymous answer is rated by whoever holds its id, which only the asker receives. One vote per
 * answer and one per pick: voting again replaces it.
 *
 * Used by: `src/app/api/feedback/route.ts`.
 */
import { sql } from 'drizzle-orm';

import type { AppDb } from '@/services/db/client';
import { buildOwnerPredicate, type SessionOwner } from '@/services/recommender/sessions/owner';

export const FEEDBACK_REASONS = ['wrong_spec', 'unsupported', 'unhelpful', 'other'] as const;

export interface AnswerFeedback {
  readonly queryId: string;
  readonly userId: string | null;
  readonly rating: 'up' | 'down';
  readonly reason?: (typeof FEEDBACK_REASONS)[number] | null;
  readonly sentence?: string | null;
}

export async function submitAnswerFeedback(db: AppDb, input: AnswerFeedback): Promise<boolean> {
  const rows = await db.execute<{ id: string }>(sql`
    INSERT INTO chat_feedback (query_id, rating, reason, sentence)
    SELECT q.id, ${input.rating}, ${input.reason ?? null}, ${input.sentence ?? null}
      FROM chat_queries q
     WHERE q.id = ${input.queryId}::uuid
       AND (q.user_id IS NULL OR q.user_id = ${input.userId}::uuid)
    ON CONFLICT (query_id) DO UPDATE
      SET rating = EXCLUDED.rating, reason = EXCLUDED.reason, sentence = EXCLUDED.sentence, created_at = now()
    RETURNING id
  `);
  return rows.length > 0;
}

export interface PickFeedback {
  readonly sessionId: string;
  readonly turnIndex: number;
  readonly phoneId: string;
  readonly rating: 'up' | 'down';
}

export async function submitPickFeedback(
  db: AppDb,
  owner: SessionOwner,
  input: PickFeedback,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    // FOR UPDATE serialises two quick votes on the same turn.
    const turns = await tx.execute<{ id: string }>(sql`
      SELECT t.id
        FROM recommendation_turns t
        JOIN recommendation_sessions s ON s.id = t.session_id
       WHERE t.session_id = ${input.sessionId}::uuid
         AND t.turn_index = ${input.turnIndex}
         AND ${input.phoneId}::uuid = ANY (t.candidate_phone_ids)
         AND s.status IN ('active', 'archived')
         AND ${buildOwnerPredicate(owner, 's')}
         FOR UPDATE OF t
    `);
    const turnId = turns[0]?.id;
    if (!turnId) return false;
    await tx.execute(sql`
      DELETE FROM recommendation_feedback
       WHERE turn_id = ${turnId}::uuid AND phone_id = ${input.phoneId}::uuid
         AND event IN ('thumbs_up', 'thumbs_down')
    `);
    await tx.execute(sql`
      INSERT INTO recommendation_feedback (turn_id, phone_id, event)
      VALUES (${turnId}::uuid, ${input.phoneId}::uuid, ${input.rating === 'up' ? 'thumbs_up' : 'thumbs_down'})
    `);
    return true;
  });
}
