import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { JobHandlers } from '../../jobs/job-handlers.service';
import { QueueName } from '../queue-names';
import { runJob } from './run-job';

/** Payments queue (docs §11.2): 8 attempts with exponential back-off; every step is idempotent. */
@Processor(QueueName.Payments, { concurrency: 5 })
export class PaymentsProcessor extends WorkerHost {
  private readonly logger = new Logger(PaymentsProcessor.name);

  constructor(private readonly handlers: JobHandlers) {
    super();
  }

  process(job: Job): Promise<unknown> {
    return runJob(this.handlers, job, this.logger);
  }
}
