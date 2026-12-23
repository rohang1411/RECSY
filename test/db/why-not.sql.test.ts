/**
 * Database test for "why not this phone?" (Plan 35 WP-43).
 *
 * Contents: ownership and an exclusion answer from a stored turn.
 * Notes: needs a local Postgres with migrations applied; skipped against hosted databases.
 * Used by: `pnpm test:db`.
 */
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AppDb } from '@/services/db/client';
import * as schema from '@/services/db/schema';
import { whyNotForTurn } from '@/services/recommender/why-not-turn';

import { createTestClient, isLocalDb } from './helpers';

describe.skipIf(!isLocalDb())('Why not this phone', () => {
  let sql: postgres.Sql;
  let db: AppDb;
  let sessionId: string;
  let clientId: string;
  const tag = randomUUID().slice(0, 8);
  const deviceId = `dev_${tag}`;
  const phoneIds: string[] = [];

  beforeAll(async () => {
    sql = createTestClient({ max: 4 });
    db = drizzle(sql, { schema }) as unknown as AppDb;
    for (const [model, price] of [
      [`Cheap ${tag}`, '400'],
      [`Dear ${tag}`, '1500'],
    ]) {
      const [phone] = await sql<{ id: string }[]>`
        INSERT INTO phones (slug, brand, model, msrp_usd, launch_date)
        VALUES (${`why-not-${model}`.replace(/ /g, '-')}, 'WhyNot', ${model!}, ${price!}, now())
        RETURNING id
      `;
      phoneIds.push(phone!.id);
    }
    const [client] = await sql<{ id: string }[]>`
      INSERT INTO recommendation_clients (client_token) VALUES (${deviceId}) RETURNING id
    `;
    clientId = client!.id;
    const [session] = await sql<{ id: string }[]>`
      INSERT INTO recommendation_sessions (client_id, device_id, session_cookie)
      VALUES (${clientId}, ${deviceId}, ${deviceId}) RETURNING id
    `;
    sessionId = session!.id;
    const requirements = JSON.stringify({
      budget_usd: { max: 800 },
      priorities: [],
      must_haves: [],
      deal_breakers: [],
      use_cases: [],
      brand_preference: { liked: [], disliked: [] },
      confidence: 0.9,
    });
    await sql`
      INSERT INTO recommendation_turns
        (session_id, turn_index, user_message, intent, extracted_requirements, candidate_phone_ids)
      VALUES (${sessionId}, 0, 'under 800', 'recommend', ${requirements}::text::jsonb,
              ARRAY[${phoneIds[0]!}]::uuid[])
    `;
  });

  afterAll(async () => {
    await sql`DELETE FROM recommendation_clients WHERE id = ${clientId}`;
    await sql`DELETE FROM phones WHERE id IN ${sql(phoneIds)}`;
    await sql.end({ timeout: 5 });
  });

  it('answers the owner from the stored requirements and nobody else', async () => {
    const input = { sessionId, turnIndex: 0, phone: `Dear ${tag}`, regionCode: 'US' };

    await expect(
      whyNotForTurn(db, { kind: 'device', deviceId: 'someone-else' }, input),
    ).resolves.toBeNull();
    await expect(whyNotForTurn(db, { kind: 'device', deviceId }, input)).resolves.toBe(
      `WhyNot Dear ${tag} was left out because of your budget.`,
    );
  });
});
