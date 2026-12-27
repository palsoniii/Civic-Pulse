#!/usr/bin/env bash
# Starts CivicPulse in a local Kubernetes cluster (k3d), the way production runs it. Needs Docker and about 8 GB of disk.
#   http://civicpulse.localhost:8088
# Stop it with .tools/k3d cluster stop civicpulse, remove it with .tools/k3d cluster delete civicpulse.
set -euo pipefail
"$(dirname "$0")/tools.sh"
source "$(dirname "$0")/env.sh"
mkdir -p .k8s/git

if ! k3d cluster get $CLUSTER > /dev/null 2>&1; then
  # Two CPUs, like the real server. Kubernetes is told that the others are taken
  spare=$(( $(docker info --format '{{.NCPU}}') - 2 ))
  k3d cluster create --config infra/kubernetes/local/k3d.yaml --volume "$PWD/.k8s/git:/git@server:0" \
    --k3s-arg "--kubelet-arg=system-reserved=cpu=$(( spare > 0 ? spare : 0 ))@server:0"
  docker update --cpus 2 k3d-$CLUSTER-server-0 > /dev/null
else
  k3d cluster start $CLUSTER > /dev/null
fi
k3d kubeconfig get $CLUSTER > "$KUBECONFIG"; chmod 600 "$KUBECONFIG"

echo "Building the images"
images="images:"
for s in $SERVICES; do images+=$'\n'"  $s: $(build "$s" "${VERSION:-v1}")"; done

rm -rf .k8s/repo; mkdir -p .k8s/repo/infra/kubernetes
[ -d .k8s/git/civicpulse.git ] || git init -q --bare -b main .k8s/git/civicpulse.git
git -C .k8s/repo init -q -b main
git -C .k8s/repo config user.name local; git -C .k8s/repo config user.email local@localhost
git -C .k8s/repo remote add origin "$PWD/.k8s/git/civicpulse.git"
git -C .k8s/repo fetch -q origin
if git -C .k8s/repo rev-parse -q --verify origin/main > /dev/null; then git -C .k8s/repo reset -q --soft origin/main; fi
cp -R infra/kubernetes/chart .k8s/repo/infra/kubernetes/; cp -R infra/observability .k8s/repo/infra/
echo "$images" > .k8s/repo/infra/kubernetes/chart/images.yaml

echo "Setting up the cluster"
kubectl apply -f infra/kubernetes/namespace.yaml -f infra/kubernetes/traefik.yaml > /dev/null
for ns in argocd argo-rollouts; do kubectl create namespace $ns --dry-run=client -o yaml | kubectl apply -f - > /dev/null; done
kubectl apply --server-side --force-conflicts -k infra/kubernetes/rollouts > /dev/null
kubectl apply --server-side --force-conflicts -k infra/kubernetes/local > /dev/null
scripts/k8s/secrets.sh
kubectl -n argocd rollout status deploy/argocd-redis deploy/argocd-repo-server statefulset/argocd-application-controller --timeout 300s > /dev/null
commit "Start"
kubectl apply -f infra/kubernetes/project.yaml -f infra/kubernetes/local/application.yaml > /dev/null
echo "Waiting until everything runs"
scripts/k8s/wait.sh
# Traefik hears about new pods a moment later. 401: web, the gateway and Redis answer, and nobody is signed in
for _ in $(seq 60); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://civicpulse.localhost:8088/api/v1/complaints)" = 401 ] && break
  sleep 1
done
[ "$(curl -s -o /dev/null -w '%{http_code}' http://civicpulse.localhost:8088/api/v1/complaints)" = 401 ] || { echo "The site does not answer" >&2; exit 1; }
echo "Ready: http://civicpulse.localhost:8088"
