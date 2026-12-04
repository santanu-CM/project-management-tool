import {
  EventName,
  EVENT_STREAM,
  type ProofAnnotationChange,
  type ProofAnnotationChangedV1,
  type ProofFileUploadedV1,
} from "@codersmind/event-contract";

type RedisStreamClient = {
  xAdd: (key: string, id: string, message: Record<string, string>) => Promise<string>;
};

export type ProofAnnotationChangedInput = {
  orgId: string;
  projectId: string;
  taskId: string;
  attachmentId: string;
  annotationId: string;
  change: ProofAnnotationChange;
  actorUserId: string;
  occurredAt: Date;
};

export type ProofFileUploadedInput = {
  orgId: string;
  projectId: string;
  taskId: string;
  attachmentId: string;
  proofRootId: string;
  version: number;
  contentType: string;
  uploadedByUserId: string;
  occurredAt: Date;
};

export type ProofingEventPublisher = {
  annotationChanged: (input: ProofAnnotationChangedInput) => Promise<void>;
  fileUploaded: (input: ProofFileUploadedInput) => Promise<void>;
};

export const noopProofingEventPublisher: ProofingEventPublisher = {
  async annotationChanged(): Promise<void> {},
  async fileUploaded(): Promise<void> {},
};

export function buildProofAnnotationChangedEvent(input: ProofAnnotationChangedInput): ProofAnnotationChangedV1 {
  return {
    name: EventName.proofAnnotationChanged,
    version: 1,
    occurredAt: input.occurredAt.toISOString(),
    payload: {
      orgId: input.orgId,
      projectId: input.projectId,
      taskId: input.taskId,
      attachmentId: input.attachmentId,
      annotationId: input.annotationId,
      change: input.change,
      actorUserId: input.actorUserId,
    },
  };
}

export function buildProofFileUploadedEvent(input: ProofFileUploadedInput): ProofFileUploadedV1 {
  return {
    name: EventName.proofFileUploaded,
    version: 1,
    occurredAt: input.occurredAt.toISOString(),
    payload: {
      orgId: input.orgId,
      projectId: input.projectId,
      taskId: input.taskId,
      attachmentId: input.attachmentId,
      proofRootId: input.proofRootId,
      version: input.version,
      contentType: input.contentType,
      uploadedByUserId: input.uploadedByUserId,
    },
  };
}

export function createRedisProofingEventPublisher(
  redis: RedisStreamClient,
  streamKey: string = EVENT_STREAM,
): ProofingEventPublisher {
  return {
    async annotationChanged(input) {
      await redis.xAdd(streamKey, "*", { data: JSON.stringify(buildProofAnnotationChangedEvent(input)) });
    },
    async fileUploaded(input) {
      await redis.xAdd(streamKey, "*", { data: JSON.stringify(buildProofFileUploadedEvent(input)) });
    },
  };
}

/**
 * Publishing happens after the DB commit and must never fail the request:
 * failures are reported with ids only (no body, no filename).
 */
export type PublishFailureHandler = (meta: Record<string, string>, error: unknown) => void;

export async function publishSafely(
  publish: () => Promise<void>,
  meta: Record<string, string>,
  onFailed: PublishFailureHandler,
): Promise<void> {
  try {
    await publish();
  } catch (error) {
    onFailed(meta, error);
  }
}
