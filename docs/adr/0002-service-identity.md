# 2. Services prove who they are with a signed token

**Status:** accepted, 2026-12-25

## Context
Services trusted any caller that sent `x-internal-service: gateway` and a user id. Anything on the internal network could act as any user or admin.

## Decision
The gateway removes all identity headers sent by clients. Every internal request carries a short-lived token, signed with `INTERNAL_AUTH_SECRET`, that names the calling service. Services check it before they believe the user headers, and check roles and ownership themselves.

## Consequences
- One secret is shared by all services: whoever has it can act as any of them. Separate keys per service, or mTLS, is the next step if services stop being run by one team.
- Changing the secret needs a restart of the whole stack at once.
- An old gateway cannot call new services. Two versions run side by side as two full stacks that share only the databases and Redis.

## When a dependency is down

| Path | Without Redis | Why |
|---|---|---|
| Gateway: sign-in check, revoked tokens, rate limits | Closed: 503 within about a second | A revoked token must not work again, and passwords must not be guessed without a limit |
| Complaint cache | Open: reads the database | The cache only saves time |
| Writing events | Open: they wait in the outbox | Nothing is lost |
| Assigning, when complaint-service is down | Closed: an error, nothing saved | The status decides whether a complaint may be assigned |
