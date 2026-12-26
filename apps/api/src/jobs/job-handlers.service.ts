import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import type { NotificationType } from '../database/mongo/collections';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.module';
import { PermanentEmailError } from '../modules/email/email-transport';
import { EmailService } from '../modules/email/email.service';
import { FlightScheduleService } from '../modules/flights/schedule/flight-schedule.service';
import { NotificationsService } from '../modules/notifications/notifications.service';
import { OutboxRelayService } from '../modules/outbox/outbox-relay.service';
import { PaymentEventsService } from '../modules/payments/payment-events.service';
import { PaymentProcessingService } from '../modules/payments/payment-processing.service';
import { PaymentReconciliationService } from '../modules/payments/payment-reconciliation.service';
import { MockPaymentProvider } from '../modules/payments/providers/mock-payment.provider';
import type { ProviderEvent } from '../modules/payments/providers/payment-provider';
import { HoldExpiryService } from '../modules/seat-inventory/hold-expiry.service';
import { TicketsService } from '../modules/tickets/tickets.service';
import {
  EmailJob,
  MaintenanceJob,
  NotificationsJob,
  PaymentsJob,
  TicketsJob,
  WORKER_HEARTBEAT_KEY,
} from '../queues/queue-names';
import { DeliveryReconciliationService } from '../queues/reconciliation/delivery-reconciliation.service';
import type { JobData } from './job-dispatcher';

/** Retrying can never help (bad input, unknown job, permanent provider rejection). */
export class PermanentJobError extends Error {}

export interface RunOptions {
  /** Last attempt of a queued job: lets the email step record a final FAILED state. */
  finalAttempt?: boolean;
}

const need = (data: JobData, key: string): string => {
  const v = data[key];
  if (typeof v !== 'string' || !v) throw new PermanentJobError(`${key} missing`);
  return v;
};

/**
 * The one place that maps a job name to the domain service doing the work. Used by the BullMQ
 * processors (queue mode) and by the inline dispatcher (inline mode), so both modes run exactly
 * the same code. Every handler is idempotent: running a job twice is always safe.
 */
@Injectable()
export class JobHandlers {
  private readonly logger = new Logger(JobHandlers.name);

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly holdExpiry: HoldExpiryService,
    private readonly outboxRelay: OutboxRelayService,
    private readonly paymentReconciliation: PaymentReconciliationService,
    private readonly delivery: DeliveryReconciliationService,
    private readonly processing: PaymentProcessingService,
    private readonly paymentEvents: PaymentEventsService,
    private readonly mockProvider: MockPaymentProvider,
    private readonly tickets: TicketsService,
    private readonly email: EmailService,
    private readonly notifications: NotificationsService,
    private readonly schedule: FlightScheduleService,
  ) {}

  async run(name: string, data: JobData, opts: RunOptions = {}): Promise<unknown> {
    switch (name) {
      // ── maintenance ──────────────────────────────────────────────────────────────
      case MaintenanceJob.WorkerHeartbeat:
        // Written by a job (not a timer) so it proves the whole scheduler → queue → worker path.
        await this.redis.set(WORKER_HEARTBEAT_KEY, new Date().toISOString(), 'EX', 120);
        return 'ok';
      case MaintenanceJob.ExpireHolds:
        return { expired: await this.holdExpiry.expireAbandonedHolds() };
      case MaintenanceJob.OutboxRelay:
        return { relayed: await this.outboxRelay.relayPending() };
      case MaintenanceJob.ReconcilePayments:
        return this.paymentReconciliation.reconcile();
      case MaintenanceJob.ReconcileTickets:
        return { requeued: await this.delivery.reconcileTickets() };
      case MaintenanceJob.RetryEmails:
        return { requeued: await this.delivery.retryEmails() };
      case MaintenanceJob.RollFlightSchedule:
        return this.schedule.roll();

      // ── payments ─────────────────────────────────────────────────────────────────
      case PaymentsJob.SubmitPayment:
        return this.processing.submit(need(data, 'paymentId'));
      case PaymentsJob.ApplyPaymentEvent:
        return this.processing.applyEvent(need(data, 'paymentEventId'));
      case PaymentsJob.RefundPayment:
        this.logger.warn({ paymentId: data.paymentId }, 'Refunding payment');
        return this.processing.refund(need(data, 'paymentId'));
      case PaymentsJob.MockProviderEvent: {
        // The mock gateway "calling our webhook": settle its ledger, then ingest like a real webhook.
        const e = data as unknown as ProviderEvent & { providerCreatedAt?: string };
        await this.mockProvider.settle(
          e.providerPaymentId,
          e.type === 'payment.succeeded' ? 'SUCCEEDED' : 'FAILED',
        );
        return this.paymentEvents.ingest({
          ...e,
          providerCreatedAt: e.providerCreatedAt ? new Date(e.providerCreatedAt) : undefined,
        });
      }

      // ── delivery ─────────────────────────────────────────────────────────────────
      case TicketsJob.GenerateTicket: {
        const outcome = await this.tickets.generate(need(data, 'bookingId'));
        // Another run holds a fresh claim: retry later rather than report success.
        if (outcome === 'IN_PROGRESS') throw new Error('Ticket generation already in progress');
        return outcome;
      }
      case EmailJob.SendBookingConfirmation:
        try {
          const outcome = await this.email.sendBookingConfirmation(
            need(data, 'bookingId'),
            opts.finalAttempt ?? false,
          );
          if (outcome === 'IN_PROGRESS') throw new Error('Email is being sent by another run');
          return outcome;
        } catch (err) {
          if (err instanceof PermanentEmailError) throw new PermanentJobError(err.message);
          throw err;
        }
      case NotificationsJob.CreateNotification:
        return this.notifications.create({
          type: need(data, 'notificationType') as NotificationType,
          userId: need(data, 'userId'),
          reference: typeof data.reference === 'string' ? data.reference : null,
          eventId: need(data, 'eventId'),
        });

      default:
        throw new PermanentJobError(`Unknown job: ${name}`);
    }
  }
}
