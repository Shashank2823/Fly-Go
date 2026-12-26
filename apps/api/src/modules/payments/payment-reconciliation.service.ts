import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../config/app-config';
import { PrismaService } from '../../database/prisma.service';
import { JOB_DISPATCHER, type JobDispatcher } from '../../jobs/job-dispatcher';
import { PaymentsJob, QueueName } from '../../queues/queue-names';
import { PaymentEventsService } from './payment-events.service';
import { PAYMENT_PROVIDER, type PaymentProvider } from './providers/payment-provider';

const NOT_SUBMITTED_AFTER_MS = 60_000;
const PROCESSING_TOO_LONG_MS = 3 * 60_000;

/**
 * Safety net for lost work (docs §11.4): payments never sent to the provider are re-queued,
 * and payments stuck in PROCESSING are resolved by asking the provider directly. Findings go
 * through the normal event inbox, so the apply step stays the single place that changes state.
 */
@Injectable()
export class PaymentReconciliationService {
  private readonly logger = new Logger(PaymentReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: PaymentEventsService,
    @Inject(JOB_DISPATCHER) private readonly jobs: JobDispatcher,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly config: AppConfig,
  ) {}

  async reconcile(): Promise<{ resubmitted: number; resolved: number; abandoned: number }> {
    const now = Date.now();
    let resubmitted = 0;
    let resolved = 0;
    let abandoned = 0;

    const unsent = await this.prisma.payment.findMany({
      where: {
        status: 'INITIATED',
        providerPaymentId: null,
        createdAt: { lt: new Date(now - NOT_SUBMITTED_AFTER_MS) },
      },
      take: 100,
    });
    for (const p of unsent) {
      await this.jobs.dispatch({
        queue: QueueName.Payments,
        name: PaymentsJob.SubmitPayment,
        data: { paymentId: p.id },
        jobId: `reconcile-${p.id}-${Math.floor(now / 60_000)}`,
      });
      resubmitted++;
    }

    const stuck = await this.prisma.payment.findMany({
      where: {
        status: 'PROCESSING',
        provider: this.provider.name,
        providerPaymentId: { not: null },
        updatedAt: { lt: new Date(now - PROCESSING_TOO_LONG_MS) },
      },
      take: 100,
    });
    for (const p of stuck) {
      const state = await this.provider.getPayment(p.providerPaymentId!);
      if (state?.status !== 'SUCCEEDED' && state?.status !== 'FAILED') continue;
      const { recorded } = await this.events.ingest({
        provider: this.provider.name,
        providerEventId: `reconcile_${p.providerPaymentId}_${state.status.toLowerCase()}`,
        providerPaymentId: p.providerPaymentId!,
        paymentId: p.id,
        type: state.status === 'SUCCEEDED' ? 'payment.succeeded' : 'payment.failed',
        failureCode: state.failureCode,
        source: 'RECONCILIATION',
        payload: { reconciledAt: new Date(now).toISOString() },
      });
      if (recorded) resolved++;
    }

    // Waiting for the traveller (e.g. Stripe's card form left open) beyond the payment hold:
    // cancel it at the provider so it can't be paid later, and record the failure — the booking
    // returns to PENDING and the hold sweeper releases its seats.
    const waiting = await this.prisma.payment.findMany({
      where: {
        status: 'REQUIRES_ACTION',
        provider: this.provider.name,
        providerPaymentId: { not: null },
        updatedAt: { lt: new Date(now - this.config.get('PAYMENT_HOLD_TTL_SECONDS') * 1000) },
      },
      take: 100,
    });
    for (const p of waiting) {
      const id = p.providerPaymentId!;
      if (this.provider.cancel && (await this.provider.cancel(id))) {
        const { recorded } = await this.events.ingest({
          provider: this.provider.name,
          providerEventId: `reconcile_${id}_abandoned`,
          providerPaymentId: id,
          paymentId: p.id,
          type: 'payment.failed',
          failureCode: 'abandoned',
          source: 'RECONCILIATION',
          payload: { reconciledAt: new Date(now).toISOString() },
        });
        if (recorded) abandoned++;
        continue;
      }
      // Not cancellable any more: it succeeded or failed in the meantime — the provider decides.
      const state = await this.provider.getPayment(id);
      if (state?.status !== 'SUCCEEDED' && state?.status !== 'FAILED') continue;
      const { recorded } = await this.events.ingest({
        provider: this.provider.name,
        providerEventId: `reconcile_${id}_${state.status.toLowerCase()}`,
        providerPaymentId: id,
        paymentId: p.id,
        type: state.status === 'SUCCEEDED' ? 'payment.succeeded' : 'payment.failed',
        failureCode: state.failureCode,
        source: 'RECONCILIATION',
        payload: { reconciledAt: new Date(now).toISOString() },
      });
      if (recorded) resolved++;
    }

    if (resubmitted || resolved || abandoned)
      this.logger.warn({ resubmitted, resolved, abandoned }, 'Payment reconciliation acted');
    return { resubmitted, resolved, abandoned };
  }
}
