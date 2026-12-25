import { createRedisClient } from "./client";
import { deadLetterStream, REPLAY_FOR } from "./consumer";

/** Puts every dead-lettered event back on its stream, for the group that failed. The other groups skip it. */
export async function replayDeadLetters(stream: string): Promise<number> {
  const redis = createRedisClient();
  const dead = deadLetterStream(stream);
  let count = 0;
  for (;;) {
    const entries = await redis.xrange(dead, "-", "+", "COUNT", 100);
    if (entries.length === 0) return count;
    for (const [id, fields] of entries) {
      const value = (name: string): string => fields[fields.indexOf(name) + 1];
      await redis.multi().xadd(stream, "*", "data", value("data"), REPLAY_FOR, value("group")).xdel(dead, id).exec();
      count += 1;
    }
  }
}
