import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);
const positiveInt = z.coerce.number().int().positive();
const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');
const optionalString = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.string().min(1).optional(),
);

/**
 * Single source of truth for runtime configuration. The process refuses to start
 * when anything is missing or malformed (fail fast, docs §17).
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  API_PORT: port.default(3000),
  WEB_ORIGIN: z.url(),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_IDLE_MINUTES: positiveInt.default(30),
  SESSION_ABSOLUTE_HOURS: positiveInt.default(168),

  /**
   * How background work runs. `queue` (default): the outbox relay pushes jobs to BullMQ and the
   * worker process runs them. `inline`: no worker — the API runs the same job handlers itself
   * right after each request (serverless hosting, e.g. Vercel), and /internal/maintenance runs
   * the periodic safety-net jobs.
   */
  ASYNC_MODE: z.enum(['queue', 'inline']).default('queue'),

  DATABASE_URL: z.url().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// or postgresql:// URL'),

  /** Full Redis URL (rediss:// = TLS, e.g. Upstash). When set, REDIS_HOST/PORT/PASSWORD are ignored. */
  REDIS_URL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .url()
      .regex(/^rediss?:\/\//, 'must be a redis:// or rediss:// URL')
      .optional(),
  ),
  REDIS_HOST: optionalString,
  REDIS_PORT: port.optional(),
  REDIS_PASSWORD: optionalString,
  REDIS_DB: z.coerce.number().int().min(0).max(15).default(0),

  MONGODB_URI: z.url().regex(/^mongodb(\+srv)?:\/\//, 'must be a mongodb:// or mongodb+srv:// URL'),
  MONGODB_DB: z.string().min(1),

  SMTP_HOST: z.string().min(1),
  SMTP_PORT: port,
  /** true = implicit TLS (port 465). false = plain, upgraded with STARTTLS when offered (587). */
  SMTP_SECURE: bool,
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  MAIL_FROM: z.string().min(3),

  HOLD_TTL_SECONDS: positiveInt.default(600),
  /** How many days ahead sample flights exist (the schedule rolls forward daily). */
  FLIGHT_SCHEDULE_DAYS: z.coerce.number().int().min(2).max(60).default(21),
  PAYMENT_HOLD_TTL_SECONDS: positiveInt.default(900),

  PAYMENTS_PROVIDER: z.enum(['mock', 'stripe']).default('mock'),
  /** Stripe test-mode keys (sk_test_… / pk_test_…) and the webhook signing secret (whsec_…). */
  STRIPE_SECRET_KEY: optionalString,
  STRIPE_PUBLISHABLE_KEY: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString,

  /** Shared secret for POST /internal/maintenance (the external cron). Unset = endpoint disabled. */
  CRON_SECRET: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().min(32, 'CRON_SECRET must be at least 32 characters').optional(),
  ),

  /** Where ticket PDFs are stored by the local file storage (relative paths are from the repo root). */
  TICKET_STORAGE_DIR: z.string().min(1).default('var/tickets'),
  MOCK_PAYMENT_DELAY_MS: z.coerce.number().int().min(0).default(1500),
  /**
   * Allows the mock gateway in production — a demo deployment where every payment succeeds.
   * Explicit opt-in, so a real deployment can never fall back to fake payments by accident.
   */
  ALLOW_MOCK_PAYMENTS_IN_PRODUCTION: bool,
  /** Development/test only: force the mock gateway's outcome. */
  MOCK_PAYMENT_OUTCOME: z.enum(['success', 'fail']).default('success'),
});

export type Env = z.infer<typeof envSchema>;
