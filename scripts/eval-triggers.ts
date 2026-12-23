#!/usr/bin/env tsx
/**
 * Change-triggered eval marker (Plan 35 WP-16).
 *
 * Contents: `--write` refreshes `eval-triggers.json`; without it the script reports what changed.
 *
 * Notes: CI runs the same comparison in `src/services/eval/online/triggers.test.ts`.
 *
 * Used by: `pnpm eval:triggers`.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { changedTriggers, hashTriggers, TRIGGER_FILE } from '@/services/eval/online/triggers';

const root = path.resolve(__dirname, '..');

if (process.argv.includes('--write')) {
  writeFileSync(path.join(root, TRIGGER_FILE), JSON.stringify(hashTriggers(root), null, 2) + '\n');
  process.stdout.write(`${TRIGGER_FILE} updated\n`);
} else {
  const changed = changedTriggers(root);
  process.stdout.write(changed.length ? `Changed: ${changed.join(', ')}\n` : 'No changes.\n');
  if (changed.length > 0) process.exitCode = 1;
}
