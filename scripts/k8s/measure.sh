#!/usr/bin/env bash
# Memory and CPU of the whole local cluster, Kubernetes and Argo CD included:
#   scripts/k8s/measure.sh 60     for 60 seconds, average and highest
source "$(dirname "$0")/env.sh"
node=k3d-$CLUSTER-server-0
until="$(( $(date +%s) + ${1:-60} ))"
while [ "$(date +%s)" -lt "$until" ]; do docker stats --no-stream --format '{{.CPUPerc}} {{.MemUsage}}' "$node"; done | awk '
  { cpu = $1 + 0; memory = $2 + 0; if ($2 ~ /GiB/) memory *= 1024
    n++; cpus += cpu; memories += memory; if (cpu > maxCpu) maxCpu = cpu; if (memory > maxMemory) maxMemory = memory }
  END { printf "Whole server, %d samples: memory %.2f GB on average, %.2f GB at most. CPU %.0f%% on average, %.0f%% at most (200%% = both CPUs)\n",
    n, memories / n / 1024, maxMemory / 1024, cpus / n, maxCpu }'
echo "Containers now, in MB:"
docker exec "$node" crictl stats -o json | python3 -c '
import collections, json, sys
sums = collections.Counter()
for c in json.load(sys.stdin)["stats"]:
    labels = c["attributes"]["labels"]
    sums[labels["io.kubernetes.pod.namespace"], c["attributes"]["metadata"]["name"]] += int(c.get("memory", {}).get("workingSetBytes", {}).get("value", 0)) / 2**20
for (namespace, name), size in sums.most_common(): print(f"{size:6.0f}  {namespace}/{name}")
print(f"{sum(sums.values()):6.0f}  all containers. The rest is Kubernetes itself")'
kubectl get node -o json | python3 -c '
import json, sys; print("CPUs and memory that Kubernetes may hand out:", json.load(sys.stdin)["items"][0]["status"]["allocatable"]["cpu"])'
kubectl describe node | sed -n '/Allocated resources/,/memory/p' | tail -2
