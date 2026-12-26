import { buildAppModule } from '../../src/app.module';
import { readyToPay } from './support/booking-flow';
import { mailpitSearch, resetMongo } from './support/delivery';
import { createFlightFixture, type FlightFixture, resetDatabase } from './support/fixtures';
import { createTestApp, flushTestRedis, type TestContext } from './support/test-app';
import { signedInAgent } from './support/users';

const CRON_SECRET = 'cron-'.repeat(8);

/**
 * ASYNC_MODE=inline — how production runs on Vercel: no worker process and no queues. The API
 * drains the outbox itself after each request, running the same job handlers the worker would,
 * and an external cron calls /internal/maintenance for the periodic safety-net jobs.
 */
describe('Inline mode (API only, no worker)', () => {
  let ctx: TestContext;
  let fx: FlightFixture;

  beforeAll(async () => {
    process.env.ASYNC_MODE = 'inline';
    process.env.CRON_SECRET = CRON_SECRET;
    ctx = await createTestApp(buildAppModule('inline'));
    await resetDatabase(ctx.prisma);
    await flushTestRedis(ctx.redis);
    await resetMongo(ctx.app);
  }, 30_000);

  afterAll(async () => {
    delete process.env.ASYNC_MODE;
    delete process.env.CRON_SECRET;
    await ctx.app.close();
  });

  beforeEach(async () => {
    fx = await createFlightFixture(ctx.prisma).catch(async () => {
      await resetDatabase(ctx.prisma);
      return createFlightFixture(ctx.prisma);
    });
  });

  const waitFor = async <T>(fn: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 20_000) => {
    const start = Date.now();
    for (;;) {
      const v = await fn();
      if (done(v) || Date.now() - start > timeoutMs) return v;
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  it('registers no BullMQ queues', () => {
    expect(() => ctx.app.get('BullQueue_payments', { strict: false })).toThrow();
  });

  it('pays, confirms, issues the ticket, emails and notifies — without a worker', async () => {
    const a = await signedInAgent(ctx.app, 'Inline');
    const { reference, priceVersion } = await readyToPay(a, fx, ['2A']);
    const started = await a.pay(reference, priceVersion).expect(202);

    const booking = await waitFor(
      async () => (await a.agent.get(`/api/v1/bookings/${reference}`)).body,
      (b: { status: string; ticket: { status: string } | null }) =>
        b.status === 'CONFIRMED' && b.ticket?.status === 'ISSUED',
    );
    expect(booking).toMatchObject({
      status: 'CONFIRMED',
      payment: { paymentId: started.body.paymentId, status: 'SUCCEEDED' },
      ticket: { status: 'ISSUED' },
    });

    const notes = await waitFor(
      async () => (await a.agent.get('/api/v1/notifications')).body.data as { type: string }[],
      (d) => d.length >= 2,
    );
    expect(notes.map((n) => n.type).sort()).toEqual(['BOOKING_CONFIRMED', 'TICKET_READY']);

    const mail = await waitFor(
      () => mailpitSearch(reference),
      (r) => r.messages.length > 0,
    );
    expect(mail.messages).toHaveLength(1);

    // Every outbox event was delivered by the API itself.
    const pending = await ctx.prisma.outboxEvent.count({ where: { status: { not: 'PUBLISHED' } } });
    expect(pending).toBe(0);
  });

  describe('maintenance endpoint', () => {
    it('rejects a missing or wrong secret', async () => {
      const a = await signedInAgent(ctx.app, 'Cron');
      await a.agent.post('/api/v1/internal/maintenance').expect(401);
      await a.agent
        .post('/api/v1/internal/maintenance')
        .set('Authorization', `Bearer ${'x'.repeat(40)}`)
        .expect(401);
    });

    it('expires abandoned holds and notifies, like the worker schedulers would', async () => {
      const a = await signedInAgent(ctx.app, 'Sweep');
      const hold = await a
        .hold({
          flightId: fx.flightId,
          cabin: 'ECONOMY',
          passengers: { adults: 1, children: 0, infants: 0 },
          seats: ['2C'],
        })
        .expect(201);
      const reference = hold.body.reference as string;
      await ctx.prisma.$executeRaw`
        UPDATE flight_seats SET hold_expires_at = now() - interval '1 second'
         WHERE booking_id = (SELECT id FROM bookings WHERE reference = ${reference})`;
      await ctx.prisma.booking.update({
        where: { reference },
        data: { holdExpiresAt: new Date(Date.now() - 1000) },
      });

      const res = await a.agent
        .get('/api/v1/internal/maintenance') // Vercel Cron calls with GET
        .set('Authorization', `Bearer ${CRON_SECRET}`)
        .expect(200);
      expect(res.body).toMatchObject({
        mode: 'inline',
        results: { 'expire-holds': { expired: 1 } },
      });

      expect((await ctx.prisma.booking.findUniqueOrThrow({ where: { reference } })).status).toBe(
        'EXPIRED',
      );
      // The drain ran inside the cron request, so the notification already exists.
      const notes = (await a.agent.get('/api/v1/notifications')).body.data as { type: string }[];
      expect(notes.map((n) => n.type)).toEqual(['BOOKING_EXPIRED']);
    });
  });
});
