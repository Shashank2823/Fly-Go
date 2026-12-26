import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { finalize, type Observable } from 'rxjs';
import { JOB_DISPATCHER, type JobDispatcher } from './job-dispatcher';

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * After every state-changing request — successful or not — tells the dispatcher that outbox
 * events may have committed. In inline mode that starts a background drain (the response is not
 * delayed); in queue mode it does nothing.
 */
@Injectable()
export class OutboxFlushInterceptor implements NestInterceptor {
  constructor(@Inject(JOB_DISPATCHER) private readonly jobs: JobDispatcher) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const method = context.switchToHttp().getRequest<Request>().method;
    if (READ_ONLY.has(method)) return next.handle();
    return next.handle().pipe(finalize(() => this.jobs.flush()));
  }
}
