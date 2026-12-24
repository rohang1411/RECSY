/**
 * Database test for writing the feed seeds, which `source-watch` does on every run.
 *
 * Contents: what happens to channels that left the list, and to rows an operator disabled.
 * Notes: needs a local Postgres with migrations applied; skipped against hosted databases.
 * Used by: `pnpm test:db`.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CREATOR_SEEDS, seedCreatorProfiles } from '../../scripts/seed/creator-profiles';
import { seedDomainProfiles } from '../../scripts/seed/domain-profiles';
import { createTestClient, isLocalDb } from './helpers';

const DROPPED = 'UCdroppedchannel00000000';

describe.skipIf(!isLocalDb())('Feed seeds', () => {
  let sql: postgres.Sql;

  const statusOf = async (externalId: string) => {
    const [row] = await sql<{ status: string }[]>`
      SELECT status FROM creator_profiles WHERE external_id = ${externalId}`;
    return row?.status;
  };

  beforeAll(() => {
    sql = createTestClient({ max: 2 });
  });

  afterAll(async () => {
    await sql`DELETE FROM creator_profiles WHERE external_id = ${DROPPED}`;
    await sql`UPDATE creator_profiles SET status = 'active' WHERE external_id = ${CREATOR_SEEDS[0]!.externalId}`;
    await sql`UPDATE domain_profiles SET status = 'active' WHERE host = 'theverge.com'`;
    await sql.end({ timeout: 5 });
  });

  it('disables a channel that is no longer listed and keeps a row disabled by hand', async () => {
    const db = drizzle(sql);
    await seedCreatorProfiles(db);
    await sql`
      INSERT INTO creator_profiles (platform, external_id, handle)
      VALUES ('youtube', ${DROPPED}, 'Dropped') ON CONFLICT DO NOTHING`;
    const manual = CREATOR_SEEDS[0]!.externalId;
    await sql`UPDATE creator_profiles SET status = 'disabled' WHERE external_id = ${manual}`;

    await seedCreatorProfiles(db);

    expect(await statusOf(DROPPED)).toBe('disabled');
    expect(await statusOf(manual)).toBe('disabled');
    expect(await statusOf(CREATOR_SEEDS[1]!.externalId)).toBe('active');
  });

  it('applies a host the seed disables and leaves a manual disable alone', async () => {
    const db = drizzle(sql);
    await seedDomainProfiles(db);
    await sql`UPDATE domain_profiles SET status = 'active' WHERE host = 'gsmarena.com'`;
    await sql`UPDATE domain_profiles SET status = 'disabled' WHERE host = 'theverge.com'`;

    await seedDomainProfiles(db);

    const rows = await sql<{ host: string; status: string; rss_feed_url: string | null }[]>`
      SELECT host, status, rss_feed_url FROM domain_profiles
      WHERE host IN ('gsmarena.com', 'theverge.com') ORDER BY host`;
    expect(rows).toEqual([
      { host: 'gsmarena.com', status: 'disabled', rss_feed_url: null },
      expect.objectContaining({ host: 'theverge.com', status: 'disabled' }),
    ]);
  });
});
