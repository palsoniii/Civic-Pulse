#!/usr/bin/env bash
# Checks the Helm chart with every set of values, against the definitions of the Kubernetes version we run, and the
# GitHub workflows. Needs Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/k8s/tools.sh; mkdir -p .k8s
RAW=https://raw.githubusercontent.com
KUBERNETES=$RAW/yannh/kubernetes-json-schema/d1c4696e4196b30341bd6831f1eaead0585ce936/v1.37.4-standalone-strict
# Argo's own kinds
OTHERS=$RAW/datreeio/CRDs-catalog/b2fda0af6c83ddb67f0f3190d0170c5daac622e6
# Which fields each kind may have. Fetched once, with retries: GitHub refuses some of many quick downloads
schemas() { # <rendered chart>
  awk '/^apiVersion:/ {v = $2} /^kind:/ {print v, $2}' "$1" | tr '[:upper:]' '[:lower:]' | sort -u | while read -r api kind; do
    group="${api%/*}"; version="${api##*/}"
    if [ "$group" = "$version" ]; then file="$kind-$version.json"; url="$KUBERNETES/$file"
    elif [[ "$group" == *.* && "$group" != *.k8s.io ]]; then file="$group/${kind}_$version.json"; url="$OTHERS/$file"
    else file="$kind-${group%%.*}-$version.json"; url="$KUBERNETES/$file"; fi
    [ -s ".k8s/schemas/$file" ] || curl -fsSL --retry 8 --retry-all-errors --max-time 60 --create-dirs -o ".k8s/schemas/$file" "$url"
  done
}
images="$(mktemp)"; trap 'rm -f "$images"' EXIT
{ echo "images:"; for s in user-service notification-service media-service complaint-service admin-service gateway web; do echo "  $s: example.org/$s:test@sha256:$(printf '0%.0s' {1..64})"; done; } > "$images"

for values in infra/kubernetes/chart/values-*.yaml; do
  echo "== $values"
  .tools/helm lint --quiet --strict infra/kubernetes/chart -f "$images" -f "$values"
  .tools/helm template civicpulse infra/kubernetes/chart -n civicpulse -f "$images" -f "$values" > .k8s/chart.yaml
  schemas .k8s/chart.yaml
  docker run --rm -i --network none -v "$PWD/.k8s/schemas:/schemas:ro" \
    ghcr.io/yannh/kubeconform:v0.8.0@sha256:faffaf43f95aa6425306e1ab8d6fcad72acb9049158f38e574c085ea1ec0f64e \
    -strict -summary -kubernetes-version 1.37.4 -schema-location '/schemas/{{.ResourceKind}}{{.KindSuffix}}.json' \
    -schema-location '/schemas/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' < .k8s/chart.yaml
done
echo "== workflows"
docker run --rm -v "$PWD:/repo:ro" -w /repo rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667 -color
