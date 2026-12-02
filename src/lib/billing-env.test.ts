import { describe, expect, it } from 'vitest';
import { assertBillingEnv, validateBillingEnv, type BillingEnvShape } from './billing-env';

const good: BillingEnvShape = {
  BILLING_ENABLED: true,
  BILLING_PROVIDER: 'stripe',
  STRIPE_MODE: 'live',
  STRIPE_SECRET_KEY: 'rk_live_abc',
  STRIPE_WEBHOOK_SECRET: 'whsec_new, whsec_old',
  STRIPE_PRICE_PACK_S: 'price_s',
  STRIPE_PRICE_PACK_M: 'price_m',
  STRIPE_PRICE_PRO_MONTHLY: 'price_p',
};

describe('validateBillingEnv', () => {
  it('accepts a complete live config incl. rotated webhook secrets', () => {
    expect(validateBillingEnv(good, true)).toEqual([]);
  });
  it('is inert when billing is disabled', () => {
    expect(
      validateBillingEnv({ ...good, BILLING_ENABLED: false, STRIPE_SECRET_KEY: '' }, true),
    ).toEqual([]);
  });
  it('requires every Stripe variable when enabled', () => {
    const p = validateBillingEnv({ BILLING_ENABLED: true, BILLING_PROVIDER: 'stripe' }, true);
    expect(p).toHaveLength(6);
  });
  it('rejects mode / key-prefix mismatch', () => {
    expect(validateBillingEnv({ ...good, STRIPE_MODE: 'test' }, true).join()).toMatch(
      /does not match/,
    );
  });
  it('rejects malformed webhook secret and price ids', () => {
    const p = validateBillingEnv(
      { ...good, STRIPE_WEBHOOK_SECRET: 'abc', STRIPE_PRICE_PACK_S: 'prod_x' },
      true,
    );
    expect(p.join()).toMatch(/whsec_/);
    expect(p.join()).toMatch(/price_/);
  });
  it('rejects duplicate price ids', () => {
    expect(validateBillingEnv({ ...good, STRIPE_PRICE_PACK_M: 'price_s' }, true).join()).toMatch(
      /distinct/,
    );
  });
  it('forbids the fake provider in production only', () => {
    const fake = { ...good, BILLING_PROVIDER: 'fake' as const };
    expect(validateBillingEnv(fake, true)).toHaveLength(1);
    expect(validateBillingEnv(fake, false)).toEqual([]);
  });
  it('assertBillingEnv throws listing problems', () => {
    expect(() => assertBillingEnv({ ...good, STRIPE_SECRET_KEY: 'nope' }, true)).toThrow(
      /Invalid billing/,
    );
  });
});
