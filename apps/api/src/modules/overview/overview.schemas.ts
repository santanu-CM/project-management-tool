import { z } from "zod";
import { calendarDateSchema } from "../tasks/tasks.dates.js";

export const overviewSummaryQuerySchema = z
  .object({
    today: calendarDateSchema,
  })
  .strict();

export const overviewActivitiesQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
    cursor: z.string().min(1).max(500).optional(),
    q: z.string().trim().max(200).optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
  })
  .strict()
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    message: "from must be on or before to",
    path: ["from"],
  });

export const overviewProjectParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});
