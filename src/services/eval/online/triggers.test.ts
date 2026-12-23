/**
 * Fails when a prompt, ranking constant, judge or default model changed without updating `eval-triggers.json`
 * (Plan 35 WP-16).
 *
 * Contents: the recorded-hash check and two properties of the hashing.
 * Notes: reads repository files only. To fix a failure, run the evals in `docs/eval/README.md` for the area that
 * changed, then `pnpm eval:triggers --write`.
 * Used by: `pnpm test`.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { changedTriggers, hashSource } from '@/services/eval/online/triggers';

describe('eval triggers', () => {
  it('matches the recorded hashes (after running evals: pnpm eval:triggers --write)', () => {
    expect(changedTriggers(path.resolve(__dirname, '../../../..'))).toEqual([]);
  });

  it('ignores line endings', () => {
    expect(hashSource('a.ts', 'x\r\ny')).toBe(hashSource('a.ts', 'x\ny'));
  });

  it('counts only model defaults in env.ts', () => {
    const env = "LLM_CHAT_MODEL: z.string().default('a'),\nOTHER: z.string(),";
    expect(hashSource('src/env.ts', env)).toBe(
      hashSource('src/env.ts', env.replace('OTHER', 'CHANGED')),
    );
    expect(hashSource('src/env.ts', env)).not.toBe(
      hashSource('src/env.ts', env.replace("'a'", "'b'")),
    );
  });
});
