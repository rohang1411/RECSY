/**
 * Database round trip for the logical backup (Plan 35 WP-36).
 *
 * Contents: dump and restore round trip; foreign keys stay inside the backup set.
 * Notes: needs a local Postgres with migrations applied; skipped against hosted databases. The restore is run on a
 * throwaway table, because it truncates what it loads.
 * Used by: `pnpm test:db`.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BACKUP_GROUPS,
  DEFAULT_GROUPS,
  dumpTables,
  restoreTables,
  tablesFor,
} from '@/services/ops/backup';
import type { BackupGroup, ForeignKey } from '@/services/ops/backup';

import { createTestClient, isLocalDb } from './helpers';

describe.skipIf(!isLocalDb())('Logical backup (Plan 35 WP-36)', () => {
  let sql: postgres.Sql;
  let dir: string;

  beforeAll(async () => {
    sql = createTestClient({ max: 2 });
    dir = await mkdtemp(path.join(tmpdir(), 'recsy-backup-'));
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await rm(dir, { recursive: true, force: true });
  });

  it('every foreign key of a backed-up table points inside the backup set', async () => {
    const all = new Set(tablesFor(Object.keys(BACKUP_GROUPS) as BackupGroup[]));
    const keys = await sql<ForeignKey[]>`
      SELECT c.conrelid::regclass::text AS table, c.confrelid::regclass::text AS references
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE c.contype = 'f' AND n.nspname = 'public'
    `;
    const defaults = new Set(tablesFor([...DEFAULT_GROUPS]));
    const escaping = keys.filter((k) => defaults.has(k.table) && !defaults.has(k.references));
    expect(escaping).toEqual([]);
    expect(keys.filter((k) => all.has(k.table) && !all.has(k.references))).toEqual([]);
  });

  it('restores vectors, arrays, numbers, identity ids and skips generated columns', async () => {
    // A throwaway table: restore truncates what it loads, and other test files share this database.
    const [type] = await sql<{ schema: string }[]>`
      SELECT n.nspname AS schema FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typname = 'vector'
    `;
    await sql.unsafe(`DROP TABLE IF EXISTS public.zz_backup_probe`);
    await sql.unsafe(`CREATE TABLE public.zz_backup_probe (
      id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      v ${type!.schema}.vector(3), tags text[], n numeric, j jsonb, at timestamptz,
      id_twice int GENERATED ALWAYS AS (id * 2) STORED
    )`);
    const read = () =>
      sql.unsafe(`SELECT row_to_json(t)::text AS j FROM zz_backup_probe t ORDER BY id`);
    try {
      await sql.unsafe(`INSERT INTO zz_backup_probe (v, tags, n, j, at) VALUES
        ('[1,2.5,-3]', ARRAY['a','b "c"'], 12345678901234567890.000001, '{"k":[1,null]}', now()),
        (NULL, NULL, NULL, NULL, NULL)`);
      const before = [...(await read())];
      const probeDir = await mkdtemp(path.join(tmpdir(), 'recsy-probe-'));
      const manifest = await dumpTables(sql, ['zz_backup_probe'], probeDir);
      await sql.unsafe(`DELETE FROM zz_backup_probe`);

      await expect(restoreTables(sql, probeDir, manifest)).resolves.toEqual({ zz_backup_probe: 2 });
      expect([...(await read())]).toEqual(before);
      await rm(probeDir, { recursive: true, force: true });
    } finally {
      await sql.unsafe(`DROP TABLE IF EXISTS public.zz_backup_probe`);
    }
  });

  it('dumps every table in the default groups', async () => {
    const manifest = await dumpTables(sql, tablesFor([...DEFAULT_GROUPS]), dir);
    expect(manifest.tables.map((t) => t.table)).toEqual(tablesFor([...DEFAULT_GROUPS]));
  });
});
