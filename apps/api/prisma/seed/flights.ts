import type { PrismaClient } from '../../src/generated/prisma/client';
import { generateFlightSchedule } from '../../src/modules/flights/schedule/flight-schedule';

/** Three weeks of flights by default; FLIGHT_SCHEDULE_DAYS overrides (e.g. a small hosted DB). */
const DAYS_AHEAD = Number(process.env.FLIGHT_SCHEDULE_DAYS ?? 21);

export async function seedFlights(prisma: PrismaClient): Promise<void> {
  const r = await generateFlightSchedule(prisma, DAYS_AHEAD);
  console.log(
    `Seeded flights: ${r.flights} new (of ${r.planned} planned), ${r.fares} fares, ${r.seats} seats.`,
  );
}
