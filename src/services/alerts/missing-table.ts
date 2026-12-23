/**
 * Whether a database error means the alerts table has not been created yet (migration 0027).
 *
 * Contents: `isMissingTable`.
 *
 * Notes: Postgres code 42P01, which the driver may wrap in a `cause`.
 *
 * Used by: `./alerts.ts`, `src/services/account/deletion.ts`.
 */
export function isMissingTable(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return e?.code === '42P01' || e?.cause?.code === '42P01';
}
