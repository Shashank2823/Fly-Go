import { Module } from '@nestjs/common';
import { JobHandlersModule } from './job-handlers.module';
import { MaintenanceController } from './maintenance.controller';

/** HTTP entry point for the external maintenance cron (API process only). */
@Module({
  imports: [JobHandlersModule],
  controllers: [MaintenanceController],
})
export class MaintenanceModule {}
