import { z } from "zod";
import { ALLOWED_CONTENT_TYPES, MAX_ATTACHMENT_BYTES } from "./attachments.files.js";

export const projectParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

export const taskParamsSchema = projectParamsSchema.extend({
  taskId: z.string().uuid(),
});

export const attachmentParamsSchema = taskParamsSchema.extend({
  attachmentId: z.string().uuid(),
});

export const initiateUploadBodySchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    contentType: z.enum(ALLOWED_CONTENT_TYPES),
    byteSize: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const completeUploadBodySchema = z
  .object({
    attachmentId: z.string().uuid(),
    filename: z.string().trim().min(1).max(255),
    contentType: z.enum(ALLOWED_CONTENT_TYPES),
    byteSize: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
    /** "files" = Task Files section (proofable); omitted = comment upload. */
    purpose: z.literal("files").optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict();
