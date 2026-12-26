import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config';
import { PrismaService } from '../../../database/prisma.service';
import { fillSeatInventory, generateFlightSchedule } from './flight-schedule';

/** Flights that departed this long ago, and were never booked, are deleted. */
const KEEP_DEPARTED_DAYS = 2;
const PRUNE_BATCH = 200;

/**
 * Keeps the sample schedule rolling: flights always exist FLIGHT_SCHEDULE_DAYS ahead, and old
 * unbooked flights (mostly seat-inventory rows) are removed so a small hosted database never
 * fills up. Booked flights are kept for travellers' trip history.
 */
@Injectable()
export class FlightScheduleService {
  private readonly logger = new Logger(FlightScheduleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  async roll(): Promise<{ added: number; pruned: number }> {
    const added = await this.extend();
    const pruned = await this.prune();
    if (added || pruned) this.logger.log({ added, pruned }, 'Flight schedule rolled');
    return { added, pruned };
  }

  /**
   * Generates missing days — only when the horizon is a day short, so frequent calls are cheap —
   * and completes any flight still without seats (e.g. a run cut off by a timeout).
   */
  async extend(): Promise<number> {
    const days = this.config.get('FLIGHT_SCHEDULE_DAYS');
    const rows = await this.prisma.$queryRaw<{ enough: boolean }[]>`
      SELECT coalesce(max(departure_at) > now() + make_interval(days => ${days - 1}), false) AS enough
        FROM flights`;
    if (rows[0]?.enough) {
      await fillSeatInventory(this.prisma);
      return 0;
    }
    return (await generateFlightSchedule(this.prisma, days)).flights;
  }

  async prune(): Promise<number> {
    let total = 0;
    for (;;) {
      const removed = await this.prisma.$transaction(async (tx) => {
        const ids = (
          await tx.$queryRaw<{ id: string }[]>`
            SELECT f.id FROM flights f
             WHERE f.departure_at < now() - make_interval(days => ${KEEP_DEPARTED_DAYS})
               AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.flight_id = f.id)
             LIMIT ${PRUNE_BATCH}
             FOR UPDATE SKIP LOCKED`
        ).map((r) => r.id);
        if (!ids.length) return 0;
        await tx.flightSeat.deleteMany({ where: { flightId: { in: ids } } });
        await tx.flightFare.deleteMany({ where: { flightId: { in: ids } } });
        return (await tx.flight.deleteMany({ where: { id: { in: ids } } })).count;
      });
      total += removed;
      if (removed < PRUNE_BATCH) return total;
    }
  }
}
