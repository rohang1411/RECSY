#!/usr/bin/env tsx
/**
 * One-time (idempotent) Stripe dashboard provisioning: products, prices,
 * customer-portal configuration and the webhook endpoint.
 *
 * Dry run by default; pass --apply to write. Reads the key from
 * STRIPE_SECRET_KEY (use a key for the mode you are provisioning).
 *
 *   STRIPE_SECRET_KEY=sk_test_... pnpm stripe:setup --webhook-url https://recsy.app/api/billing/webhook
 *   STRIPE_SECRET_KEY=sk_test_... pnpm stripe:setup --webhook-url ... --apply
 *
 * Prints the env vars to paste into Vercel. Re-running reuses objects found by
 * lookup_key / URL, so it never creates duplicates. Webhook signing secrets are
 * only returned by Stripe at creation time; the script prints it once.
 */
import Stripe from 'stripe';

const WEBHOOK_EVENTS: Stripe.WebhookEndpointCreateParams.EnabledEvent[] = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_failed',
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.closed',
];

const PRODUCTS = [
  {
    lookup: 'recsy_pack_s',
    env: 'STRIPE_PRICE_PACK_S',
    name: 'RECSY Starter Pack (25 credits)',
    cents: 300,
  },
  {
    lookup: 'recsy_pack_m',
    env: 'STRIPE_PRICE_PACK_M',
    name: 'RECSY Power Pack (100 credits)',
    cents: 900,
  },
  {
    lookup: 'recsy_pro_monthly',
    env: 'STRIPE_PRICE_PRO_MONTHLY',
    name: 'RECSY Pro (monthly)',
    cents: 999,
    recurring: true,
  },
] as const;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !/^(sk|rk)_(test|live)_/.test(key)) {
    throw new Error('Set STRIPE_SECRET_KEY to an sk_/rk_ test or live key');
  }
  const apply = process.argv.includes('--apply');
  const webhookUrl = arg('webhook-url');
  const mode = key.includes('_live_') ? 'live' : 'test';
  const stripe = new Stripe(key, { maxNetworkRetries: 2 });
  const out: string[] = [`STRIPE_MODE=${mode}`];

  console.log(`[stripe-setup] mode=${mode} apply=${apply}`);

  for (const p of PRODUCTS) {
    const found = await stripe.prices.list({ lookup_keys: [p.lookup], active: true, limit: 1 });
    let price = found.data[0];
    if (price) {
      const amountOk = price.unit_amount === p.cents && price.currency === 'usd';
      console.log(
        `  price ${p.lookup}: exists ${price.id}${amountOk ? '' : '  !! AMOUNT DIFFERS from catalog.ts'}`,
      );
    } else if (apply) {
      price = await stripe.prices.create({
        currency: 'usd',
        unit_amount: p.cents,
        lookup_key: p.lookup,
        tax_behavior: 'exclusive',
        ...('recurring' in p ? { recurring: { interval: 'month' as const } } : {}),
        product_data: { name: p.name },
      });
      console.log(`  price ${p.lookup}: created ${price.id}`);
    } else {
      console.log(`  price ${p.lookup}: would create (${p.cents} cents)`);
    }
    out.push(`${p.env}=${price?.id ?? '<created on --apply>'}`);
  }

  // Customer portal: cancel at period end, payment method + invoice history, no plan switching.
  const portalReturn = webhookUrl ? new URL('/account', webhookUrl).toString() : undefined;
  const features: Stripe.BillingPortal.ConfigurationCreateParams.Features = {
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
    customer_update: { enabled: true, allowed_updates: ['email', 'address', 'name'] },
    subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
    subscription_update: { enabled: false },
  };
  const configs = await stripe.billingPortal.configurations.list({ is_default: true, limit: 1 });
  if (apply) {
    const params = {
      business_profile: { headline: 'Manage your RECSY billing' },
      default_return_url: portalReturn,
      features,
    };
    const existing = configs.data[0];
    if (existing) await stripe.billingPortal.configurations.update(existing.id, params);
    else await stripe.billingPortal.configurations.create(params);
    console.log('  portal: configured (cancel at period end, no plan switching)');
  } else {
    console.log('  portal: would configure (cancel at period end, no plan switching)');
  }

  if (webhookUrl) {
    const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
    const existing = endpoints.data.find((e) => e.url === webhookUrl);
    if (existing) {
      if (apply) {
        await stripe.webhookEndpoints.update(existing.id, { enabled_events: WEBHOOK_EVENTS });
      }
      console.log(`  webhook: exists ${existing.id}; events ${apply ? 'synced' : 'would sync'}`);
      out.push(
        'STRIPE_WEBHOOK_SECRET=<reveal in dashboard: Developers > Webhooks > Signing secret>',
      );
    } else if (apply) {
      const created = await stripe.webhookEndpoints.create({
        url: webhookUrl,
        enabled_events: WEBHOOK_EVENTS,
      });
      console.log(`  webhook: created ${created.id}`);
      out.push(`STRIPE_WEBHOOK_SECRET=${created.secret}`);
    } else {
      console.log(`  webhook: would create ${webhookUrl} (${WEBHOOK_EVENTS.length} events)`);
    }
  } else {
    console.log(
      '  webhook: skipped (pass --webhook-url https://<prod-origin>/api/billing/webhook)',
    );
  }

  console.log('\nSet these in Vercel (Production) and, for reconciliation, GitHub secrets:');
  for (const line of out) console.log(`  ${line}`);
}

main().catch((err) => {
  console.error(`[stripe-setup] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
