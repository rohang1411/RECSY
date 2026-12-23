/**
 * Tests for the catalog review actions.
 *
 * Contents: nothing happens without operator access or a valid id; otherwise the service is called.
 *
 * Notes: services are mocked.
 *
 * Used by: `pnpm vitest run src/app/internal/catalog`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { promoteCatalogCandidate } from '@/services/catalog/promote';
import { skipCandidate } from '@/services/catalog/review';
import { requireInternalAccess } from '@/services/internal/auth';

import { promoteAction, skipAction } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/services/catalog/promote', () => ({
  promoteCatalogCandidate: vi.fn(async () => ({ action: 'inserted' })),
}));
vi.mock('@/services/catalog/review', () => ({ skipCandidate: vi.fn() }));
vi.mock('@/services/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@/services/internal/auth', () => ({ requireInternalAccess: vi.fn() }));

const form = (id: string) => {
  const data = new FormData();
  data.set('id', id);
  return data;
};
const id = '11111111-1111-4111-8111-111111111111';

describe('catalog review actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireInternalAccess).mockResolvedValue(undefined);
  });

  it('promotes and skips for an operator', async () => {
    await promoteAction(form(id));
    await skipAction(form(id));
    expect(promoteCatalogCandidate).toHaveBeenCalledWith({}, id);
    expect(skipCandidate).toHaveBeenCalledWith({}, id);
  });

  it('refuses anyone else', async () => {
    vi.mocked(requireInternalAccess).mockRejectedValue(new Error('denied'));
    await expect(promoteAction(form(id))).rejects.toThrow('denied');
    await expect(skipAction(form(id))).rejects.toThrow('denied');
    expect(promoteCatalogCandidate).not.toHaveBeenCalled();
    expect(skipCandidate).not.toHaveBeenCalled();
  });

  it('rejects a malformed id', async () => {
    await expect(skipAction(form('1; drop table'))).rejects.toThrow();
    expect(skipCandidate).not.toHaveBeenCalled();
  });
});
