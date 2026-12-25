# 1. Events go through an outbox table

**Status:** accepted, 2026-12-25

## Context
user-service and admin-service wrote to their database and then to Redis. If Redis failed in between, the event was lost. complaint-service had an outbox, but two instances published the same rows twice, and one failed row let later ones overtake it.

## Decision
Every service that emits events writes them to its own `Outbox` table in the same transaction as the change. One shared publisher (`packages/shared-redis/src/outbox.ts`) sends them:

- It locks the rows it takes (`FOR UPDATE SKIP LOCKED`), so instances share the work.
- Events with the same key, such as one complaint, leave in the order they were written.
- Published rows are deleted after 7 days.

## Consequences
- An event is published at least once, about half a second after the commit. A crash between publishing and marking can publish it twice, so consumers must recognise repeats ([ADR 3](0003-event-retries.md)).
- With Redis down, writes that reach a service still succeed and their events wait in the table.
