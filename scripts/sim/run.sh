#!/usr/bin/env bash
# Mock-data end-to-end test. Needs a throwaway local Postgres: pass its URL as SIM_DATABASE_URL.
# Nothing here reaches Alpaca, Neon, Gemini or Gmail: all outside calls are answered by scripts/sim/world.ts.
set -euo pipefail
: "${SIM_DATABASE_URL:?set SIM_DATABASE_URL to a throwaway local Postgres, e.g. postgres://user@localhost:5432/anchorline_sim}"
cd "$(dirname "$0")/../.."
env -i PATH="$PATH" HOME="$HOME" TZ=UTC NODE_ENV=test \
  DB_DRIVER=pg DATABASE_URL="$SIM_DATABASE_URL" MAIL_TRANSPORT=json \
  GMAIL_USER=pilot-mailbox@example.com \
  ALPACA_KEY_ID=sim ALPACA_SECRET_KEY=sim GEMINI_API_KEYS=k1,k2 \
  PILOT_START=2027-01-11 PILOT_END=2027-01-15 \
  REPORT_TO=squad_1@pg27.mesaschool.co AUTHORIZED_SENDERS=squad_1@pg27.mesaschool.co \
  APP_URL=https://anchorline.example SIM_REPORT="${SIM_REPORT:-sim-report.md}" \
  npx tsx --tsconfig tsconfig.json scripts/sim/run.ts
