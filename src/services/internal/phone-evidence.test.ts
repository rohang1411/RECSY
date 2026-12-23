/**
 * Tests for the internal per-phone evidence view: grouping, ordering, default phone and averages.
 *
 * Contents: a two-phone catalog and an empty one.
 *
 * Notes: the database returns queued results in call order (phones, sources, chunks, aspects, runs).
 *
 * Used by: `pnpm vitest run src/services/internal`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getPhoneEvidenceCatalog } from './phone-evidence';

const execute = vi.hoisted(() => vi.fn());
vi.mock('@/services/db/client', () => ({ getDb: () => ({ execute }) }));

const phone = (id: string, brand: string) => ({
  id,
  slug: `${id}-slug`,
  brand,
  model: id,
  msrp_usd: '499.00',
  spec_json: { chipset: 'X1', memory: { ram: 8 } },
});
const source = (phoneId: string, type: string, quality: string | null) => ({
  id: `${phoneId}-${type}`,
  phone_id: phoneId,
  type,
  quality,
  relevance: null,
  chunk_count: '2',
});

describe('getPhoneEvidenceCatalog', () => {
  beforeEach(() => {
    execute.mockReset();
  });

  it('groups evidence by phone and lists the best-covered phone first', async () => {
    execute
      .mockResolvedValueOnce([phone('a', 'Acme'), phone('b', 'Beta')])
      .mockResolvedValueOnce([source('b', 'article', '0.5'), source('b', 'youtube', '1')])
      .mockResolvedValueOnce([{ id: 'c1', phone_id: 'b', chunk_index: '0', tokens: '7' }])
      .mockResolvedValueOnce([{ phone_id: 'b', aspect: 'camera', score: '8.5' }])
      .mockResolvedValueOnce([{ id: 'r', phone_id: null }]);
    const catalog = await getPhoneEvidenceCatalog();
    expect(catalog.options.map((o) => o.slug)).toEqual(['b-slug', 'a-slug']);
    expect(catalog.defaultSlug).toBe('b-slug');
    const b = catalog.evidenceBySlug['b-slug']!;
    expect(b.summary).toMatchObject({
      sourceCount: 2,
      chunkCount: 1,
      aspectCount: 1,
      ingestRunCount: 0,
      averageQuality: 0.75,
      averageRelevance: null,
    });
    expect(b.aspects[0]!.score).toBe(8.5);
    expect(b.phone.msrpUsd).toBe(499);
    expect(b.phone.specHighlights).toContainEqual({ label: 'Chipset', value: 'X1' });
  });

  it('has no default phone when there are none', async () => {
    execute.mockResolvedValue([]);
    const catalog = await getPhoneEvidenceCatalog();
    expect(catalog).toMatchObject({ defaultSlug: null, options: [], evidenceBySlug: {} });
  });
});
