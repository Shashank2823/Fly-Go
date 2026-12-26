# Deploying FlyGo (free tier)

FlyGo runs in production on free plans only — it is a portfolio demo, not a commercial service.

| Piece | Service (free plan) | Notes |
|---|---|---|
| Web app + API | **Vercel** Hobby | One project: static React build + one serverless function running NestJS |
| PostgreSQL | **Neon** | 0.5 GB; the app keeps ~10 days of sample flights (≈100 MB) |
| Redis | **Upstash** | 500k commands/month — sessions, rate limits, cache (no BullMQ in production) |
| MongoDB | **Atlas** M0 | Ticket snapshots, email history, notifications |
| Payments | Demo gateway now; **Stripe** test mode next release | Demo: every payment succeeds. Stripe live keys are refused |
| Email | **Gmail** SMTP (app password) or Brevo | |
| Scheduled jobs | **Cloudflare** Worker Cron Trigger (or cron-job.org) | Calls the maintenance endpoint every 30 min |

## How production differs from local

Same code, chosen by environment variables — there is no separate production branch of the code.

- `ASYNC_MODE=inline` — no worker process and no queues (serverless functions can't run one).
  After every write request, and after the Stripe webhook, the API drains the transactional
  outbox itself, in the background (`waitUntil`), running the **same job handlers** the worker
  runs locally (`apps/api/src/jobs/job-handlers.service.ts`).
- The worker's periodic jobs (reconciliation, hold expiry, re-delivery, rolling flight schedule)
  run when the external cron (every 30 min — more often would keep Neon's free database from sleeping) calls `POST /api/v1/internal/maintenance` with
  `Authorization: Bearer $CRON_SECRET`. A daily Vercel Cron (in `vercel.json`) is a backup.
- Payments, current release: `PAYMENTS_PROVIDER=mock` with `ALLOW_MOCK_PAYMENTS_IN_PRODUCTION=true`
  — the demo gateway; every payment succeeds ~1.5 s after "Complete payment", through the full
  asynchronous pipeline. Next release: `PAYMENTS_PROVIDER=stripe` — PaymentIntents, the Payment
  Element in the browser and a signed webhook (`POST /api/v1/payments/webhooks/stripe`); already
  built and tested, enabled by configuration only (steps 5 and 7).

Both shapes are tested: `npm run test:int` includes inline-mode and Stripe-webhook suites, and
`npm run test:e2e:inline` runs the browser suite against the serverless handler with no worker.

## One-time setup

Work through these in order. Every value goes into **`.env.production`** in the repo root
(gitignored, private — start from `.env.production.example`). `SESSION_SECRET` and
`CRON_SECRET` can be generated with `openssl rand -base64 48` and `openssl rand -hex 32`.

### 1. Neon (PostgreSQL)

1. Sign up at neon.tech → create a project (pick the region closest to your other services).
2. Connection details → copy the **pooled** string → `DATABASE_URL`, and the **direct** string
   (toggle pooling off) → `DIRECT_DATABASE_URL`.
3. Create the schema and the sample data (≈1–2 min):

   ```bash
   npm run prod:db -- --seed
   ```

   Later schema changes: `npm run prod:db` (migrations only, safe to re-run).

### 2. Upstash (Redis)

1. Sign up at upstash.com → Create database (same region if possible).
2. Copy the **rediss://** URL (TLS) → `REDIS_URL`.

### 3. MongoDB Atlas

1. Database Access: a user with *Read and write to any database*.
2. Network Access: add `0.0.0.0/0` — Vercel has no fixed IP addresses.
3. Connect → Drivers → the `mongodb+srv://` string → `MONGODB_URI`; `MONGODB_DB=flight_booking`.

### 4. Email (Gmail)

1. Google Account → Security → turn on 2-Step Verification → **App passwords** → create one.
2. `SMTP_USER` = your Gmail address, `SMTP_PASS` = the 16-character app password,
   `MAIL_FROM="FlyGo <your-address@gmail.com>"`. Gmail's free limit (~500/day) is plenty.

### 5. Stripe (test mode) — next release, skip for now

1. Sign up at stripe.com (no activation needed for test mode). If sign-up for your country is
   restricted, the provider port makes Razorpay test mode a drop-in alternative.
2. Developers → API keys (Test mode) → `STRIPE_SECRET_KEY` (`sk_test_…`) and
   `STRIPE_PUBLISHABLE_KEY` (`pk_test_…`).
3. The webhook secret comes after the first deploy (step 7).

### 6. Vercel

1. Import the GitHub repository at vercel.com/new. Leave the root directory as the repo root —
   `vercel.json` sets the build (`npm run build:vercel`) and output (`apps/web/dist`).
2. Settings → Environment Variables: add every line of `.env.production` **except**
   `DIRECT_DATABASE_URL` (only the migration script uses it). Set `WEB_ORIGIN` to the site's
   URL, e.g. `https://flygo.vercel.app`.
3. Deploy. Check `https://<site>/api/v1/health/ready` → all `up`.

> `WEB_ORIGIN` must match the address in the browser: requests from other origins (such as
> per-commit preview URLs) are rejected by the CSRF origin check. Test on the production URL,
> or give the Preview environment its own `WEB_ORIGIN`.

### 7. Stripe webhook — next release, skip for now

1. Stripe → Developers → Webhooks → Add endpoint:
   `https://<site>/api/v1/payments/webhooks/stripe`, events `payment_intent.succeeded`,
   `payment_intent.payment_failed`, `payment_intent.canceled`.
2. Copy the signing secret (`whsec_…`) → `STRIPE_WEBHOOK_SECRET` in Vercel → redeploy.

### 8. Cloudflare cron

```bash
cd infra/cloudflare/maintenance-cron
# edit wrangler.toml: FLYGO_URL = "https://<site>"
npx wrangler login
npx wrangler secret put CRON_SECRET     # the same value as in Vercel
npx wrangler deploy
```

Cloudflare → Workers → `flygo-maintenance-cron` → Logs shows each run's summary.

**No-CLI alternative:** at cron-job.org (free) create a job for
`https://<site>/api/v1/internal/maintenance`, every 30 minutes, method POST, with the header
`Authorization: Bearer <CRON_SECRET>`.

## Trying it

Book a flight on the live site and press "Complete payment" — the demo gateway approves it. To
see the decline path, use a contact email with `+decline` in it (e.g. `you+decline@gmail.com`).
After the Stripe release: test card `4242 4242 4242 4242` (any future expiry, any CVC);
`4000 0000 0000 0002` shows a decline. The confirmation email arrives in a real
inbox; the e-ticket and notifications appear within seconds.

## Testing Stripe locally (optional)

With test keys in `.env` and `PAYMENTS_PROVIDER=stripe`, forward webhooks with the Stripe CLI and
put the `whsec_…` it prints into `STRIPE_WEBHOOK_SECRET`:

```bash
stripe listen --forward-to localhost:3000/api/v1/payments/webhooks/stripe
```
