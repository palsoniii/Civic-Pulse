#!/usr/bin/env bash
# Puts everything on the server that is not a release: HTTPS, Argo CD, Argo Rollouts, and the key for the secrets.
# From then on Argo CD runs what is in the branch "deploy". Safe to run again, also after an update of the tools.
#   scripts/production/install.sh          the tools only. Then make the secrets and get them into main
#   scripts/production/install.sh start    also starts CivicPulse
source "$(dirname "$0")/env.sh"
scripts/k8s/tools.sh
kubectl get nodes
KEY=.secrets/sealed-secrets-key.yaml
umask 077
kubectl apply -f infra/kubernetes/namespace.yaml -f infra/kubernetes/production/traefik.yaml
for ns in argocd argo-rollouts; do kubectl create namespace $ns --dry-run=client -o yaml | kubectl apply -f -; done
# A new server gets the key of the old one, or it could not read the secrets in Git
if [ -s "$KEY" ]; then kubectl apply -f "$KEY"; fi
kubectl apply --server-side --force-conflicts -k infra/kubernetes/sealed-secrets
kubectl apply --server-side --force-conflicts -k infra/kubernetes/rollouts
kubectl apply --server-side --force-conflicts -k infra/kubernetes/argocd
kubectl -n kube-system rollout status deploy/sealed-secrets-controller --timeout 300s
kubectl -n argocd rollout status deploy/argocd-redis deploy/argocd-repo-server statefulset/argocd-application-controller --timeout 300s
if [ ! -s "$KEY" ]; then
  kubectl -n kube-system get secret -l sealedsecrets.bitnami.com/sealed-secrets-key -o yaml > "$KEY"
  echo "IMPORTANT: put a copy of $KEY into your password manager. Without it, a new server cannot read the secrets in Git."
fi
if [ "${1:-}" = start ]; then
  kubectl apply -f infra/kubernetes/project.yaml -f infra/kubernetes/production/application.yaml
  echo "Argo CD now starts CivicPulse. About 5 minutes: kubectl -n argocd get application civicpulse --watch"
fi
