import { seedReferenceData } from '../../prisma/seed/reference';
import { generateFlightSchedule } from '../../src/modules/flights/schedule/flight-schedule';
import { FlightScheduleService } from '../../src/modules/flights/schedule/flight-schedule.service';
import { createFlightFixture, resetDatabase } from './support/fixtures';
import { createTestApp, flushTestRedis, type TestContext } from './support/test-app';
import { signedInAgent } from './support/users';

/** The rolling sample schedule that keeps a long-lived demo stocked with flights. */
describe('Flight schedule (rolling window)', () => {
  let ctx: TestContext;
  let schedule: FlightScheduleService;

  beforeAll(async () => {
    ctx = await createTestApp();
    schedule = ctx.app.get(FlightScheduleService, { strict: false });
  });
  afterAll(() => ctx.app.close());
  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    await flushTestRedis(ctx.redis);
  });

  it('generates flights, fares and seats, and is idempotent', async () => {
    await seedReferenceData(ctx.prisma);
    const first = await generateFlightSchedule(ctx.prisma, 1);
    expect(first.flights).toBeGreaterThan(0);
    expect(first.flights).toBe(first.planned);
    expect(first.seats).toBeGreaterThan(first.flights * 100);

    const again = await generateFlightSchedule(ctx.prisma, 1);
    expect(again).toMatchObject({ flights: 0, fares: 0, seats: 0 });
  }, 60_000);

  it('does nothing while the horizon is far enough ahead', async () => {
    // Far-future flight: the window (21 days by default) is already covered.
    const fx = await createFlightFixture(ctx.prisma);
    await ctx.prisma.flight.update({
      where: { id: fx.otherFlightId },
      data: {
        departureAt: new Date(Date.now() + 40 * 86_400_000),
        arrivalAt: new Date(Date.now() + 40 * 86_400_000 + 7_800_000),
      },
    });
    expect(await schedule.extend()).toBe(0);
  });

  it('repairs flights left without seats by an interrupted run', async () => {
    const fx = await createFlightFixture(ctx.prisma);
    const seats = await ctx.prisma.flightSeat.count({ where: { flightId: fx.flightId } });
    await ctx.prisma.flightSeat.deleteMany({ where: { flightId: fx.flightId } });
    await ctx.prisma.flight.update({
      where: { id: fx.otherFlightId },
      data: {
        departureAt: new Date(Date.now() + 40 * 86_400_000),
        arrivalAt: new Date(Date.now() + 40 * 86_400_000 + 7_800_000),
      },
    });

    expect(await schedule.extend()).toBe(0); // horizon fine: no new days…
    expect(await ctx.prisma.flightSeat.count({ where: { flightId: fx.flightId } })).toBe(seats);
  });

  it('prunes departed flights nobody booked, and keeps booked ones', async () => {
    const fx = await createFlightFixture(ctx.prisma);
    const a = await signedInAgent(ctx.app, 'History');
    await a
      .hold({
        flightId: fx.flightId,
        cabin: 'ECONOMY',
        passengers: { adults: 1, children: 0, infants: 0 },
        seats: ['2A'],
      })
      .expect(201);
    // Both fixture flights "departed" three days ago.
    const past = new Date(Date.now() - 3 * 86_400_000);
    await ctx.prisma.flight.updateMany({
      data: { departureAt: past, arrivalAt: new Date(past.getTime() + 7_800_000) },
    });

    expect(await schedule.prune()).toBe(1);
    const left = await ctx.prisma.flight.findMany({ select: { id: true } });
    expect(left.map((f) => f.id)).toEqual([fx.flightId]);
    expect(await ctx.prisma.flightSeat.count({ where: { flightId: fx.otherFlightId } })).toBe(0);
  });
});
