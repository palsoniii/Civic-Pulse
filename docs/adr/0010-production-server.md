# 10. One free server, and what keeps it safe

**Status:** accepted, 2026-12-27. Built and tested locally. Not yet run on a real server.

## Context

The site has to be public, cost nothing, and survive bots, a lost server and an owner who is asleep. Oracle's free offer is 2 Arm CPUs, 12 GB of memory, 200 GB of disk, 5 disk backups and 20 GB of object storage ([limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm), read on 2026-12-27).

## Decision

**Server.** Terraform (describes the server as code) creates it with fixed sizes inside the free limits. k3s is installed at the first start, in the version of the local cluster, checked against its checksum. A budget of 1 is set only so that a cent of cost leads to an email.

**Doors.** Only 80 and 443 are open. SSH is reachable only through Oracle's bastion, a free service that checks who you are; the Kubernetes API, Argo CD, Grafana, Prometheus and Jaeger only through that SSH connection. No VPN and no login pages to look after.

**HTTPS.** Traefik gets and renews the certificates itself. cert-manager would be three more programs for two names.

**Secrets.** Sealed Secrets (a controller that decrypts secrets kept in Git). Anyone may read the files; only the key in the cluster opens them. The key does not change by itself, so one offline copy is enough to rebuild the server.

**Backups.** Every night `pg_dump` of all five databases, and the photos, with restic (encrypts, and stores only what changed) to object storage. 7 daily and 4 weekly ones stay. It reports a failure when all together pass 15 GB. Every Sunday the newest one is restored into empty databases, and the rows of each table are compared with the count from the same moment as the dump. Oracle's own weekly copy of the disk comes on top.

**Demo mode** (`demo.enabled`, off by default). Registration and changes to a profile are closed, two shared accounts are on the login page, everything is reset at 03:00 UTC, email ends in the inbox inside the cluster. A visitor may file 20 complaints an hour and upload 20 photos a day, all visitors together 300. Wrong passwords count per visitor and not per account, so nobody can lock the demo accounts for others.

**Alerts.** Alertmanager (sends alerts on) to [ntfy](https://ntfy.sh), an app that shows whatever is sent to a name that only you know. No account. A GitHub workflow asks the site from outside every ten minutes.

## Consequences

- One server. When it is down, so is the site, until it is rebuilt from the [runbook](../RUNBOOK.md).
- Whoever has the offline copy of the key and the repository has all secrets. Keep it in a password manager.
- A backup is up to a day old. In demo mode that is irrelevant, with real users it is not.
- The storage key on the server can also delete the backups. The weekly copy of the disk cannot be reached with it.
- Oracle takes back free servers that stay below 20% of CPU, network **and** memory for a week. We use about 25% of the memory, which is not far above.
- GitHub starts scheduled workflows late at busy times, and stops them after 60 days without a commit. "Down" may arrive after 20 minutes, not 10.
- ntfy.sh can read the alerts. They name services, never people or secrets.
