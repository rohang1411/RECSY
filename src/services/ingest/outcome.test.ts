import { describe, expect, it } from 'vitest';
import { addAdapterReads, classifyIngestOutcome, unreadableSources } from './outcome';

const unchanged = {
  sourcesWritten: 0,
  chunksWritten: 0,
  errors: 0,
  hasActiveCorpus: true,
  hasQuotaFailures: false,
};
describe('ingest outcome', () => {
  it('counts a clean unchanged corpus check as success', () => {
    expect(classifyIngestOutcome(unchanged)).toBe('success');
  });
  it('distinguishes missing evidence from failed requests', () => {
    expect(classifyIngestOutcome({ ...unchanged, hasActiveCorpus: false })).toBe('empty');
    expect(classifyIngestOutcome({ ...unchanged, hasActiveCorpus: false, errors: 1 })).toBe(
      'failed',
    );
  });
  it('retains partial and quota failures even when existing evidence is available', () => {
    expect(classifyIngestOutcome({ ...unchanged, errors: 1 })).toBe('partial');
    expect(classifyIngestOutcome({ ...unchanged, errors: 1, hasQuotaFailures: true })).toBe(
      'quota_exhausted',
    );
  });
});

describe('unreadable sources', () => {
  const run = (type: string, fetched: number, skippedUnusable: number, errors = 0) => ({
    type,
    fetched,
    skippedUnusable,
    errors: Array.from({ length: errors }, () => 'x'),
  });
  const after = (...phones: ReturnType<typeof run>[][]) => {
    const totals = new Map();
    for (const adapters of phones) addAdapterReads(totals, adapters);
    return unreadableSources(totals);
  };

  it('reports a source type that was never readable across the whole run', () => {
    expect(after([run('youtube', 0, 3), run('article', 2, 1)], [run('youtube', 0, 1, 1)])).toEqual([
      { type: 'youtube', attempts: 5 },
    ]);
  });
  it('stays quiet when one read worked or there were too few attempts', () => {
    expect(after([run('youtube', 0, 9)], [run('youtube', 1, 0)])).toEqual([]);
    expect(after([run('youtube', 0, 4)])).toEqual([]);
    expect(after([run('reddit', 0, 0)])).toEqual([]);
  });
});
