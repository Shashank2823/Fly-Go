#!/usr/bin/env node
// Checks every production service from .env.production without printing any secret.
// Usage: npm run prod:check                      (config + Neon + Upstash + Atlas + Gmail login)
//        npm run prod:check -- --send-test-email (also sends one email to SMTP_USER)
import dns from 'node:dns';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'apps/api/package.json'));
const envFile = join(root, '.env.production');
if (!existsSync(envFile)) {
  console.error('Missing .env.production (copy .env.production.example).');
  process.exit(1);
}
process.loadEnvFile(envFile);
process.emitWarning = () => {}; // keep driver notices out of the report
dns.setServers(['8.8.8.8', '1.1.1.1']); // some ISP resolvers cache stale Atlas SRV answers
const env = process.env;
const safe = (e) => String(e?.message ?? e).replace(/[a-z+]+:\/\/[^\s@/]+@/gi, '***@');
let failed = 0;
const ok = (name, msg) => console.log(`✔ ${name.padEnd(10)} ${msg}`);
const bad = (name, msg) => (failed++, console.log(`✖ ${name.padEnd(10)} ${msg}`));
// Template placeholders look like <your-project>; a real `Name <a@b.c>` sender is not one.
const filled = (k) => env[k] && !/<[^<>@]*>/.test(env[k]);

async function check(name, keys, fn) {
  const missing = keys.filter((k) => !filled(k));
  if (missing.length) return bad(name, `not filled in: ${missing.join(', ')}`);
  try {
    ok(name, await fn());
  } catch (e) {
    bad(name, safe(e));
  }
}

await check('config', [], async () => {
  const { loadEnv } = require('./dist/config/load-env.js');
  const e = loadEnv({ ...env });
  return `valid (${e.NODE_ENV}, ASYNC_MODE=${e.ASYNC_MODE}, payments=${e.PAYMENTS_PROVIDER})`;
}).catch(() => bad('config', 'build the API first: npm run build -w @flygo/api'));

await check('postgres', ['DATABASE_URL'], async () => {
  const { Client } = require('pg');
  const c = new Client({ connectionString: env.DATABASE_URL });
  await c.connect();
  const r = await c.query(
    `SELECT pg_size_pretty(pg_database_size(current_database())) AS size,
            (SELECT count(*) FROM flights WHERE departure_at > now()) AS upcoming`,
  );
  await c.end();
  return `${new URL(env.DATABASE_URL).hostname} — ${r.rows[0].size}, ${r.rows[0].upcoming} upcoming flights`;
});

await check('redis', ['REDIS_URL'], async () => {
  const Redis = require('ioredis');
  const u = new URL(env.REDIS_URL);
  const r = new Redis({
    host: u.hostname,
    port: Number(u.port || 6379),
    username: decodeURIComponent(u.username) || undefined,
    password: decodeURIComponent(u.password),
    tls: u.protocol === 'rediss:' ? {} : undefined,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 10_000,
  });
  try {
    await r.connect();
    return `${u.hostname} — ping ${await r.ping()}, TLS ${u.protocol === 'rediss:'}`;
  } finally {
    r.disconnect();
  }
});

await check('mongodb', ['MONGODB_URI', 'MONGODB_DB'], async () => {
  const { MongoClient } = require('mongodb');
  const c = new MongoClient(env.MONGODB_URI, {
    serverSelectionTimeoutMS: 15_000,
    runtimeAdapters: { os },
  });
  try {
    await c.connect();
    const db = c.db(env.MONGODB_DB);
    await db.collection('_flygo_write_check').insertOne({ at: new Date() });
    await db.collection('_flygo_write_check').drop();
    return `read + write OK on ${env.MONGODB_DB}`;
  } finally {
    await c.close();
  }
});

await check(
  'email',
  ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM'],
  async () => {
    const secure = env.SMTP_SECURE === 'true';
    const t = require('nodemailer').createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT),
      secure,
      requireTLS: !secure,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      connectionTimeout: 15_000,
    });
    try {
      await t.verify();
      if (!process.argv.includes('--send-test-email')) return `login OK (${env.SMTP_HOST})`;
      await t.sendMail({
        from: env.MAIL_FROM,
        to: env.SMTP_USER,
        subject: 'FlyGo — test email',
        text: "FlyGo's production email settings work.",
      });
      return `login OK, test email sent to ${env.SMTP_USER}`;
    } finally {
      t.close();
    }
  },
);

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll production services reachable.');
process.exit(failed ? 1 : 0);
