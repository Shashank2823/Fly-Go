import { Module, type Type } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter';
import { LoggingModule } from './common/logging/logging.module';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { MongoModule } from './database/mongo.module';
import { CacheModule } from './infrastructure/cache/cache.module';
import { RedisModule } from './infrastructure/redis/redis.module';
import { AirportsModule } from './modules/airports/airports.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { FlightsModule } from './modules/flights/flights.module';
import { HealthModule } from './modules/health/health.module';
import { OutboxModule } from './modules/outbox/outbox.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { TicketsModule } from './modules/tickets/tickets.module';
import { StorageModule } from './infrastructure/storage/storage.module';
import { ReferenceModule } from './modules/reference/reference.module';
import { SeatInventoryModule } from './modules/seat-inventory/seat-inventory.module';
import { type AsyncMode, asyncModeFromEnv, JobsModule } from './jobs/jobs.module';
import { MaintenanceModule } from './jobs/maintenance.module';
import { OutboxFlushInterceptor } from './jobs/outbox-flush.interceptor';

/**
 * Root module of the HTTP API process, for a given ASYNC_MODE. In `inline` mode it also runs the
 * background jobs itself (no worker process). Tests build either variant explicitly.
 */
export function buildAppModule(mode: AsyncMode): Type {
  @Module({
    imports: [
      ConfigModule,
      LoggingModule,
      DatabaseModule,
      MongoModule,
      RedisModule,
      CacheModule,
      JobsModule.forRoot(mode),
      AuditModule,
      OutboxModule,
      AuthModule,
      ReferenceModule,
      AirportsModule,
      FlightsModule,
      SeatInventoryModule,
      BookingsModule,
      PaymentsModule,
      StorageModule,
      TicketsModule,
      NotificationsModule,
      HealthModule,
      MaintenanceModule,
    ],
    providers: [
      { provide: APP_FILTER, useClass: ProblemDetailsFilter },
      { provide: APP_INTERCEPTOR, useClass: OutboxFlushInterceptor },
    ],
  })
  class AppModule {}
  return AppModule;
}

/** The API module for this process's environment (ASYNC_MODE). */
export const AppModule = buildAppModule(asyncModeFromEnv());
