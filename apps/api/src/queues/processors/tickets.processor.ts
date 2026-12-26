import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { JobHandlers } from '../../jobs/job-handlers.service';
import { QueueName } from '../queue-names';
import { runJob } from './run-job';

/** Ticket PDFs (docs §13). I/O-bound; 4 in parallel per worker. */
@Processor(QueueName.Tickets, { concurrency: 4 })
export class TicketsProcessor extends WorkerHost {
  private readonly logger = new Logger(TicketsProcessor.name);

  constructor(private readonly handlers: JobHandlers) {
    super();
  }

  process(job: Job): Promise<unknown> {
    return runJob(this.handlers, job, this.logger);
  }
}
