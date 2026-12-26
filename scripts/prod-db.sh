#!/usr/bin/env bash
# Applies migrations to the PRODUCTION database (and optionally seeds it) using .env.production.
# Usage: npm run prod:db            (migrations only — safe to re-run)
#        npm run prod:db -- --seed  (also roles, market, airports, fleet and FLIGHT_SCHEDULE_DAYS of flights)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/.env.production" ] || { echo "Missing .env.production (copy .env.production.example)." >&2; exit 1; }
set -a; source "$ROOT/.env.production"; set +a

# Migrations need a direct (non-pooled) connection; the app itself uses the pooled one.
export DATABASE_URL="${DIRECT_DATABASE_URL:-$DATABASE_URL}"
host="$(node -e 'console.log(new URL(process.env.DATABASE_URL).host)')"
echo "Target database host: $host"

cd "$ROOT/apps/api"
npx prisma migrate deploy
if [ "${1:-}" = "--seed" ]; then
  npx prisma db seed
fi
echo "Production database ready."
