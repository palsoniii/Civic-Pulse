# 5. Workers get their own containers

**Status:** accepted, 2026-12-25

## Context
[ADR 4](0004-api-worker-split.md) made it possible to run API and workers apart, but Docker Compose still ran both in one process. A slow or crashing worker could take the API with it, and starting a new version always started its event handling too.

## Decision
- Every service with background work runs as two containers: `complaint-service` (`RUN_MODE=api`) and `complaint-worker` (`RUN_MODE=worker`), and likewise for user, admin and notification. The gateway and media-service have no background work.
- The worker `extends` its service in `docker-compose.yml`, so both always have the same image and settings.
- Nothing waits for a worker to start, and no worker waits for an API. Work passes between them only through the database and Redis.
- Development keeps one process per service (`RUN_MODE=both`).

## Consequences
- With workers stopped, requests keep working and events wait in the outbox. With an API stopped, its worker carries on.
- Any number of workers can run: each event still takes effect once ([ADR 3](0003-event-retries.md)).
- Four more Node.js processes: about 135 MiB in total, in a stack that uses about 480 MiB when idle.
- A stopped worker is easy to miss, because requests still succeed. The `ServiceDown` and `OutboxNotDraining` alerts cover it ([ADR 7](0007-observability.md)).
