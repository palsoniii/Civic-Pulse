# For the other scripts here. Or as a shell of your own: bash --rcfile scripts/k8s/env.sh
# Uses only its own cluster and its own settings file.
[[ $- == *i* ]] || set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
export PATH="$PWD/.tools:$PATH" KUBECONFIG="$PWD/.k8s/kubeconfig"
CLUSTER=civicpulse
REGISTRY=localhost:5055/civicpulse
SERVICES="user-service notification-service media-service complaint-service admin-service gateway web"
NS="-n civicpulse"

# build <service> <version>: builds and publishes to the local registry, and prints repository:version@digest
# Without the build record, which has the time in it: the same code must give the same digest, or it is a new release
build() {
  local ref="$REGISTRY/$1:$2"
  if [ "$1" = web ]; then docker build -q --provenance=false -f infra/docker/web.Dockerfile -t "$ref" . > /dev/null
  else docker build -q --provenance=false -f infra/docker/service.Dockerfile --build-arg "SERVICE=$1" --build-arg "PORT=$(port "$1")" -t "$ref" . > /dev/null; fi
  publish "$ref"
}
publish() { docker push -q "$1" > /dev/null; echo "$1@$(docker image inspect "$1" --format '{{range .RepoDigests}}{{println .}}{{end}}' | sed -n "s|^${1%:*}@||p" | head -1)"; }
port() { case "$1" in gateway) echo 3000 ;; user-service) echo 3001 ;; complaint-service) echo 3002 ;; admin-service) echo 3003 ;; notification-service) echo 3004 ;; media-service) echo 3005 ;; esac; }

# commit <message>: what is in .k8s/repo becomes what the cluster should run
commit() {
  git -C .k8s/repo add -A
  git -C .k8s/repo diff --cached --quiet HEAD 2> /dev/null || git -C .k8s/repo commit -qm "$1"
  push
}
push() {
  git -C .k8s/repo push -q origin HEAD:main
  # Look now, not at the next check in up to three minutes. At the very first start there is no application yet
  kubectl -n argocd annotate application -l app=civicpulse argocd.argoproj.io/refresh=normal --overwrite > /dev/null
}
# The way back: undo the newest commit
revert() { git -C .k8s/repo revert --no-edit HEAD > /dev/null; push; }
