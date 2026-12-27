#!/usr/bin/env bash
# Restores a backup. The services keep running, but answer slowly or with errors for some seconds.
#   scripts/production/restore.sh check              restores the newest into empty databases, compares, removes them
#   scripts/production/restore.sh replace [id]       REPLACES all databases and photos with the newest backup, or this one
#   scripts/production/restore.sh list               which backups there are
# TARGET=k8s uses the local cluster (scripts/k8s/test-production.sh).
source "$(dirname "$0")/../${TARGET:-production}/env.sh"
mode="${1:-}"; snapshot="${2:-latest}"
case "$mode" in check | list) ;; replace)
  if [ "${YES:-}" != 1 ]; then
    read -rp "All databases and photos are replaced with backup '$snapshot'. Type 'replace' to go on: " answer
    [ "$answer" = replace ] || exit 1
  fi ;;
*) sed -n 's/^#   //p' "$0"; exit 1 ;; esac
job="restore-$mode-$(date +%s)"
kubectl $NS get cronjob restore-check -o json | python3 -c '
import json, sys
job, mode, snapshot = sys.argv[1:]
spec = json.load(sys.stdin)["spec"]["jobTemplate"]["spec"]
spec.update(backoffLimit=0, ttlSecondsAfterFinished=3600)
pod = spec["template"]["spec"]
if mode == "list":
    pod["containers"] = pod.pop("initContainers")
    pod["containers"][0]["command"] = ["restic", "snapshots"]
for container in pod.get("initContainers", []) + pod["containers"]:
    for env in container.get("env", []):
        if env["name"] in ("MODE", "SNAPSHOT"): env["value"] = {"MODE": mode, "SNAPSHOT": snapshot}[env["name"]]
print(json.dumps({"apiVersion": "batch/v1", "kind": "Job", "metadata": {"name": job, "namespace": "civicpulse"}, "spec": spec}))
' "$job" "$mode" "$snapshot" | kubectl $NS create -f - > /dev/null
until [ -n "$(kubectl $NS get job "$job" -o jsonpath='{.status.succeeded}{.status.failed}')" ]; do sleep 2; done
kubectl $NS logs "job/$job" --all-containers
[ "$(kubectl $NS get job "$job" -o jsonpath='{.status.succeeded}')" = 1 ]
