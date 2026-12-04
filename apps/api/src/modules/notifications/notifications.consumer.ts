import { EventName, EVENT_STREAM } from "@codersmind/event-contract";
import type { NotificationsService } from "./notifications.service.js";

type RedisStreamClient = {
  xGroupCreate: (
    key: string,
    group: string,
    id: string,
    options?: { MKSTREAM?: boolean },
  ) => Promise<unknown>;
  // node-redis types this reply as a broad RESP union; it is validated at
  // runtime by parseStreamReply instead of being trusted.
  xReadGroup: (
    group: string,
    consumer: string,
    streams: { key: string; id: string },
    options?: { COUNT?: number; BLOCK?: number },
  ) => Promise<unknown>;
  xAck: (key: string, group: string, id: string) => Promise<unknown>;
  isOpen: boolean;
};

type DueDateReminderPayload = {
  orgId?: string;
  assigneeUserId?: string;
  taskId?: string;
  projectId?: string;
  title?: string;
  projectName?: string;
  kind?: "due_tomorrow" | "due_today" | "overdue";
  dueDate?: string;
};

type StreamMessage = { id: string; data: string };

/** Extracts {id, data} pairs from an XREADGROUP reply, ignoring anything malformed. */
export function parseStreamReply(reply: unknown): StreamMessage[] {
  if (!Array.isArray(reply)) {
    return [];
  }
  const out: StreamMessage[] = [];
  for (const stream of reply) {
    const messages = (stream as { messages?: unknown } | null)?.messages;
    if (!Array.isArray(messages)) {
      continue;
    }
    for (const entry of messages) {
      const id = (entry as { id?: unknown } | null)?.id;
      if (typeof id !== "string") {
        continue;
      }
      const message = (entry as { message?: unknown } | null)?.message;
      const data = (message as { data?: unknown } | null)?.data;
      out.push({ id, data: typeof data === "string" ? data : "" });
    }
  }
  return out;
}

export type ConsumerLogger = {
  error: (details: Record<string, unknown>, message: string) => void;
};

const consoleLogger: ConsumerLogger = {
  error: (details, message) => console.error(message, details),
};

/** A message that keeps failing is dropped (ACKed) after this many attempts. */
const MAX_ATTEMPTS = 5;

const GROUP = "api-notifications";
const CONSUMER = "api-1";

export type NotificationEventConsumer = {
  start: (signal: AbortSignal) => Promise<void>;
};

export function createDueDateNotificationConsumer(
  redis: RedisStreamClient,
  service: NotificationsService,
  streamKey: string = EVENT_STREAM,
  log: ConsumerLogger = consoleLogger,
): NotificationEventConsumer {
  /** Failed write attempts per message id, for messages still pending. */
  const attempts = new Map<string, number>();

  async function ensureGroup() {
    try {
      await redis.xGroupCreate(streamKey, GROUP, "$", { MKSTREAM: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("BUSYGROUP")) {
        throw error;
      }
    }
  }

  async function handleRaw(raw: string) {
    let env: { name?: string; payload?: DueDateReminderPayload };
    try {
      env = JSON.parse(raw) as { name?: string; payload?: DueDateReminderPayload };
    } catch {
      return;
    }
    if (env.name !== EventName.dueDateReminder || !env.payload) {
      return;
    }
    const p = env.payload;
    if (
      !p.orgId ||
      !p.assigneeUserId ||
      !p.taskId ||
      !p.projectId ||
      !p.title ||
      !p.projectName ||
      !p.kind ||
      !p.dueDate
    ) {
      return;
    }
    await service.createDueDate({
      orgId: p.orgId,
      userId: p.assigneeUserId,
      taskId: p.taskId,
      projectId: p.projectId,
      title: p.title,
      projectName: p.projectName,
      kind: p.kind,
      dueDate: p.dueDate,
    });
  }

  async function processMessages(messages: StreamMessage[]) {
    for (const msg of messages) {
      try {
        await handleRaw(msg.data);
      } catch (error) {
        const count = (attempts.get(msg.id) ?? 0) + 1;
        if (count < MAX_ATTEMPTS) {
          // Stays in this consumer's pending list; retried on the next idle pass.
          attempts.set(msg.id, count);
          log.error(
            { err: error, messageId: msg.id, attempt: count },
            "due_date_notification_write_failed",
          );
          continue;
        }
        log.error(
          { err: error, messageId: msg.id, attempts: count },
          "due_date_notification_dropped",
        );
      }
      attempts.delete(msg.id);
      await redis.xAck(streamKey, GROUP, msg.id);
    }
  }

  /** Re-reads messages delivered to this consumer earlier but never ACKed. */
  async function retryPending() {
    const reply = await redis.xReadGroup(GROUP, CONSUMER, { key: streamKey, id: "0" }, { COUNT: 50 });
    await processMessages(parseStreamReply(reply));
  }

  return {
    async start(signal) {
      await ensureGroup();
      // Pick up anything left un-ACKed by a previous run or a failed write.
      let retryDue = true;
      while (!signal.aborted && redis.isOpen) {
        try {
          if (retryDue) {
            retryDue = false;
            await retryPending();
          }
          const reply = await redis.xReadGroup(
            GROUP,
            CONSUMER,
            { key: streamKey, id: ">" },
            { COUNT: 10, BLOCK: 5000 },
          );
          await processMessages(parseStreamReply(reply));
          // After new work or an idle block, retry earlier failures if any remain.
          retryDue = attempts.size > 0;
        } catch (error) {
          if (signal.aborted) {
            return;
          }
          log.error({ err: error }, "notification_consumer_read_failed");
          retryDue = true;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
    },
  };
}
