import Redis from "ioredis";

let _client: Redis | null = null;

function logErrors(client: Redis): Redis {
  // ioredis reconnects by itself. The message is enough: the full error can carry command arguments.
  client.on("error", (err: Error) => console.error(`[shared-redis] ${err.message || String(err)}`));
  return client;
}

/** The shared client for requests. It fails fast, so an outage never leaves a request hanging. */
export function createRedisClient(): Redis {
  if (_client) return _client;

  const url = process.env.REDIS_URL;
  if (!url) throw new Error("REDIS_URL environment variable is not set");

  _client = logErrors(new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: false, commandTimeout: 1000 }));
  _client.on("connect", () => console.info("[shared-redis] Connected to Redis"));
  return _client;
}

/** Call once nothing uses Redis any more. */
export function closeRedis(): void {
  _client?.disconnect();
  _client = null;
}

/** A connection of its own for blocking reads: they hold the socket and last longer than a request may take. */
export function createBlockingClient(): Redis {
  return logErrors(createRedisClient().duplicate({ commandTimeout: undefined }));
}
