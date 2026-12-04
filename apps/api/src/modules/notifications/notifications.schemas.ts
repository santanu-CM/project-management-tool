import { z } from "zod";

export const orgParamsSchema = z.object({
  orgId: z.string().uuid(),
});

export const notificationParamsSchema = orgParamsSchema.extend({
  notificationId: z.string().uuid(),
});

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
