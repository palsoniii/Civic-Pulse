# 4. API and workers can run apart

**Status:** accepted, 2026-12-25

## Context
Every instance consumed events as soon as it started, so a new version that was not live yet already handled real ones.

## Decision
One image, one variable. `RUN_MODE` is `api` (requests only), `worker` (events, outbox, email) or `both` (default). All modes answer `/livez` (the process works) and `/readyz` (its database and Redis answer).

On SIGTERM a service reports not ready, waits `SHUTDOWN_DRAIN_MS` (2 s) for the load balancer to notice, finishes requests and events in progress, closes its connections and exits. `SHUTDOWN_DEADLINE_MS` (15 s) is the limit.

## Consequences: replacing a version
1. Run the migrations of the new version. They only add, so the old version keeps working.
2. Start the new stack without its workers: `docker compose up -d --wait web` starts everything the web app needs, and no worker.
3. Move traffic to it, then stop the old stack.
4. Start the new workers: `docker compose up -d --wait`.

**Keep this order for the first release after `11f445f`.** That version publishes without locks and keeps its "already handled" markers in Redis. If its workers overlap with new ones, an event can take effect twice. Events wait in the outbox during step 3, so notifications are late by that time, not lost.

Two more things apply to that release only:

- **Before step 1, on a large database,** empty the old outbox: `DELETE FROM "Outbox" WHERE published;` in the complaints database. The old version never does, and the migration rewrites that table while complaint writes wait.
- **During step 3** the new version can show a complaint up to 60 seconds old after a change made through the old one, because the old one does not clear the new cache.

Later versions may overlap completely.
