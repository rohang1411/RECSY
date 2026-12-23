/**
 * Database test for the scheduled job heartbeat (migration 0024, Plan 35 WP-35).
 *
 * Contents: `recsy_run_metering_maintenance` records a run.
 * Notes: needs a local Postgres with migrations applied; skipped against hosted databases.
 * Used by: `pnpm test:db`.
 */
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestClient, isLocalDb } from './helpers';

describe.skipIf(!isLocalDb())('Job runs (Migration 0024)', () => {
  let sql: postgres.Sql;

  beforeAll(() => {
    sql = createTestClient({ max: 2 });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it('runs metering maintenance and records one successful row', async () => {
    const [before] = await sql<{ now: string }[]>`SELECT clock_timestamp()::text AS now`;
    await sql`SELECT recsy_run_metering_maintenance()`;
    const rows = await sql<{ ok: boolean; detail: Record<string, number> }[]>`
      SELECT ok, detail FROM job_runs
      WHERE job_key = 'metering-maintenance' AND finished_at >= ${before!.now}::timestamptz
    `;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0]!.ok).toBe(true);
    expect(Object.keys(rows[0]!.detail).sort()).toEqual([
      'prunedCounters',
      'prunedLeases',
      'sweptLeases',
    ]);
  });

  it('is not executable by the public API roles', async () => {
    const rows = await sql<{ role: string; allowed: boolean }[]>`
      SELECT rolname AS role,
             has_function_privilege(rolname, 'recsy_run_metering_maintenance()', 'EXECUTE') AS allowed
      FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
    `;
    expect(rows.filter((r) => r.allowed)).toEqual([]);
  });
});
