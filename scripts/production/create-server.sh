#!/usr/bin/env bash
# Creates the server, and tries again every 10 minutes while Oracle is out of free ones. Leave it running; it can take
# days. Any other problem stops it. It never asks for something that costs money.
set -euo pipefail
cd "$(dirname "$0")/../../infra/server"
terraform init -input=false > /dev/null
terraform plan -input=false
read -rp "Create all of this? Type 'yes': " answer; [ "$answer" = yes ] || exit 1
log="$(mktemp)"; trap 'rm -f "$log"' EXIT
until terraform apply -input=false -auto-approve 2>&1 | tee "$log"; do
  grep -qiE 'out of (host )?capacity' "$log" || { echo "This is another problem, so I stop" >&2; exit 1; }
  echo "$(date): no free server at the moment. The next try is in 10 minutes"
  sleep 600
done
