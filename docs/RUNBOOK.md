# Runbook

What to do, in plain words.

The commands with `kubectl` are for a shell that knows the tools and one of the two clusters.

The local one: `bash --rcfile scripts/k8s/env.sh`

The real one: leave `scripts/production/connect.sh` running in one terminal, and in another `bash --rcfile scripts/production/env.sh`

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

## Set up the real server

You need [Terraform](https://developer.hashicorp.com/terraform/install) 1.17, the [Oracle command line](https://docs.oracle.com/en-us/iaas/Content/API/SDKDocs/cliinstall.htm), an SSH key, and a domain or two free subdomains. Everything below stays within what Oracle gives for free. No password or key goes into Git or a chat.

1. **Oracle.** Create the account, then `oci setup config`: this writes `~/.oci/config`, which Terraform uses.
2. **Values.** `cp infra/server/terraform.tfvars.example infra/server/terraform.tfvars` and fill it in. Git ignores it.
3. **Server.** `scripts/production/create-server.sh` shows the plan and asks. "Out of host capacity" is normal: it tries again every ten minutes. Another `availability_domain` may be quicker.
4. **Names.** Point both names to the address from `terraform -chdir=infra/server output public_ip`. Put them into `infra/kubernetes/chart/values-production.yaml`. Do this before step 6: HTTPS works only once the names do.
5. **Tools.** After about five minutes, `scripts/production/connect.sh` in one terminal and `scripts/production/install.sh` in another.
6. **Secrets.** `scripts/production/secrets.sh` writes a form, `.secrets/production.env`. Fill it in, start it again. Install the ntfy app and subscribe to the name in `ALERTS_URL`.
7. **Release.** Merge the changed `values-production.yaml`, `cert.pem` and the files in `infra/kubernetes/chart/sealed/` through a pull request. Make the images public (see above). When the branch `deploy` has them, `scripts/production/install.sh start`.
8. **Check from outside.** `gh variable set SITE_URL --body https://your.name`, and `gh secret set ALERTS_URL`, which asks for the value. Then `gh workflow run uptime.yml`.
9. **Keep offline**, in your password manager: `.secrets/production.env` and `.secrets/sealed-secrets-key.yaml`. With these two and the repository you can rebuild everything. Without them the backups are unreadable.

To test the alerts: `kubectl -n civicpulse exec deploy/alertmanager -- amtool --alertmanager.url http://127.0.0.1:9093 alert add Test severity=critical --annotation summary=Test`

## Restore a backup

```bash
scripts/production/restore.sh list              # which ones there are
scripts/production/restore.sh check             # try the newest one, changes nothing
scripts/production/restore.sh replace           # REPLACES all databases and photos with it
scripts/production/restore.sh replace 1a2b3c4d  # or with that one
```

It asks before it replaces. Sign in again afterwards.

## Rebuild the server from nothing

The server is gone, or you no longer trust it. You need the two files from step 9 above in `.secrets/`.

1. `terraform -chdir=infra/server taint oci_core_instance.main` if it still exists, then `scripts/production/create-server.sh`. Address and backups stay.
2. Delete `.secrets/known_hosts`, then `scripts/production/connect.sh`.
3. `scripts/production/install.sh start`. It puts the old key back first, so the secrets in Git still work.
4. When the site answers: `scripts/production/restore.sh replace`. In demo mode you can skip this.

Did somebody get into the server? Then its secrets are known. Do not put the old key back: delete `.secrets/sealed-secrets-key.yaml`, `infra/kubernetes/sealed-secrets/cert.pem` and the files in `infra/kubernetes/chart/sealed/`, make new storage keys in the Oracle console, and follow "Set up the real server" from step 5.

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

On the real server these also reach your phone, and there are more:

| Alert | Means | Do |
|---|---|---|
| `CivicPulse is down` | GitHub cannot reach the site | `scripts/production/connect.sh` works? Then `kubectl get pods -A`. If not, look at the server in the Oracle console, reboot it there |
| `ReleaseRolledBack` | The new version was bad, users are on the old one | "A release failed", then "Roll back on the real server" |
| `ReleaseStuck` | For 30 minutes the cluster has not been what Git says | "A release failed" |
| `DiskAlmostFull` | Less than 25% is free | `kubectl -n civicpulse exec postgres-0 -- du -sh /var/lib/postgresql/data`, and `/data` in `storage-0` |
| `NightlyJobFailed` | No backup, or no reset of the demo, for over a day | `kubectl -n civicpulse get jobs`, then `logs job/<name> --all-containers`. "More than 15 GB": keep fewer in `files/backup.sh` |
| `RestoreCheckFailed` | The weekly try of the backup did not work | `scripts/production/restore.sh check` says why. Until it works, you have no backup |
| `CertificateExpires` | HTTPS stops in under 14 days | Do both names still point to the server? `kubectl -n kube-system logs deploy/traefik` |
| `MonitoringBroken` | One source of numbers is gone, so an alert above may be missing | `kubectl get pods -A`: is one not running? |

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
