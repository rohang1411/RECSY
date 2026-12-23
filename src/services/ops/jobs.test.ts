/**
 * Unit tests for the scheduled job heartbeat.
 *
 * Contents: missed-job rule and run recording.
 * Notes: the database is a mock.
 * Used by: `pnpm test`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { AppQueryDb } from '@/services/db/client';

import { missedJobs, recordJobRun } from './jobs';

const now = new Date('2026-01-01T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

describe('missedJobs', () => {
  it('flags a job only after two intervals without a success', () => {
    expect(missedJobs([{ jobKey: 'metering-maintenance', lastSuccessAt: ago(29) }], now)).toEqual(
      [],
    );
    expect(missedJobs([{ jobKey: 'metering-maintenance', lastSuccessAt: ago(31) }], now)).toEqual([
      'metering-maintenance',
    ]);
    expect(missedJobs([{ jobKey: 'billing-reconcile', lastSuccessAt: ago(59) }], now)).toEqual([]);
  });

  it('flags a job that has only ever failed and ignores unknown keys', () => {
    expect(
      missedJobs(
        [
          { jobKey: 'billing-reconcile', lastSuccessAt: null },
          { jobKey: 'retired-job', lastSuccessAt: null },
        ],
        now,
      ),
    ).toEqual(['billing-reconcile']);
  });
});

describe('recordJobRun', () => {
  const dbWith = (execute: ReturnType<typeof vi.fn>) => ({ execute }) as unknown as AppQueryDb;

  it('records one row and returns the outcome', async () => {
    const execute = vi.fn().mockResolvedValue([]);
    const outcome = await recordJobRun(dbWith(execute), 'billing-reconcile', async () => ({
      ok: true,
      detail: { fixedPurchases: 0 },
    }));
    expect(outcome.ok).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('records a failed run and rethrows', async () => {
    const execute = vi.fn().mockResolvedValue([]);
    await expect(
      recordJobRun(dbWith(execute), 'billing-reconcile', async () => {
        throw new TypeError('boom');
      }),
    ).rejects.toThrow('boom');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not fail the job when the row cannot be written', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('relation "job_runs" does not exist'));
    await expect(
      recordJobRun(dbWith(execute), 'metering-maintenance', async () => ({ ok: true, detail: {} })),
    ).resolves.toEqual({ ok: true, detail: {} });
  });
});
