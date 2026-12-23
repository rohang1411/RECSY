/**
 * Scheduled job registry and heartbeat (Plan 35 WP-35).
 *
 * Contents: the money-touching jobs and their intervals, `recordJobRun` and `checkJobHeartbeats`.
 *
 * Notes: every run writes one `job_runs` row, whichever scheduler started it (pg_cron, GitHub Actions or a hand
 * run). Writing the row never fails the job: before migration 0024 is applied the table does not exist, and the
 * job must still run. A job with no rows at all is reported as not set up, not as missed.
 *
 * Used by: `scripts/billing-reconcile.ts`, `scripts/metering-maintenance.ts`,
 * `src/app/api/internal/jobs/route.ts`, `src/services/ops/alert-rules.ts`.
 */
import { sql } from 'drizzle-orm';

import type { AppQueryDb } from '@/services/db/client';
import { logger } from '@/services/logger';

const log = logger.child({ component: 'ops-jobs' });

export const JOB_INTERVAL_SECONDS = {
  'metering-maintenance': 15 * 60,
  'billing-reconcile': 30 * 60,
} as const;

export type JobKey = keyof typeof JOB_INTERVAL_SECONDS;

export interface JobOutcome {
  readonly ok: boolean;
  /** Counts only. Never rows, user data or error messages. */
  readonly detail: Record<string, number | string | boolean>;
}

async function writeRun(
  db: Pick<AppQueryDb, 'execute'>,
  key: JobKey,
  startedAt: Date,
  outcome: JobOutcome,
): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO job_runs (job_key, started_at, ok, detail)
      VALUES (${key}, ${startedAt.toISOString()}, ${outcome.ok}, ${JSON.stringify(outcome.detail)}::jsonb)
    `);
  } catch (err) {
    log.warn({ err, job: key }, 'could not record job run');
  }
}

/** Run a job and record it. A thrown error is recorded as a failed run and rethrown. */
export async function recordJobRun(
  db: Pick<AppQueryDb, 'execute'>,
  key: JobKey,
  run: () => Promise<JobOutcome>,
): Promise<JobOutcome> {
  const startedAt = new Date();
  let outcome: JobOutcome;
  try {
    outcome = await run();
  } catch (err) {
    await writeRun(db, key, startedAt, {
      ok: false,
      detail: { error: err instanceof Error ? err.name : 'unknown' },
    });
    throw err;
  }
  await writeRun(db, key, startedAt, outcome);
  return outcome;
}

export interface JobHeartbeat {
  readonly jobKey: string;
  readonly lastSuccessAt: string | Date | null;
}

/** Jobs whose last successful run is older than two intervals. Pure, so it can be tested without a database. */
export function missedJobs(rows: readonly JobHeartbeat[], now: Date): string[] {
  return rows
    .filter((row) => {
      const interval = JOB_INTERVAL_SECONDS[row.jobKey as JobKey];
      if (!interval) return false;
      if (!row.lastSuccessAt) return true;
      return now.getTime() - new Date(row.lastSuccessAt).getTime() > 2 * interval * 1000;
    })
    .map((row) => row.jobKey);
}

export async function readJobHeartbeats(db: AppQueryDb): Promise<JobHeartbeat[]> {
  const rows = await db.execute<{ job_key: string; last_success_at: string | null }>(sql`
    SELECT job_key, max(finished_at) FILTER (WHERE ok) AS last_success_at
    FROM job_runs
    GROUP BY job_key
  `);
  return Array.from(rows ?? [], (r) => ({ jobKey: r.job_key, lastSuccessAt: r.last_success_at }));
}
