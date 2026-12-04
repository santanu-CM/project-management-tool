import { describe, expect, it } from "vitest";
import type { NotificationsService } from "./notifications.service.js";
import { createDueDateNotificationConsumer, parseStreamReply } from "./notifications.consumer.js";

const STREAM = "pm.events.test";

function dueDateEvent(taskId: string) {
  return JSON.stringify({
    name: "due_date_reminder",
    version: 1,
    payload: {
      orgId: "org-1",
      assigneeUserId: "user-1",
      taskId,
      projectId: "project-1",
      title: "Task",
      projectName: "Project",
      kind: "due_today",
      dueDate: "2026-11-14",
    },
  });
}

/** Minimal in-memory consumer-group stream: new entries, a pending list, ACKs. */
class FakeStream {
  isOpen = true;
  fresh: { id: string; data: string }[] = [];
  pending = new Map<string, string>();
  acked: string[] = [];
  onIdle: () => void = () => {};

  async xGroupCreate() {
    return "OK";
  }

  async xReadGroup(_group: string, _consumer: string, streams: { key: string; id: string }) {
    if (streams.id === "0") {
      const messages = [...this.pending].map(([id, data]) => ({ id, message: { data } }));
      return messages.length ? [{ name: STREAM, messages }] : null;
    }
    const batch = this.fresh.splice(0);
    if (batch.length === 0) {
      this.onIdle();
      return null;
    }
    for (const entry of batch) {
      this.pending.set(entry.id, entry.data);
    }
    return [{ name: STREAM, messages: batch.map((e) => ({ id: e.id, message: { data: e.data } })) }];
  }

  async xAck(_key: string, _group: string, id: string) {
    this.pending.delete(id);
    this.acked.push(id);
    return 1;
  }
}

function serviceThatFails(times: number) {
  const created: string[] = [];
  let failures = 0;
  const service = {
    async createDueDate(input: { taskId: string }) {
      if (failures < times) {
        failures += 1;
        throw new Error("db unavailable");
      }
      created.push(input.taskId);
    },
  } as unknown as NotificationsService;
  return { service, created, failureCount: () => failures };
}

async function runUntilIdle(stream: FakeStream, service: NotificationsService, idlePasses: number) {
  const abort = new AbortController();
  let idle = 0;
  stream.onIdle = () => {
    idle += 1;
    if (idle >= idlePasses) {
      abort.abort();
    }
  };
  const errors: string[] = [];
  const consumer = createDueDateNotificationConsumer(stream, service, STREAM, {
    error: (_details, message) => errors.push(message),
  });
  await consumer.start(abort.signal);
  return errors;
}

describe("parseStreamReply", () => {
  it("extracts id/data pairs and ignores malformed replies", () => {
    expect(parseStreamReply(null)).toEqual([]);
    expect(parseStreamReply("nope")).toEqual([]);
    expect(
      parseStreamReply([
        {
          name: "s",
          messages: [{ id: "1-0", message: { data: "x" } }, { id: 7 }, { id: "2-0", message: {} }],
        },
        { name: "broken" },
      ]),
    ).toEqual([
      { id: "1-0", data: "x" },
      { id: "2-0", data: "" },
    ]);
  });
});

describe("due-date notification consumer", () => {
  it("writes the notification and ACKs on success", async () => {
    const stream = new FakeStream();
    stream.fresh.push({ id: "1-0", data: dueDateEvent("task-1") });
    const { service, created } = serviceThatFails(0);
    await runUntilIdle(stream, service, 1);
    expect(created).toEqual(["task-1"]);
    expect(stream.acked).toEqual(["1-0"]);
  });

  it("retries a failed write from the pending list instead of losing it", async () => {
    const stream = new FakeStream();
    stream.fresh.push({ id: "1-0", data: dueDateEvent("task-1") });
    const { service, created } = serviceThatFails(2);
    const errors = await runUntilIdle(stream, service, 4);
    expect(created).toEqual(["task-1"]);
    expect(stream.acked).toEqual(["1-0"]);
    expect(stream.pending.size).toBe(0);
    expect(errors.filter((m) => m === "due_date_notification_write_failed")).toHaveLength(2);
  });

  it("recovers messages left pending by a previous run", async () => {
    const stream = new FakeStream();
    stream.pending.set("9-0", dueDateEvent("task-9"));
    const { service, created } = serviceThatFails(0);
    await runUntilIdle(stream, service, 1);
    expect(created).toEqual(["task-9"]);
    expect(stream.acked).toEqual(["9-0"]);
  });

  it("drops a message that keeps failing after the attempt cap", async () => {
    const stream = new FakeStream();
    stream.fresh.push({ id: "1-0", data: dueDateEvent("task-1") });
    const { service, created, failureCount } = serviceThatFails(Number.POSITIVE_INFINITY);
    const errors = await runUntilIdle(stream, service, 8);
    expect(created).toEqual([]);
    expect(failureCount()).toBe(5);
    expect(stream.acked).toEqual(["1-0"]);
    expect(errors).toContain("due_date_notification_dropped");
  });

  it("ACKs events it does not handle so they do not pile up", async () => {
    const stream = new FakeStream();
    stream.fresh.push({ id: "1-0", data: JSON.stringify({ name: "task_updated", payload: {} }) });
    stream.fresh.push({ id: "2-0", data: "{not json" });
    const { service, created } = serviceThatFails(0);
    await runUntilIdle(stream, service, 1);
    expect(created).toEqual([]);
    expect(stream.acked).toEqual(["1-0", "2-0"]);
  });
});
