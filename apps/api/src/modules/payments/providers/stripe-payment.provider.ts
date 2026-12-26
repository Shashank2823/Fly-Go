import { Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { AppConfig } from '../../../config/app-config';
import type {
  ClientAction,
  CreatePaymentInput,
  CreatePaymentResult,
  PaymentProvider,
  ProviderEvent,
  ProviderPaymentState,
  ProviderPaymentStatus,
} from './payment-provider';

/** Stripe PaymentIntent status → ours. */
export function mapIntentStatus(status: Stripe.PaymentIntent.Status): ProviderPaymentStatus {
  switch (status) {
    case 'succeeded':
      return 'SUCCEEDED';
    case 'processing':
    case 'requires_capture':
      return 'PROCESSING';
    case 'canceled':
      return 'FAILED';
    default: // requires_payment_method | requires_confirmation | requires_action
      return 'REQUIRES_ACTION';
  }
}

const failureCodeOf = (pi: Stripe.PaymentIntent): string | undefined =>
  pi.status === 'canceled'
    ? (pi.cancellation_reason ?? 'canceled')
    : (pi.last_payment_error?.decline_code ?? pi.last_payment_error?.code ?? undefined);

/**
 * Translates a verified Stripe webhook event into our normalised ProviderEvent, or null for
 * event types we don't act on. Pure, so it is unit-tested without Stripe.
 */
export function toProviderEvent(event: Stripe.Event): ProviderEvent | null {
  const type =
    event.type === 'payment_intent.succeeded'
      ? 'payment.succeeded'
      : event.type === 'payment_intent.payment_failed' || event.type === 'payment_intent.canceled'
        ? 'payment.failed'
        : null;
  if (!type) return null;
  const pi = event.data.object as Stripe.PaymentIntent;
  return {
    provider: 'stripe',
    providerEventId: event.id,
    providerPaymentId: pi.id,
    paymentId: pi.metadata?.paymentId || undefined,
    type,
    failureCode: type === 'payment.failed' ? (failureCodeOf(pi) ?? 'payment_failed') : undefined,
    providerCreatedAt: new Date(event.created * 1000),
    source: 'WEBHOOK',
    // Only what's needed for auditing — no card or customer details.
    payload: {
      stripeEventType: event.type,
      amount: pi.amount,
      currency: pi.currency,
      livemode: event.livemode,
    },
  };
}

/**
 * Stripe, test mode only (config refuses live keys). Asynchronous like every gateway here:
 * createPayment opens a PaymentIntent (REQUIRES_ACTION); the browser collects the card with
 * Stripe's Payment Element and confirms it directly with Stripe — card data never reaches
 * FlyGo — and the outcome arrives as a signed webhook (StripeWebhookController).
 */
@Injectable()
export class StripePaymentProvider implements PaymentProvider {
  readonly name = 'stripe';
  private readonly logger = new Logger(StripePaymentProvider.name);
  private client: Stripe | null = null;

  constructor(private readonly config: AppConfig) {}

  /** Created on first use, so the mock-configured app never needs Stripe keys. */
  get stripe(): Stripe {
    this.client ??= new Stripe(this.config.get('STRIPE_SECRET_KEY')!, {
      maxNetworkRetries: 2,
      timeout: 15_000,
      appInfo: { name: 'FlyGo' },
    });
    return this.client;
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const pi = await this.stripe.paymentIntents.create(
      {
        amount: Number(input.amountMinor),
        currency: input.currency.toLowerCase(),
        automatic_payment_methods: { enabled: true },
        description: `FlyGo booking ${input.bookingReference}`,
        metadata: { paymentId: input.paymentId, bookingReference: input.bookingReference },
      },
      // The same submission can never open two intents (and never charge twice).
      { idempotencyKey: `flygo-pi-${input.idempotencyKey}` },
    );
    this.logger.log({ paymentId: input.paymentId, intent: pi.id }, 'Stripe PaymentIntent created');
    return {
      providerPaymentId: pi.id,
      status: mapIntentStatus(pi.status),
      failureCode: failureCodeOf(pi),
    };
  }

  async getPayment(providerPaymentId: string): Promise<ProviderPaymentState | null> {
    try {
      const pi = await this.stripe.paymentIntents.retrieve(providerPaymentId, {
        expand: ['latest_charge'],
      });
      const charge = pi.latest_charge as Stripe.Charge | null;
      return {
        providerPaymentId,
        status: charge?.refunded ? 'REFUNDED' : mapIntentStatus(pi.status),
        failureCode: failureCodeOf(pi),
      };
    } catch (err) {
      if ((err as { code?: string }).code === 'resource_missing') return null;
      throw err;
    }
  }

  async refund(providerPaymentId: string, amountMinor: bigint, idempotencyKey: string) {
    await this.stripe.refunds.create(
      { payment_intent: providerPaymentId, amount: Number(amountMinor) },
      { idempotencyKey: `flygo-${idempotencyKey}` },
    );
  }

  async clientAction(providerPaymentId: string): Promise<ClientAction | null> {
    const pi = await this.stripe.paymentIntents.retrieve(providerPaymentId);
    if (mapIntentStatus(pi.status) !== 'REQUIRES_ACTION' || !pi.client_secret) return null;
    return {
      type: 'stripe_payment_element',
      clientSecret: pi.client_secret,
      publishableKey: this.config.get('STRIPE_PUBLISHABLE_KEY')!,
    };
  }

  async cancel(providerPaymentId: string): Promise<boolean> {
    try {
      await this.stripe.paymentIntents.cancel(providerPaymentId, {
        cancellation_reason: 'abandoned',
      });
      return true;
    } catch (err) {
      // Already succeeded / processing / canceled: not ours to cancel any more.
      if ((err as { code?: string }).code === 'payment_intent_unexpected_state') return false;
      throw err;
    }
  }

  /** Verifies a webhook's signature against the raw body; throws if it isn't from Stripe. */
  verifyWebhook(rawBody: Buffer, signature: string): Stripe.Event {
    return this.stripe.webhooks.constructEvent(
      rawBody,
      signature,
      this.config.get('STRIPE_WEBHOOK_SECRET')!,
    );
  }
}
