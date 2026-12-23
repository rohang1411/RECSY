/**
 * Fail-closed boot validation for billing configuration (plan 25 §9.9).
 *
 * Kept free of `@/env` imports so it can be unit tested with plain objects.
 */
export interface BillingEnvShape {
  BILLING_ENABLED: boolean;
  BILLING_PROVIDER: 'stripe' | 'fake';
  STRIPE_MODE?: 'test' | 'live' | undefined;
  STRIPE_SECRET_KEY?: string | undefined;
  STRIPE_WEBHOOK_SECRET?: string | undefined;
  STRIPE_PRICE_PACK_S?: string | undefined;
  STRIPE_PRICE_PACK_M?: string | undefined;
  STRIPE_PRICE_PRO_MONTHLY?: string | undefined;
}

/** Returns a list of human-readable problems; empty means the config is valid. */
export function validateBillingEnv(e: BillingEnvShape, isProduction: boolean): string[] {
  const problems: string[] = [];
  if (!e.BILLING_ENABLED) return problems;

  if (e.BILLING_PROVIDER === 'fake') {
    if (isProduction) problems.push('BILLING_PROVIDER=fake is forbidden in production');
    return problems;
  }

  const required: Array<keyof BillingEnvShape> = [
    'STRIPE_MODE',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'STRIPE_PRICE_PACK_S',
    'STRIPE_PRICE_PACK_M',
    'STRIPE_PRICE_PRO_MONTHLY',
  ];
  for (const k of required) {
    if (!e[k]) problems.push(`${k} is required when BILLING_ENABLED=true`);
  }

  const key = e.STRIPE_SECRET_KEY;
  if (key && e.STRIPE_MODE) {
    const m = /^(sk|rk)_(test|live)_/.exec(key);
    if (!m) problems.push('STRIPE_SECRET_KEY must start with sk_/rk_ and test_/live_');
    else if (m[2] !== e.STRIPE_MODE) {
      problems.push(`STRIPE_MODE=${e.STRIPE_MODE} does not match the ${m[2]}-mode secret key`);
    }
  }

  const whsecs = (e.STRIPE_WEBHOOK_SECRET ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    e.STRIPE_WEBHOOK_SECRET &&
    (whsecs.length === 0 || whsecs.some((s) => !s.startsWith('whsec_')))
  ) {
    problems.push('STRIPE_WEBHOOK_SECRET must be one or more comma-separated whsec_ values');
  }

  for (const k of [
    'STRIPE_PRICE_PACK_S',
    'STRIPE_PRICE_PACK_M',
    'STRIPE_PRICE_PRO_MONTHLY',
  ] as const) {
    const v = e[k];
    if (v && !v.startsWith('price_')) problems.push(`${k} must be a Stripe price id (price_...)`);
  }
  const prices = [e.STRIPE_PRICE_PACK_S, e.STRIPE_PRICE_PACK_M, e.STRIPE_PRICE_PRO_MONTHLY].filter(
    Boolean,
  );
  if (new Set(prices).size !== prices.length) problems.push('Stripe price ids must be distinct');

  return problems;
}

/**
 * A live Stripe key sells only from a deployment declared commercial (Plan 35 WP-02): the free hosting tier does
 * not allow commercial use. Test keys are never blocked.
 */
export function liveCheckoutBlocked(
  secretKey: string | undefined,
  deployTier: string | undefined,
): boolean {
  return /^(sk|rk)_live_/.test(secretKey ?? '') && deployTier !== 'commercial';
}

export function assertBillingEnv(e: BillingEnvShape, isProduction: boolean): void {
  const problems = validateBillingEnv(e, isProduction);
  if (problems.length > 0) {
    throw new Error(`Invalid billing configuration:\n - ${problems.join('\n - ')}`);
  }
}
