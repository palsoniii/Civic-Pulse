#!/usr/bin/env bash
# Writes the secrets of the real server, encrypted, to infra/kubernetes/chart/sealed/. Those files belong into Git:
# only the cluster has the key to read them. Your own values come from .secrets/production.env, which stays here.
#   scripts/production/secrets.sh           everything that is missing
#   scripts/production/secrets.sh backup    this one again, after you changed production.env (also: alerts)
# TARGET=k8s uses the local cluster and files in .k8s/ (scripts/k8s/test-production.sh).
source "$(dirname "$0")/../${TARGET:-production}/env.sh"
WITH_KUBESEAL=1 scripts/k8s/tools.sh
SEALED="${SEALED:-infra/kubernetes/chart/sealed}"
MINE="${MINE:-.secrets/production.env}"
export CERT="${CERT:-infra/kubernetes/sealed-secrets/cert.pem}"
umask 077; mkdir -p "$(dirname "$MINE")" "$SEALED"
if [ ! -e "$MINE" ]; then
  cat > "$MINE" <<END
# Your own values for the real server. Git ignores this file. Keep a copy in your password manager: without
# BACKUP_PASSWORD nobody can read the backups.

# Where alerts go. Any long name that nobody can guess: https://ntfy.sh/<name>?template=alertmanager
ALERTS_URL=

# The output "backup_repository" of Terraform, and the region
BACKUP_REPOSITORY=
BACKUP_REGION=
# Oracle console: your profile, "Customer secret keys", Generate
BACKUP_ACCESS_KEY=
BACKUP_SECRET_KEY=
BACKUP_PASSWORD=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
END
  echo "Fill in $MINE, then start this again"; exit 1
fi
value() { sed -n "s/^$1=//p" "$MINE"; }
for name in ALERTS_URL BACKUP_REPOSITORY BACKUP_REGION BACKUP_ACCESS_KEY BACKUP_SECRET_KEY BACKUP_PASSWORD; do
  [ -n "$(value $name)" ] || { echo "$name is empty in $MINE" >&2; exit 1; }
done
# The public half of the cluster's key. It can only encrypt
[ -s "$CERT" ] || kubectl -n kube-system get secret -l sealedsecrets.bitnami.com/sealed-secrets-key=active -o jsonpath='{.items[0].data.tls\.crt}' | base64 -d > "$CERT"

seal() { kubectl $NS create secret generic "$1" --from-env-file=/dev/stdin --dry-run=client -o yaml | kubeseal --cert "$CERT" --format yaml > "$SEALED/$1.yaml"; }
if [ ! -e "$SEALED/alerts.yaml" ] || [ "${1:-}" = alerts ]; then echo "url=$(value ALERTS_URL)" | seal alerts; fi
if [ ! -e "$SEALED/backup.yaml" ] || [ "${1:-}" = backup ]; then
  seal backup <<END
RESTIC_REPOSITORY=$(value BACKUP_REPOSITORY)
RESTIC_PASSWORD=$(value BACKUP_PASSWORD)
AWS_DEFAULT_REGION=$(value BACKUP_REGION)
AWS_ACCESS_KEY_ID=$(value BACKUP_ACCESS_KEY)
AWS_SECRET_ACCESS_KEY=$(value BACKUP_SECRET_KEY)
END
fi
# New ones would no longer fit the passwords that the databases have
[ -e "$SEALED/postgres.yaml" ] || scripts/k8s/secrets.sh "$SEALED"
chmod 644 "$SEALED"/*.yaml "$CERT"
echo "Encrypted: $(ls "$SEALED" | tr '\n' ' ')"
