/**
 * Change detector for the routing table (Plan 35 WP-30).
 *
 * Purpose: a pool or tier change alters which model answers, so it must not slip into a commit unnoticed.
 * Contents: one file snapshot of the default pools and the task-class to tier mapping.
 * Notes: this test checks nothing about quality. When it fails on purpose, rerun the answer eval
 *   (`pnpm eval:answers ...`, docs/eval/README.md) for the changed route, record the run, then update the snapshot with
 *   `pnpm vitest run src/services/llm/gateway/route-table.test.ts -u` and cite the run id in the PR.
 * Used by: vitest.
 */
import { describe, expect, it } from 'vitest';
import type { TaskClass } from '../types';
import { DEFAULT_TIER_MODEL_POOLS, taskClassToBaseTier } from './task-profiles';

const TASK_CLASSES: readonly TaskClass[] = [
  'EXTRACTION',
  'DISAMBIGUATION',
  'GROUNDED_SYNTHESIS',
  'DEEP_REASONING',
  'EMBEDDING',
];

describe('route table', () => {
  it('matches the reviewed table', async () => {
    const table = {
      tiers: Object.fromEntries(
        Object.entries(DEFAULT_TIER_MODEL_POOLS).map(([tier, pool]) => [
          tier,
          pool.map((c) => `${c.providerId}:${c.model}`),
        ]),
      ),
      taskTier: Object.fromEntries(TASK_CLASSES.map((t) => [t, taskClassToBaseTier(t)])),
    };
    await expect(`${JSON.stringify(table, null, 2)}\n`).toMatchFileSnapshot(
      '../../../../fixtures/llm/route-table.snap.json',
    );
  });
});
