import { EventName, EVENT_STREAM, type CommentAddedV1 } from "@codersmind/event-contract";

type RedisStreamClient = {
  xAdd: (
    key: string,
    id: string,
    message: Record<string, string>,
  ) => Promise<string>;
};

export type CommentAddedInput = {
  orgId: string;
  projectId: string;
  taskId: string;
  commentId: string;
  authorUserId: string;
  occurredAt: Date;
};

export type CommentEventPublisher = {
  commentAdded: (input: CommentAddedInput) => Promise<void>;
};

export const noopCommentEventPublisher: CommentEventPublisher = {
  async commentAdded(): Promise<void> {},
};

export function buildCommentAddedEvent(input: CommentAddedInput): CommentAddedV1 {
  return {
    name: EventName.commentAdded,
    version: 1,
    occurredAt: input.occurredAt.toISOString(),
    payload: {
      orgId: input.orgId,
      projectId: input.projectId,
      taskId: input.taskId,
      commentId: input.commentId,
      authorUserId: input.authorUserId,
    },
  };
}

export function createRedisCommentEventPublisher(
  redis: RedisStreamClient,
  streamKey: string = EVENT_STREAM,
): CommentEventPublisher {
  return {
    async commentAdded(input) {
      await redis.xAdd(streamKey, "*", {
        data: JSON.stringify(buildCommentAddedEvent(input)),
      });
    },
  };
}
