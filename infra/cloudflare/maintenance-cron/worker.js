/**
 * FlyGo maintenance cron (Cloudflare Workers, free plan). Every few minutes it calls the API's
 * maintenance endpoint, which runs the safety-net jobs a worker process would run locally:
 * payment reconciliation, hold expiry, ticket/email re-delivery, the rolling flight schedule,
 * and draining the outbox. Waiting on the network doesn't count towards the CPU limit.
 *
 * Secrets: `npx wrangler secret put CRON_SECRET` (same value as the Vercel project's).
 */
export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(run(env));
  },
};

async function run(env) {
  const res = await fetch(`${env.FLYGO_URL}/api/v1/internal/maintenance`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`FlyGo maintenance failed: ${res.status} ${body.slice(0, 300)}`);
  console.log(`FlyGo maintenance ok: ${body.slice(0, 300)}`);
}
