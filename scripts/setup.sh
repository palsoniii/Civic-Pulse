#!/usr/bin/env bash
# Writes the settings files with fresh secrets: .env for docker compose, apps/*/.env for `npm run dev`.
# Never changes a file that already exists.
set -euo pipefail
cd "$(dirname "$0")/.."

secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

if [ ! -e .env ]; then
  (umask 077; sed -e "s/^JWT_SECRET=$/JWT_SECRET=$(secret)/" -e "s/^INTERNAL_AUTH_SECRET=$/INTERNAL_AUTH_SECRET=$(secret)/" .env.example > .env)
  echo "Created .env"
fi

value() { sed -n "s/^$1=//p" .env | head -1; }
JWT="$(value JWT_SECRET)"
INTERNAL="$(value INTERNAL_AUTH_SECRET)"
if [ -z "$JWT" ] || [ -z "$INTERNAL" ]; then
  echo "Your existing .env has no JWT_SECRET or INTERNAL_AUTH_SECRET. Add them, see .env.example." >&2
  exit 1
fi
PG="$(value POSTGRES_USER)"; PG="${PG:-civicpulse}:$(value POSTGRES_PASSWORD)"

for example in apps/*/.env.example; do
  target="${example%.example}"
  if [ ! -e "$target" ]; then
    (umask 077; sed -e "s|^JWT_SECRET=$|JWT_SECRET=$JWT|" -e "s|^INTERNAL_AUTH_SECRET=$|INTERNAL_AUTH_SECRET=$INTERNAL|" \
      -e "s|//civicpulse:civicpulse_secret@|//$PG@|" "$example" > "$target")
    echo "Created $target"
  fi
done
