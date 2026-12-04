import { z } from "zod";

export const orgParamsSchema = z.object({
  orgId: z.string().uuid(),
});

export const projectParamsSchema = orgParamsSchema.extend({
  projectId: z.string().uuid(),
});

export const dependencyParamsSchema = projectParamsSchema.extend({
  dependencyId: z.string().uuid(),
});

export const createDependencyBodySchema = z
  .object({
    predecessorId: z.string().uuid(),
    successorId: z.string().uuid(),
    orgId: z.string().uuid().optional(),
  })
  .strict();
