import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { QueueName } from '../queues/queue-names';
import type { JobDispatcher, JobRequest } from './job-dispatcher';

const STATES = ['waiting', 'active', 'delayed', 'failed'] as const;

/** ASYNC_MODE=queue: jobs go to BullMQ and the worker process runs them. */
@Injectable()
export class QueueJobDispatcher implements JobDispatcher {
  readonly mode = 'queue' as const;
  private readonly queues: Record<QueueName, Queue>;

  constructor(
    @InjectQueue(QueueName.Maintenance) maintenance: Queue,
    @InjectQueue(QueueName.Payments) payments: Queue,
    @InjectQueue(QueueName.Tickets) tickets: Queue,
    @InjectQueue(QueueName.Email) email: Queue,
    @InjectQueue(QueueName.Notifications) notifications: Queue,
  ) {
    this.queues = {
      [QueueName.Maintenance]: maintenance,
      [QueueName.Payments]: payments,
      [QueueName.Tickets]: tickets,
      [QueueName.Email]: email,
      [QueueName.Notifications]: notifications,
    };
  }

  async dispatch(job: JobRequest): Promise<void> {
    await this.queues[job.queue].add(job.name, job.data, {
      ...(job.jobId ? { jobId: job.jobId } : {}),
      ...(job.delayMs ? { delay: job.delayMs } : {}),
    });
  }

  flush(): void {
    // The worker's outbox relay runs every second.
  }

  async drain(): Promise<void> {
    // Same: delivery is the worker's job in queue mode.
  }

  async stats(): Promise<Record<string, unknown>> {
    const entries = await Promise.all(
      Object.entries(this.queues).map(
        async ([name, q]) => [name, await q.getJobCounts(...STATES)] as const,
      ),
    );
    return { mode: this.mode, queues: Object.fromEntries(entries) };
  }
}
