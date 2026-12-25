import { createRedisClient } from "./client";
import { deadLetterStream } from "./consumer";
import { replayDeadLetters } from "./replay";

// REDIS_URL=... node packages/shared-redis/dist/replay-cli.js complaints:events [--list]
async function main(): Promise<void> {
  const [stream, flag] = process.argv.slice(2);
  if (!stream) throw new Error("Usage: replay-cli <stream> [--list]");
  if (flag === "--list") {
    for (const [id, fields] of await createRedisClient().xrange(deadLetterStream(stream), "-", "+", "COUNT", 100)) {
      const get = (name: string): string => fields[fields.indexOf(name) + 1];
      console.info(`${id} group=${get("group")} attempts=${get("attempts")} error=${get("error")}`);
    }
    return;
  }
  console.info(`Replayed ${await replayDeadLetters(stream)} event(s) to ${stream}`);
}

main()
  .catch((err) => { console.error(String(err)); process.exitCode = 1; })
  .finally(() => createRedisClient().disconnect());
