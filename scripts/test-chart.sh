#!/usr/bin/env bash
# Checks the Helm chart with every set of values, against the definitions of the Kubernetes version we run, and the
# GitHub workflows. Needs Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/k8s/tools.sh
SCHEMAS=https://raw.githubusercontent.com/yannh/kubernetes-json-schema/d1c4696e4196b30341bd6831f1eaead0585ce936/{{.NormalizedKubernetesVersion}}-standalone{{.StrictSuffix}}/{{.ResourceKind}}{{.KindSuffix}}.json
# Argo's own kinds
OTHERS='https://raw.githubusercontent.com/datreeio/CRDs-catalog/b2fda0af6c83ddb67f0f3190d0170c5daac622e6/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'
images="$(mktemp)"; trap 'rm -f "$images"' EXIT
{ echo "images:"; for s in user-service notification-service media-service complaint-service admin-service gateway web; do echo "  $s: example.org/$s:test@sha256:$(printf '0%.0s' {1..64})"; done; } > "$images"

for values in infra/kubernetes/chart/values-*.yaml; do
  echo "== $values"
  .tools/helm lint --quiet --strict infra/kubernetes/chart -f "$images" -f "$values"
  .tools/helm template civicpulse infra/kubernetes/chart -n civicpulse -f "$images" -f "$values" \
    | docker run --rm -i ghcr.io/yannh/kubeconform:v0.8.0@sha256:faffaf43f95aa6425306e1ab8d6fcad72acb9049158f38e574c085ea1ec0f64e \
      -strict -summary -kubernetes-version 1.37.4 -schema-location "$SCHEMAS" -schema-location "$OTHERS"
done
echo "== workflows"
docker run --rm -v "$PWD:/repo:ro" -w /repo rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667 -color
