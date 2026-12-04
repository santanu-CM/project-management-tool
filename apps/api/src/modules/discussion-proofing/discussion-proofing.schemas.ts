import { z } from "zod";

export {
  MAX_ANNOTATION_BODY,
  MAX_ANNOTATION_PAGE,
  DEFAULT_ANNOTATION_PAGE_SIZE,
  MAX_ANNOTATION_PAGE_SIZE,
  createAnnotationBodySchema,
  patchAnnotationBodySchema,
  listAnnotationsQuerySchema,
  approvalBodySchema,
  versionUploadInitBodySchema,
  versionUploadCompleteBodySchema,
} from "../proofing/proofing.schemas.js";

export const projectParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

export const discussionProofParamsSchema = projectParamsSchema.extend({
  discussionId: z.string().uuid(),
  attachmentId: z.string().uuid(),
});

export const discussionAnnotationParamsSchema = discussionProofParamsSchema.extend({
  annotationId: z.string().uuid(),
});
