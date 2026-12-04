import { describe, expect, it } from "vitest";
import { buildCommentAddedEvent, createRedisCommentEventPublisher } from "./comments.events.js";

describe("Redis comment event publisher", () => {
  it("XADDs comment_added JSON onto pm.events", async () => {
    const writes: { key: string; id: string; message: Record<string, string> }[] = [];
    const publisher = createRedisCommentEventPublisher({
      async xAdd(key, id, message) {
        writes.push({ key, id, message });
        return "1-0";
      },
    });
    const input = {
      orgId: "00000000-0000-4000-8000-000000000011",
      projectId: "00000000-0000-4000-8000-000000000021",
      taskId: "00000000-0000-4000-8000-000000000041",
      commentId: "00000000-0000-4000-8000-000000000081",
      authorUserId: "00000000-0000-4000-8000-000000000006",
      occurredAt: new Date("2026-09-15T12:00:00.000Z"),
    };
    await publisher.commentAdded(input);
    expect(writes).toHaveLength(1);
    expect(writes[0].key).toBe("pm.events");
    expect(JSON.parse(writes[0].message.data)).toEqual(buildCommentAddedEvent(input));
    expect(JSON.parse(writes[0].message.data)).toMatchObject({
      name: "comment_added",
      version: 1,
      payload: { orgId: input.orgId, commentId: input.commentId },
    });
  });
});
