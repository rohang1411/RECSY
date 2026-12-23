/**
 * A live Stripe key must not sell from a deployment that is not declared commercial (Plan 35 WP-02).
 *
 * Used by: `pnpm test`.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { env } from '@/env';
import { liveCheckoutBlocked } from '@/lib/billing-env';
import type { AppQueryDb } from '@/services/db/client';

import { startCheckout } from './checkout';
import { FakeBillingProvider } from './fake-provider';
import { setBillingProviderForTest } from './provider';

const mutable = env as { STRIPE_SECRET_KEY?: string; DEPLOY_TIER?: 'hobby' | 'commercial' };
const before = { key: mutable.STRIPE_SECRET_KEY, tier: mutable.DEPLOY_TIER };

// Any database access means the guard let the request through.
const untouchedDb = {
  execute: () => {
    throw new Error('database reached');
  },
} as unknown as AppQueryDb;

afterEach(() => {
  mutable.STRIPE_SECRET_KEY = before.key;
  mutable.DEPLOY_TIER = before.tier;
  setBillingProviderForTest(null);
});

describe('live checkout guard', () => {
  it.each([
    ['sk_live_x', undefined, true],
    ['rk_live_x', 'hobby', true],
    ['sk_live_x', 'commercial', false],
    ['sk_test_x', undefined, false],
    [undefined, undefined, false],
  ])('key %s on tier %s blocks: %s', (key, tier, blocked) => {
    expect(liveCheckoutBlocked(key, tier)).toBe(blocked);
  });

  it('refuses checkout before anything is read or created', async () => {
    mutable.STRIPE_SECRET_KEY = 'sk_live_x';
    mutable.DEPLOY_TIER = 'hobby';
    setBillingProviderForTest(new FakeBillingProvider());

    await expect(
      startCheckout('00000000-0000-4000-8000-000000000001', 'a@b.co', 'pack_s', untouchedDb),
    ).rejects.toMatchObject({ code: 'BILLING_NOT_AVAILABLE' });
  });
});
