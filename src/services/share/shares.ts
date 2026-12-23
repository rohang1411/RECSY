/**
 * Public share links for one recommendation answer (Plan 35 WP-43).
 *
 * Contents: `createShare`, `revokeShares` and `readShare`.
 *
 * Notes: the frozen snapshot comes from `buildShareSnapshot`, so it holds nothing the user typed. Only the session
 * owner can create or revoke. One live link per answer. Links expire after `SHARE_TTL_DAYS`; deleting the session
 * or the account removes them.
 *
 * Used by: `src/app/api/share/route.ts`, `src/app/s/[token]/page.tsx`.
 */
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';

import type { AppDb, AppQueryDb } from '@/services/db/client';
import { buildOwnerPredicate, type SessionOwner } from '@/services/recommender/sessions/owner';

import { buildShareSnapshot, type ShareSnapshot } from './snapshot';

export const SHARE_TTL_DAYS = 90;
export const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export async function createShare(
  db: AppDb,
  owner: SessionOwner,
  sessionId: string,
  turnIndex: number,
): Promise<{ token: string; expiresAt: string } | null> {
  return db.transaction(async (tx) => {
    const turns = await tx.execute<{ picks: unknown }>(sql`
      SELECT t.picks
        FROM recommendation_turns t
        JOIN recommendation_sessions s ON s.id = t.session_id
       WHERE t.session_id = ${sessionId}::uuid
         AND t.turn_index = ${turnIndex}
         AND s.status IN ('active', 'archived')
         AND ${buildOwnerPredicate(owner, 's')}
         FOR UPDATE OF t
    `);
    const picks = turns[0]?.picks;
    const snapshot = Array.isArray(picks) ? buildShareSnapshot(picks) : null;
    if (!snapshot) return null;

    const token = randomBytes(16).toString('base64url');
    const expiresAt = new Date(Date.now() + SHARE_TTL_DAYS * 86_400_000).toISOString();
    await tx.execute(sql`
      DELETE FROM recommendation_shares
       WHERE session_id = ${sessionId}::uuid AND (frozen_state->>'turnIndex')::int = ${turnIndex}
    `);
    await tx.execute(sql`
      INSERT INTO recommendation_shares (session_id, share_token, frozen_state, expires_at)
      VALUES (${sessionId}::uuid, ${token}, ${JSON.stringify({ ...snapshot, turnIndex })}::jsonb, ${expiresAt})
    `);
    return { token, expiresAt };
  });
}

/** Remove every link of a session the caller owns. Returns how many were removed. */
export async function revokeShares(
  db: AppQueryDb,
  owner: SessionOwner,
  sessionId: string,
): Promise<number> {
  const rows = await db.execute<{ id: string }>(sql`
    DELETE FROM recommendation_shares r
     USING recommendation_sessions s
     WHERE r.session_id = s.id
       AND s.id = ${sessionId}::uuid
       AND ${buildOwnerPredicate(owner, 's')}
    RETURNING r.id
  `);
  return rows.length;
}

/** The snapshot behind a live token, counting the view. Null when unknown, expired or revoked. */
export async function readShare(db: AppQueryDb, token: string): Promise<ShareSnapshot | null> {
  if (!SHARE_TOKEN_PATTERN.test(token)) return null;
  const rows = await db.execute<{ frozen_state: ShareSnapshot }>(sql`
    UPDATE recommendation_shares
       SET views_count = views_count + 1
     WHERE share_token = ${token} AND (expires_at IS NULL OR expires_at > now())
    RETURNING frozen_state
  `);
  const state = rows[0]?.frozen_state;
  return state?.v === 1 ? state : null;
}
