import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { type Env, envSchema } from './env.schema';

/**
 * Loads the repo-root .env in local development (production injects real env vars),
 * then validates. Values already present in process.env take precedence.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (source === process.env && process.env.NODE_ENV !== 'production') {
    const rootEnv = resolve(__dirname, '../../../../.env');
    if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  }

  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    // Report variable names and reasons only, never values.
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const problems = crossFieldProblems(parsed.data);
  if (problems.length) {
    throw new Error(
      `Invalid environment configuration:\n${problems.map((p) => `✖ ${p}`).join('\n')}`,
    );
  }
  return parsed.data;
}

/** Rules spanning several variables. Messages name variables only, never values. */
export function crossFieldProblems(env: Env): string[] {
  const problems: string[] = [];
  if (
    env.NODE_ENV === 'production' &&
    env.PAYMENTS_PROVIDER === 'mock' &&
    !env.ALLOW_MOCK_PAYMENTS_IN_PRODUCTION
  )
    problems.push(
      'PAYMENTS_PROVIDER=mock is not allowed in production (set ALLOW_MOCK_PAYMENTS_IN_PRODUCTION=true for a demo deployment).',
    );
  if (!env.REDIS_URL && (!env.REDIS_HOST || !env.REDIS_PORT))
    problems.push('Set REDIS_URL, or REDIS_HOST and REDIS_PORT.');
  if (env.PAYMENTS_PROVIDER === 'stripe') {
    if (!env.STRIPE_SECRET_KEY || !env.STRIPE_PUBLISHABLE_KEY || !env.STRIPE_WEBHOOK_SECRET)
      problems.push(
        'PAYMENTS_PROVIDER=stripe needs STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY and STRIPE_WEBHOOK_SECRET.',
      );
    // A portfolio demo must never be able to charge a real card.
    if (env.STRIPE_SECRET_KEY && !env.STRIPE_SECRET_KEY.startsWith('sk_test_'))
      problems.push('STRIPE_SECRET_KEY must be a test-mode key (sk_test_…).');
    if (env.STRIPE_PUBLISHABLE_KEY && !env.STRIPE_PUBLISHABLE_KEY.startsWith('pk_test_'))
      problems.push('STRIPE_PUBLISHABLE_KEY must be a test-mode key (pk_test_…).');
  }
  if (env.ASYNC_MODE === 'inline' && env.NODE_ENV === 'production' && !env.CRON_SECRET)
    problems.push('ASYNC_MODE=inline in production needs CRON_SECRET for the maintenance cron.');
  if ((env.SMTP_USER && !env.SMTP_PASS) || (!env.SMTP_USER && env.SMTP_PASS))
    problems.push('Set both SMTP_USER and SMTP_PASS, or neither.');
  return problems;
}
