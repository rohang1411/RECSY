#!/usr/bin/env tsx
/**
 * Private eval store CLI.
 *
 * Contents: `init`, `status`, `verify`, `budget` and `commit "<message>"` for the local private eval folder.
 *
 * Notes: Plan 35 D7. The folder comes from `EVAL_PRIVATE_DIR` (outside this repository, never pushed).
 * No database or LLM is used. A script, not `src/`, so it reads `process.env` directly.
 *
 * Used by: `pnpm eval:store`.
 */
import path from 'node:path';

import { CallBudget, DEFAULT_POOLS, ledgerPath } from '@/services/eval/private-store/call-budget';
import {
  commitStore,
  initStore,
  resolveStoreDir,
  verifyStore,
} from '@/services/eval/private-store/store';

const repoRoot = path.resolve(__dirname, '..');
const [command, ...rest] = process.argv.slice(2);
const dir = process.env.EVAL_PRIVATE_DIR ?? '';

try {
  switch (command) {
    case 'init': {
      const store = initStore(dir, repoRoot);
      process.stdout.write(`Private eval store ready at ${store}\n`);
      break;
    }
    case 'verify': {
      const problems = verifyStore(resolveStoreDir(dir, repoRoot));
      process.stdout.write(
        problems.length === 0
          ? 'All dataset versions match their manifests.\n'
          : problems.map((p) => `${p.dataset} ${p.path}: ${p.problem}`).join('\n') + '\n',
      );
      if (problems.length > 0) process.exitCode = 1;
      break;
    }
    case 'budget': {
      const budget = new CallBudget(ledgerPath(resolveStoreDir(dir, repoRoot)));
      for (const [pool, cfg] of Object.entries(DEFAULT_POOLS))
        process.stdout.write(
          `${pool}: used ${budget.used(pool)} of ${cfg.cap} (${cfg.window}), remaining ${budget.remaining(pool)}\n`,
        );
      break;
    }
    case 'commit': {
      const sha = commitStore(resolveStoreDir(dir, repoRoot), rest.join(' ') || 'chore: update');
      process.stdout.write(sha ? `Committed ${sha}\n` : 'Nothing to commit.\n');
      break;
    }
    default:
      process.stdout.write('Usage: pnpm eval:store <init|verify|budget|commit "<message>">\n');
      process.exitCode = command ? 1 : 0;
  }
} catch (error) {
  process.stderr.write(`[eval:store] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
