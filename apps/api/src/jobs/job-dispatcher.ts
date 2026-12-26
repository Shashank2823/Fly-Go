import type { QueueName } from '../queues/queue-names';

export const JOB_DISPATCHER = Symbol('JOB_DISPATCHER');

/** Data carried by a job: IDs and references only, never PII (docs §12.1). */
export type JobData = Record<string, unknown>;

export interface JobRequest {
  queue: QueueName;
  name: string;
  data: JobData;
  /** Deterministic id: a second dispatch of the same work is dropped (queue mode). */
  jobId?: string;
  delayMs?: number;
}

/**
 * How background work runs (ASYNC_MODE). Domain code only ever talks to this port:
 *  - `queue`  — BullMQ jobs, run by the separate worker process (local development);
 *  - `inline` — the same handlers run inside the API process, right after the request that
 *    caused them (serverless hosting, where no long-running worker can exist).
 */
export interface JobDispatcher {
  readonly mode: 'queue' | 'inline';
  dispatch(job: JobRequest): Promise<void>;
  /**
   * Called once work that may have written outbox events has committed (end of a request,
   * the payment webhook, the maintenance cron). Queue mode: nothing to do — the worker's relay
   * polls every second. Inline mode: drains the outbox in the background.
   */
  flush(): void;
  /** Like flush(), but resolves when the work is done (used by the maintenance cron). */
  drain(): Promise<void>;
  /** Operational state for /health/workers. */
  stats(): Promise<Record<string, unknown>>;
}
