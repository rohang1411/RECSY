/**
 * Database test for the online eval review queue (Plan 35 WP-16).
 *
 * Contents: sampling into strata, review, deletion propagation and the drift query.
 * Notes: needs a local Postgres with migrations applied; skipped against hosted databases.
 * Used by: `pnpm test:db`.
 */
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AppDb } from '@/services/db/client';
import * as schema from '@/services/db/schema';
import { readDriftWindows } from '@/services/eval/online/drift';
import {
  listReviewItems,
  recordVerdict,
  reviewedCases,
  sampleForReview,
} from '@/services/eval/online/review-queue';

import { createTestClient, isLocalDb } from './helpers';

describe.skipIf(!isLocalDb())('Eval review queue', () => {
  let sql: postgres.Sql;
  let db: AppDb;
  let queryId: string;
  const question = `does it overheat ${randomUUID()}`;

  beforeAll(async () => {
    sql = createTestClient({ max: 2 });
    db = drizzle(sql, { schema }) as unknown as AppDb;
    const [phone] = await sql<{ id: string }[]>`SELECT id FROM phones LIMIT 1`;
    const [query] = await sql<{ id: string }[]>`
      INSERT INTO chat_queries (phone_id, query, answer, latency_ms, model)
      VALUES (${phone!.id}, ${question}, 'it stays cool', 1, 'test') RETURNING id
    `;
    queryId = query!.id;
    await sql`INSERT INTO chat_feedback (query_id, rating) VALUES (${queryId}, 'down')`;
  });

  afterAll(async () => {
    await sql`DELETE FROM chat_queries WHERE id = ${queryId}`;
    await sql.end({ timeout: 5 });
  });

  it('queues a case once in its strongest stratum, records a verdict and follows deletion', async () => {
    await sampleForReview(db, { perStratum: 1_000 });
    await sampleForReview(db, { perStratum: 1_000 });

    const mine = (await listReviewItems(db, 10_000)).filter((i) => i.question === question);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      stratum: 'thumbs_down',
      kind: 'answer',
      response: 'it stays cool',
    });

    await expect(recordVerdict(db, { id: mine[0]!.id, verdict: 'bad', tag: 't' })).resolves.toBe(
      true,
    );
    await expect(recordVerdict(db, { id: randomUUID(), verdict: 'good' })).resolves.toBe(false);
    expect((await reviewedCases(db)).filter((i) => i.question === question)).toHaveLength(1);

    await sql`DELETE FROM chat_queries WHERE id = ${queryId}`;
    expect((await reviewedCases(db)).filter((i) => i.question === question)).toHaveLength(0);
  });

  it('reads both drift windows', async () => {
    const { recent, baseline } = await readDriftWindows(db);
    expect(recent.nonLatin).toBeLessThanOrEqual(recent.total);
    expect(baseline.total).toBeGreaterThanOrEqual(0);
  });
});
