/**
 * Tests for staging phones seen in video titles.
 *
 * Pure — a fake database, no network.
 */
import { describe, expect, it } from 'vitest';

import { catalogCandidates, phones } from '@/services/db/schema';

import { scoutCandidate, stageUncatalogedPhones, type ScoutVideo } from './feed-scout';

const video: ScoutVideo = {
  url: 'https://www.youtube.com/watch?v=v1',
  videoId: 'v1',
  title: 'Google Pixel 11 Pro review',
  publishedAt: '2026-12-01T00:00:00.000Z',
  creator: 'MKBHD',
};

function fakeDb(stored: { phones?: object[]; candidates?: object[] }) {
  const inserted: Record<string, unknown>[] = [];
  const rows = (table: unknown) =>
    table === phones ? (stored.phones ?? []) : (stored.candidates ?? []);
  const db = {
    select: () => ({
      from: (table: unknown) => Promise.resolve(rows(table)),
    }),
    insert: (table: unknown) => {
      expect(table).toBe(catalogCandidates);
      return {
        values: (row: Record<string, unknown>) => ({
          onConflictDoNothing: () => Promise.resolve(void inserted.push(row)),
        }),
      };
    },
  };
  return { db: db as unknown as Parameters<typeof stageUncatalogedPhones>[0], inserted };
}

describe('scoutCandidate', () => {
  it('records when the video appeared and claims no launch date', () => {
    const row = scoutCandidate(video, { brand: 'Google', model: 'Pixel 11 Pro', year: 2026 });
    expect(row.claimsJson.publishedAt).toBe(video.publishedAt);
    expect(JSON.stringify(row)).not.toContain('launchDate');
  });

  it('does not repeat the brand in the model', () => {
    const row = scoutCandidate(video, { brand: 'OnePlus', model: 'OnePlus 15', year: 2026 });
    expect(row.candidateTitle).toBe('OnePlus 15');
    expect(row.normalizedIdentityJson).toMatchObject({ brand: 'OnePlus', model: '15' });
  });
});

describe('stageUncatalogedPhones', () => {
  it('stages a phone once, however many videos name it', async () => {
    const { db, inserted } = fakeDb({});
    const staged = await stageUncatalogedPhones(db, [video, { ...video, url: 'u2' }]);
    expect(staged).toBe(1);
    expect(inserted).toHaveLength(1);
  });

  it('skips a phone already staged or cataloged, under either spelling', async () => {
    const stored = [
      { phones: [{ brand: 'Google', model: 'Pixel 11 Pro' }] },
      { phones: [{ brand: 'Google', model: 'Google Pixel 11 Pro' }] },
      { candidates: [{ identity: { brand: 'Google', model: 'Pixel 11 Pro' } }] },
    ];
    for (const rows of stored) {
      const { db, inserted } = fakeDb(rows);
      expect(await stageUncatalogedPhones(db, [video])).toBe(0);
      expect(inserted).toEqual([]);
    }
  });

  it('ignores a leak or rumour about a phone', async () => {
    const { db, inserted } = fakeDb({});
    const titles = ['iPhone 20 Pro Leaked: everything', 'Pixel 12 Pro renders and rumors'];
    for (const title of titles) {
      expect(await stageUncatalogedPhones(db, [{ ...video, title }])).toBe(0);
    }
    expect(inserted).toEqual([]);
  });

  it('writes nothing on a dry run', async () => {
    const { db, inserted } = fakeDb({});
    expect(await stageUncatalogedPhones(db, [video], { dryRun: true })).toBe(1);
    expect(inserted).toEqual([]);
  });
});
