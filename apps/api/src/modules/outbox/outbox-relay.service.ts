import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { JOB_DISPATCHER, type JobDispatcher } from '../../jobs/job-dispatcher';
import { OUTBOX_ROUTES } from './outbox-routes';

const BATCH = 100;
const MAX_ATTEMPTS = 20;
/** A claimed batch is invisible to other relays for this long (covers slow inline handlers). */
const LEASE_SECONDS = 300;

interface ClaimedEvent {
  id: string;
  event_type: string;
  payload: Record<string, unknown>;
  correlation_id: string | null;
  attempts: number;
  created_at: Date;
}

/**
 * Transactional-outbox relay (docs §12.1): delivers committed domain events to the job
 * dispatcher — BullMQ queues (queue mode) or the handlers themselves (inline mode).
 *
 * At-least-once. A batch is claimed with a short transaction that leases the rows (pushes
 * `available_at` forward, SKIP LOCKED so concurrent relays never claim the same rows); delivery
 * then happens outside any transaction, so slow handlers never hold row locks. If the process
 * dies mid-delivery the lease simply runs out and the events are delivered again — the
 * deterministic jobId `<eventId>-<job>` and idempotent handlers make that safe.
 */
@Injectable()
export class OutboxRelayService {
  private readonly logger = new Logger(OutboxRelayService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(JOB_DISPATCHER) private readonly dispatcher: JobDispatcher,
  ) {}

  /** Delivers one batch; returns how many events it claimed. */
  async relayPending(): Promise<number> {
    const claimed = await this.prisma.$queryRaw<ClaimedEvent[]>`
      UPDATE outbox_events o
         SET available_at = now() + make_interval(secs => ${LEASE_SECONDS})
        FROM (SELECT id FROM outbox_events
               WHERE status = 'PENDING' AND available_at <= now()
               ORDER BY created_at
               LIMIT ${BATCH}
               FOR UPDATE SKIP LOCKED) c
       WHERE o.id = c.id
      RETURNING o.id, o.event_type, o.payload, o.correlation_id, o.attempts, o.created_at`;
    claimed.sort((a, b) => a.created_at.getTime() - b.created_at.getTime());

    for (const e of claimed) {
      const failures: string[] = [];
      // Every route is attempted even if one fails: an email outage must not hold up the ticket.
      for (const route of OUTBOX_ROUTES[e.event_type] ?? []) {
        try {
          await this.dispatcher.dispatch({
            queue: route.queue,
            name: route.job,
            data: { ...e.payload, ...route.data, eventId: e.id, correlationId: e.correlation_id },
            jobId: `${e.id}-${route.job}`,
          });
        } catch (err) {
          failures.push(`${route.job}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (!failures.length) {
        await this.prisma.outboxEvent.updateMany({
          where: { id: e.id, status: 'PENDING' },
          data: { status: 'PUBLISHED', publishedAt: new Date(), lastError: null },
        });
        continue;
      }
      const attempts = e.attempts + 1;
      await this.prisma.outboxEvent.updateMany({
        where: { id: e.id, status: 'PENDING' },
        data: {
          attempts,
          lastError: failures.join('; ').slice(0, 500),
          status: attempts >= MAX_ATTEMPTS ? 'DEAD' : 'PENDING',
          availableAt: new Date(Date.now() + Math.min(60_000, 1_000 * 2 ** attempts)),
        },
      });
      this.logger.error(
        { eventId: e.id, eventType: e.event_type, attempts, failures },
        'Outbox delivery failed',
      );
    }
    return claimed.length;
  }
}
