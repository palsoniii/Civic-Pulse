#!/usr/bin/env bash
# Runs every test against throwaway Postgres and Redis containers.
# Usage: scripts/test.sh [workspace ...]   e.g. scripts/test.sh apps/user-service
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
export PATH="$ROOT/node_modules/.bin:$PATH"

if [ $# -eq 0 ]; then
  set -- packages/shared-middleware packages/shared-redis apps/gateway apps/web \
    apps/user-service apps/complaint-service apps/admin-service apps/notification-service apps/media-service
fi

docker compose -f docker-compose.test.yml up -d --wait
for p in shared-types shared-middleware shared-redis; do (cd "packages/$p" && tsc); done

LOGS="$(mktemp -d)"
trap 'rm -rf "$LOGS"' EXIT

run() {
  cd "$1"
  if [ -f prisma/schema.prisma ]; then
    export DATABASE_URL="postgresql://test:test@127.0.0.1:55432/$(basename "$1")"
    prisma generate && prisma migrate deploy || return 1 # set -e does not work here, see the caller
  fi
  vitest run
}

for t in "$@"; do
  (set -e; run "$t") >"$LOGS/$(basename "$t")" 2>&1 || touch "$LOGS/$(basename "$t").failed" &
done
wait

FAILED=""
for t in "$@"; do
  echo "== $t"
  cat "$LOGS/$(basename "$t")"
  if [ -e "$LOGS/$(basename "$t").failed" ]; then FAILED="$FAILED $t"; fi
done
if [ -n "$FAILED" ]; then echo "Failed:$FAILED"; exit 1; fi
