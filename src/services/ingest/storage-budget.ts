/**
 * Stops ingestion before the database reaches its hosted size limit.
 *
 * Contents: `checkStorageBudget`.
 * Notes: ingestion is what grows the database (chunk text, vectors and their indexes), and a hosted free tier that
 * fills up stops the whole app. The budget `DB_SIZE_BUDGET_MB` sits below that limit so one more phone cannot cross it.
 * Used by: `scripts/ingest-auto.ts`, `scripts/ingest.ts`, `scripts/ingest-smoke.ts`,
 * `scripts/check-pipeline-health.ts`.
 */
import { sql } from 'drizzle-orm';

import { env } from '@/env';
import type { getDb } from '@/services/db/client';

export interface StorageBudget {
  readonly withinBudget: boolean;
  /** One line for a script or workflow log. */
  readonly message: string;
}

export async function checkStorageBudget(
  db: Pick<ReturnType<typeof getDb>, 'execute'>,
  budgetMb: number = env.DB_SIZE_BUDGET_MB,
): Promise<StorageBudget> {
  const [row] = await db.execute<{ bytes: string }>(
    sql`select pg_database_size(current_database())::text as bytes`,
  );
  const sizeMb = Math.ceil(Number(row?.bytes) / (1024 * 1024));
  // An unreadable size is treated as over budget: writing blind is how the limit gets crossed.
  const withinBudget = sizeMb < budgetMb;
  return {
    withinBudget,
    message: withinBudget
      ? `database ${sizeMb} MB of ${budgetMb} MB budget`
      : `database ${sizeMb} MB has reached the ${budgetMb} MB budget (DB_SIZE_BUDGET_MB); ` +
        'ingestion is stopped until space is freed',
  };
}
