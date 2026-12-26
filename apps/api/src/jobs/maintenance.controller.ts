import { Controller, Get, Headers, HttpCode, Inject, Logger, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Public, SkipCsrf } from '../common/auth/decorators';
import { AppError } from '../common/errors/app-error';
import { AppConfig } from '../config/app-config';
import { SkipRateLimit } from '../modules/auth/rate-limit/rate-limit';
import { MaintenanceJob } from '../queues/queue-names';
import { JOB_DISPATCHER, type JobDispatcher } from './job-dispatcher';
import { JobHandlers } from './job-handlers.service';

/**
 * The periodic jobs the worker's schedulers run in queue mode. Payments are reconciled (and the
 * outbox drained) first, so a payment abandoned at the card form releases its seats in this run.
 */
const STEPS = [
  MaintenanceJob.ReconcilePayments,
  'drain',
  MaintenanceJob.ExpireHolds,
  MaintenanceJob.ReconcileTickets,
  MaintenanceJob.RetryEmails,
  MaintenanceJob.RollFlightSchedule,
  'drain',
] as const;

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * Inline mode's replacement for the worker's job schedulers: an external cron (a Cloudflare
 * Worker Cron Trigger, cron-job.org or Vercel Cron) calls this every few minutes with
 * `Authorization: Bearer <CRON_SECRET>`. Runs the safety-net jobs, then drains the outbox.
 * Disabled (404) when CRON_SECRET is not configured. GET is accepted because Vercel Cron uses it.
 */
@ApiExcludeController()
@Public()
@SkipCsrf()
@SkipRateLimit()
@Controller('internal/maintenance')
export class MaintenanceController {
  private readonly logger = new Logger(MaintenanceController.name);

  constructor(
    private readonly config: AppConfig,
    private readonly handlers: JobHandlers,
    @Inject(JOB_DISPATCHER) private readonly jobs: JobDispatcher,
  ) {}

  @Post()
  @HttpCode(200)
  runPost(@Headers('authorization') authorization: string | undefined) {
    return this.run(authorization);
  }

  @Get()
  runGet(@Headers('authorization') authorization: string | undefined) {
    return this.run(authorization);
  }

  private async run(authorization: string | undefined) {
    const secret = this.config.get('CRON_SECRET');
    if (!secret) throw new AppError('NOT_FOUND', 404, 'Not found');
    const given = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    // Compare fixed-length digests: constant time, and no length leak.
    if (!timingSafeEqual(digest(given), digest(secret)))
      throw new AppError('UNAUTHENTICATED', 401, 'Invalid maintenance credentials');

    const results: Record<string, unknown> = {};
    for (const step of STEPS) {
      try {
        if (step === 'drain') await this.jobs.drain();
        else results[step] = await this.handlers.run(step, {});
      } catch (err) {
        results[step] = { error: err instanceof Error ? err.message : String(err) };
        this.logger.error({ step, err: results[step] }, 'Maintenance step failed');
      }
    }
    return { mode: this.jobs.mode, results, finishedAt: new Date().toISOString() };
  }
}
