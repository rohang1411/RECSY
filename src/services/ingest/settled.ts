/**
 * Candidates that are not worth trying again yet.
 *
 * Contents: `settledUrls` (the rule) and `loadSettledUrls` (its query).
 * Notes: discovery returns the same pages and videos on every run. Without a memory of how each went, a video with
 * no transcript is fetched again each time and a rejected article is sent to the curator model again. The memory is
 * `ingest_runs`; nothing extra is stored, and each window ends so that a fixed page or a new cookie file is noticed.
 * Used by: `orchestrator.ts`.
 */
import { and, eq, gt, inArray, like, or } from 'drizzle-orm';

import { ingestRuns } from '@/services/db/schema';

import type { Db } from './writer';

const DAY_MS = 24 * 60 * 60 * 1000;
const UNUSABLE_DAYS = 7;
const REJECTED_DAYS = 30;
const FAILURE_DAYS = 7;
const FAILURE_LIMIT = 3;

export interface PastRun {
  readonly phoneId: string | null;
  readonly sourceUrl: string | null;
  readonly status: string;
  readonly stage: string | null;
  readonly rejectedReason: string | null;
  readonly retryAfter: Date | null;
  readonly startedAt: Date;
}

export function settledUrls(runs: readonly PastRun[], phoneId: string, now: Date): Set<string> {
  const settled = new Set<string>();
  const failures = new Map<string, number>();
  for (const run of runs) {
    const url = run.sourceUrl;
    if (!url) continue;
    const ageDays = (now.getTime() - run.startedAt.getTime()) / DAY_MS;
    // A missing transcript or an unreadable page is the same for every phone.
    if (run.rejectedReason?.startsWith('unusable:')) {
      if (ageDays < UNUSABLE_DAYS) settled.add(url);
      continue;
    }
    if (run.phoneId !== phoneId) continue;
    if (run.status === 'skipped' && run.stage === 'curator') {
      if (ageDays < REJECTED_DAYS) settled.add(url);
    } else if (run.status === 'failed') {
      if (run.retryAfter && run.retryAfter > now) settled.add(url);
      // Errors caused by us (quota, our database) say nothing about the page, so only fetches count.
      if (run.stage === 'fetch' && !run.retryAfter && ageDays < FAILURE_DAYS) {
        const count = (failures.get(url) ?? 0) + 1;
        failures.set(url, count);
        if (count >= FAILURE_LIMIT) settled.add(url);
      }
    }
  }
  return settled;
}

export async function loadSettledUrls(
  db: Db,
  phoneId: string,
  now: Date = new Date(),
): Promise<Set<string>> {
  const rows = await db
    .select({
      phoneId: ingestRuns.phoneId,
      sourceUrl: ingestRuns.sourceUrl,
      status: ingestRuns.status,
      stage: ingestRuns.stage,
      rejectedReason: ingestRuns.rejectedReason,
      retryAfter: ingestRuns.retryAfter,
      startedAt: ingestRuns.startedAt,
    })
    .from(ingestRuns)
    .where(
      and(
        inArray(ingestRuns.status, ['skipped', 'failed']),
        gt(ingestRuns.startedAt, new Date(now.getTime() - REJECTED_DAYS * DAY_MS)),
        or(eq(ingestRuns.phoneId, phoneId), like(ingestRuns.rejectedReason, 'unusable:%')),
      ),
    );
  return settledUrls(rows, phoneId, now);
}
