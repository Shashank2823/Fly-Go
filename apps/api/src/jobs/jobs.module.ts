import { type DynamicModule, Global, Module } from '@nestjs/common';
import { loadEnv } from '../config/load-env';
import type { Env } from '../config/env.schema';
import { QueuesModule } from '../queues/queues.module';
import { InlineJobDispatcher } from './inline-job-dispatcher';
import { JOB_DISPATCHER } from './job-dispatcher';
import { QueueJobDispatcher } from './queue-job-dispatcher';

export type AsyncMode = Env['ASYNC_MODE'];

/** ASYNC_MODE from the validated environment (also loads the local .env file). */
export const asyncModeFromEnv = (): AsyncMode => loadEnv().ASYNC_MODE;

/**
 * Binds JOB_DISPATCHER for the chosen ASYNC_MODE. Decided when the module graph is built, so
 * inline mode never registers BullMQ queues or opens their Redis connections.
 */
@Global()
@Module({})
export class JobsModule {
  static forRoot(mode: AsyncMode): DynamicModule {
    if (mode === 'inline') {
      return {
        module: JobsModule,
        providers: [
          InlineJobDispatcher,
          { provide: JOB_DISPATCHER, useExisting: InlineJobDispatcher },
        ],
        exports: [JOB_DISPATCHER, InlineJobDispatcher],
      };
    }
    return {
      module: JobsModule,
      imports: [QueuesModule],
      providers: [QueueJobDispatcher, { provide: JOB_DISPATCHER, useExisting: QueueJobDispatcher }],
      exports: [JOB_DISPATCHER, QueuesModule],
    };
  }
}
