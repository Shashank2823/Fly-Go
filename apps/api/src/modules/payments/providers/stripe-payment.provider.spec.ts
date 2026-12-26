import type Stripe from 'stripe';
import { mapIntentStatus, toProviderEvent } from './stripe-payment.provider';

const intent = (over: Partial<Stripe.PaymentIntent> = {}) =>
  ({
    id: 'pi_123',
    object: 'payment_intent',
    amount: 512_345,
    currency: 'inr',
    status: 'succeeded',
    metadata: { paymentId: '0190aaaa-0000-7000-8000-000000000001', bookingReference: 'ABC234' },
    last_payment_error: null,
    cancellation_reason: null,
    ...over,
  }) as Stripe.PaymentIntent;

const event = (type: string, pi: Stripe.PaymentIntent) =>
  ({
    id: 'evt_1',
    type,
    created: 1_800_000_000,
    livemode: false,
    data: { object: pi },
  }) as unknown as Stripe.Event;

describe('mapIntentStatus', () => {
  it.each([
    ['succeeded', 'SUCCEEDED'],
    ['processing', 'PROCESSING'],
    ['requires_capture', 'PROCESSING'],
    ['canceled', 'FAILED'],
    ['requires_payment_method', 'REQUIRES_ACTION'],
    ['requires_confirmation', 'REQUIRES_ACTION'],
    ['requires_action', 'REQUIRES_ACTION'],
  ] as const)('%s → %s', (stripe, ours) => {
    expect(mapIntentStatus(stripe)).toBe(ours);
  });
});

describe('toProviderEvent', () => {
  it('maps a success and carries our payment id from the metadata', () => {
    expect(toProviderEvent(event('payment_intent.succeeded', intent()))).toEqual({
      provider: 'stripe',
      providerEventId: 'evt_1',
      providerPaymentId: 'pi_123',
      paymentId: '0190aaaa-0000-7000-8000-000000000001',
      type: 'payment.succeeded',
      failureCode: undefined,
      providerCreatedAt: new Date(1_800_000_000_000),
      source: 'WEBHOOK',
      payload: {
        stripeEventType: 'payment_intent.succeeded',
        amount: 512_345,
        currency: 'inr',
        livemode: false,
      },
    });
  });

  it('uses the decline code of a failed payment', () => {
    const pi = intent({
      status: 'requires_payment_method',
      last_payment_error: { decline_code: 'insufficient_funds', code: 'card_declined' } as never,
    });
    expect(toProviderEvent(event('payment_intent.payment_failed', pi))).toMatchObject({
      type: 'payment.failed',
      failureCode: 'insufficient_funds',
    });
  });

  it('treats a cancellation as a failure', () => {
    const pi = intent({ status: 'canceled', cancellation_reason: 'abandoned' });
    expect(toProviderEvent(event('payment_intent.canceled', pi))).toMatchObject({
      type: 'payment.failed',
      failureCode: 'abandoned',
    });
  });

  it('ignores event types FlyGo does not act on', () => {
    expect(toProviderEvent(event('payment_intent.created', intent()))).toBeNull();
    expect(toProviderEvent(event('charge.succeeded', intent()))).toBeNull();
  });
});
