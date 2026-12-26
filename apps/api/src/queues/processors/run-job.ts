import type { Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { JobHandlers, PermanentJobError } from '../../jobs/job-handlers.service';

/**
 * Runs a BullMQ job through the shared JobHandlers. Maps a PermanentJobError to BullMQ's
 * UnrecoverableError (no retries); anything else is retried with the queue's back-off.
 */
export async function runJob(handlers: JobHandlers, job: Job, logger: Logger): Promise<unknown> {
  const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  try {
    return await handlers.run(job.name, (job.data ?? {}) as Record<string, unknown>, {
      finalAttempt,
    });
  } catch (err) {
    logger.warn(
      {
        jobId: job.id,
        job: job.name,
        attempt: job.attemptsMade + 1,
        correlationId: (job.data as { correlationId?: string } | undefined)?.correlationId,
        err: err instanceof Error ? err.message : String(err),
      },
      'Job attempt failed',
    );
    if (err instanceof PermanentJobError) throw new UnrecoverableError(err.message);
    throw err;
  }
}
