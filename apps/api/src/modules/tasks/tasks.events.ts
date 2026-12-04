import { EventName, EVENT_STREAM, type TaskAssignedV1, type TaskUpdatedV1 } from "@codersmind/event-contract";

type RedisStreamClient = {
  xAdd: (
    key: string,
    id: string,
    message: Record<string, string>,
  ) => Promise<string>;
};

export type TaskAssignedInput = {
  orgId: string;
  projectId: string;
  projectName: string;
  taskId: string;
  title: string;
  assigneeUserId: string;
  email: string;
  assignedByUserId: string;
  dueDate: string | null;
  occurredAt: Date;
};

export type TaskUpdatedInput = {
  orgId: string;
  projectId: string;
  taskId: string;
  stageId: string;
  title: string;
  actorUserId: string;
  change: TaskUpdatedV1["payload"]["change"];
  occurredAt: Date;
};

export type TaskEventPublisher = {
  taskAssigned: (input: TaskAssignedInput) => Promise<void>;
  taskUpdated: (input: TaskUpdatedInput) => Promise<void>;
};

export const noopTaskEventPublisher: TaskEventPublisher = {
  async taskAssigned(): Promise<void> {},
  async taskUpdated(): Promise<void> {},
};

export function buildTaskAssignedEvent(input: TaskAssignedInput): TaskAssignedV1 {
  return {
    name: EventName.taskAssigned,
    version: 1,
    occurredAt: input.occurredAt.toISOString(),
    payload: {
      orgId: input.orgId,
      projectId: input.projectId,
      projectName: input.projectName,
      taskId: input.taskId,
      title: input.title,
      assigneeUserId: input.assigneeUserId,
      email: input.email,
      assignedByUserId: input.assignedByUserId,
      dueDate: input.dueDate,
    },
  };
}

export function buildTaskUpdatedEvent(input: TaskUpdatedInput): TaskUpdatedV1 {
  return {
    name: EventName.taskUpdated,
    version: 1,
    occurredAt: input.occurredAt.toISOString(),
    payload: {
      orgId: input.orgId,
      projectId: input.projectId,
      taskId: input.taskId,
      stageId: input.stageId,
      // No title: this event is broadcast to every SSE connection in the org,
      // including members/clients who are not on this project. Clients refetch
      // by id through the API, which enforces project visibility.
      actorUserId: input.actorUserId,
      change: input.change,
    },
  };
}

export function createRedisTaskEventPublisher(
  redis: RedisStreamClient,
  streamKey: string = EVENT_STREAM,
): TaskEventPublisher {
  return {
    async taskAssigned(input) {
      await redis.xAdd(streamKey, "*", {
        data: JSON.stringify(buildTaskAssignedEvent(input)),
      });
    },
    async taskUpdated(input) {
      await redis.xAdd(streamKey, "*", {
        data: JSON.stringify(buildTaskUpdatedEvent(input)),
      });
    },
  };
}
