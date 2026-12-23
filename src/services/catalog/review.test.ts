/**
 * Tests for the review queue.
 *
 * Contents: issues are attached to their candidate once per code, and skipping writes the decision.
 *
 * Notes: fake database; the SQL filter needs a real database.
 *
 * Used by: `pnpm vitest run src/services/catalog`.
 */
import { describe, expect, it } from 'vitest';

import type { AppDb } from '@/services/db/client';

import { listReviewCandidates, skipCandidate } from './review';

function fakeDb(results: unknown[][]) {
  const writes: Record<string, unknown>[] = [];
  const select = () => {
    const rows = results.shift() ?? [];
    const step: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => Promise.resolve(rows).then(ok),
    };
    for (const name of ['from', 'where', 'orderBy', 'limit']) step[name] = () => step;
    return step;
  };
  const update = () => ({
    set: (values: Record<string, unknown>) => {
      writes.push(values);
      return { where: async () => undefined };
    },
  });
  return { db: { select, update } as unknown as AppDb, writes };
}

describe('listReviewCandidates', () => {
  it('attaches each candidate its issues, one per code', async () => {
    const issue = (candidateId: string, code: string, message: string) => ({
      candidateId,
      severity: 'blocker',
      code,
      message,
    });
    const { db } = fakeDb([
      [{ id: 'a' }, { id: 'b' }],
      [issue('a', 'no_price', 'newest'), issue('a', 'no_price', 'older')],
    ]);
    const [a, b] = await listReviewCandidates(db);
    expect(a!.issues).toEqual([{ severity: 'blocker', code: 'no_price', message: 'newest' }]);
    expect(b!.issues).toEqual([]);
  });
});

describe('skipCandidate', () => {
  it('records the decision and clears the retry date', async () => {
    const { db, writes } = fakeDb([]);
    await skipCandidate(db, 'a');
    expect(writes[0]).toMatchObject({ status: 'skipped', decision: 'skip', retryAfter: null });
  });
});
