import { Module } from '@nestjs/common';
import { AppConfig } from '../../config/app-config';
import { BookingsModule } from '../bookings/bookings.module';
import { IdempotencyModule } from '../idempotency/idempotency.module';
import { PaymentEventsService } from './payment-events.service';
import { PaymentInitiationService } from './payment-initiation.service';
import { PaymentProcessingService } from './payment-processing.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentsController } from './payments.controller';
import { PaymentsRepository } from './payments.repository';
import { MockPaymentProvider } from './providers/mock-payment.provider';
import { PAYMENT_PROVIDER } from './providers/payment-provider';
import { StripePaymentProvider } from './providers/stripe-payment.provider';
import { StripeWebhookController } from './stripe-webhook.controller';
import { PaymentConfigController } from './payment-config.controller';

/**
 * Payments. PAYMENTS_PROVIDER picks the gateway behind the PaymentProvider port: the mock
 * (development, refused in production) or Stripe test mode, with its signed webhook.
 */
@Module({
  imports: [BookingsModule, IdempotencyModule],
  controllers: [PaymentsController, PaymentConfigController, StripeWebhookController],
  providers: [
    PaymentsRepository,
    PaymentInitiationService,
    PaymentProcessingService,
    PaymentEventsService,
    PaymentReconciliationService,
    MockPaymentProvider,
    StripePaymentProvider,
    {
      provide: PAYMENT_PROVIDER,
      inject: [AppConfig, MockPaymentProvider, StripePaymentProvider],
      useFactory: (config: AppConfig, mock: MockPaymentProvider, stripe: StripePaymentProvider) =>
        config.get('PAYMENTS_PROVIDER') === 'stripe' ? stripe : mock,
    },
  ],
  exports: [
    PaymentProcessingService,
    PaymentEventsService,
    PaymentReconciliationService,
    MockPaymentProvider,
    PaymentsRepository,
  ],
})
export class PaymentsModule {}
