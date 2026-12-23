#!/usr/bin/env tsx
/**
 * Restore drill: load a backup into a scratch database and report how long it took (Plan 35 WP-36).
 *
 * Contents: `pnpm db:restore <backup-folder> [--overwrite]`.
 *
 * Notes: the target is `RESTORE_DATABASE_URL`, never `DATABASE_URL`, and it must already have the schema
 * (`pnpm db:setup` against it first). The command refuses a target that holds phones or ledger rows unless
 * `--overwrite` is given. Writes `restore-drill.json` into the backup folder.
 *
 * Used by: `pnpm db:restore`.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { env } from '../src/env';
import { createPostgresClient } from '../src/services/db/connection';
import {
  assertScratchTarget,
  restoreTables,
  type BackupManifest,
} from '../src/services/ops/backup';

const out = (s: string) => process.stdout.write(`${s}\n`);

async function main(): Promise<void> {
  const dir = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!dir) throw new Error('usage: pnpm db:restore <backup-folder> [--overwrite]');
  const target = assertScratchTarget(env.RESTORE_DATABASE_URL, env.DATABASE_URL);
  const manifest = JSON.parse(
    await readFile(path.join(dir, 'manifest.json'), 'utf8'),
  ) as BackupManifest;

  const sql = createPostgresClient(target, { max: 1 });
  try {
    if (!process.argv.includes('--overwrite')) {
      const [row] = await sql<{ used: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM phones) OR EXISTS (SELECT 1 FROM credit_ledger) AS used
      `;
      if (row?.used)
        throw new Error('The target already holds data. Pass --overwrite to replace it.');
    }
    const started = Date.now();
    const restored = await restoreTables(sql, dir, manifest);
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    for (const [table, rows] of Object.entries(restored)) out(`${table}: ${rows} rows`);
    out(`Restored in ${seconds} s`);
    await writeFile(
      path.join(dir, 'restore-drill.json'),
      JSON.stringify(
        {
          restoredAt: new Date().toISOString(),
          backupCreatedAt: manifest.createdAt,
          seconds,
          restored,
        },
        null,
        2,
      ) + '\n',
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
