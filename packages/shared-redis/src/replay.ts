import { createRedisClient } from "./client";
import { deadLetterStream } from "./consumer";

/** Puts every dead-lettered event back on its stream. Groups that already handled one ignore it. */
export async function replayDeadLetters(stream: string): Promise<number> {
  const redis = createRedisClient();
  const dead = deadLetterStream(stream);
  let count = 0;
  for (;;) {
    const entries = await redis.xrange(dead, "-", "+", "COUNT", 100);
    if (entries.length === 0) return count;
    for (const [id, fields] of entries) {
      await redis.multi().xadd(stream, "*", "data", fields[fields.indexOf("data") + 1]).xdel(dead, id).exec();
      count += 1;
    }
  }
}
