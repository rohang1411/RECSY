import { describe, expect, it, vi } from 'vitest';
import type { AppQueryDb } from '@/services/db/client';
import type * as Platform from '@/services/metering/platform';
import { getAskPhoneTarget } from './phone-target';

// The cached lookup reads platform flags from Postgres; unit tests must not reach a
// database (Plan 35 WP-03), so the flags are mocked.
vi.mock('@/services/metering/platform', async (importOriginal) => {
  const { parsePerfFlags } = await import('@/services/perf/flags');
  return {
    ...(await importOriginal<typeof Platform>()),
    getPerfFlags: vi.fn().mockResolvedValue(parsePerfFlags(null)),
  };
});

describe('getAskPhoneTarget', () => {
  it('returns phone when found', async () => {
    const mockDb = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([
              {
                id: 'p-123',
                status: 'active',
                brand: 'Google',
                model: 'Pixel 9',
                lastIngestAt: new Date('2026-01-01'),
                nextIngestAt: new Date('2026-02-01'),
              },
            ]),
          }),
        }),
      }),
    } as unknown as AppQueryDb;

    const result = await getAskPhoneTarget(mockDb, 'google-pixel-9');
    expect(result).toEqual({
      id: 'p-123',
      status: 'active',
      brand: 'Google',
      model: 'Pixel 9',
      lastIngestAt: expect.any(Date),
      nextIngestAt: expect.any(Date),
    });
  });

  it('returns null when phone not found', async () => {
    const mockDb = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
    } as unknown as AppQueryDb;

    const result = await getAskPhoneTarget(mockDb, 'unknown-slug');
    expect(result).toBeNull();
  });
});
