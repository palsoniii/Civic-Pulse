# Runbook

What to do, in plain words. So far for the local cluster. Restoring a backup and rebuilding the real server follow with that server.

All commands below are for this shell, which knows the tools and the cluster of this checkout:

```bash
bash --rcfile scripts/k8s/env.sh
```

## Release on the real server

Merge a pull request into `main`. The workflow does the rest: it builds and signs what changed and writes it to the branch `deploy`. Argo CD looks there every three minutes, then needs about 2½ minutes per service. Which services: see the summary of the workflow run, or `git fetch && git log origin/deploy`.

**Once, before the first release:** GitHub makes new images private, and the cluster has no key. After the first run on `main`, open [the packages](https://github.com/palsoniii?tab=packages), and for each of the seven: Package settings → Change visibility → Public. GitHub has no command for this.

## Roll back on the real server

```bash
git fetch origin && git switch deploy && git reset --hard origin/deploy
git log --oneline -5                 # find "Release <service> <version>"
git revert --no-edit <commit>
git push origin deploy && git switch main
```

Nothing is built. The pipeline leaves this version out until the code of the service changes, so fix or revert it on `main` as well. Was the version fine after all? Revert the revert in the same way.

To stop the pipeline from releasing anything for a while, turn off the workflow: `gh workflow disable CI`, later `gh workflow enable CI`.

## Release on the local cluster

A release is a commit that changes a line in `images.yaml` of the chart: `service: repository:version@digest`. Locally that file is in `.k8s/repo/infra/kubernetes/chart/`:

```bash
image="$(build complaint-service v2)"      # builds, publishes locally, prints the full name
sed -i.bak "s|^  complaint-service: .*|  complaint-service: $image|" .k8s/repo/infra/kubernetes/chart/images.yaml && rm .k8s/repo/infra/kubernetes/chart/images.yaml.bak
commit "Release complaint-service v2"
```

Watch it, or wait for the result:

```bash
node scripts/k8s/watch.mjs complaint-service
scripts/k8s/wait.sh
```

Changed the chart itself? `scripts/k8s/up.sh` copies it over and applies it.

## A release failed

Nothing is broken: users are on the old version. Find out why:

```bash
kubectl -n argocd get application civicpulse -o jsonpath='{.status.operationState.message}'
kubectl -n civicpulse get analysisruns,jobs            # which check, or which migration
kubectl -n civicpulse logs job/<name>                  # what k6 or the migration said
kubectl -n civicpulse logs -l app=complaint-service --tail 50
```

Then revert the commit (below). Until then no other release gets through.

## Roll back on the local cluster

Revert the commit. Never change the cluster by hand: Argo CD would undo it.

```bash
revert
scripts/k8s/wait.sh
```

If the version was live a short while ago, it is back within seconds of its turn, without new tests. Argo CD goes through all steps, which takes about a minute.

**A release is running and you see that it is bad?** The commit alone waits until the checks are done, up to two minutes. Stop it first, then revert:

```bash
kubectl -n civicpulse patch rollout complaint-service --subresource status --type merge -p '{"status":{"abort":true}}'
revert
```

The database keeps the new tables and columns. That is fine as long as migrations only add.

## A migration failed

The old version keeps running. Postgres undoes a failed migration completely, unless it has its own `COMMIT` in it.

1. `revert`, as above.
2. Look at the database: did anything stay behind?
   `kubectl -n civicpulse exec -it postgres-0 -- psql -U postgres -d complaints_db`
3. Tell Prisma it is rolled back. Without this no later migration runs:
   `scripts/k8s/forget-migration.sh complaint-service <name of the migration>`
   It also removes the failed job. Then `scripts/k8s/wait.sh`.
4. Fix the migration under a new name, and release again.

Did it fail for another reason, such as Postgres being down? Then nothing is wrong with the version: delete the failed job (`kubectl -n civicpulse delete job <name>`), revert, and release it again.

## Read an alert

Open a door to the monitoring, then see http://localhost:9090/alerts, http://localhost:3300 (Grafana), http://localhost:16686 (Jaeger):

```bash
kubectl -n civicpulse port-forward service/prometheus 9090 &
kubectl -n civicpulse port-forward service/grafana 3300:3000 &
kubectl -n civicpulse port-forward service/jaeger 16686
```

| Alert | Means | Do |
|---|---|---|
| `HighErrorRate` | A version fails more than 5% of its requests | During a release: wait, it goes back by itself. Otherwise read the log of that service, and revert the last release |
| `SlowRequests` | One in 20 takes over a second | Dashboard: which route? Then a trace in Jaeger |
| `ServiceDown` | No copy of an API or worker answers | `kubectl -n civicpulse describe pod -l app=<name>`: out of memory? cannot start? |
| `OutboxNotDraining` | Events wait. Nothing is lost | Is the worker of that service running? Is Redis full? |
| `NewDeadLetter` | An event failed for good | [ADR 3](adr/0003-event-retries.md): look at it, fix the cause, replay it |

## Argo CD hangs in an old release

It waits at most a few minutes for each step. To end it now:

```bash
kubectl -n argocd patch application civicpulse --type merge -p '{"status":{"operationState":{"phase":"Terminating"}}}'
```

## Stop and start the local cluster

`k3d cluster stop civicpulse` keeps everything. `scripts/k8s/up.sh` starts it again, and releases whatever changed in your code meanwhile.

## Start again from nothing (local)

This deletes the local cluster with its data:

```bash
.tools/k3d cluster delete civicpulse
rm -rf .k8s
scripts/k8s/up.sh
```
