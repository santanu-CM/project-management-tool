import { describe, expect, it } from "vitest";
import {
  buildDiscussionMessageAddedEvent,
  buildDiscussionNotifyEvent,
  createRedisDiscussionEventPublisher,
} from "./discussions.events.js";

describe("Redis discussion event publisher", () => {
  it("XADDs discussion_message_added JSON onto pm.events", async () => {
    const writes: { key: string; id: string; message: Record<string, string> }[] = [];
    const publisher = createRedisDiscussionEventPublisher({
      async xAdd(key, id, message) {
        writes.push({ key, id, message });
        return "1-0";
      },
    });
    const input = {
      orgId: "00000000-0000-4000-8000-000000000011",
      projectId: "00000000-0000-4000-8000-000000000021",
      discussionId: "00000000-0000-4000-8000-000000000071",
      messageId: "00000000-0000-4000-8000-000000000081",
      authorUserId: "00000000-0000-4000-8000-000000000006",
      occurredAt: new Date("2026-09-25T12:00:00.000Z"),
    };
    await publisher.discussionMessageAdded(input);
    expect(writes).toHaveLength(1);
    expect(writes[0].key).toBe("pm.events");
    expect(JSON.parse(writes[0].message.data)).toEqual(buildDiscussionMessageAddedEvent(input));
    expect(JSON.parse(writes[0].message.data)).toMatchObject({
      name: "discussion_message_added",
      version: 1,
      payload: { discussionId: input.discussionId, messageId: input.messageId },
    });
  });

  it("includes parentMessageId only for replies", () => {
    const base = {
      orgId: "00000000-0000-4000-8000-000000000011",
      projectId: "00000000-0000-4000-8000-000000000021",
      discussionId: "00000000-0000-4000-8000-000000000071",
      messageId: "00000000-0000-4000-8000-000000000082",
      authorUserId: "00000000-0000-4000-8000-000000000006",
      occurredAt: new Date("2026-09-30T12:00:00.000Z"),
    };
    expect("parentMessageId" in buildDiscussionMessageAddedEvent(base).payload).toBe(false);
    const reply = buildDiscussionMessageAddedEvent({
      ...base,
      parentMessageId: "00000000-0000-4000-8000-000000000081",
      recipientUserId: "00000000-0000-4000-8000-000000000003",
    });
    expect(reply.payload).toMatchObject({
      parentMessageId: "00000000-0000-4000-8000-000000000081",
      recipientUserId: "00000000-0000-4000-8000-000000000003",
    });
  });

  it("XADDs discussion_notify with recipientUserId", async () => {
    const writes: { key: string; id: string; message: Record<string, string> }[] = [];
    const publisher = createRedisDiscussionEventPublisher({
      async xAdd(key, id, message) {
        writes.push({ key, id, message });
        return "1-0";
      },
    });
    const input = {
      orgId: "00000000-0000-4000-8000-000000000011",
      projectId: "00000000-0000-4000-8000-000000000021",
      projectName: "Demo",
      discussionId: "00000000-0000-4000-8000-000000000071",
      discussionTitle: "Topic",
      messageId: "00000000-0000-4000-8000-000000000081",
      authorUserId: "00000000-0000-4000-8000-000000000006",
      authorName: "Author",
      recipientUserId: "00000000-0000-4000-8000-000000000003",
      email: "member@example.com",
      reason: "mention" as const,
      occurredAt: new Date("2026-09-25T12:00:00.000Z"),
    };
    await publisher.discussionNotify(input);
    expect(JSON.parse(writes[0].message.data)).toEqual(buildDiscussionNotifyEvent(input));
    expect(JSON.parse(writes[0].message.data).payload.recipientUserId).toBe(input.recipientUserId);
  });
});
