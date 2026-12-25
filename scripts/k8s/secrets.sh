#!/usr/bin/env bash
# Makes the secrets of the local cluster, with random values. Never changes one that exists.
source "$(dirname "$0")/env.sh"
random() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
kubectl $NS get secret postgres > /dev/null 2>&1 && exit 0
umask 077; dir="$(mktemp -d)"; trap 'rm -rf "$dir"' EXIT
random > "$dir/postgres"; INTERNAL="$(random)"; JWT="$(random)"; S3="$(random)"
make() { kubectl $NS create secret generic "$1" --from-env-file="$dir/env" > /dev/null; }
url() { random > "$dir/$1"; echo "DATABASE_URL=postgresql://$1:$(cat "$dir/$1")@postgres:5432/$1?connection_limit=5"; }
{ url users_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; echo "JWT_SECRET=$JWT"; } > "$dir/env"; make user-service
{ url complaints_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; } > "$dir/env"; make complaint-service
{ url admin_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; } > "$dir/env"; make admin-service
{ url notifications_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; echo SMTP_USER=civicpulse; echo "SMTP_PASS=$(random)"; } > "$dir/env"; make notification-service
{ url media_db; echo "INTERNAL_AUTH_SECRET=$INTERNAL"; echo S3_ACCESS_KEY=civicpulse; echo "S3_SECRET_KEY=$S3"; } > "$dir/env"; make media-service
{ echo "INTERNAL_AUTH_SECRET=$INTERNAL"; echo "JWT_SECRET=$JWT"; } > "$dir/env"; make gateway
rm "$dir/env"
kubectl $NS create secret generic postgres --from-file="$dir" > /dev/null
