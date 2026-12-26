#!/usr/bin/env node
// Applies migrations to the PRODUCTION database (and optionally seeds it) using .env.production.
// Usage: npm run prod:db            (migrations only — safe to re-run)
//        npm run prod:db -- --seed  (also roles, market, airports, fleet and FLIGHT_SCHEDULE_DAYS of flights)
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(root, '.env.production');
if (!existsSync(envFile)) {
  console.error('Missing .env.production (copy .env.production.example).');
  process.exit(1);
}
// Node's dotenv parser: handles quotes and special characters in passwords safely.
process.loadEnvFile(envFile);
// Migrations need a direct (non-pooled) connection; the app itself uses the pooled one.
process.env.DATABASE_URL = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
console.log(`Target database host: ${new URL(process.env.DATABASE_URL).host}`);

const run = (args) => {
  const r = spawnSync('npx', ['prisma', ...args], {
    cwd: join(root, 'apps/api'),
    env: process.env,
    stdio: 'inherit',
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run(['migrate', 'deploy']);
if (process.argv.includes('--seed')) run(['db', 'seed']);
console.log('Production database ready.');
