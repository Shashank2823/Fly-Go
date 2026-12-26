import { Controller, Headers, HttpCode, HttpStatus, Logger, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public, SkipCsrf } from '../../common/auth/decorators';
import { AppError } from '../../common/errors/app-error';
import { AppConfig } from '../../config/app-config';
import { SkipRateLimit } from '../auth/rate-limit/rate-limit';
import { PaymentEventsService } from './payment-events.service';
import { StripePaymentProvider, toProviderEvent } from './providers/stripe-payment.provider';

/**
 * Stripe → FlyGo. The signature (Stripe-Signature over the raw body) is the only authentication:
 * a forged or replayed-and-altered request fails verification. The event is recorded in the
 * payment inbox (duplicates ignored) and acknowledged at once; applying it runs afterwards —
 * via the worker (queue mode) or the post-request outbox drain (inline mode).
 */
@ApiTags('payments')
@Public()
@SkipCsrf()
@SkipRateLimit()
@Controller('payments/webhooks')
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly config: AppConfig,
    private readonly stripe: StripePaymentProvider,
    private readonly events: PaymentEventsService,
  ) {}

  @Post('stripe')
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async stripeWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ): Promise<{ received: true; recorded?: boolean }> {
    if (this.config.get('PAYMENTS_PROVIDER') !== 'stripe')
      throw new AppError('NOT_FOUND', HttpStatus.NOT_FOUND, 'Not found');
    if (!signature || !req.rawBody)
      throw new AppError('INVALID_WEBHOOK', HttpStatus.BAD_REQUEST, 'Missing signature');

    let event;
    try {
      event = this.stripe.verifyWebhook(req.rawBody, signature);
    } catch {
      this.logger.warn('Rejected a Stripe webhook with an invalid signature');
      throw new AppError('INVALID_WEBHOOK', HttpStatus.BAD_REQUEST, 'Invalid signature');
    }

    const providerEvent = toProviderEvent(event);
    if (!providerEvent) return { received: true }; // an event type we don't act on
    const { recorded } = await this.events.ingest(providerEvent);
    this.logger.log({ eventId: event.id, type: event.type, recorded }, 'Stripe webhook recorded');
    return { received: true, recorded };
  }
}
