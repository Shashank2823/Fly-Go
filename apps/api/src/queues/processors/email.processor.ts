import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { JobHandlers } from '../../jobs/job-handlers.service';
import { QueueName } from '../queue-names';
import { runJob } from './run-job';

/** Email delivery (docs §9). A failed email never affects the booking; it is retried, then reconciled. */
@Processor(QueueName.Email, { concurrency: 5 })
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(private readonly handlers: JobHandlers) {
    super();
  }

  process(job: Job): Promise<unknown> {
    return runJob(this.handlers, job, this.logger);
  }
}
