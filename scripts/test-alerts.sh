#!/usr/bin/env bash
# Checks the Prometheus settings and runs the tests of the alert rules, with the Prometheus that Compose runs.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="$(sed -n 's/^ *image: \(prom\/prometheus:.*\)$/\1/p' docker-compose.yml)"
run() { docker run --rm --entrypoint promtool -v "$PWD/infra/observability:/rules:ro" -w /rules "$IMAGE" "$@"; }
run check config prometheus.yml
run test rules alerts.test.yml alerts-cluster.test.yml
