import { z } from "zod";
import { calendarDateSchema } from "../tasks/tasks.dates.js";

const nameSchema = z.string().trim().min(1).max(120);
const descriptionSchema = z.string().max(4000);
const colorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Must be a hex color like #185ae8")
  .optional();

export const createProjectBodySchema = z
  .object({
    name: nameSchema,
    description: descriptionSchema.optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const patchProjectBodySchema = z
  .object({
    name: nameSchema.optional(),
    description: descriptionSchema.optional(),
    managerUserId: z.string().uuid().nullable().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    statusId: z.string().uuid().nullable().optional(),
    startDate: calendarDateSchema.nullable().optional(),
    endDate: calendarDateSchema.nullable().optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.name !== undefined ||
      body.description !== undefined ||
      body.managerUserId !== undefined ||
      body.categoryId !== undefined ||
      body.statusId !== undefined ||
      body.startDate !== undefined ||
      body.endDate !== undefined,
    { message: "At least one field is required" },
  );

export const addProjectMemberBodySchema = z
  .object({
    userId: z.string().uuid(),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const createProjectCategoryBodySchema = z
  .object({
    name: nameSchema,
    color: colorSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const createProjectStatusBodySchema = z
  .object({
    name: nameSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const projectIdParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

export const orgIdParamsSchema = z.object({
  orgId: z.string().uuid(),
});

export const projectMemberParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
  userId: z.string().uuid(),
});

export type CreateProjectBody = z.infer<typeof createProjectBodySchema>;
export type PatchProjectBody = z.infer<typeof patchProjectBodySchema>;
export type AddProjectMemberBody = z.infer<typeof addProjectMemberBodySchema>;
export type CreateProjectCategoryBody = z.infer<typeof createProjectCategoryBodySchema>;
export type CreateProjectStatusBody = z.infer<typeof createProjectStatusBodySchema>;
