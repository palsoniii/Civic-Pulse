#!/usr/bin/env bash
# Writes the settings files with fresh secrets: .env for docker compose, apps/*/.env for `npm run dev`.
# In files that already exist it only adds settings that are missing.
set -euo pipefail
cd "$(dirname "$0")/.."

secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

if [ ! -e .env ]; then
  (umask 077; sed -e "s/^JWT_SECRET=$/JWT_SECRET=$(secret)/" -e "s/^INTERNAL_AUTH_SECRET=$/INTERNAL_AUTH_SECRET=$(secret)/" -e "s/^S3_SECRET_KEY=$/S3_SECRET_KEY=$(secret)/" .env.example > .env)
  echo "Created .env"
fi

value() { sed -n "s/^$1=//p" .env | head -1; }
JWT="$(value JWT_SECRET)"
INTERNAL="$(value INTERNAL_AUTH_SECRET)"
if [ -z "$JWT" ] || [ -z "$INTERNAL" ]; then
  echo "Your existing .env has no JWT_SECRET or INTERNAL_AUTH_SECRET. Add them, see .env.example." >&2
  exit 1
fi
if ! grep -q '^S3_SECRET_KEY=' .env; then
  printf '\n# Photo storage, see .env.example\nS3_SECRET_KEY=%s\n' "$(secret)" >> .env
  echo "Added S3_SECRET_KEY to .env"
fi
S3="$(value S3_SECRET_KEY)"
PG="$(value POSTGRES_USER)"; PG="${PG:-civicpulse}:$(value POSTGRES_PASSWORD)"

settings() {
  sed -e "s|^JWT_SECRET=$|JWT_SECRET=$JWT|" -e "s|^INTERNAL_AUTH_SECRET=$|INTERNAL_AUTH_SECRET=$INTERNAL|" \
    -e "s|^S3_SECRET_KEY=$|S3_SECRET_KEY=$S3|" -e "s|//civicpulse:civicpulse_secret@|//$PG@|" "$1"
}

for example in apps/*/.env.example; do
  target="${example%.example}"
  if [ ! -e "$target" ]; then
    (umask 077; settings "$example" > "$target")
    echo "Created $target"
    continue
  fi
  while IFS= read -r line; do
    if [[ "$line" == *=* ]] && ! grep -q "^${line%%=*}=" "$target"; then
      printf '\n%s' "$line" >> "$target"
      echo "Added ${line%%=*} to $target"
    fi
  done < <(settings "$example")
done
