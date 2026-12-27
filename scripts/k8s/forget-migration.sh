#!/usr/bin/env bash
# After a migration failed and its release was reverted: tells Prisma that it is rolled back, so the next one can run,
# and removes the failed job.
#   scripts/k8s/forget-migration.sh complaint-service 20261225150000_name
# Look at the database first. Postgres undoes a failed migration completely, unless it has its own COMMIT in it.
source "$(dirname "$0")/env.sh"
job="$(kubectl $NS get jobs -l "app=$1-migrate" -o jsonpath='{range .items[?(@.status.failed)]}{.metadata.creationTimestamp} job/{.metadata.name}{"\n"}{end}' | sort | tail -1 | cut -d' ' -f2)"
[ -n "$job" ] || { echo "No migration of $1 has failed" >&2; exit 1; }
kubectl $NS get "$job" -o json | python3 -c '
import json, sys
job = json.load(sys.stdin); spec = job["spec"]["template"]["spec"]
spec["containers"][0]["command"] = ["prisma", "migrate", "resolve", "--rolled-back", sys.argv[2]]
print(json.dumps({"apiVersion": "batch/v1", "kind": "Job",
    "metadata": {"name": "forget-migration", "namespace": "civicpulse"},
    "spec": {"backoffLimit": 0, "ttlSecondsAfterFinished": 60, "template": {"metadata": {"labels": {"app": sys.argv[1] + "-migrate"}}, "spec": spec}}}))
' "$1" "$2" | kubectl $NS create -f -
kubectl $NS wait --for=condition=complete job/forget-migration --timeout 60s
kubectl $NS logs job/forget-migration
kubectl $NS delete job/forget-migration "$job"
