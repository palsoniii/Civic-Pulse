#!/usr/bin/env bash
# Makes the secrets of CivicPulse, with new random values. Prints none of them.
#   scripts/k8s/secrets.sh            straight into the local cluster. Never changes one that exists
#   scripts/k8s/secrets.sh <folder>   encrypted, as files for Git. Only the cluster can read them (production/secrets.sh)
source "$(dirname "$0")/env.sh"
OUT="${1:-}"
random() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
if [ -z "$OUT" ] && kubectl $NS get secret postgres > /dev/null 2>&1; then exit 0; fi
umask 077; dir="$(mktemp -d)"; trap 'rm -rf "$dir"' EXIT
save() { # <name> <arguments of kubectl create secret>
  if [ -z "$OUT" ]; then kubectl $NS create secret generic "$@" > /dev/null
  else kubectl $NS create secret generic "$@" --dry-run=client -o yaml | kubeseal --cert "$CERT" --format yaml > "$OUT/$1.yaml"; fi
}
make() { save "$1" --from-env-file="$dir/env"; }
random > "$dir/postgres"; INTERNAL="$(random)"; JWT="$(random)"; S3="$(random)"
url() { random > "$dir/$1"; echo "DATABASE_URL=postgresql://$1:$(cat "$dir/$1")@postgres:5432/$1?connection_limit=5"; }
{ url users_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; echo "JWT_SECRET=$JWT"; } > "$dir/env"; make user-service
{ url complaints_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; } > "$dir/env"; make complaint-service
{ url admin_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; } > "$dir/env"; make admin-service
{ url notifications_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; echo SMTP_USER=civicpulse; echo "SMTP_PASS=$(random)"; } > "$dir/env"; make notification-service
{ url media_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; echo S3_ACCESS_KEY=civicpulse; echo "S3_SECRET_KEY=$S3"; } > "$dir/env"; make media-service
{ echo "INTERNAL_AUTH_SECRET=$INTERNAL"; echo "JWT_SECRET=$JWT"; } > "$dir/env"; make gateway
rm "$dir/env"
save postgres --from-file="$dir"
