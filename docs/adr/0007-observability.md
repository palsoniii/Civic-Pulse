# 7. Metrics, traces and alerts are written by hand and run next to the app

**Status:** accepted, 2026-12-25

## Context
Nothing told anyone that a worker had stopped or that an event had failed for good. The next step is a blue-green switch on one small server, where the new version has to be compared with the old one. That server runs everything, so the tools must be light. No personal data may end up in them.

## Decision
- **Prometheus, Grafana and Jaeger, in a Compose profile.** `COMPOSE_PROFILES=observability` starts them and makes the services send traces. Jaeger takes in OpenTelemetry data itself, so there is no separate collector.
- **Spans are created in our code, not by automatic instrumentation.** That would record URLs, SQL and error texts, and with them ids, signed links and email addresses. There are only a few places to cover: a request, the outbox, an event, a message going out. A span that fails says so, without the error text; the log line with the same trace id has it.
- **The trace travels inside the event**, as the optional field `traceparent`. The event is stored as JSON in the outbox row, so this needs no new column, and a publisher from the version before passes it on. Queued emails have it in a new column of `NotificationLog`.
- **The gateway starts every trace** and ignores a `traceparent` from outside. Otherwise clients could have all their requests recorded, or write into traces of others. An `X-Trace-Id` that a client sends still comes back, and is in the log as `request_id`.
- **Nothing waits for the collector.** Spans leave in the background, at most 2048 wait, and the rest is dropped. Stopping a service waits 2 seconds for it at most.
- **The gateway learns the route pattern from the service that answers**, in a response header it removes. It only forwards, and a second list of all routes would go out of date.
- **Metrics have a port of their own** (9464 in Docker), which is neither published nor proxied.
- **APIs report the outbox too**, not only workers. It fills up exactly when the workers are gone.
- **The dead-letter alert uses the total that Redis keeps**, not a counter in the worker. A worker can give up on an event right after it starts, before Prometheus has ever read it.
- **Every container has a memory limit**, and Node's heap is capped below it. Node takes 259 MB for its heap even in a container that has 128 MB, and would be killed instead of cleaning up. Redis refuses new data when it is full; events then wait in the outbox.

New dependencies, all in `shared-middleware`:

| Package | For |
|---|---|
| `@prometheus-io/client` | Metrics. The official successor of `prom-client` |
| `@opentelemetry/api`, `sdk-trace`, `core`, `resources` | Spans, sampling, the `traceparent` format, naming the service |
| `@opentelemetry/context-async-hooks` | Knowing the current trace after an `await` |
| `@opentelemetry/exporter-trace-otlp-http` | Sending spans |

## Consequences
- **Alerts show up in Prometheus and Grafana, and nobody gets a message.** That needs an Alertmanager and a decision about who is told, and how.
- Jaeger keeps the last 5000 traces in memory. They are gone when it restarts. Prometheus keeps 7 days, at most 1 GB.
- Grafana has no login. It is read-only and listens on the machine itself only. Reach it on a server through an SSH tunnel.
- During an update, a version without tracing starts new traces in the middle. Nothing else changes.
- Database queries, Redis commands and calls to storage are not in the traces. A slow query shows as a slow request.
- `ServiceDown` knows services it has seen in the last day. One that never started is not reported.
