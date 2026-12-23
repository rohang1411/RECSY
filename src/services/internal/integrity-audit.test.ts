import { describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';
import type * as DbClient from '@/services/db/client';
import { runSystemIntegrityAudit } from './integrity-audit';

// No unit test may open a real Postgres connection (Plan 35 WP-03). The default client
// factory models an unreachable database by throwing.
const dbClient = vi.hoisted(() => ({ getPostgres: vi.fn() }));
vi.mock('@/services/db/client', async (importOriginal) => ({
  ...(await importOriginal<typeof DbClient>()),
  getPostgres: dbClient.getPostgres,
}));

describe('System Integrity Radar (WP-07)', () => {
  it('parses single-pass CTE rows into clean report metrics', async () => {
    const mockSql = vi.fn().mockResolvedValue([
      {
        missing_aspects_count: 0,
        empty_corpuses_count: 0,
        corrupted_pricing_count: 0,
        orphan_chunks_count: 0,
        malformed_yt_channels_count: 0,
        malformed_yt_sources_count: 0,
        zombie_ingest_runs_count: 0,
      },
    ]);

    const report = await runSystemIntegrityAudit(mockSql as unknown as postgres.Sql);

    expect(report.status).toBe('pass');
    expect(report.corruptedPricingCount).toBe(0);
    expect(report.orphanChunksCount).toBe(0);
    expect(report.executionMs).toBeGreaterThanOrEqual(0);
  });

  it('marks status as fail if corrupted pricing or orphan chunks are detected', async () => {
    const mockSql = vi.fn().mockResolvedValue([
      {
        missing_aspects_count: 0,
        empty_corpuses_count: 0,
        corrupted_pricing_count: 2,
        orphan_chunks_count: 0,
        malformed_yt_channels_count: 0,
        malformed_yt_sources_count: 0,
        zombie_ingest_runs_count: 0,
      },
    ]);

    const report = await runSystemIntegrityAudit(mockSql as unknown as postgres.Sql);

    expect(report.status).toBe('fail');
    expect(report.corruptedPricingCount).toBe(2);
  });

  it('marks status as warn if missing aspects or zombie ingest runs exist', async () => {
    const mockSql = vi.fn().mockResolvedValue([
      {
        missing_aspects_count: 3,
        empty_corpuses_count: 0,
        corrupted_pricing_count: 0,
        orphan_chunks_count: 0,
        malformed_yt_channels_count: 0,
        malformed_yt_sources_count: 0,
        zombie_ingest_runs_count: 1,
      },
    ]);

    const report = await runSystemIntegrityAudit(mockSql as unknown as postgres.Sql);

    expect(report.status).toBe('warn');
    expect(report.missingAspectsCount).toBe(3);
    expect(report.zombieIngestRunsCount).toBe(1);
  });

  it('falls back safely to default metrics when database is unreachable or unset', async () => {
    dbClient.getPostgres.mockImplementation(() => {
      throw new Error('DATABASE_URL is not set');
    });
    const report = await runSystemIntegrityAudit();
    expect(report).toBeDefined();
    expect(report.status).toBe('fail');
    expect(report.checkedAt).toBeDefined();
  });

  it('tags SQL CTE with distributed tracing provenance comment (Plan 32 WP-09)', async () => {
    const mockUnsafe = vi
      .fn()
      .mockReturnValue('/* traceId: custom-trace-123, route: test:route */\n');
    const mockSql = Object.assign(
      vi.fn().mockResolvedValue([
        {
          missing_aspects_count: 0,
          empty_corpuses_count: 0,
          corrupted_pricing_count: 0,
          orphan_chunks_count: 0,
          malformed_yt_channels_count: 0,
          malformed_yt_sources_count: 0,
          zombie_ingest_runs_count: 0,
        },
      ]),
      { unsafe: mockUnsafe },
    );

    const report = await runSystemIntegrityAudit(mockSql as unknown as postgres.Sql, {
      traceId: 'custom-trace-123',
      route: 'test:route',
    });

    expect(report.status).toBe('pass');
    expect(mockUnsafe).toHaveBeenCalledWith('/* traceId: custom-trace-123, route: test:route */\n');
  });
});
