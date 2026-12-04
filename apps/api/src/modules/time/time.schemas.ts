import { z } from "zod";

export const orgParamsSchema = z.object({
  orgId: z.string().uuid(),
});

export const projectParamsSchema = orgParamsSchema.extend({
  projectId: z.string().uuid(),
});

export const taskParamsSchema = projectParamsSchema.extend({
  taskId: z.string().uuid(),
});

export const timeEntryParamsSchema = taskParamsSchema.extend({
  entryId: z.string().uuid(),
});

export const projectTimeQuerySchema = z.object({
  userId: z.string().uuid().optional(),
});

export const startTimerBodySchema = z
  .object({
    billable: z.boolean().optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const createManualEntryBodySchema = z
  .object({
    startedAt: z.string().datetime(),
    endedAt: z.string().datetime(),
    billable: z.boolean().optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict();
