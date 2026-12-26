import { Module } from '@nestjs/common';
import { EmailModule } from '../modules/email/email.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { PaymentsModule } from '../modules/payments/payments.module';
import { SeatInventoryModule } from '../modules/seat-inventory/seat-inventory.module';
import { TicketsModule } from '../modules/tickets/tickets.module';
import { FlightScheduleService } from '../modules/flights/schedule/flight-schedule.service';
import { DeliveryReconciliationService } from '../queues/reconciliation/delivery-reconciliation.service';
import { JobHandlers } from './job-handlers.service';

/** Everything a background job can do. Imported by the worker, and by the API in inline mode. */
@Module({
  imports: [PaymentsModule, SeatInventoryModule, TicketsModule, EmailModule, NotificationsModule],
  providers: [JobHandlers, DeliveryReconciliationService, FlightScheduleService],
  exports: [JobHandlers],
})
export class JobHandlersModule {}
