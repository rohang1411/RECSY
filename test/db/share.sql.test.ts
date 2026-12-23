/**
 * Database test for share links (Plan 35 WP-43).
 *
 * Contents: ownership, replacement, view counting, revocation and expiry.
 * Notes: needs a local Postgres with migrations applied; skipped against hosted databases.
 * Used by: `pnpm test:db`.
 */
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AppDb } from '@/services/db/client';
import * as schema from '@/services/db/schema';
import { createShare, readShare, revokeShares } from '@/services/share/shares';

import { createTestClient, isLocalDb } from './helpers';

describe.skipIf(!isLocalDb())('Share links', () => {
  let sql: postgres.Sql;
  let db: AppDb;
  let sessionId: string;
  let clientId: string;
  const deviceId = `dev_${randomUUID().slice(0, 12)}`;
  const owner = { kind: 'device' as const, deviceId };

  beforeAll(async () => {
    sql = createTestClient({ max: 2 });
    db = drizzle(sql, { schema }) as unknown as AppDb;
    const [client] = await sql<{ id: string }[]>`
      INSERT INTO recommendation_clients (client_token) VALUES (${deviceId}) RETURNING id
    `;
    clientId = client!.id;
    const [session] = await sql<{ id: string }[]>`
      INSERT INTO recommendation_sessions (client_id, device_id, session_cookie)
      VALUES (${clientId}, ${deviceId}, ${deviceId}) RETURNING id
    `;
    sessionId = session!.id;
    const picks = [{ slug: 'a', brand: 'B', model: 'M', score: 1, summary: 's', imageUrl: null }];
    await sql`
      INSERT INTO recommendation_turns (session_id, turn_index, user_message, intent, picks)
      VALUES (${sessionId}, 0, 'private words', 'recommend', ${JSON.stringify(picks)}::text::jsonb)
    `;
  });

  afterAll(async () => {
    await sql`DELETE FROM recommendation_clients WHERE id = ${clientId}`;
    await sql.end({ timeout: 5 });
  });

  it('lets only the owner publish, keeps one link per answer and honours revoke and expiry', async () => {
    await expect(
      createShare(db, { kind: 'device', deviceId: 'other' }, sessionId, 0),
    ).resolves.toBeNull();

    const first = (await createShare(db, owner, sessionId, 0))!;
    const second = (await createShare(db, owner, sessionId, 0))!;
    await expect(readShare(db, first.token)).resolves.toBeNull();

    const snapshot = await readShare(db, second.token);
    expect(snapshot?.picks.map((p) => p.slug)).toEqual(['a']);
    expect(JSON.stringify(snapshot)).not.toContain('private words');
    const [row] =
      await sql`SELECT views_count FROM recommendation_shares WHERE share_token = ${second.token}`;
    expect(row!.views_count).toBe(1);

    await sql`UPDATE recommendation_shares SET expires_at = now() - interval '1 second' WHERE share_token = ${second.token}`;
    await expect(readShare(db, second.token)).resolves.toBeNull();

    await expect(revokeShares(db, { kind: 'device', deviceId: 'other' }, sessionId)).resolves.toBe(
      0,
    );
    await expect(revokeShares(db, owner, sessionId)).resolves.toBe(1);
  });
});
