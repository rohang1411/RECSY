/**
 * Tests for choosing which phones to resume after failed or incomplete ingest runs.
 *
 * Contents: priority order, empty-corpus switch, limit, tier filter and failed-candidate dedup.
 *
 * Notes: fake database that returns queued results in call order. The SQL filters themselves need a real database
 * and are not covered here.
 *
 * Used by: `pnpm test:ingest`.
 */
import { describe, expect, it } from 'vitest';

import type { Db } from '../writer';

import {
  getFailedCandidatesForPhone,
  pickPhonesEmptyCorpus,
  pickResumePhones,
} from './pick-resume-phones';

function fakeDb(results: unknown[][]) {
  const queue = [...results];
  const chain = () => {
    const rows = queue.shift() ?? [];
    const step: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => Promise.resolve(rows).then(ok),
    };
    for (const name of ['from', 'where', 'orderBy']) step[name] = () => step;
    return step;
  };
  return { db: { select: chain, selectDistinct: chain } as unknown as Db, queue };
}

const phone = (id: string, launchDate: Date | null = null) => ({
  id,
  slug: id,
  brand: 'Acme',
  model: id,
  launchDate,
  lastIngestAt: null,
  nextIngestAt: null,
});

describe('pickResumePhones', () => {
  it('puts retriable failures before incomplete runs before empty corpora', async () => {
    const { db } = fakeDb([
      [{ phoneId: 'failed' }, { phoneId: null }],
      [{ id: 'partial' }],
      [{ id: 'empty' }, { id: 'failed' }],
      [phone('empty'), phone('partial'), phone('failed')],
    ]);
    const picked = await pickResumePhones(db);
    expect(picked.map((p) => p.id)).toEqual(['failed', 'partial', 'empty']);
    expect(picked[0]).toMatchObject({ tier: 'cold', launchDate: null });
  });

  it('applies the limit after ordering', async () => {
    const { db } = fakeDb([
      [{ phoneId: 'failed' }],
      [{ id: 'partial' }],
      [],
      [phone('partial'), phone('failed')],
    ]);
    expect((await pickResumePhones(db, { limit: 1 })).map((p) => p.id)).toEqual(['failed']);
  });

  it('can leave empty corpora out, and returns nothing when nothing is due', async () => {
    const { db, queue } = fakeDb([[], [], [{ id: 'unused' }]]);
    await expect(pickResumePhones(db, { includeEmptyCorpus: false })).resolves.toEqual([]);
    expect(queue).toHaveLength(1);
  });
});

describe('pickPhonesEmptyCorpus', () => {
  it('keeps only the requested tiers', async () => {
    const recent = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const { db } = fakeDb([[phone('new', recent), phone('old')]]);
    const picked = await pickPhonesEmptyCorpus(db, { tiers: ['hot'] });
    expect(picked.map((p) => p.id)).toEqual(['new']);
    expect(picked[0]!.launchDate).toBe(recent.toISOString().slice(0, 10));
  });
});

describe('getFailedCandidatesForPhone', () => {
  it('returns each failed URL once, with fallbacks for missing fields', async () => {
    const row = {
      sourceUrl: 'https://example.com/a',
      adapter: 'article',
      stage: null,
      errorCode: null,
      candidateTitle: null,
    };
    const { db } = fakeDb([[row, { ...row, stage: 'embed' }, { ...row, sourceUrl: null }]]);
    await expect(getFailedCandidatesForPhone(db, 'p1')).resolves.toEqual([
      {
        sourceUrl: row.sourceUrl,
        adapter: 'article',
        stage: 'unknown',
        errorCode: 'unknown',
        title: row.sourceUrl,
      },
    ]);
  });
});
