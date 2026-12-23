/**
 * Tests for the internal pipeline snapshot: shape, numeric conversion and empty-database safety.
 *
 * Contents: a filled database and an empty one.
 *
 * Notes: the database returns queued results in call order (core stats, source types, run statuses, table counts).
 *
 * Used by: `pnpm vitest run src/services/internal`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getPipelineSnapshot } from './pipeline-snapshot';

const execute = vi.hoisted(() => vi.fn());
vi.mock('@/services/db/client', () => ({ getDb: () => ({ execute }) }));

describe('getPipelineSnapshot', () => {
  beforeEach(() => {
    execute.mockReset();
  });

  it('converts counts and dates and fills table row counts', async () => {
    execute
      .mockResolvedValueOnce([
        {
          phones_total: '3',
          chunks_total: '10',
          llm_cache_hits: '4',
          newest_ingest: '2026-05-01T00:00:00Z',
          oldest_ingest: 'not a date',
        },
      ])
      .mockResolvedValueOnce([{ type: 'article', count: '2' }])
      .mockResolvedValueOnce([{ status: 'success', count: '5' }])
      .mockResolvedValueOnce([{ name: 'phones', count: '3' }]);
    const s = await getPipelineSnapshot();
    expect(s.phones.total).toBe(3);
    expect(s.chunks).toEqual({ total: 10, avgPerPhone: 3.3 });
    expect(s.sources.byType.article).toBe(2);
    expect(s.ingestRuns.byStatus).toEqual({ success: 5 });
    expect(s.llmCache.totalHits).toBe(4);
    expect(s.freshness.newestIngest).toEqual(new Date('2026-05-01T00:00:00Z'));
    expect(s.freshness.oldestIngest).toBeNull();
    const tables = s.tableGroups.flatMap((g) => g.tables);
    expect(tables.find((t) => t.name === 'phones')!.rowCount).toBe(3);
  });

  it('reports zeros for an empty database', async () => {
    execute.mockResolvedValue([]);
    const s = await getPipelineSnapshot();
    expect(s.phones.total).toBe(0);
    expect(s.chunks.avgPerPhone).toBe(0);
    expect(Object.values(s.sources.byType).every((n) => n === 0)).toBe(true);
    expect(s.tableGroups.flatMap((g) => g.tables).every((t) => t.rowCount === 0)).toBe(true);
  });
});
