# Stripe Go-Live Guide

Everything in code is built and tested; the steps below need the account owner's hands
(dashboard access, secrets, live-mode activation). Work top to bottom. Stage names (S4/S5/S6)
refer to `readiness-checklist.md`.

## What the code already guarantees

- Hosted Checkout only (no card data or Stripe.js on RECSY pages), Billing Portal for self-service.
- `POST /api/billing/webhook`: signature verified (supports comma-separated secrets for rotation,
  300 s tolerance), live/test mismatch dropped, event inbox with `received -> processing ->
processed/failed` state machine, ledger idempotency keys as the real guard, 409 while another
  worker holds an event so Stripe retries.
- Fulfilment trusts only our catalogue, keyed by the Stripe price id in the session line items.
- Refunds and disputes claw back credits and place a billing hold; `charge.dispute.closed` only acts
  on `won` or `lost`.
- `pnpm billing:reconcile` (GitHub Actions, every 30 min) heals dropped webhooks.
- Boot fails closed (`src/lib/billing-env.ts`) when `BILLING_ENABLED=true` and any Stripe variable is
  missing, malformed, duplicated, or when `STRIPE_MODE` disagrees with the key prefix.

## Owner gates (cannot be automated)

| #   | Gate                                                                                                                          | Where                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| G1  | Activate the Stripe account (business details, bank account, identity) for live mode                                          | Stripe Dashboard               |
| G2  | Create a **restricted** key per mode (see permissions below) and keep it out of the repo                                      | Stripe > Developers > API keys |
| G3  | Run `pnpm stripe:setup` with your key to create products, prices, portal config, webhook                                      | your terminal                  |
| G4  | Paste the printed variables into Vercel (Production) and GitHub secrets                                                       | Vercel / GitHub                |
| G5  | Decide tax: enable Stripe Tax and register where required, then set `STRIPE_AUTOMATIC_TAX=true` (or use a merchant of record) | Stripe > Tax                   |
| G6  | Enable Stripe's customer receipt emails and set statement descriptor/support details                                          | Stripe > Settings              |
| G7  | Replace `LEGAL_PLACEHOLDER` text (`pnpm check:legal`) and confirm refund policy                                               | repo `src/content/legal`       |

Restricted key permissions (Write unless noted): Checkout Sessions, Customers, Customer portal;
Read: Subscriptions, Invoices, Charges, PaymentIntents, Refunds, Disputes, Events, Prices.

## Step by step

### 1. Test mode (S4)

```bash
STRIPE_SECRET_KEY=rk_test_... pnpm stripe:setup --webhook-url https://<prod-origin>/api/billing/webhook          # dry run
STRIPE_SECRET_KEY=rk_test_... pnpm stripe:setup --webhook-url https://<prod-origin>/api/billing/webhook --apply
```

Set in Vercel: `BILLING_ENABLED=true`, `BILLING_PROVIDER=stripe`, `STRIPE_MODE=test`,
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (printed once at creation; otherwise reveal it in
Developers > Webhooks), `STRIPE_PRICE_PACK_S`, `STRIPE_PRICE_PACK_M`, `STRIPE_PRICE_PRO_MONTHLY`,
`BILLING_ALLOWLIST_EMAILS=<your email>`, and `NEXT_PUBLIC_SITE_URL=https://<prod-origin>`.
Redeploy, then execute the test matrix:

- [ ] Buy each pack with `4242 4242 4242 4242`; credits appear exactly once.
- [ ] Replay the webhook from the dashboard (Resend): no double credit.
- [ ] 3-D Secure card `4000 0025 0000 3155`, declined card `4000 0000 0000 9995`.
- [ ] Subscribe to Pro; open the portal; cancel at period end; entitlement runs to period end.
- [ ] Dashboard refund of a pack: credits reversed, order `refunded`.
- [ ] Simulate a dispute (`4000 0000 0000 0259`): hold set, credits reversed; close as won/lost.
- [ ] Stop the endpoint, pay, then run `pnpm billing:reconcile`: credits are healed.
- [ ] A signature-less POST to the webhook returns 400; no body in logs.

### 2. Live mode (S5)

Repeat step 1 with live keys (`STRIPE_MODE=live`; the boot check rejects a test key with live mode).
Add `STRIPE_SECRET_KEY` (and `STRIPE_MODE=live`) to GitHub Actions secrets so
`billing-reconcile.yml` runs against live data. Keep `BILLING_ALLOWLIST_EMAILS` set, complete
10 live purchases and one drilled refund, then clear the allowlist (S6).

### 3. Rotation and rollback

- Webhook secret: add the new `whsec_` after the old one (`new,old`), redeploy, delete the old
  endpoint secret in Stripe, then drop the old value. Zero downtime.
- API key: roll in Stripe, update Vercel + GitHub, redeploy.
- Emergency stop: set `BILLING_ENABLED=false` and redeploy. New checkouts are refused; free usage
  and existing credits are unaffected. The webhook route keeps verifying and fulfilling events for
  purchases already in flight, so do not delete the endpoint.

See also `docs/runbooks/02-webhooks-failing.md`, `06-secrets-rotation.md`, `09-duplicate-subscription.md`,
`10-dispute-received.md`.
