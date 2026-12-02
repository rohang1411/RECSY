import { describe, expect, it } from 'vitest';
import type Stripe from 'stripe';
import { normalizeStripeEvent } from './stripe-provider';

const ev = (type: string, object: Record<string, unknown>): Stripe.Event =>
  ({ id: 'evt_1', type, livemode: false, created: 1_700_000_000, data: { object } }) as never;

describe('normalizeStripeEvent', () => {
  it('maps dispute events with dispute id, charge and status', () => {
    const n = normalizeStripeEvent(
      ev('charge.dispute.closed', {
        id: 'dp_1',
        charge: 'ch_1',
        payment_intent: 'pi_1',
        status: 'lost',
      }),
    );
    expect(n.refs).toMatchObject({ disputeId: 'dp_1', chargeId: 'ch_1', disputeStatus: 'lost' });
  });
  it('maps checkout sessions', () => {
    const n = normalizeStripeEvent(
      ev('checkout.session.completed', { id: 'cs_1', customer: 'cus_1', subscription: 'sub_1' }),
    );
    expect(n.refs).toMatchObject({
      checkoutId: 'cs_1',
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
    });
  });
  it('finds the subscription on both legacy and newer invoice layouts', () => {
    expect(
      normalizeStripeEvent(ev('invoice.paid', { id: 'in_1', subscription: 'sub_a' })).refs
        .subscriptionId,
    ).toBe('sub_a');
    expect(
      normalizeStripeEvent(
        ev('invoice.paid', {
          id: 'in_1',
          parent: { subscription_details: { subscription: 'sub_b' } },
        }),
      ).refs.subscriptionId,
    ).toBe('sub_b');
  });
  it('maps charge.refunded and subscription events by object id', () => {
    expect(normalizeStripeEvent(ev('charge.refunded', { id: 'ch_9' })).refs.chargeId).toBe('ch_9');
    expect(
      normalizeStripeEvent(ev('customer.subscription.updated', { id: 'sub_9' })).refs
        .subscriptionId,
    ).toBe('sub_9');
  });
  it('does not treat a non-dispute object as a dispute', () => {
    expect(
      normalizeStripeEvent(ev('charge.refunded', { id: 'ch_9', status: 'succeeded' })).refs
        .disputeStatus,
    ).toBeUndefined();
  });
});
