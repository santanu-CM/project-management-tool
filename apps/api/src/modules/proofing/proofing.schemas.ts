import { z } from "zod";

export const MAX_ANNOTATION_BODY = 5000;
export const MAX_ANNOTATION_PAGE = 2000;
export const DEFAULT_ANNOTATION_PAGE_SIZE = 200;
export const MAX_ANNOTATION_PAGE_SIZE = 500;

export const projectParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

export const proofParamsSchema = projectParamsSchema.extend({
  taskId: z.string().uuid(),
  attachmentId: z.string().uuid(),
});

export const annotationParamsSchema = proofParamsSchema.extend({
  annotationId: z.string().uuid(),
});

export const listAnnotationsQuerySchema = z
  .object({
    /** Last annotation number from the previous page. */
    cursor: z.coerce.number().int().min(0).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_ANNOTATION_PAGE_SIZE).optional(),
  })
  .strict();

const coordinate = z.number().finite();

export const createAnnotationBodySchema = z
  .object({
    kind: z.enum(["pin", "rect"]),
    page: z.number().int().min(1).max(MAX_ANNOTATION_PAGE).optional(),
    x: coordinate,
    y: coordinate,
    width: coordinate.optional(),
    height: coordinate.optional(),
    body: z.string().trim().min(1).max(MAX_ANNOTATION_BODY),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const approvalBodySchema = z
  .object({
    status: z.enum(["approved", "rejected"]),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const versionUploadInitBodySchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    contentType: z.string().trim().min(1).max(255),
    byteSize: z.number().int().positive(),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const versionUploadCompleteBodySchema = z
  .object({
    attachmentId: z.string().uuid(),
    filename: z.string().trim().min(1).max(255),
    contentType: z.string().trim().min(1).max(255),
    byteSize: z.number().int().positive(),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const patchAnnotationBodySchema = z
  .object({
    body: z.string().trim().min(1).max(MAX_ANNOTATION_BODY).optional(),
    resolved: z.boolean().optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .refine((value) => value.body !== undefined || value.resolved !== undefined, {
    message: "Provide body or resolved",
    path: ["body"],
  });
