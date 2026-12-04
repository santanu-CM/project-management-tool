import { z } from "zod";
import { ALLOWED_CONTENT_TYPES, MAX_ATTACHMENT_BYTES } from "../attachments/attachments.files.js";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_ATTACHMENT_URL_BATCH } from "./discussions.attachments.js";

export const DEFAULT_DISCUSSION_PAGE_LIMIT = 50;
export const MAX_DISCUSSION_PAGE_LIMIT = 100;

const titleSchema = z.string().trim().min(1).max(200);
const categoryNameSchema = z.string().trim().min(1).max(100);
const colorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/)
  .optional();

export const lifecycleSchema = z.enum(["active", "archived", "trashed"]).default("active");
export const visibilitySchema = z.enum(["public", "private"]);
const participantIdsSchema = z.array(z.string().uuid()).max(50);

export const projectParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

export const discussionParamsSchema = projectParamsSchema.extend({
  discussionId: z.string().uuid(),
});

export const messageParamsSchema = discussionParamsSchema.extend({
  messageId: z.string().uuid(),
});

/** Stored keys, in display order. Unicode rendering is a frontend concern. */
export const DISCUSSION_REACTION_TYPES = [
  "thumbs_up",
  "heart",
  "laugh",
  "celebrate",
  "eyes",
  "check",
] as const;

export const reactionParamsSchema = messageParamsSchema.extend({
  type: z.enum(DISCUSSION_REACTION_TYPES),
});

export const participantParamsSchema = discussionParamsSchema.extend({
  userId: z.string().uuid(),
});

export const categoryParamsSchema = projectParamsSchema.extend({
  categoryId: z.string().uuid(),
});

export const listDiscussionsQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_DISCUSSION_PAGE_LIMIT)
      .optional()
      .default(DEFAULT_DISCUSSION_PAGE_LIMIT),
    cursor: z.string().min(1).max(500).optional(),
    lifecycle: lifecycleSchema.optional().default("active"),
    categoryId: z.string().uuid().optional(),
    uncategorized: z
      .union([z.literal("true"), z.literal("false"), z.boolean()])
      .optional()
      .transform((value) => value === true || value === "true"),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.categoryId && value.uncategorized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "categoryId and uncategorized cannot both be set",
        path: ["categoryId"],
      });
    }
  });

export const listMessagesQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_DISCUSSION_PAGE_LIMIT)
      .optional()
      .default(DEFAULT_DISCUSSION_PAGE_LIMIT),
    cursor: z.string().min(1).max(500).optional(),
  })
  .strict();

export const createDiscussionBodySchema = z
  .object({
    title: titleSchema,
    categoryId: z.string().uuid().nullable().optional(),
    visibility: visibilitySchema.optional().default("public"),
    participantUserIds: participantIdsSchema.optional().default([]),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .transform((value) => ({
    title: value.title,
    categoryId: value.categoryId,
    visibility: value.visibility,
    participantUserIds: [...new Set(value.participantUserIds)],
    orgId: value.orgId,
  }));

export const patchDiscussionBodySchema = z
  .object({
    title: titleSchema.optional(),
    categoryId: z.string().uuid().nullable().optional(),
    visibility: visibilitySchema.optional(),
    participantUserIds: participantIdsSchema.optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.title !== undefined ||
      value.categoryId !== undefined ||
      value.visibility !== undefined ||
      value.participantUserIds !== undefined,
    { message: "At least one of title, categoryId, visibility, or participantUserIds is required" },
  )
  .transform((value) => ({
    title: value.title,
    categoryId: value.categoryId,
    visibility: value.visibility,
    participantUserIds: value.participantUserIds
      ? [...new Set(value.participantUserIds)]
      : undefined,
    orgId: value.orgId,
  }));

export const addParticipantsBodySchema = z
  .object({
    userIds: participantIdsSchema.min(1),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .transform((value) => ({
    userIds: [...new Set(value.userIds)],
    orgId: value.orgId,
  }));

const attachmentIdsSchema = z
  .array(z.string().uuid())
  .max(MAX_ATTACHMENTS_PER_MESSAGE)
  .optional()
  .default([]);

/** Body may be empty only when at least one attachment is linked. */
export const createMessageBodySchema = z
  .object({
    body: z.string().trim().max(10_000).optional().default(""),
    mentionUserIds: z.array(z.string().uuid()).max(20).optional().default([]),
    attachmentIds: attachmentIdsSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.body.length < 1 && value.attachmentIds.length < 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body"], message: "Required" });
    }
  })
  .transform((value) => ({
    body: value.body,
    mentionUserIds: [...new Set(value.mentionUserIds)],
    attachmentIds: [...new Set(value.attachmentIds)],
    orgId: value.orgId,
  }));

/**
 * Body may be empty; the service rejects a result with no text and no files
 * (DISCUSSION_MESSAGE_EMPTY). Attachment changes are author-only.
 */
export const patchMessageBodySchema = z
  .object({
    body: z.string().trim().max(10_000),
    attachmentIds: attachmentIdsSchema,
    removeAttachmentIds: attachmentIdsSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .transform((value) => ({
    body: value.body,
    addAttachmentIds: [...new Set(value.attachmentIds)],
    removeAttachmentIds: [...new Set(value.removeAttachmentIds)],
    orgId: value.orgId,
  }));

export const initiateAttachmentBodySchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    contentType: z.enum(ALLOWED_CONTENT_TYPES),
    byteSize: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const completeAttachmentBodySchema = initiateAttachmentBodySchema.extend({
  attachmentId: z.string().uuid(),
});

export const attachmentParamsSchema = discussionParamsSchema.extend({
  attachmentId: z.string().uuid(),
});

/** `attachment` makes storage serve the file as a download under its original filename. */
export const attachmentDownloadQuerySchema = z
  .object({
    disposition: z.enum(["inline", "attachment"]).optional(),
  })
  .strict();

export const attachmentUrlsQuerySchema = z
  .object({
    ids: z
      .string()
      .min(1)
      .transform((raw) => [...new Set(raw.split(",").map((id) => id.trim()).filter(Boolean))])
      .pipe(z.array(z.string().uuid()).min(1).max(MAX_ATTACHMENT_URL_BATCH)),
  })
  .strict();

export const createCategoryBodySchema = z
  .object({
    name: categoryNameSchema,
    color: colorSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .transform((value) => ({
    name: value.name,
    color: value.color,
    orgId: value.orgId,
  }));

export const patchCategoryBodySchema = z
  .object({
    name: categoryNameSchema.optional(),
    color: colorSchema,
    position: z.number().int().min(0).optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined || value.color !== undefined || value.position !== undefined,
    { message: "At least one of name, color, or position is required" },
  )
  .transform((value) => ({
    name: value.name,
    color: value.color,
    position: value.position,
    orgId: value.orgId,
  }));
