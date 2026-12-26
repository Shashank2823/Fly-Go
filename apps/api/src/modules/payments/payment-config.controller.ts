import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/decorators';
import { PAYMENT_PROVIDER, type PaymentProvider } from './providers/payment-provider';

/** Which gateway checkout should present. No secrets: the publishable key comes with each payment. */
@ApiTags('payments')
@Controller('payments')
export class PaymentConfigController {
  constructor(@Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider) {}

  @Public()
  @Get('config')
  config(): { provider: string; testMode: true } {
    // Both gateways are test-only here: the mock, or Stripe with test keys (live keys are refused).
    return { provider: this.provider.name, testMode: true };
  }
}
