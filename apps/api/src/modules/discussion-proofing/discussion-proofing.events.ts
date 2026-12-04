import {
  EventName,
  EVENT_STREAM,
  type ProofAnnotationChange,
} from "@codersmind/event-contract";

type RedisStreamClient = {
  xAdd: (key: string, id: string, message: Record<string, string>) => Promise<string>;
};

export type DiscussionProofAnnotationChangedInput = {
  orgId: string;
  projectId: string;
  discussionId: string;
  attachmentId: string;
  annotationId: string;
  change: ProofAnnotationChange;
  actorUserId: string;
  occurredAt: Date;
  recipientUserId?: string;
};

export type DiscussionProofFileUploadedInput = {
  orgId: string;
  projectId: string;
  discussionId: string;
  attachmentId: string;
  proofRootId: string;
  version: number;
  contentType: string;
  uploadedByUserId: string;
  occurredAt: Date;
  recipientUserId?: string;
};

export type DiscussionProofingEventPublisher = {
  annotationChanged: (input: DiscussionProofAnnotationChangedInput) => Promise<void>;
  fileUploaded: (input: DiscussionProofFileUploadedInput) => Promise<void>;
};

export const noopDiscussionProofingEventPublisher: DiscussionProofingEventPublisher = {
  async annotationChanged(): Promise<void> {},
  async fileUploaded(): Promise<void> {},
};

export function buildDiscussionProofAnnotationChangedEvent(input: DiscussionProofAnnotationChangedInput) {
  return {
    name: EventName.discussionProofAnnotationChanged,
    version: 1 as const,
    occurredAt: input.occurredAt.toISOString(),
    payload: {
      orgId: input.orgId,
      projectId: input.projectId,
      discussionId: input.discussionId,
      attachmentId: input.attachmentId,
      annotationId: input.annotationId,
      change: input.change,
      actorUserId: input.actorUserId,
      ...(input.recipientUserId ? { recipientUserId: input.recipientUserId } : {}),
    },
  };
}

export function buildDiscussionProofFileUploadedEvent(input: DiscussionProofFileUploadedInput) {
  return {
    name: EventName.discussionProofFileUploaded,
    version: 1 as const,
    occurredAt: input.occurredAt.toISOString(),
    payload: {
      orgId: input.orgId,
      projectId: input.projectId,
      discussionId: input.discussionId,
      attachmentId: input.attachmentId,
      proofRootId: input.proofRootId,
      version: input.version,
      contentType: input.contentType,
      uploadedByUserId: input.uploadedByUserId,
      ...(input.recipientUserId ? { recipientUserId: input.recipientUserId } : {}),
    },
  };
}

export type PublishFailureHandler = (meta: Record<string, unknown>, error: unknown) => void;

export async function publishSafely(
  run: () => Promise<void>,
  meta: Record<string, unknown>,
  onFailed: PublishFailureHandler,
) {
  try {
    await run();
  } catch (error) {
    onFailed(meta, error);
  }
}

export function createRedisDiscussionProofingEventPublisher(
  redis: RedisStreamClient,
  streamKey: string = EVENT_STREAM,
): DiscussionProofingEventPublisher {
  return {
    async annotationChanged(input) {
      await redis.xAdd(streamKey, "*", {
        data: JSON.stringify(buildDiscussionProofAnnotationChangedEvent(input)),
      });
    },
    async fileUploaded(input) {
      await redis.xAdd(streamKey, "*", {
        data: JSON.stringify(buildDiscussionProofFileUploadedEvent(input)),
      });
    },
  };
}
