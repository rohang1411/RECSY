/**
 * Unit tests for which candidates an earlier run has already settled (`settled.ts`). Pure.
 *
 * Contents: the window for each kind of outcome.
 * Used by: `pnpm test:ingest`.
 */
import { describe, expect, it } from 'vitest';

import { settledUrls, type PastRun } from './settled';

const now = new Date('2026-12-24T12:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
const run = (extra: Partial<PastRun>): PastRun => ({
  phoneId: 'p1',
  sourceUrl: 'https://a.example/1',
  status: 'skipped',
  stage: 'fetch',
  rejectedReason: null,
  retryAfter: null,
  startedAt: daysAgo(1),
  ...extra,
});
const settled = (...runs: Partial<PastRun>[]) => settledUrls(runs.map(run), 'p1', now).size === 1;

describe('settledUrls', () => {
  it('leaves an unreadable page alone for a week, whichever phone found it', () => {
    const rejectedReason = 'unusable:no transcript';
    expect(settled({ rejectedReason, phoneId: 'other' })).toBe(true);
    expect(settled({ rejectedReason, startedAt: daysAgo(8) })).toBe(false);
  });

  it("leaves a curator's rejection alone for a month, for that phone only", () => {
    expect(settled({ stage: 'curator', startedAt: daysAgo(20) })).toBe(true);
    expect(settled({ stage: 'curator', startedAt: daysAgo(31) })).toBe(false);
    expect(settled({ stage: 'curator', phoneId: 'other' })).toBe(false);
  });

  it('waits until the time a failure asked for', () => {
    const failed = { status: 'failed', stage: 'embed' };
    expect(settled({ ...failed, retryAfter: daysAgo(-1) })).toBe(true);
    expect(settled({ ...failed, retryAfter: daysAgo(0.5) })).toBe(false);
  });

  it('gives up for a week after three failed fetches, but not for our own failures', () => {
    const fetch = { status: 'failed', stage: 'fetch' };
    expect(settled(fetch, fetch)).toBe(false);
    expect(settled(fetch, fetch, fetch)).toBe(true);
    const write = { status: 'failed', stage: 'write' };
    expect(settled(write, write, write)).toBe(false);
  });

  it('does not settle a page that was merely unchanged', () => {
    expect(settled({ rejectedReason: 'unchanged-content' })).toBe(false);
  });
});
