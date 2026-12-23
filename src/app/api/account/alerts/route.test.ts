/**
 * Tests for /api/account/alerts.
 *
 * Contents: hidden when email is off or the visitor is signed out, follow stores the region, missing table.
 *
 * Notes: auth, database and the alerts service are mocked.
 *
 * Used by: `pnpm vitest run src/app/api/account/alerts`.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '@/lib/errors';
import { getActiveRegion } from '@/lib/get-active-region';
import * as alerts from '@/services/alerts/alerts';
import { requireUser } from '@/services/auth/profile';

import { GET, POST } from './route';

vi.mock('@/services/alerts/alerts', () => ({
  alertsEnabled: vi.fn(),
  getSubscription: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
}));
vi.mock('@/services/auth/profile', () => ({ requireUser: vi.fn() }));
vi.mock('@/services/db/client', () => ({ getDb: vi.fn(() => ({})) }));
vi.mock('@/lib/get-active-region', () => ({
  getActiveRegion: vi.fn(),
}));

const url = 'http://localhost:3000/api/account/alerts';
const get = () => GET(new NextRequest(`${url}?phone=acme-one`));
const post = (origin = 'http://localhost:3000') =>
  POST(
    new NextRequest(url, {
      method: 'POST',
      headers: { origin, host: 'localhost:3000', 'content-type': 'application/json' },
      body: JSON.stringify({ phone: 'acme-one' }),
    }),
  );

describe('/api/account/alerts', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(alerts.alertsEnabled).mockReturnValue(true);
    vi.mocked(requireUser).mockResolvedValue({ userId: 'u1' } as never);
  });

  it('is unavailable without an email provider or a signed-in user', async () => {
    vi.mocked(alerts.alertsEnabled).mockReturnValue(false);
    await expect((await get()).json()).resolves.toEqual({ available: false });
    vi.mocked(alerts.alertsEnabled).mockReturnValue(true);
    vi.mocked(requireUser).mockRejectedValue(
      new AppError('UNAUTHORIZED', 'Sign in', { status: 401 }),
    );
    await expect((await get()).json()).resolves.toEqual({ available: false });
  });

  it('follows the phone in the visitor region', async () => {
    vi.mocked(getActiveRegion).mockResolvedValue({ countryCode: 'IN' } as never);
    await expect((await post()).json()).resolves.toEqual({ available: true, subscribed: true });
    expect(alerts.subscribe).toHaveBeenCalledWith({}, 'u1', 'acme-one', 'IN');
  });

  it('refuses a cross-origin write', async () => {
    const res = await post('https://evil.example');
    expect(res.status).toBe(403);
    expect(alerts.subscribe).not.toHaveBeenCalled();
  });

  it('reports unavailable before the migration is applied', async () => {
    vi.mocked(alerts.getSubscription).mockRejectedValue({ cause: { code: '42P01' } });
    await expect((await get()).json()).resolves.toEqual({ available: false });
  });
});
