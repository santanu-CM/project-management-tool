import { z } from "zod";

const commentBodySchema = z.string().trim().min(1).max(10_000);

export const projectParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

export const taskParamsSchema = projectParamsSchema.extend({
  taskId: z.string().uuid(),
});

export const commentParamsSchema = taskParamsSchema.extend({
  commentId: z.string().uuid(),
});

export const createCommentBodySchema = z
  .object({
    body: z.string().max(10_000).optional(),
    attachmentIds: z.array(z.string().uuid()).max(20).optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const body = (value.body ?? "").trim();
    const ids = value.attachmentIds ?? [];
    if (body.length < 1 && ids.length < 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body"], message: "Required" });
    }
  })
  .transform((value) => ({
    body: (value.body ?? "").trim(),
    attachmentIds: [...new Set(value.attachmentIds ?? [])],
    orgId: value.orgId,
  }));

export const patchCommentBodySchema = z
  .object({
    body: commentBodySchema,
    attachmentIds: z.array(z.string().uuid()).max(20).optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .transform((value) => ({
    body: value.body,
    attachmentIds: [...new Set(value.attachmentIds ?? [])],
    orgId: value.orgId,
  }));
