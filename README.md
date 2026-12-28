<div align="center">

# CivicPulse

**A microservices-based civic complaint and infrastructure resolution platform.**

### [Open the demo](https://civicpulse-demo-self.vercel.app)

The real web app with sample data in your browser, and a release console to try blue-green and canary releases. The services, databases and Kubernetes do not run there: they are in this repository and tested in CI.

CivicPulse models the full lifecycle of a municipal complaint system — citizens report civic issues (potholes, water leaks, streetlight failures), the platform routes them through department assignment, tracks SLA compliance, and notifies citizens as status changes. Built as five independently deployable Node.js services behind a single API gateway, with Redis Streams driving async workflows and per-service PostgreSQL databases enforcing domain isolation.

[![Node.js](https://img.shields.io/badge/Node.js-Express%205-339933?logo=node.js&logoColor=white)](https://expressjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?logo=typescript)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15%20%7C%20Prisma%205-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-Streams-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![React](https://img.shields.io/badge/React-19%20%7C%20Vite-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

---

## Table of Contents

- [Problem Statement](#problem-statement)
- [Architecture](#architecture)
- [Database Design](#database-design)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Repository Structure](#repository-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Running the Services](#running-the-services)
- [The public demo](#the-public-demo)
- [Releases on Kubernetes](#releases-on-kubernetes)
- [API Reference](#api-reference)
- [Known Limitations](#known-limitations)
- [License](#license)

---

## Problem Statement

Civic complaint handling in most municipalities is fragmented across phone calls, paper forms, or apps with no visibility into resolution status. CivicPulse addresses this with a structured pipeline:

- **Citizens** submit complaints with category, geolocation, and priority, and track status in real time.
- **Departments** receive assignments and are held against SLA rules keyed by category and priority.
- **Administrators** get a dashboard view of open/in-progress/resolved counts and active SLA violations.

The domain model enforces a strict complaint lifecycle state machine (`OPEN → IN_PROGRESS → RESOLVED → CLOSED`, with `REJECTED` as an early exit), and every transition is persisted to a status history table for auditability.

## Architecture

A single public entry point (the gateway) fronts five isolated backend services, each owning its own database. The gateway verifies the JWT, strips the raw `Authorization` header, and injects the user (`x-user-id`, `x-user-role`) and a short-lived signed service token before proxying. Downstream services never see the raw user token. They verify the service token, then check roles and ownership themselves.

```mermaid
flowchart LR
    Client(["Browser / API Client"]) --> GW["Gateway :3000\n(JWT verify, header injection)"]

    GW -->|"/api/v1/users\npublic: register/login/refresh"| US["user-service :3001"]
    GW -->|"/api/v1/complaints"| CS["complaint-service :3002"]
    GW -->|"/api/v1/admin\nADMIN / SUPERADMIN only"| AS["admin-service :3003"]
    GW -->|"/api/v1/notifications"| NS["notification-service :3004"]
    GW -->|"/api/v1/media\npermission to upload, not the file"| MS["media-service :3005"]

    US --> PGU[("postgres-users")]
    CS --> PGC[("postgres-complaints")]
    AS --> PGA[("postgres-admin")]
    NS --> PGN[("postgres-notifications")]
    MS --> PGM[("postgres-media")]
    CS <-->|"signed calls:\nwho filed it / photo links"| MS

    Client <-->|"photos, with short-lived\nsigned forms and links"| ST[("S3-compatible storage")]
    MS --> ST
```

Each service with background work runs as two containers from one image: an API that answers requests, and a worker (`user-worker`, `complaint-worker`, `admin-worker`, `notification-worker`, `media-worker`) that publishes and handles events, sends email and processes photos. With the workers stopped, people can still file and change complaints; notifications, dashboard updates and photos follow when the workers return.

Async work is decoupled from the write path via Redis Streams. Every service writes its events to a transactional **outbox** table together with the change itself, so a committed change always has its event. Events are published at least once and take effect once: consumers record each event in the same transaction as its effect. Failed events are retried 8 times over about 20 minutes (photos: 6 times over about 3 minutes), then moved to a dead-letter stream, from where they can be replayed.

```mermaid
flowchart LR
    US2["user-worker\n(outbox)"] -->|"user.registered\nuser.updated"| UE[("user:events")]
    CS2["complaint-worker\n(outbox)"] -->|"complaint.created\nstatus changed"| CE[("complaints:events")]
    AS2["admin-worker\n(outbox)"] -->|"complaint.assigned"| CE

    UE --> NSc["notification-worker\n(notification-user-group)"]
    CE --> NSc2["notification-worker\n(notification-group)"]
    CE --> ASc["admin-worker\n(admin-projection-group)"]

    MS2["media-worker\n(outbox)"] -->|"media.confirmed\nmedia.uploaded"| ME[("media:events")]
    ME -->|"media.confirmed"| MSc["media-worker\n(media-process-group)"]
    ME -->|"media.uploaded"| CSc["complaint-worker\n(media-link-group)"]
```

**How a photo gets onto a complaint:**

```mermaid
sequenceDiagram
    participant B as Browser
    participant M as media-service
    participant S as Storage
    participant W as media-worker
    participant C as complaint-service
    B->>M: May I add a photo to this complaint?
    M->>C: Who filed it? (signed call)
    M-->>B: Signed upload form (10 minutes, one key, one type, 10 MB)
    B->>S: The file
    B->>M: Uploaded
    M-->>W: media.confirmed
    W->>S: Reads the original, saves a new image without metadata
    W-->>C: media.uploaded (object keys)
    B->>C: Show the complaint
    C->>M: Links for these keys (signed call)
    C-->>B: Complaint with links that expire
```

**Watching it:** every API and worker counts and times what it does, and passes a trace on, also through the outbox and Redis. That part is optional and off by default.

```mermaid
flowchart LR
    APP["5 APIs + gateway\n5 workers"] -->|"traces, in the background"| J["Jaeger :16686"]
    P["Prometheus :9090\nmetrics and alert rules"] -->|"reads port 9464,\nnot reachable from outside"| APP
    G["Grafana :3001\ntwo dashboards"] --> P
```

**Key design decisions:**

| Decision | Why |
|---|---|
| Gateway strips client-sent identity headers and the raw `Authorization` header, then injects its own with a signed service token | Downstream services never see raw JWTs — trust boundary sits at the gateway |
| [Outbox](docs/adr/0001-outbox.md) in every service that emits events | A committed change always has its event, even if Redis is down at that moment |
| [Signed service tokens](docs/adr/0002-service-identity.md) | A caller inside the network cannot pose as the gateway. Also lists what still works when Redis is down |
| [Retries and dead letters](docs/adr/0003-event-retries.md) | A failed event is not lost, and a repeated one changes nothing |
| [API and workers can run apart](docs/adr/0004-api-worker-split.md), and [do so in Docker](docs/adr/0005-worker-containers.md) | A new version can take traffic before it handles events, and either half can stop without stopping the other |
| Redis-backed JWT ID revocation + single-use, hashed refresh tokens | Access tokens are revocable server-side; refresh tokens are never stored in plaintext |
| [Photos go straight to private storage](docs/adr/0006-photo-uploads.md) and are always re-encoded | Large files stay out of the gateway, and nobody sees the GPS position a phone puts into a photo |
| [Metrics and traces are written by hand](docs/adr/0007-observability.md) | Automatic ones would record ids, links and email addresses |
| [Blue-green releases on Kubernetes](docs/adr/0008-kubernetes-blue-green.md), one service at a time | A bad version goes away by itself, and two CPUs are enough |
| [Releases go through a branch of their own](docs/adr/0009-delivery-pipeline.md) | GitHub needs no access to the cluster, and `main` can be protected |
| Per-service database | No service can bypass another's domain boundary at the data layer |

## Database Design

Each service owns its schema outright — there are **no cross-database foreign keys**. Services that need to reference another service's entity (e.g. a complaint's `reporterId`, an assignment's `departmentId`) store the ID as a plain string and resolve it via API calls, not a DB-level join. This is the standard database-per-service trade-off: strong domain isolation in exchange for giving up referential integrity across boundaries.

<details>
<summary><strong>user-service</strong> — auth, sessions</summary>

```mermaid
erDiagram
    USER ||--o{ REFRESH_TOKEN : has

    USER {
        string id PK
        string email UK
        string passwordHash
        string role "CITIZEN | ADMIN | SUPERADMIN"
        string phone
        datetime createdAt
        datetime updatedAt
    }
    REFRESH_TOKEN {
        string id PK
        string tokenHash UK
        string userId FK
        datetime expiresAt
        boolean revoked
        string family
        datetime createdAt
        datetime revokedAt
    }
    OUTBOX {
        string id PK
        bigint seq "order of writing"
        string key "events with one key stay in order"
        string eventType
        string payload
        boolean published
    }
```
</details>

<details>
<summary><strong>complaint-service</strong> — complaint lifecycle, status history, outbox</summary>

```mermaid
erDiagram
    COMPLAINT ||--o{ STATUS_HISTORY : has
    COMPLAINT ||--o{ MEDIA_REF : has
    COMPLAINT ||--o{ OUTBOX : emits

    COMPLAINT {
        string id PK
        string reporterId "user-service User.id — no FK"
        string category "POTHOLE | GARBAGE | WATER_LEAK | STREETLIGHT | OTHER"
        string description
        float lat
        float lng
        string address "for people to read, may be empty"
        string status "OPEN | IN_PROGRESS | RESOLVED | CLOSED | REJECTED"
        string priority "LOW | MEDIUM | HIGH | CRITICAL"
        datetime createdAt
        datetime updatedAt
    }
    STATUS_HISTORY {
        string id PK
        string complaintId FK
        string fromStatus
        string toStatus
        string changedBy
        string reason
        datetime changedAt
    }
    MEDIA_REF {
        string id PK
        string complaintId FK
        string mediaUrl "object key, not a link"
        string thumbnailUrl "object key, not a link"
        string mediaType
    }
    OUTBOX {
        string id PK
        bigint seq "order of writing"
        string key "the complaint id"
        string eventType
        string payload
        boolean published
    }
```
</details>

<details>
<summary><strong>admin-service</strong> — departments, staffing, assignment, SLA rules</summary>

```mermaid
erDiagram
    DEPARTMENT ||--o{ ADMIN_USER : staffed_by
    DEPARTMENT ||--o{ ASSIGNMENT : receives

    DEPARTMENT {
        string id PK
        string name UK
        string zone
        string contactEmail
        datetime createdAt
    }
    ADMIN_USER {
        string id PK
        string userId "user-service User.id — no FK"
        string departmentId FK
        string level "OFFICER | MANAGER | DIRECTOR"
    }
    ASSIGNMENT {
        string id PK
        string complaintId "complaint-service Complaint.id — no FK"
        string departmentId FK
        string assignedBy
        datetime assignedAt
    }
    COMPLAINT_VIEW {
        string id PK "copy of the complaint, built from events"
        string category
        string priority
        string status
    }
    SLA_RULE {
        string id PK
        string category
        string priority
        int resolutionHours
    }
```

It also has an `Outbox` table like the ones above. Assignments live only here: the `Assignment` table in complaint-service is not used, and is kept because releases only add to databases.
</details>

<details>
<summary><strong>notification-service</strong> — notifications, preferences, contact details</summary>

```mermaid
erDiagram
    NOTIFICATION_LOG {
        string id PK
        string userId "user-service User.id — no FK"
        string eventType
        string channel
        string payload
        string status
        string errorMessage
        datetime sentAt
        boolean read
        int attempts
        datetime nextAttemptAt
    }
    CONTACT {
        string userId PK "copy of the address, kept up to date by events"
        string email
        string phone
        datetime updatedAt
    }
    NOTIFICATION_PREFERENCE {
        string userId PK "user-service User.id — no FK"
        boolean emailEnabled
        boolean smsEnabled
        boolean pushEnabled
    }
```
</details>

<details>
<summary><strong>media-service</strong> — photo uploads</summary>

```mermaid
erDiagram
    UPLOAD {
        string id PK "the object keys follow from it"
        string complaintId "complaint-service Complaint.id — no FK"
        string ownerId "user-service User.id — no FK"
        string status "PENDING | PROCESSING | READY | FAILED"
        string error "shown to the owner"
        datetime createdAt
        boolean originalDeleted
    }
```

It also has an `Outbox` table like the ones above.
</details>

## Features

- **Auth** — register/login/refresh/logout, bcrypt password hashing, JWT access tokens with Redis-backed revocation, HTTP-only rotating refresh-token cookies, role-based access (`CITIZEN`, `ADMIN`, `SUPERADMIN`)
- **Complaints** — creation with geolocation, category, and priority; filtered/paginated listing; per-user history; state-machine-guarded status transitions; Redis-cached reads that show a change at once
- **Admin** — creating and listing departments; assigning open complaints, or moving them to another department; dashboard summary; SLA violations, counted from the first assignment
- **Notifications** — event-driven consumption of `user:events` and `complaints:events`, in-app notification log, email via `nodemailer` with retries (Ethereal test accounts outside production), SMS as a console stub, per-user preference management
- **Photos** — up to 5 per complaint (JPEG, PNG or WebP, 10 MB each), added by the person who files it, with previews, progress and retry. Every photo is re-encoded, which removes GPS position and camera details. The original is never shown and is deleted after 30 minutes. If a photo fails, the complaint is still saved
- **Frontend** — React + Vite SPA covering citizen and admin flows: login/register, complaint list/detail/form, admin dashboard, SLA violations view
- **Monitoring** (optional) — metrics of every request and event, one trace from a request to the email it causes, two dashboards, five alerts

![A complaint with two photos. The data is made up.](docs/images/complaint-photos.jpg)

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite 6, TypeScript, React Router, TanStack Query, Zustand, Tailwind CSS |
| Backend | Node.js 24, Express 5, TypeScript, Zod |
| Data | PostgreSQL 15, Prisma 5 |
| Messaging / Cache | Redis 8, Redis Streams, ioredis |
| Photos | Any S3-compatible storage (Versity Gateway locally), AWS SDK, sharp |
| Auth | jsonwebtoken, bcrypt |
| Infra | Docker, Docker Compose, nginx, Adminer |
| Monitoring (optional) | Prometheus, Grafana, Jaeger, OpenTelemetry |
| Releases | Kubernetes (k3s), Helm, Argo Rollouts, Argo CD, k6 |
| Pipeline | GitHub Actions and Container Registry, Trivy, Cosign, Dependabot |
| Monorepo | npm workspaces + Turborepo |

## Repository Structure

```text
apps/
  gateway/               API gateway — routing, auth enforcement, proxying
  user-service/          Auth, JWT/refresh-token handling, user profiles
  complaint-service/     Complaint lifecycle, status history, outbox
  admin-service/         Departments, assignment, dashboard, SLA detection
  notification-service/  Notification logs, preferences, stream consumers
  media-service/         Photo uploads, processing, links
  web/                   Vite + React frontend

packages/
  shared-types/          Shared enums, Zod schemas, API/event contracts
  shared-middleware/     Logging, errors, validation, service tokens, metrics, traces, start and shutdown
  shared-redis/          Redis clients, outbox, event consumers

demo/                    The public demo: the web app with sample data, and the release console
e2e/                     Two of every service, tested together
infra/docker/            One Dockerfile for all services, one for web
infra/observability/     Dashboards, alert rules and their tests
infra/kubernetes/        Helm chart, Argo CD and Argo Rollouts
scripts/                 Setup, tests, seed data
scripts/k8s/             Local cluster and its tests
docs/                    Audit report, decision records, runbook
docker-compose.yml       Full stack (Postgres x5, Redis, storage, Adminer, all services)
docker-compose.dev.yml   The same, running your working copy
```

## Getting Started

### Prerequisites

- Docker with Docker Compose 2.24 or newer
- Node.js 24 (see `.nvmrc`), only for running tests or services outside Docker

### Setup

```bash
git clone https://github.com/palsoniii/Civic-Pulse.git
cd Civic-Pulse
scripts/setup.sh
docker compose up -d --build --wait
```

`scripts/setup.sh` writes `.env` with new random secrets. In files that exist it only adds settings that are missing, so run it again after an update.

| What | Where |
|---|---|
| Web app | http://localhost:5173 |
| API | http://localhost:3000 |
| Database viewer (Adminer) | http://localhost:8080 |
| Photo storage (S3 API) | http://localhost:9000 |

Everything listens on your own machine only, and every container has a memory limit. If the checkout already has databases from an older version, keep the password they were created with: put it in `.env` as `POSTGRES_PASSWORD`.

Accounts you register are citizens. To make one an admin:

```bash
docker compose exec postgres-users psql -U civicpulse -d users_db -c "UPDATE \"User\" SET role='ADMIN' WHERE email='you@example.com'"
```

Then sign in again.

### Dashboards, alerts and traces

Remove the `#` before `COMPOSE_PROFILES=observability` in `.env`, then start again with `docker compose up -d --build --wait`. Use that setting and not `--profile`, which would start the tools without making the services send traces.

| What | Where |
|---|---|
| Dashboards (Grafana): traffic, errors, latency by version, and events | http://localhost:3001 |
| Traces (Jaeger). Search for the `X-Trace-Id` of an answer | http://localhost:16686 |
| Metrics and alerts (Prometheus) | http://localhost:9090/alerts |

![Overview dashboard: one alert, traffic, errors and response times of two versions, slowest routes, memory](docs/images/overview-dashboard.jpg)

One complaint, from the request to the email. The long bar is the test mail server:

![Trace with six steps: gateway, complaint-service, outbox, admin-service, notification-service, email](docs/images/complaint-trace.jpg)

There are alerts for many failed requests, slow requests, a service that is down, an outbox that is not emptied, and an event that failed for good. They show up in Prometheus and in Grafana. Nobody gets a message yet.

Measured on an Arm laptop with 18 citizens using it at once: everything with monitoring and **two copies of every app container** took 2.0 GB. The highest use of each container, added up, was 2.6 GB. All limits together are 9.4 GB.

## Environment Variables

Docker Compose reads one file, `.env` in the root ([.env.example](.env.example)). Services started with `npm run dev` read `apps/<service>/.env`. `scripts/setup.sh` creates both.

| Service | Required | Notes |
|---|---|---|
| gateway | `REDIS_URL`, `JWT_SECRET` (≥16 chars), `INTERNAL_AUTH_SECRET`, `USER_SERVICE_URL`, `COMPLAINT_SERVICE_URL`, `ADMIN_SERVICE_URL`, `NOTIFICATION_SERVICE_URL`, `MEDIA_SERVICE_URL` | `PORT` defaults `3000`, `ALLOWED_ORIGINS` defaults `http://localhost:5173`, `TRUST_PROXY` defaults `0`, `UPSTREAM_TIMEOUT_MS` defaults `10000` |
| user-service | `DATABASE_URL`, `REDIS_URL`, `INTERNAL_AUTH_SECRET`, `JWT_SECRET` (≥16 chars) | `PORT` defaults `3001`, `JWT_EXPIRY` defaults `15m` |
| complaint-service | `DATABASE_URL`, `REDIS_URL`, `INTERNAL_AUTH_SECRET`, `MEDIA_SERVICE_URL` | `PORT` defaults `3002` |
| admin-service | `DATABASE_URL`, `REDIS_URL`, `INTERNAL_AUTH_SECRET`, `COMPLAINT_SERVICE_URL` | `PORT` defaults `3003` |
| notification-service | `DATABASE_URL`, `REDIS_URL`, `INTERNAL_AUTH_SECRET` | `PORT` defaults `3004`. In production set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `FROM_EMAIL` |
| media-service | `DATABASE_URL`, `REDIS_URL`, `INTERNAL_AUTH_SECRET`, `COMPLAINT_SERVICE_URL`, `S3_ENDPOINT`, `S3_PUBLIC_URL`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | `PORT` defaults `3005`, `S3_REGION` defaults `us-east-1` |

- `INTERNAL_AUTH_SECRET` (≥32 chars) must be the same in every service that lists it. It signs the short-lived tokens services use to recognise each other.
- `RUN_MODE` is `api`, `worker` or `both`. Docker Compose sets it for each container. `npm run dev` and the Docker development setup use `both`, so there is one process per service.
- `SHUTDOWN_DRAIN_MS` (default 2000) and `SHUTDOWN_DEADLINE_MS` (default 15000) control stopping. Give containers longer than the deadline before they are killed.
- `COMPOSE_PROFILES=observability` starts the monitoring. `TRACE_SAMPLE_RATIO` (0 to 1, default 1) is the share of requests to trace.
- `APP_VERSION` (default `dev`) is the version that metrics and traces show. Give each version its own when two run side by side.
- `METRICS_PORT` and `OTEL_EXPORTER_OTLP_ENDPOINT` are set by Docker Compose. Without them a service serves no metrics and sends no traces, but every log line still has a trace id. Never publish the metrics port.
- `S3_ENDPOINT` is the storage address for the services, `S3_PUBLIC_URL` the one for browsers. They differ in Docker, and a signed link only works with the address it was signed for. To use another S3-compatible service, set the `S3_` variables in `.env`; the bucket must be private. `storage-setup` creates it with a CORS rule for `ALLOWED_ORIGINS`, and media-service only starts after that worked.
- The web image needs `GATEWAY_URL`, and `S3_PUBLIC_URL` to allow that one address in its Content-Security-Policy. The browser calls `/api` on the web app's own address, so one image works everywhere. `ALLOWED_ORIGINS` lists where the web app runs: storage accepts uploads from there, and the gateway accepts calls from there if the web app is on another address.
- `GEOCODER_URL` on the web image is the address search behind the map, by default OpenStreetMap's public Nominatim. nginx passes `/geo/search` and `/geo/reverse` on, caches the answers and allows one request a second, as [its rules](https://operations.osmfoundation.org/policies/nominatim/) ask. Map images come straight from `tile.openstreetmap.org`. If either is down, people can still file a complaint.
- `TRUST_PROXY` is the number of reverse proxies in front of the gateway. Too low and everyone behind the proxy shares one rate limit; too high and clients can fake their address.

All services default `LOG_LEVEL=info` and `NODE_ENV=development` if unset.

## Running the Services

```bash
npm ci

# Everything in Docker, restarting when you change a file
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build

# Or on your machine: databases in Docker, services outside
docker compose up -d --wait postgres-users postgres-complaints postgres-admin postgres-notifications postgres-media redis storage storage-setup
npm run dev

# Checks
npm run build
npm run lint
npm test                    # unit and integration tests. Needs Docker: uses its own Postgres, Redis and storage
npm run test:e2e            # two APIs and two workers of every service: whole flow, permissions, replacing, killing, Redis restart, storage down
npm run test:smoke          # against the running stack
npm run test:alerts         # the alert rules, with Prometheus's own rule tests. Needs Docker
npm run test:observability  # against the running stack with monitoring. Leaves one unreadable event in complaints:events:dead
```

Services with Prisma schemas (`user-service`, `complaint-service`, `admin-service`, `notification-service`, `media-service`) also expose:

```bash
npm run prisma:generate --workspace=<workspace-name>
npm run prisma:migrate --workspace=<workspace-name>
npm run db:migrate --workspace=<workspace-name>      # what the *-migrate containers run
npm run db:seed                                      # demo complaints, departments, SLA rules
```

### Updating a running installation

```bash
scripts/setup.sh
docker compose up -d --build --wait
```

This adds new settings to `.env`, runs the new migrations, then replaces the services, with a short gap. To update without a gap, use [Kubernetes](#releases-on-kubernetes).

**Once, for data from before December 2026,** copy existing users and complaints to the services that now keep their own copy. Until then those users get no email, and the dashboard misses older complaints:

```bash
docker compose exec user-worker node dist/scripts/publish-contacts.js
docker compose exec admin-worker node dist/scripts/backfill-complaint-view.js
```

That update also signs everyone out once.

## The public demo

The folder `demo/` builds one static site with two small functions: the release console at `/`, and the web app at `/blue/` and `/green/`.

- **Blue** is built from the last commit before the map (`3b7c243`), **Green** from `apps/web` as it is now. Nothing in `apps/web` knows about the demo: `demo/build.mjs` swaps in what differs while building.
- A small program in the browser answers the app's requests, with the rules of the services. Changes stay in the visitor's browser.
- `demo/api/visit.mjs` is the router: it picks a version for every request. The split comes from the visitor's own browser, so nobody changes what others see. It plays the part of Argo Rollouts, not of the project's API gateway.

```bash
npm ci && npm ci --prefix demo
npm run build --prefix demo && npm start --prefix demo   # http://localhost:4300
npm test --prefix demo                                   # needs `npm run build` once in the main folder
npx --prefix demo playwright install chromium --only-shell && npm run test:browser --prefix demo
```

It is published by hand, never by a push. In `demo/`, signed in to Vercel:

```bash
npx vercel@69.10.0 build --prod && npx vercel@69.10.0 deploy --prebuilt --prod
```

To protect the free quota, Vercel's firewall lets one address call `/api/` 1000 times a minute.

## Releases on Kubernetes

The same images run on Kubernetes, where a new version replaces the old one without losing a request, and goes away by itself if it is bad. On your own machine; the code for [a cloud server](#on-a-cloud-server) is there too, but not in use.

```mermaid
flowchart LR
    G["Commit:\nnew image for\none service"] --> CD["Argo CD"]
    CD --> M["1. Migration\nonly adds"]
    M --> N["2. New API starts\nnext to the old one"]
    N --> P{"3. k6 tests it.\nNo user on it yet"}
    P -->|ok| S["4. All users\nswitch to it"]
    S --> W{"5. 100 s of traffic:\nerrors? slow?"}
    W -->|ok| K["6. Worker\nis replaced"]
    K --> NX["Next service"]
    M -->|fails| X["Old version\nkeeps running"]
    P -->|fails| X
    W -->|bad| B["Users go back\nto the old version"]
```

Try it. It needs Docker, Node.js, Python 3 and about 8 GB of disk; the tools go into `.tools/` of this folder:

```bash
scripts/k8s/up.sh                      # http://civicpulse.localhost:8088
scripts/k8s/test-security.sh           # who may talk to whom, and rate limits per visitor
node scripts/k8s/test-releases.mjs     # the four releases below, about 15 minutes
```

A good release, five times as fast:

![Live view of a release: the new version starts, is tested, gets all users, and is watched](docs/images/release-good.gif)

A version that breaks one route, which the test before the switch does not call. Users are taken back:

![Live view: errors after the switch, the check fails, users go back to the old version](docs/images/release-rollback.gif)

Measured on an Arm laptop, on a cluster limited to two CPUs. During all of it, made-up visitors file complaints and read pages, 10 requests a second from outside:

| Release | Result | Failed requests | Seconds |
|---|---|---|---|
| Good: three services, one with a migration | Live, one after the other. No alert | 0 of 4,296 | 421 |
| Fails its test before the switch | Users never reach it | 0 of 527 | 44 |
| Fails after the switch | Users are back on the old version after **20 seconds** | 33 of 736 | 65 |
| Its migration fails | The old version keeps running | 0 of 776 | 69 |
| Going back by reverting the commit | Old code, new database | 0 | 48 |

1,403 complaints were filed meanwhile. Each led to exactly one notification in the app and one email.

| Everything on the server, with Argo CD and monitoring | Memory, highest | CPU, average (of 200%) |
|---|---|---|
| At rest | 3.2 GB | 44% |
| During a switch | 3.0 GB | 51% |
| With backups, alerts and demo mode, nobody visiting | 3.0 GB | 34% |
| The same, while services switch | 3.0 GB | 47% |

That leaves over 8 GB of the 12 GB server for its operating system and growth. Memory at rest is the higher one because it was measured last, after all releases.

### From a merge to the cluster

```mermaid
flowchart LR
    PR["Pull request"] --> T["Tests, chart checks,\nbuild, scan"]
    T -->|merge| M["main"]
    M --> B["Build only the changed\nservices, amd64 + arm64.\nScan, publish"]
    M --> T2["All tests"]
    B --> S["Sign"]
    T2 --> S
    S --> D["Check the signature, write\nthe digest to branch deploy"]
    D -.->|"read every 3 minutes"| A["Argo CD\nin the cluster"]
    A --> R["Blue-green release,\nas above"]
    D -.->|"git revert"| D
```

GitHub has no access to the cluster: Argo CD reads the branch `deploy`, which only the pipeline writes to. Reverting a commit there brings the old image back without a build. Why: [ADR 9](docs/adr/0009-delivery-pipeline.md).

### On a cloud server

**Written and tested locally, not deployed.** Everything for it is here and tested on the local cluster: a server at Oracle Cloud as Terraform code, HTTPS, encrypted secrets, nightly backups, alerts on your phone, and a demo mode that is safe to leave open to everyone.

```bash
scripts/k8s/test-production.sh   # after up.sh. Deletes the data of the local cluster
```

This closes registration, signs in with the accounts of the login page, uploads a photo, backs everything up to storage outside the cluster, wipes it, restores it, loses the key of the secrets and puts it back, and releases a broken version, which has to ring a real ntfy server. Why it is built this way: [ADR 10](docs/adr/0010-production-server.md). How to set it up: [runbook](docs/RUNBOOK.md#set-up-the-real-server).

How to release, go back and read an alert: [runbook](docs/RUNBOOK.md). Why it is built this way: [ADR 8](docs/adr/0008-kubernetes-blue-green.md).

## API Reference

No OpenAPI/Swagger generation is currently wired in. Gateway route surface:

| Method | Path | Access |
|---|---|---|
| `GET` | `/livez`, `/readyz` | On every service: the process works; its database and Redis answer |
| `*` | `/api/v1/users/*` | `register`/`login`/`refresh` public, rest authenticated |
| `*` | `/api/v1/complaints/*` | Authenticated |
| `*` | `/api/v1/admin/*` | `ADMIN` / `SUPERADMIN` only |
| `*` | `/api/v1/notifications/*` | Authenticated |
| `*` | `/api/v1/media/*` | Authenticated. Only the person who filed a complaint can add photos to it |

Full per-service route lists (individual endpoints for complaint status updates, department CRUD, SLA violation queries, notification preferences, etc.) are documented in each service's route files under `apps/<service>/src/routes`.

## Known Limitations

Being direct about this rather than leaving it implicit:

- **The backend is not online.** The public demo is the web app with sample data; the services, databases, Redis and Kubernetes run on your machine and in CI. The code for a cloud server was only tested on the local cluster, never on a real server.
- **The demo imitates the backend** with the same rules, checked against the real ones where they can be imported. It has no events, emails or database, and its canary release does not exist in the real cluster, which switches everyone at once.
- **Address search depends on OpenStreetMap**, whose free service allows one request a second for a whole site. When it is not available, a tap on the map is enough, and the complaint has no address.
- **Redis is required** — without it the gateway answers `503`, because it could not check revoked tokens or limit password guessing.
- **Anyone who knows an email address can block its login** for 15 minutes with ten wrong passwords. Existing sessions keep working. Not in demo mode, which counts per visitor.
- **With Docker Compose, alerts reach nobody by themselves** — they show up in Prometheus and Grafana, and only with monitoring switched on. On Kubernetes `alerts.enabled` sends them on. Events that failed for good wait in `<stream>:dead` ([ADR 3](docs/adr/0003-event-retries.md)).
- **Emails that wait or failed are not in the metrics** — the `NotificationLog` table has them, and each failure is in the log. A worker sends one email at a time.
- **Traces are kept in memory** — the last 5000, until Jaeger restarts. Database queries and storage calls are not in them.
- **Databases and Redis run once each** — the services can be doubled, these cannot in this setup.
- **A version that is bad only after the switch reaches users for about 20 seconds.** A route that few people use can fail without being noticed: the limit is 2% of all requests to a service.
- **After a failed release nothing else is released** until its commit is reverted.
- **No OpenAPI/Swagger docs** — route contracts are readable from source but not machine-generated yet.
- **Photos can only be added while filing a complaint** — not to one that exists, and they cannot be removed after that.
- **A photo link works for up to 15 minutes for anyone who has it**, also after signing out.
- **Photos were tested with the local storage container only** — not with Oracle Object Storage or another provider ([ADR 6](docs/adr/0006-photo-uploads.md) lists what to check).
- **Photos are not scanned** for faces, number plates or unwanted content. Only hidden metadata is removed.
- **SMS notifications are a stub** — `notification-service` logs that it would send a message, without its text, instead of calling a real provider.

## License

This project is licensed under the [MIT License](LICENSE).
