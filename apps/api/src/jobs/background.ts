import { Logger } from '@nestjs/common';
import { waitUntil } from '@vercel/functions';

const logger = new Logger('Background');

/**
 * Runs work after the response has been sent. On Vercel, `waitUntil` keeps the function alive
 * until the promise settles; elsewhere the promise simply runs on in the process. Failures are
 * logged, never thrown — the maintenance cron re-drives anything left unfinished.
 */
export function runInBackground(work: Promise<unknown>, what: string): void {
  const safe = work.catch((err: unknown) =>
    logger.error(
      { err: err instanceof Error ? err.message : String(err), what },
      'Background work failed',
    ),
  );
  waitUntil(safe);
}
