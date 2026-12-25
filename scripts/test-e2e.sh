#!/usr/bin/env bash
# Two of every service as real processes, on throwaway Postgres and Redis. Takes about a minute.
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose -f docker-compose.test.yml up -d --wait
npm run build
cd e2e
exec ../node_modules/.bin/vitest run
