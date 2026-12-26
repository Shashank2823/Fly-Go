import Stripe from 'stripe';
import request from 'supertest';
import { buildAppModule } from '../../src/app.module';
import { StripePaymentProvider } from '../../src/modules/payments/providers/stripe-payment.provider';
import { readyToPay } from './support/booking-flow';
import { resetMongo } from './support/delivery';
import { createFlightFixture, type FlightFixture, resetDatabase } from './support/fixtures';
import { createTestApp, flushTestRedis, type TestContext } from './support/test-app';
import { signedInAgent } from './support/users';

const WEBHOOK_SECRET = 'whsec_flygo_integration_test_secret';
const CRON_SECRET = 'cron-'.repeat(8);
const STRIPE_ENV = {
  ASYNC_MODE: 'inline',
  PAYMENTS_PROVIDER: 'stripe',
  STRIPE_SECRET_KEY: 'sk_test_flygo_integration',
  STRIPE_PUBLISHABLE_KEY: 'pk_test_flygo_integration',
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  CRON_SECRET,
};

/**
 * Stripe in production shape (inline mode). Our calls *to* Stripe's API are stubbed (no network
 * in tests); everything coming *from* Stripe is real: webhooks are signed with Stripe's own test
 * helper and verified by the real endpoint, then flow through inbox → apply → confirmation.
 */
describe('Stripe payments (inline mode)', () => {
  let ctx: TestContext;
  let fx: FlightFixture;
  let stripe: StripePaymentProvider;
  let intentSeq = 0;

  beforeAll(async () => {
    Object.assign(process.env, STRIPE_ENV);
    ctx = await createTestApp(buildAppModule('inline'));
    await resetDatabase(ctx.prisma);
    await flushTestRedis(ctx.redis);
    await resetMongo(ctx.app);
    stripe = ctx.app.get(StripePaymentProvider, { strict: false });
  }, 30_000);

  afterAll(async () => {
    for (const k of Object.keys(STRIPE_ENV)) delete process.env[k];
    await ctx.app.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    jest
      .spyOn(stripe, 'createPayment')
      .mockImplementation(() =>
        Promise.resolve({ providerPaymentId: `pi_test_${++intentSeq}`, status: 'REQUIRES_ACTION' }),
      );
    jest.spyOn(stripe, 'clientAction').mockImplementation((id) =>
      Promise.resolve({
        type: 'stripe_payment_element',
        clientSecret: `${id}_secret_abc`,
        publishableKey: STRIPE_ENV.STRIPE_PUBLISHABLE_KEY,
      }),
    );
    fx = await createFlightFixture(ctx.prisma).catch(async () => {
      await resetDatabase(ctx.prisma);
      return createFlightFixture(ctx.prisma);
    });
  });

  const waitFor = async <T>(fn: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 15_000) => {
    const start = Date.now();
    for (;;) {
      const v = await fn();
      if (done(v) || Date.now() - start > timeoutMs) return v;
      await new Promise((r) => setTimeout(r, 150));
    }
  };

  const postWebhook = (payload: string, signature: string) =>
    request(ctx.app.getHttpServer())
      .post('/api/v1/payments/webhooks/stripe')
      .set('Stripe-Signature', signature)
      .set('Content-Type', 'application/json')
      .send(payload);

  /** Signs a Stripe event exactly as Stripe does, and posts it to the webhook endpoint. */
  const deliver = (type: string, intent: Record<string, unknown>, id = `evt_${Date.now()}`) => {
    const payload = JSON.stringify({
      id,
      object: 'event',
      type,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object: { object: 'payment_intent', currency: 'inr', ...intent } },
    });
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    return postWebhook(payload, header);
  };

  /** Pays up to the point where Stripe's card form would be shown. */
  const startStripePayment = async (name: string) => {
    const a = await signedInAgent(ctx.app, name);
    const { reference, priceVersion } = await readyToPay(a, fx, ['2A']);
    const started = await a.pay(reference, priceVersion).expect(202);
    const paymentId = started.body.paymentId as string;
    const status = await waitFor(
      async () => (await a.agent.get(`/api/v1/bookings/${reference}/payments/${paymentId}`)).body,
      (s: { status: string }) => s.status === 'REQUIRES_ACTION',
    );
    const row = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    return { a, reference, paymentId, status, intentId: row.providerPaymentId! };
  };

  it('hands the browser a client secret while the card form is open', async () => {
    const { status, intentId } = await startStripePayment('Card');
    expect(status).toMatchObject({
      status: 'REQUIRES_ACTION',
      bookingStatus: 'PAYMENT_PENDING',
      action: {
        type: 'stripe_payment_element',
        clientSecret: `${intentId}_secret_abc`,
        publishableKey: 'pk_test_flygo_integration',
      },
    });
    expect(
      (await ctx.prisma.payment.findFirstOrThrow({ where: { providerPaymentId: intentId } }))
        .provider,
    ).toBe('stripe');
  });

  it('confirms the booking when the signed success webhook arrives (and only once)', async () => {
    const { a, reference, paymentId, intentId } = await startStripePayment('Paid');
    const intent = { id: intentId, status: 'succeeded', amount: 1, metadata: { paymentId } };

    await deliver('payment_intent.succeeded', intent, 'evt_success_1')
      .expect(200)
      .expect({ received: true, recorded: true });
    // Stripe retries deliveries: the duplicate is recognised and ignored.
    await deliver('payment_intent.succeeded', intent, 'evt_success_1')
      .expect(200)
      .expect({ received: true, recorded: false });

    const booking = await waitFor(
      async () => (await a.agent.get(`/api/v1/bookings/${reference}`)).body,
      (b: { status: string; ticket: { status: string } | null }) =>
        b.status === 'CONFIRMED' && b.ticket?.status === 'ISSUED',
    );
    expect(booking).toMatchObject({ status: 'CONFIRMED', payment: { status: 'SUCCEEDED' } });
    expect(
      await ctx.prisma.paymentEvent.count({ where: { providerEventId: 'evt_success_1' } }),
    ).toBe(1);
  });

  it('returns the booking to PENDING on a declined card, so the traveller can retry', async () => {
    const { a, reference, paymentId, intentId } = await startStripePayment('Declined');
    await deliver('payment_intent.payment_failed', {
      id: intentId,
      status: 'requires_payment_method',
      amount: 1,
      metadata: { paymentId },
      last_payment_error: { code: 'card_declined', decline_code: 'generic_decline' },
    }).expect(200);

    const status = await waitFor(
      async () => (await a.agent.get(`/api/v1/bookings/${reference}/payments/${paymentId}`)).body,
      (s: { status: string }) => s.status === 'FAILED',
    );
    expect(status).toMatchObject({
      status: 'FAILED',
      failureCode: 'generic_decline',
      bookingStatus: 'PENDING',
      action: null,
    });
  });

  it('rejects a webhook with a forged signature', async () => {
    const payload = JSON.stringify({ id: 'evt_forged', type: 'payment_intent.succeeded' });
    await postWebhook(payload, 't=1,v1=deadbeef').expect(400);
    expect(await ctx.prisma.paymentEvent.count({ where: { providerEventId: 'evt_forged' } })).toBe(
      0,
    );
  });

  it('cancels a card form abandoned past the payment hold and releases the seats', async () => {
    const cancel = jest.spyOn(stripe, 'cancel').mockResolvedValue(true);
    const { reference, paymentId, intentId } = await startStripePayment('Abandoned');
    const old = new Date(Date.now() - 60 * 60_000);
    await ctx.prisma
      .$executeRaw`UPDATE payments SET updated_at = ${old} WHERE id = ${paymentId}::uuid`;
    await ctx.prisma.$executeRaw`
      UPDATE flight_seats SET hold_expires_at = now() - interval '1 second'
       WHERE booking_id = (SELECT id FROM bookings WHERE reference = ${reference})`;
    await ctx.prisma.booking.update({
      where: { reference },
      data: { holdExpiresAt: new Date(Date.now() - 1000) },
    });

    const res = await request(ctx.app.getHttpServer())
      .post('/api/v1/internal/maintenance')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .expect(200);

    expect(cancel).toHaveBeenCalledWith(intentId);
    expect(res.body.results['reconcile-payments']).toMatchObject({ abandoned: 1 });
    expect(res.body.results['expire-holds']).toMatchObject({ expired: 1 });
    const payment = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment).toMatchObject({ status: 'FAILED', failureCode: 'abandoned' });
    expect((await ctx.prisma.booking.findUniqueOrThrow({ where: { reference } })).status).toBe(
      'EXPIRED',
    );
  });
});
