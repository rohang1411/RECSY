#!/usr/bin/env tsx
/**
 * Back up the tables that cannot be rebuilt cheaply into a private folder (Plan 35 WP-36).
 *
 * Contents: `pnpm db:backup [--corpus]`.
 *
 * Notes: writes to `BACKUP_DIR/<timestamp>/`. The folder must be outside this repository because the files hold
 * billing and account rows and the repository is public. Reads only. The Supabase free plan takes no automatic
 * backups, so schedule this on your own machine (see `docs/runbooks/backup-restore.md`).
 *
 * Used by: `pnpm db:backup`.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { env } from '../src/env';
import { createPostgresClient } from '../src/services/db/connection';
import { resolveStoreDir } from '../src/services/eval/private-store/store';
import {
  DEFAULT_GROUPS,
  dumpTables,
  tablesFor,
  type BackupGroup,
} from '../src/services/ops/backup';

const out = (s: string) => process.stdout.write(`${s}\n`);

async function main(): Promise<void> {
  if (!env.BACKUP_DIR) throw new Error('Set BACKUP_DIR to a folder outside the repository.');
  const root = resolveStoreDir(env.BACKUP_DIR, process.cwd());
  const groups: BackupGroup[] = [...DEFAULT_GROUPS];
  if (process.argv.includes('--corpus')) groups.push('corpus');

  const now = new Date();
  const dir = path.join(root, now.toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });

  const sql = createPostgresClient(env.DATABASE_URL, { max: 1 });
  try {
    const manifest = await dumpTables(sql, tablesFor(groups), dir, now);
    for (const t of manifest.tables) out(`${t.table}: ${t.rows} rows`);
    out(`Backup written to ${dir}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
