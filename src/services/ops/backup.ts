/**
 * Logical backup and restore of the tables that cannot be rebuilt cheaply (Plan 35 WP-36).
 *
 * Contents: `BACKUP_GROUPS`, `dumpTables`, `restoreTables`, `orderByDependency` and `assertScratchTarget`.
 *
 * Notes: one gzipped JSON-lines file per table plus `manifest.json` with row counts and hashes. Rows are read as
 * text (`row_to_json`) and written back with `json_populate_recordset`, so numbers, vectors, enums and arrays do not
 * pass through JavaScript. The dump reads inside one repeatable-read transaction, so it is a consistent snapshot.
 * The files hold billing and account rows: keep them in a private folder outside the repository.
 * `rate_limits`, `llm_cache`, leases, counters, chat history and recommendation sessions are not backed up.
 *
 * Used by: `scripts/db-backup.ts`, `scripts/db-restore.ts`.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type postgres from 'postgres';

export const BACKUP_GROUPS = {
  catalog: [
    'phones',
    'phone_regional_details',
    'phone_aliases',
    'phone_identities',
    'phone_configurations',
    'phone_media_assets',
    'catalog_runs',
    'catalog_source_profiles',
    'catalog_snapshots',
    'catalog_candidates',
    'catalog_source_claims',
    'exchange_rates',
    'aspect_definitions',
  ],
  scorecard: ['aspects', 'scorecard_runs'],
  eval: ['benchmark_runs', 'benchmark_results'],
  billing: [
    'user_profiles',
    'billing_customers',
    'billing_orders',
    'billing_events',
    'credit_wallets',
    'credit_ledger',
    'subscriptions',
    'subscription_usage',
    'platform_flags',
  ],
  /** Large and re-creatable by ingestion, so only dumped on request. */
  corpus: ['sources', 'chunks', 'source_phone_links'],
} as const;

export const DEFAULT_GROUPS = ['catalog', 'scorecard', 'eval', 'billing'] as const;

export type BackupGroup = keyof typeof BACKUP_GROUPS;

export function tablesFor(groups: readonly BackupGroup[]): string[] {
  return groups.flatMap((g) => [...BACKUP_GROUPS[g]]);
}

export interface ForeignKey {
  readonly table: string;
  readonly references: string;
}

/** Parents before children. Tables in a dependency cycle keep their given order at the end. */
export function orderByDependency(
  tables: readonly string[],
  keys: readonly ForeignKey[],
): string[] {
  const pending = new Set(tables);
  const ordered: string[] = [];
  while (pending.size > 0) {
    const ready = [...pending].filter(
      (t) => !keys.some((k) => k.table === t && k.references !== t && pending.has(k.references)),
    );
    const next = ready.length > 0 ? ready : [...pending];
    for (const t of next) {
      ordered.push(t);
      pending.delete(t);
    }
  }
  return ordered;
}

/** Database identity that survives Supabase's pooler and direct host names. */
export function databaseIdentity(url: string): string {
  const u = new URL(url);
  const ref =
    /^postgres\.([a-z0-9]+)$/i.exec(decodeURIComponent(u.username))?.[1] ??
    /^db\.([a-z0-9]+)\.supabase\.co$/i.exec(u.hostname)?.[1];
  if (ref) return `supabase:${ref.toLowerCase()}`;
  return `${u.hostname.toLowerCase()}:${u.port || '5432'}${u.pathname}`;
}

/** Restoring truncates tables, so the target must never be the database the app uses. */
export function assertScratchTarget(
  target: string | undefined,
  appUrl: string | undefined,
): string {
  if (!target) throw new Error('Set RESTORE_DATABASE_URL to the scratch database.');
  if (appUrl && databaseIdentity(target) === databaseIdentity(appUrl)) {
    throw new Error('RESTORE_DATABASE_URL points at the same database as DATABASE_URL. Refusing.');
  }
  return target;
}

export interface TableManifest {
  readonly table: string;
  readonly rows: number;
  readonly sha256: string;
}

export interface BackupManifest {
  readonly version: 1;
  readonly createdAt: string;
  readonly tables: readonly TableManifest[];
}

const PAGE = 500;
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** Dump each table that exists into `dir`, which must already exist. */
export async function dumpTables(
  sql: postgres.Sql,
  tables: readonly string[],
  dir: string,
  now: Date = new Date(),
): Promise<BackupManifest> {
  const written: TableManifest[] = [];
  await sql.begin('isolation level repeatable read read only', async (tx) => {
    for (const table of tables) {
      const lines: string[] = [];
      const cursor = tx.unsafe(`SELECT row_to_json(t)::text AS j FROM public.${quote(table)} t`);
      for await (const rows of cursor.cursor(PAGE)) {
        for (const row of rows) lines.push(row.j as string);
      }
      const packed = gzipSync(lines.join('\n'));
      await writeFile(path.join(dir, `${table}.ndjson.gz`), packed);
      written.push({ table, rows: lines.length, sha256: hash(packed) });
    }
  });
  const manifest: BackupManifest = { version: 1, createdAt: now.toISOString(), tables: written };
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

async function readRows(dir: string, entry: TableManifest): Promise<string[]> {
  const packed = await readFile(path.join(dir, `${entry.table}.ndjson.gz`));
  if (hash(packed) !== entry.sha256)
    throw new Error(`${entry.table}: file does not match manifest`);
  const text = gunzipSync(packed).toString('utf8');
  const lines = text ? text.split('\n') : [];
  if (lines.length !== entry.rows) throw new Error(`${entry.table}: row count differs`);
  return lines;
}

/**
 * Replace the contents of the dumped tables in `sql`'s database with the backup, in one transaction.
 * Truncates with CASCADE, so call it only on a scratch database.
 */
export async function restoreTables(
  sql: postgres.Sql,
  dir: string,
  manifest: BackupManifest,
): Promise<Record<string, number>> {
  // Read and verify every file before touching the database.
  const data = new Map<string, string[]>();
  for (const entry of manifest.tables) data.set(entry.table, await readRows(dir, entry));
  const names = [...data.keys()];

  const keys = await sql<ForeignKey[]>`
    SELECT c.conrelid::regclass::text AS table, c.confrelid::regclass::text AS references
    FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND n.nspname = 'public'
  `;

  const restored: Record<string, number> = {};
  await sql.begin(async (tx) => {
    await tx.unsafe(`TRUNCATE ${names.map((t) => `public.${quote(t)}`).join(', ')} CASCADE`);
    for (const table of orderByDependency(names, keys)) {
      const columns = await tx<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ${table} AND is_generated = 'NEVER'
        ORDER BY ordinal_position
      `;
      const list = columns.map((c) => quote(c.column_name)).join(', ');
      const rows = data.get(table)!;
      for (let i = 0; i < rows.length; i += PAGE) {
        await tx.unsafe(
          `INSERT INTO public.${quote(table)} (${list}) OVERRIDING SYSTEM VALUE
           SELECT ${list} FROM json_populate_recordset(NULL::public.${quote(table)}, $1::text::json)`,
          [`[${rows.slice(i, i + PAGE).join(',')}]`],
        );
      }
      restored[table] = rows.length;
    }
  });
  return restored;
}
