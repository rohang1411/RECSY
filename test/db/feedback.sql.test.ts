/**
 * Database test for answer and pick feedback (migration 0025, Plan 35 WP-43).
 *
 * Contents: ownership, one vote per target and cascade on delete.
 * Notes: needs a local Postgres with migrations and seed applied; skipped against hosted databases.
 * Used by: `pnpm test:db`.
 */
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AppDb } from '@/services/db/client';
import * as schema from '@/services/db/schema';
import { submitAnswerFeedback, submitPickFeedback } from '@/services/feedback/feedback';

import { createTestClient, isLocalDb } from './helpers';

describe.skipIf(!isLocalDb())('Feedback (Migration 0025)', () => {
  let sql: postgres.Sql;
  let db: AppDb;
  let phoneId: string;
  const userId = randomUUID();
  const queryIds: string[] = [];
  const clientIds: string[] = [];

  beforeAll(async () => {
    sql = createTestClient({ max: 2 });
    db = drizzle(sql, { schema }) as unknown as AppDb;
    const [phone] = await sql<{ id: string }[]>`SELECT id FROM phones LIMIT 1`;
    phoneId = phone!.id;
  });

  afterAll(async () => {
    for (const id of queryIds) await sql`DELETE FROM chat_queries WHERE id = ${id}`;
    for (const id of clientIds) await sql`DELETE FROM recommendation_clients WHERE id = ${id}`;
    await sql.end({ timeout: 5 });
  });

  it('keeps one vote per answer, only for its owner, and drops it with the query', async () => {
    const [query] = await sql<{ id: string }[]>`
      INSERT INTO chat_queries (phone_id, query, answer, latency_ms, model, user_id)
      VALUES (${phoneId}, 'q', 'a', 1, 'test', ${userId}) RETURNING id
    `;
    queryIds.push(query!.id);
    const queryId = query!.id;

    await expect(submitAnswerFeedback(db, { queryId, userId: null, rating: 'up' })).resolves.toBe(
      false,
    );
    await expect(submitAnswerFeedback(db, { queryId, userId, rating: 'up' })).resolves.toBe(true);
    await expect(
      submitAnswerFeedback(db, { queryId, userId, rating: 'down', reason: 'wrong_spec' }),
    ).resolves.toBe(true);
    const rows = await sql`SELECT rating FROM chat_feedback WHERE query_id = ${queryId}`;
    expect([...rows]).toEqual([{ rating: 'down' }]);

    await sql`DELETE FROM chat_queries WHERE id = ${queryId}`;
    expect([...(await sql`SELECT 1 FROM chat_feedback WHERE query_id = ${queryId}`)]).toEqual([]);
  });

  it('stores one pick vote for the session owner only', async () => {
    const deviceId = `dev_${randomUUID().slice(0, 12)}`;
    const [client] = await sql<{ id: string }[]>`
      INSERT INTO recommendation_clients (client_token) VALUES (${deviceId}) RETURNING id
    `;
    clientIds.push(client!.id);
    const [session] = await sql<{ id: string }[]>`
      INSERT INTO recommendation_sessions (client_id, device_id, session_cookie)
      VALUES (${client!.id}, ${deviceId}, ${deviceId})
      RETURNING id
    `;
    await sql`
      INSERT INTO recommendation_turns (session_id, turn_index, user_message, intent, candidate_phone_ids)
      VALUES (${session!.id}, 0, 'm', 'recommend', ARRAY[${phoneId}]::uuid[])
    `;
    const input = { sessionId: session!.id, turnIndex: 0, phoneId, rating: 'up' as const };
    const owner = { kind: 'device' as const, deviceId };

    await expect(
      submitPickFeedback(db, { kind: 'device', deviceId: 'other' }, input),
    ).resolves.toBe(false);
    await expect(submitPickFeedback(db, owner, input)).resolves.toBe(true);
    await expect(submitPickFeedback(db, owner, { ...input, rating: 'down' })).resolves.toBe(true);
    const rows = await sql`
      SELECT f.event::text AS event FROM recommendation_feedback f
      JOIN recommendation_turns t ON t.id = f.turn_id WHERE t.session_id = ${session!.id}
    `;
    expect([...rows]).toEqual([{ event: 'thumbs_down' }]);
  });
});
