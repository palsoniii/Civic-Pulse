# 3. Failed events are retried, then set aside

**Status:** accepted, 2026-12-25

## Context
A failed event was claimed again but never handled again, so its effect was lost. The marker for "already handled" lived in Redis, apart from the change it protected, so a crash could cause a duplicate or a loss.

## Decision
- **Exactly one effect.** The marker (`ProcessedEvent`) is written in the same database transaction as the effect.
- **Retries.** 8 attempts over about 20 minutes, with waits that double. Other events continue in the meantime.
- **Dead letters.** After that, or if a message cannot be read, it moves to `<stream>:dead`. Someone has to look at it: the `NewDeadLetter` alert says when ([ADR 7](0007-observability.md)).
- **Any order.** Handlers accept a status change that arrives before the complaint itself.
- **Email and SMS** are queued rows with their own retries, so a mail server that is down never repeats an event.

List or replay dead letters after fixing the cause:

```bash
docker compose exec notification-service node /app/packages/shared-redis/dist/replay-cli.js complaints:events --list
```

```bash
docker compose exec notification-service node /app/packages/shared-redis/dist/replay-cli.js complaints:events
```

## Consequences
- A replayed event goes only to the group that failed.
- Events that the version before this one failed on are still pending in Redis. The new workers pick them up and give them their first real retry.
- **An email can still arrive twice**, if an instance dies after the mail server accepts it and before that is saved. SMTP cannot rule this out. Both copies have the same `Message-ID`, which many mail programs use to hide the second.
