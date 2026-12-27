# 8. Kubernetes with blue-green releases, one service at a time

**Status:** accepted, 2026-12-25. Replaces the "two full stacks side by side" of [ADR 4](0004-api-worker-split.md) on Kubernetes.

## Context
Releases should not lose a request, and a bad one should go away by itself. The target is one free server with two Arm CPUs and 12 GB of memory. Two copies of everything would not fit its CPUs.

## Decision
| Tool | For |
|---|---|
| k3s | Kubernetes in one small program, with Traefik, storage and network rules included |
| Helm chart, `infra/kubernetes/chart` | One template for all services. `values.yaml` says how they differ, `images.yaml` which versions run |
| Argo Rollouts | Runs the new version next to the old one, checks it, switches, and switches back |
| Argo CD, only its core | Applies what is in Git, in the right order. Plain Helm cannot wait for one service before it starts the next |
| k6 | The test before the switch, and steady traffic after it |
| k3d | k3s in Docker, for a laptop and CI |

**A release, per service, in the order of `values.yaml`:**
1. A job runs the migrations from the service's own image.
2. The new API starts beside the old one. No user reaches it.
3. k6 calls it through its preview service. Every answer must be right.
4. All traffic switches at once.
5. For 100 seconds k6 sends 10 requests a second, and Prometheus is asked every 5 seconds: at most 2% server errors, 95% of answers within a second. If not, traffic goes back to the old version.
6. Only then the worker is replaced.
7. The old API stays for 5 minutes. Going back to it in that time needs no start and no new test.

**When a step fails, everything after it stays as it was**, also the services further down the list. The commit has to be reverted, or followed by a fix. Argo CD does not try a failed release again by itself: that would put a bad version live twice.

## How the expected problems are handled
- **No visitors, no numbers.** k6 makes the traffic. No result, or "not a number", counts as a failure.
- **One change does not restart everything.** `APP_VERSION` is the tag of the service's own image, and a migration job is named after its own content. Changing one line in `images.yaml` touches that service only. Images are built without Docker's build record, which contains the time: with it, unchanged code got a new digest and was released again.
- **nginx** gets the gateway's full name, `gateway.civicpulse.svc.cluster.local`.
- **Visitor addresses.** Traefik listens on the server's own ports, because the load balancer of k3s would hide the address. Traefik drops what visitors claim in `X-Forwarded-For`; then come Traefik and nginx, so `TRUST_PROXY` is 2. `scripts/k8s/test-security.sh` checks it with two visitors, who both lie.
- **`ServiceDown`.** Prometheus finds pods by itself and gives them the same `app` names as in Compose, so the rules and their tests are shared. It needs one of two copies to run, so a switch raises nothing.
- **Two CPUs.** One service at a time, and low requests: about 0.8 CPU for everything.
- **Web has no metrics**, it is nginx. Its check after the switch is k6 alone.
- **A new pod is let through the network rules about a second after it starts.** The checks first wait for a connection, then get strict.

## Rolling back code does not roll back the database
A migration that ran stays, also when its version is taken back seconds later. So:
- Migrations only add. The version before must work with the new tables. Remove a column at least one release after the last code that used it, never in the same one.
- Going back to an old version does not run its migration job again: it is still there and finished.
- A failed migration blocks all later ones until it is marked as rolled back. [The runbook](../RUNBOOK.md) says how.

Versions of different services now run next to each other, in any mix, for minutes. An API or event may therefore only change in ways that both neighbours understand, as with the database.

## Consequences
- Postgres, Redis and the photo storage run once each. Replacing them is an outage of some seconds.
- **One Postgres server with five databases** saves memory over five servers. Each service has a user that cannot connect to the other four.
- **A release takes about 2½ minutes per service**, most of it watching.
- **The error check works per service, not per route.** A route that fails while others get 50 times as many requests stays under 2%. The test before the switch should call each route that matters.
- Errors of the new version reach users until the checks see them. The table in the README has the measured time.
- A release that changes only settings, not the image, keeps its version. The error rate is then that of old and new together for the first 30 seconds.
- Finished migration jobs are kept, one per version. They cost nothing but a line in a list.
- Network rules cover who may connect to a pod, not where a pod may connect to.
- The storage container's image would run as root. Here it runs as a normal user, as every container does, with a read-only file system.
