import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OutboxRelayService } from '../modules/outbox/outbox-relay.service';
import { runInBackground } from './background';
import type { JobDispatcher, JobRequest } from './job-dispatcher';
import { JobHandlers } from './job-handlers.service';

/** Upper bound on relay rounds per drain (each round may create events for the next). */
const MAX_ROUNDS = 25;

/**
 * ASYNC_MODE=inline: no queues and no worker. A dispatched job runs immediately in this process,
 * through the same JobHandlers the worker uses. Outbox events are drained right after the request
 * that wrote them (see OutboxFlushInterceptor), in the background so the response isn't delayed;
 * the maintenance cron drains whatever a crashed or timed-out run left behind.
 */
@Injectable()
export class InlineJobDispatcher implements JobDispatcher, OnModuleInit {
  readonly mode = 'inline' as const;
  private readonly logger = new Logger(InlineJobDispatcher.name);
  private handlers!: JobHandlers;
  private relay!: OutboxRelayService;
  private draining: Promise<void> | null = null;
  private again = false;

  constructor(private readonly moduleRef: ModuleRef) {}

  // Resolved lazily: the handlers and the relay themselves depend on this dispatcher.
  onModuleInit(): void {
    this.handlers = this.moduleRef.get(JobHandlers, { strict: false });
    this.relay = this.moduleRef.get(OutboxRelayService, { strict: false });
  }

  async dispatch(job: JobRequest): Promise<void> {
    if (job.delayMs) {
      // Only the mock gateway delays work. The wait is part of the background promise, so a
      // serverless host keeps the function alive for it (a bare timer could be frozen).
      const delay = job.delayMs;
      runInBackground(
        new Promise((resolve) => setTimeout(resolve, delay))
          .then(() => this.handlers.run(job.name, job.data))
          .then(() => this.drain()),
        job.name,
      );
      return;
    }
    await this.handlers.run(job.name, job.data);
  }

  flush(): void {
    runInBackground(this.drain(), 'outbox drain');
  }

  /**
   * Publishes every pending outbox event by running its handlers, until none are left. Calls
   * that arrive while a drain is running join it (and make it go round once more).
   */
  drain(): Promise<void> {
    if (this.draining) {
      this.again = true;
      return this.draining;
    }
    this.draining = (async () => {
      try {
        do {
          this.again = false;
          for (let round = 0; round < MAX_ROUNDS; round++) {
            if ((await this.relay.relayPending()) === 0) break;
          }
        } while (this.again);
      } finally {
        this.draining = null;
      }
    })();
    return this.draining;
  }

  stats(): Promise<Record<string, unknown>> {
    return Promise.resolve({ mode: this.mode, draining: this.draining !== null });
  }
}
