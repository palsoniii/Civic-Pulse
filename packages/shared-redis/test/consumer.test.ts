import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AppEvent } from "@civicpulse/shared-types";
import { createConsumerGroup, publishEvent, startConsumer } from "../src";

it("keeps consuming after idling for longer than the request timeout", async () => {
    const stream = `test:${randomUUID()}`;
    const received: string[] = [];
    await createConsumerGroup(stream, "g");
    startConsumer({ stream, group: "g", consumer: "c", handler: async (e) => { received.push(e.event_id); } });

    await new Promise((resolve) => { setTimeout(resolve, 1500); }); // the request timeout is 1 s, one blocking read is 2 s
    const event = { event_id: randomUUID(), event_type: "t", timestamp: "", service_origin: "test", payload: {} } satisfies AppEvent;
    await publishEvent(stream, event);
    await expect.poll(() => received, { timeout: 900 }).toEqual([event.event_id]);
});
