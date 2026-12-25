# CivicPulse audit

Audited commit: `394f8ad` on `audit/hardening`, 2026-12-25.

**How confirmed**
- **Probed**: reproduced on a separate Compose stack (fresh clone, empty databases, CI's env files).
- **Code**: confirmed by reading the code only.
- **Reported**: reproduced by the owner before this audit; the code agrees, but it was not measured again.

The tables describe the code before the fixes. Status is Open, Fixed (with commit) or Accepted (with reason).

## Baseline before any fix

| Check | Result |
|---|---|
| `npm ci`, `npm run build` | Pass |
| `npm run lint` | Pass, but it is only `tsc`; web lint is an `echo` |
| `npm test` | Pass, but it runs no tests; every service script is an `echo` |
| `scripts/smoke-test.sh` | 14 pass, 0 fail |
| `npm audit --omit=dev` | 16 vulnerable packages: 2 critical, 10 high, 4 moderate |
| `npm audit` | 31: 4 critical, 13 high, 14 moderate |
| Fresh clone using only the README | Fails: `.env.*` files are missing (O-01) |
| Image sizes | user 544 MB, admin 543, notification 541, complaint 540, gateway 415, media 354, web 214 |

The stack only started with `minio/minio` replaced by `bitnamilegacy/minio` (O-02).

## Security

| ID | Severity | Where | What breaks, and for whom | Confirmed | Planned fix | Status |
|---|---|---|---|---|---|---|
| S-01 | Critical | `complaint-service/src/controllers/complaint.controller.ts:158`, `routes/complaint.routes.ts:27` | Any citizen can change the status of any complaint | Probed: a non-owner rejected another user's complaint, 200 | Require ADMIN or SUPERADMIN inside complaint-service | Fixed (`f9f9ef7`) |
| S-02 | Critical | `user-service/src/controllers/profile.controller.ts:21`, `complaint.controller.ts:85` | Any user can read any other user's email and phone, using the `reporterId` shown in complaint lists | Probed | Owner or admin only; hide `reporterId` and `changedBy` from non-owners, applied after the shared cache | Fixed (`f9f9ef7`) |
| S-03 | Critical | `user-service/src/services/auth.service.ts:110`, `:154` | One unauthenticated refresh with a junk cookie bcrypt-compares every live token. Logout scans too | Reported (13.3 s at about 200 sessions) | SHA-256 of a 256-bit random token, found through the unique index | Fixed (`a94b745`) |
| S-04 | High | `auth.service.ts:125-145` | Two parallel refreshes with one token both succeed, so a stolen token can go undetected | Probed: 200 and 200 | Conditional update; the loser gets 401. A near-simultaneous second tab must not trigger reuse revocation | Fixed (`a94b745`) |
| S-05 | High | `gateway/src/routes/users.routes.ts:43-45` | Unlimited password guessing and account creation | Probed: 0 of 40 bad logins limited | Per-IP limits, per-account limit on login, explicit `trust proxy` setting | Fixed (`d5c3316`) |
| S-06 | High | `*/middleware/internal-auth.ts`, `user-service/src/middleware/internal-only.ts` | Anything on the internal network can act as any user or admin by sending two headers. user-service checks nothing | Probed: a forged header passed the check | Short-lived signed service token naming the caller; strip `x-user-*`, `x-token-*`, `x-internal-*` at the edge | Fixed (`07edbd3`) |
| S-07 | High | `package-lock.json` | Known-vulnerable packages, including critical `tar` and `proxy-addr`. Exploitability here was not assessed | Probed: `npm audit` | Upgrade one major at a time; document anything accepted | Fixed (`e336efc`, `c2c0ca3`, `6530201`, `3c288c0`, `8f26622`, `9c422ca`, `648e7ad`, `2ea2b8a`) |
| S-08 | Medium | `web/src/stores/auth.store.ts:21` | Any script injection can steal the access token from localStorage | Code | Keep it in memory; silent refresh on load | Fixed (`ee59887`) |
| S-09 | Medium | `gateway/src/middleware/auth.middleware.ts:61-66` | A Redis error is reported as an invalid token, which logs users out | Probed: 401 | Return 503 | Fixed (`d5c3316`) |
| S-10 | Medium | `notification-service/src/dispatchers/email.dispatcher.ts:89`, `:68` | Mail credentials and user emails are written to logs | Probed (credentials), Code (emails) | Stop logging both | Fixed (`74bbecc`) |
| S-11 | Medium | `shared-middleware/src/logger.ts:3-23` | The log scrubber misses arrays, cookies, refresh tokens and different letter case | Code | Extend and test it | Fixed (`74bbecc`) |
| S-12 | Medium | `web/src/hooks/useAuth.ts:30` | **New.** The query cache survives logout, so the next user of the same tab can see the previous user's data | Code | Clear the cache on logout | Fixed (`ee59887`) |
| S-13 | Medium | `auth.controller.ts:59-67` | **New.** Login takes 4 ms for unknown emails and 50 ms for known ones, revealing who has an account | Probed | Compare against a dummy hash | Fixed (`dbc577f`) |
| S-14 | Medium | `shared-types/src/index.ts:104-114` | **New.** `A@x` and `a@x` become two accounts, which would also weaken a per-account login limit | Probed: 201 | Lowercase on input; report existing clashes, do not merge them | Fixed (`dbc577f`) |
| S-15 | Medium | `docker-compose.yml` | **New.** Postgres, Redis (no password), MinIO and Adminer listen on every interface with default credentials | Code | Bind to `127.0.0.1` | Fixed (`42ef0d0`) |
| S-16 | Low | `gateway/src/app.ts:20`, web image | No security headers; `X-Powered-By` is sent | Probed | helmet, plus static server headers | Fixed (`5b2157d`, web `a17f754`) |
| S-17 | Low | `gateway/src/app.ts:31` | A disallowed CORS origin returns 500 | Probed | 403 | Fixed (`5b2157d`) |
| S-18 | Low | every `/ready` handler | Raw error text is returned to callers | Code | Log it; return a generic body | Fixed (`5b2157d`) |

## Events and data

| ID | Severity | Where | What breaks, and for whom | Confirmed | Planned fix | Status |
|---|---|---|---|---|---|---|
| D-01 | High | `shared-redis/src/index.ts:144-173` | A failed event is claimed but never processed again, so its effect is lost | Probed: 1 handler call in 50 s, still pending | Process claims, cap attempts, dead-letter stream, replay script | Fixed (`280ad82`, `a8dafb3`) |
| D-02 | High | `shared-redis/src/index.ts:49` | Events published before a group exists are lost | Reported | Create groups at `0`, once every consumer is replay-safe | Fixed (`280ad82`) |
| D-03 | High | `shared-redis/src/index.ts:107-118` | Two instances can both process one event, sending duplicate notifications | Code | Processed-events row in the same transaction as the effect | Fixed (`280ad82`) |
| D-04 | High | `user-service/.../auth.controller.ts:43`, `admin-service/.../assignment.service.ts:96` | `user.registered` and `complaint.assigned` are lost if Redis fails after the commit | Code | Shared outbox in both services | Fixed (`280ad82`) |
| D-05 | High | `complaint-service/src/outbox/worker.ts:16-48` | Overlapping polls and multiple instances publish twice; one failed row lets later rows overtake it | Code | `FOR UPDATE SKIP LOCKED`, order per complaint, purge, safe stream trimming | Fixed (`280ad82`) |
| D-06 | High | `complaint.service.ts:142-201` | Concurrent status changes both succeed and corrupt the history | Probed: OPEN>IN_PROGRESS and OPEN>REJECTED, both 200 | Conditional update; 409 for the loser | Fixed (`087ea31`) |
| D-07 | High | `admin-service/src/events/complaint-projection.ts:38-53` | A status event that arrives before its create event is dropped, leaving the dashboard and SLA wrong for good | Probed: shows OPEN, should be RESOLVED | Create the row from whichever event comes first | Fixed (`280ad82`) |
| D-08 | High | `notification.service.ts:50`, `:58`; `email.dispatcher.ts:64-79` | Complaint emails go to an invented address, and send failures are swallowed. No citizen receives them | Code | Contact projection from user events; retry without duplicates | Fixed (`280ad82`) |
| D-09 | High | `shared-redis/src/index.ts:80-132` | **New.** After Redis loses its data, consumers loop on `NOGROUP` until restarted | Probed: errors after a flush | Recreate the group on `NOGROUP` | Fixed (`280ad82`) |
| D-10 | High | `notification-service/src/server.ts:24-30`, `admin-service/src/server.ts:18` | **New.** If starting a consumer fails once, it is logged and never retried, while the service still reports ready | Code | Retry with backoff | Fixed (`280ad82`) |
| D-11 | Medium | `complaint.cache.ts:67` | The list cache ignores `limit`; the backfill can skip complaints | Probed: `limit=100` returned 1 of 2 | Put `limit` in the key; page the backfill by cursor | Fixed (`087ea31`, `6fd876f`) |
| D-12 | Medium | `complaint.controller.ts:46-57` | A new complaint is missing from lists for up to 60 s | Probed | Version number in the key, bumped on create and change | Fixed (`087ea31`) |
| D-13 | Medium | `complaint.service.ts:156-174` | A status change returns history without the change just made | Probed: 0 rows | Read after writing | Fixed (`087ea31`) |
| D-14 | Medium | `complaint.controller.ts:73-76` | Bad query input returns 500 | Probed | Validate queries and path parameters with Zod; return 400 | Fixed (`087ea31`) |
| D-15 | Medium | `assignment.service.ts:72-104`, `sla.service.ts:26-31` | Complaints can be assigned repeatedly, even when rejected, which duplicates violations; OPEN ones are never overdue | Probed: 3 assignments of a REJECTED complaint | See decision 1 | Fixed (`84d34ed`) |
| D-16 | Medium | `user.service.ts:73`, `preference.service.ts` | Turning off email in the profile does nothing, because two services each hold preferences | Probed: false and true | notification-service owns them | Fixed (`087ea31`) |
| D-17 | Medium | `complaint-service` and `user-service` `schema.prisma` | Missing indexes make lists, history, outbox polling and token revocation slow as data grows | Code | Additive index migrations | Fixed (`280ad82`) |
| D-18 | Medium | `notification.service.ts:38-45` | **New.** A failed in-app notification is logged and the event marked done, so it is lost | Code | Let it fail and retry | Fixed (`280ad82`) |
| D-19 | Medium | `shared-middleware/src/httpMiddleware.ts:42-78` | **New.** Malformed JSON and oversized bodies return 500 | Probed | Respect body-parser status codes | Fixed (`087ea31`) |
| D-20 | Medium | `auth.controller.ts:28-41`, `department.service.ts:12-20` | **New.** Parallel registrations return 500 instead of 409. Departments have the same race | Probed (users), Code (departments) | Map unique violations to 409 | Fixed (`087ea31`) |
| D-21 | Medium | `admin-service/prisma/seed.ts:154`, `:167` | **New.** Seeding deletes every department whose name starts with "Operations" or "Ops ", with its assignments | Code | Seed only fixed IDs | Fixed (`a17f754`) |
| D-22 | Low | `complaint.controller.ts:131-142` | **New.** A read that overlaps a status change can put old data back in the cache for 30 s | Code | Use the same versioned key | Fixed (`087ea31`) |
| D-23 | Low | `history.controller.ts:18` | **New.** History of a missing complaint returns 200 with an empty list | Probed | 404 | Fixed (`f9f9ef7`) |
| D-24 | Low | `shared-redis/src/index.ts:94`, `:100-103` | **New.** Malformed messages are discarded or stay pending forever | Code | Send them to the dead-letter stream | Fixed (`280ad82`) |
| D-25 | Low | `complaint-service/prisma/schema.prisma` `Assignment` | Dead table: nothing in `src` uses it; only the seed deletes from it | Code | Report only; do not drop | Accepted: dropping a table is not additive. It is unused and harmless |

## Running and replacing

| ID | Severity | Where | What breaks, and for whom | Confirmed | Planned fix | Status |
|---|---|---|---|---|---|---|
| R-01 | High | `gateway/src/middleware/ratelimit.middleware.ts:16-31` | One Redis error on a request crashes the gateway for everyone | Probed: the process restarted | Catch it; decide fail-open or fail-closed per path | Fixed (`d5c3316`) |
| R-02 | High | `shared-redis/src/index.ts:16-19` | With Redis down, gateway requests hang, including `/ready` | Probed: no answer in 10 s | Bounded timeouts for requests; separate connection for consumers | Fixed (`d5c3316`) |
| R-03 | High | every `server.ts` | SIGTERM does not fail readiness, stop consumers or the outbox, close Redis, or enforce a deadline | Code. Idle services did exit cleanly; in-flight work was not tested | Shared shutdown sequence | Fixed (`4f5a30c`) |
| R-04 | High | complaint, admin and notification `server.ts` | An idle blue-green version would still consume live events | Code | `api`, `worker` or `both` run mode | Fixed (`4f5a30c`) |
| R-05 | Medium | `ratelimit.middleware.ts:20-24` | A crash between `INCR` and `EXPIRE` locks a user out forever | Code | One atomic Lua call | Fixed (`d5c3316`) |
| R-06 | Medium | `gateway/src/app.ts:47-74`, `user-service/src/app.ts` | `/health` always reports user-service as degraded, and depends on other services | Probed | `/livez` and `/readyz` everywhere | Fixed (`4f5a30c`) |
| R-07 | Medium | `events/consumers.ts:14` and every `POD_ID ?? "1"` | Instances share one consumer name, so ownership of pending events is ambiguous | Code | Default to the hostname | Fixed (`4f5a30c`) |
| R-08 | Medium | `gateway/src/routes/proxy.utils.ts:5` | **New.** No upstream timeout, so a stuck service ties up gateway connections | Code | Set proxy timeouts | Fixed (`4f5a30c`) |

## Build, containers, CI and web

| ID | Severity | Where | What breaks, and for whom | Confirmed | Planned fix | Status |
|---|---|---|---|---|---|---|
| O-01 | High | `README.md` Setup, `docker-compose.yml` | **New.** The documented setup fails on a fresh clone because required `.env.*` files are never mentioned | Probed | Working example files and README steps | Fixed (`a17f754`, `f612a20`) |
| O-02 | High | `docker-compose.yml` `minio` | The image can no longer be pulled, so fresh clones and CI cannot start | Probed: registry returns 401 | See decision 2 | Fixed (`a17f754`) |
| O-03 | High | `web/src/api/client.ts:5`, `:56` | The web image always calls `localhost:3000`, so it works only on a developer machine | Probed: found in the bundle | Same-origin `/api` | Fixed (`a17f754`) |
| O-04 | High | `.github/workflows/ci.yml`, every `package.json` | CI runs no real tests or lint | Probed | ESLint, unit, integration and smoke jobs with caching | Fixed (`62fef85`) |
| O-05 | Medium | four `schema.prisma` generators | Services overwrite each other's Prisma client, so `npm run dev` cannot run them together | Code | Separate output paths, then Turborepo tasks | Fixed (`f5da91c`, `7a92994`) |
| O-06 | Medium | `docker-compose.yml` `db-migrate` | Migrations need the source tree and a network install; it took 307 s here while image builds were also running | Probed | One-shot job from each service's image | Fixed (`a17f754`) |
| O-07 | Medium | `docker-compose.yml` `db-migrate`, `.env.example` | **New.** Migrations hardcode the database password, so following `.env.example` breaks them | Code | Use the same variables everywhere | Fixed (`a17f754`) |
| O-08 | Medium | `infra/docker/*` | Images run as root and ship dev dependencies; bases are not pinned; web runs on `serve` | Probed | Non-root, production-only, pinned, real static server | Fixed (`a17f754`) |
| O-09 | Medium | Dockerfiles, CI | Node 20 is past end of life | Probed: v20.20.2 | Node 24, `.nvmrc`, `engines` | Fixed (`a17f754`) |
| O-10 | Medium | `web/src/pages/admin/AdminComplaintListPage.tsx:40` | **New.** Admins can only see the newest 20 complaints; there is no paging | Code | Reuse the citizen list's paging | Fixed (`a17f754`) |
| O-11 | Medium | `complaint-service/prisma/seed.ts:95` | The seed reaches into another service's database through `docker-compose exec` | Code | Fixed IDs | Fixed (`a17f754`) |
| O-12 | Low | `apps/*/Dockerfile` | Five duplicate Dockerfiles that Compose does not use | Code | Delete | Fixed (`a17f754`) |
| O-13 | Low | `packages/ui`, `web/public`, `.env.example`, `user-service/.env.example` | Unused package and starter images; 18 unused variables (not counting the 3 test logins); wrong database credentials in the user-service example | Code | Remove or correct | Fixed (`a17f754`) |
| O-14 | Low | `packages/eslint-config/base.js`, `web/eslint.config.js` | **New.** The shared config turns every error into a warning, and web uses the Next.js rules | Code | Real errors, React rules | Fixed (`a17f754`) |
| O-15 | Low | `README.md` | Claims about event drift, `XAUTOCLAIM` recovery and CI tests are not true | Code | Correct after the fixes | Fixed (`f612a20`) |
| O-16 | Low | `web/src/pages/citizen/ComplaintListPage.tsx:62` | **New.** Changing a filter keeps the page number, which can show an empty list | Code | Reset to page 1 | Fixed (`a17f754`) |
| O-17 | High | `docker-compose.yml` `db-migrate` | **New in Step 2.** The first start after an update can fail. `npm ci` ran over the `node_modules` volume of an older version and left packages missing, then `npx` silently fetched Prisma 7, which cannot read the schema. Nothing was migrated and the services did not start | Seen once; a second run and a fresh volume both worked | Run migrations from the service image (part of the one-shot migration work). Until then use `docker compose up --build -V` after an update | Fixed (`a17f754`) |
| O-18 | Medium | `web/src/pages/citizen/ComplaintFormPage.tsx`, `AssignmentPage.tsx` | **New in Step 2.** The form showed the first option as selected while nothing was, then refused to submit | Browser | Show the placeholder until something is chosen | Fixed (`1edffbb`) |

## Found while reviewing the finished work

A second reviewer read the whole diff. V-01 to V-07 were reproduced with a failing test or a measurement before they were fixed, except where noted.

| ID | Severity | What breaks, and for whom | Status |
|---|---|---|---|
| V-01 | High | Redis commands that timed out ran later: logins refused during an outage then counted against the user, and the outbox could publish the same rows thousands of times | Fixed (`3b14963`) |
| V-02 | High | The Redis client could stay disconnected for good if something in front of Redis accepted connections and dropped them | Fixed (`3b14963`) |
| V-03 | High | Events the old version had failed on would have been set aside without a real attempt | Fixed (`a8dafb3`) |
| V-04 | Medium | The outbox migration rewrites its table while complaint writes wait: 17 s with 600,000 old rows, 0.3 s when they are deleted first | Accepted: existing migrations are not edited. [ADR 4](adr/0004-api-worker-split.md) has the step to run first |
| V-05 | Medium | Signing out in one tab left other tabs signed in for up to 15 minutes, and a tab could continue as the next user | Fixed (`710e51a`) |
| V-06 | Low | Paging by cursor with a filter lost a row; the backfill could overwrite newer data (by reading only, no test) | Fixed (`6fd876f`) |
| V-07 | Medium | `npm run dev` did not start all services | Fixed (`7a92994`) |
| V-08 | Low | `npm test` could pass although a migration failed (confirmed by reading) | Fixed (`7a92994`) |
| V-09 | Low | While traffic moves from the old version to the new, a complaint can look up to 60 s old | Accepted: first release only, documented in ADR 4 |
| V-10 | Low | An email can arrive twice if an instance dies right after sending it | Accepted: SMTP cannot rule it out, see [ADR 3](adr/0003-event-retries.md) |

## Result

| Check | Before | After |
|---|---|---|
| `npm test` | No tests | 147 pass, on Node 22 and 24 |
| `npm run test:e2e` | Did not exist | 29 pass: two of every service, whole flow, 23 routes against 4 kinds of caller |
| `npm run lint` | Types only | ESLint and types, 0 problems |
| `npm audit` | 31 vulnerable packages | 0 |
| Smoke test, fresh clone with README steps | Could not start | 14 pass, 0 fail |
| Image sizes | user 544 MB, admin 543, notification 541, complaint 540, gateway 415, media 354, web 214 | user 365 MB, admin 367, notification 365, complaint 363, gateway 268, media 263, web 91 |

**Upgrade from `11f445f` under traffic,** with the order from ADR 4 and the real images of both versions: no failed request, every notification exactly once. This was a manual run. It is not part of CI.

**Not verified:** the workflow on GitHub itself (nothing was pushed), a real mail server, `linux/amd64` images (built and run on arm64 only), and load beyond a few requests per second.

**Commit messages to read with care:** `abc8018`, `087ea31` and `84d34ed` only work together with `280ad82`, which also corrects their audit numbers. `a17f754` holds nearly all of the build and container work, although its message describes the web change.

## Step 2 notes

- **After Step 2:** 76 tests pass (`npm test`), `npm audit` reports 0 vulnerable packages including development tools. Nothing was accepted.
- **On the full stack:** built from a clean clone and started on databases written by the old version. Smoke test 14 pass, 0 fail. The original attacks, repeated through the gateway, are all refused; a junk refresh cookie with over 200 sessions takes 6 ms. With Redis stopped, requests get 503 in about 1 s and the gateway keeps running.
- **Account lockout is possible.** Ten wrong passwords in 15 minutes block that account's login for the rest of the window, so someone who knows an email address can cause it. Existing sessions keep working. This is the price of a per-account limit.
- **Redis is now required to serve requests.** Without it the gateway answers 503 rather than skip the revocation check and login limits.
- **Rolling back signs users out once.** The previous version cannot read the new refresh tokens. Data is not affected.
- **Do not mix versions inside one stack.** New services refuse the old fixed header, so an old gateway cannot call new services (decision 4).
- **Existing accounts that differ only in letter case** are not merged. Find them with `SELECT lower(email), count(*) FROM "User" GROUP BY 1 HAVING count(*) > 1;`

## Decisions

All four were accepted as written.

1. **Assignment rules (D-15).** Default: only OPEN and IN_PROGRESS complaints can be assigned; the same department again returns 409; a different department replaces the current one; the SLA clock runs from the first assignment and counts OPEN and IN_PROGRESS.
2. **MinIO (O-02).** Default: remove it until media-service uses storage.
3. **Sessions at cutover (S-03).** Existing refresh tokens are stored as bcrypt hashes and cannot be looked up by index. Default: users sign in once more after the release.
4. **Blue-green shape (S-06).** Default: each colour is a full stack, sharing only the databases and Redis, so old and new services never call each other directly.
