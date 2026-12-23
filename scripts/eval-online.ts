#!/usr/bin/env tsx
/**
 * Online eval CLI (Plan 35 WP-16).
 *
 * Contents: `sample` (queue cases from recent traffic) and `export` (write reviewed cases, anonymized, to the
 * private eval store).
 *
 * Notes: no LLM call. `export` writes only under `EVAL_PRIVATE_DIR`, outside this repository. The exported
 * questions come from real users: do not send them to a free model tier that trains on inputs without deciding
 * that first. A script, not `src/`, so it reads `process.env` directly.
 *
 * Used by: `pnpm eval:online`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { getDb } from '@/services/db/client';
import { toEvalCandidates } from '@/services/eval/online/export';
import { reviewedCases, sampleForReview } from '@/services/eval/online/review-queue';
import { resolveStoreDir } from '@/services/eval/private-store/store';

const repoRoot = path.resolve(__dirname, '..');
const [command, arg] = process.argv.slice(2);

async function main() {
  if (command === 'sample') {
    const days = arg ? Number(arg) : 1;
    if (!Number.isInteger(days) || days < 1) throw new Error('Days must be a positive integer.');
    process.stdout.write(JSON.stringify(await sampleForReview(getDb(), { days }), null, 2) + '\n');
  } else if (command === 'export') {
    const store = resolveStoreDir(process.env.EVAL_PRIVATE_DIR ?? '', repoRoot);
    const candidates = toEvalCandidates(await reviewedCases(getDb()));
    const dir = path.join(store, 'work', 'wp16');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `reviewed-${new Date().toISOString().slice(0, 10)}.jsonl`);
    writeFileSync(file, candidates.map((c) => JSON.stringify(c)).join('\n') + '\n');
    process.stdout.write(`${candidates.length} case(s) written to ${file}\n`);
  } else {
    process.stdout.write('Usage: pnpm eval:online <sample [days]|export>\n');
    process.exitCode = command ? 1 : 0;
  }
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error: unknown) => {
    process.stderr.write(
      `[eval:online] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
