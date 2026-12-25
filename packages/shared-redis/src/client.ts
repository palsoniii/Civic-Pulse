import Redis from "ioredis";
import { createLogger } from "@civicpulse/shared-middleware";

const logger = createLogger("shared-redis");

let _client: Redis | null = null;

function logErrors(client: Redis): Redis {
  // ioredis reconnects by itself. The message is enough: the full error can carry command arguments.
  client.on("error", (err: Error) => logger.error("redis_error", { err: err.message || String(err) }));
  return client;
}

/**
 * The shared client for requests. It fails fast, so an outage never leaves a request hanging, and a command
 * that failed is never sent later: a login refused during an outage must not count against the user afterwards.
 */
export function createRedisClient(): Redis {
  if (_client) return _client;

  const url = process.env.REDIS_URL;
  if (!url) throw new Error("REDIS_URL environment variable is not set");

  const client = logErrors(new Redis(url, {
    maxRetriesPerRequest: null, enableReadyCheck: false, commandTimeout: 1000, autoResendUnfulfilledCommands: false,
    // Its late timeouts mark a dead connection as ready, and ioredis then never reconnects (seen in 5.11.1)
    disableClientInfo: true,
  }));
  // Commands may wait for the first connection, but not for a lost one
  client.once("ready", () => { client.options.enableOfflineQueue = false; });
  _client = client;
  _client.on("connect", () => logger.info("redis_connected"));
  return _client;
}

/** Call once nothing uses Redis any more. */
export function closeRedis(): void {
  _client?.disconnect();
  _client = null;
}

/** A connection of its own for blocking reads: they hold the socket and last longer than a request may take. */
export function createBlockingClient(): Redis {
  return logErrors(createRedisClient().duplicate({
    commandTimeout: undefined, enableOfflineQueue: true, autoResendUnfulfilledCommands: true,
  }));
}
