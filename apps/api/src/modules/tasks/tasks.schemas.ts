import { z } from "zod";
import { calendarDateSchema } from "./tasks.dates.js";

const nameSchema = z.string().trim().min(1).max(120);
const titleSchema = z.string().trim().min(1).max(200);
const descriptionSchema = z.string().max(20_000);
const colorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const prioritySchema = z.enum(["none", "low", "medium", "high", "urgent"]);

export const projectParamsSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

export const stageParamsSchema = projectParamsSchema.extend({
  stageId: z.string().uuid(),
});

export const taskListParamsSchema = projectParamsSchema.extend({
  taskListId: z.string().uuid(),
});

export const taskParamsSchema = projectParamsSchema.extend({
  taskId: z.string().uuid(),
});

export const labelParamsSchema = projectParamsSchema.extend({
  labelId: z.string().uuid(),
});

/** Per-column Kanban window. */
export const DEFAULT_BOARD_COLUMN_LIMIT = 50;
export const MAX_BOARD_COLUMN_LIMIT = 100;

export const boardQuerySchema = z
  .object({
    taskListId: z.string().uuid().optional(),
    limitPerColumn: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_BOARD_COLUMN_LIMIT)
      .default(DEFAULT_BOARD_COLUMN_LIMIT),
  })
  .strict();

export const boardColumnParamsSchema = projectParamsSchema.extend({
  stageId: z.string().uuid(),
});

export const boardColumnTasksQuerySchema = z
  .object({
    taskListId: z.string().uuid().optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_BOARD_COLUMN_LIMIT)
      .default(DEFAULT_BOARD_COLUMN_LIMIT),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

/** Table / flat task list - same page defaults as org members/invites. */
export const DEFAULT_TASK_PAGE_LIMIT = 50;
export const MAX_TASK_PAGE_LIMIT = 100;

export const listTasksQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(MAX_TASK_PAGE_LIMIT).default(DEFAULT_TASK_PAGE_LIMIT),
    offset: z.coerce.number().int().min(0).default(0),
    taskListId: z.string().uuid().optional(),
    stageId: z.string().uuid().optional(),
    /** Filter to direct children of this parent (table detail / tree helpers). */
    parentTaskId: z.string().uuid().optional(),
    assignee: z.union([z.literal("unassigned"), z.string().uuid()]).optional(),
    priority: prioritySchema.optional(),
    due: z.enum(["overdue", "hasDate", "none"]).optional(),
    /** Calendar YYYY-MM-DD for overdue; required when due=overdue (user-local "today"). */
    today: calendarDateSchema.optional(),
    sort: z.enum(["title", "dueDate", "priority", "position"]).default("position"),
    sortDir: z.enum(["asc", "desc"]).default("asc"),
  })
  .strict()
  .superRefine((query, ctx) => {
    if (query.due === "overdue" && !query.today) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "today is required when due=overdue",
        path: ["today"],
      });
    }
  });

export const createStageBodySchema = z
  .object({
    name: nameSchema,
    isDoneColumn: z.boolean().optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const patchStageBodySchema = z
  .object({
    name: nameSchema.optional(),
    isDoneColumn: z.boolean().optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .refine((body) => body.name !== undefined || body.isDoneColumn !== undefined, {
    message: "At least one field is required",
  });

export const reorderStagesBodySchema = z
  .object({
    orderedIds: z.array(z.string().uuid()).min(1),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const createTaskListBodySchema = z
  .object({
    name: nameSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const patchTaskListBodySchema = z
  .object({
    name: nameSchema.optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .refine((body) => body.name !== undefined, {
    message: "At least one field is required",
  });

export const reorderTaskListsBodySchema = z
  .object({
    orderedIds: z.array(z.string().uuid()).min(1),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const createTaskBodySchema = z
  .object({
    title: titleSchema,
    stageId: z.string().uuid(),
    taskListId: z.string().uuid(),
    description: descriptionSchema.optional(),
    parentTaskId: z.string().uuid().optional(),
    assigneeUserIds: z.array(z.string().uuid()).max(25).optional(),
    dueDate: calendarDateSchema.nullable().optional(),
    priority: prioritySchema.optional(),
    labelIds: z.array(z.string().uuid()).optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const patchTaskBodySchema = z
  .object({
    title: titleSchema.optional(),
    description: descriptionSchema.optional(),
    taskListId: z.string().uuid().optional(),
    assigneeUserIds: z.array(z.string().uuid()).max(25).optional(),
    dueDate: calendarDateSchema.nullable().optional(),
    startDate: calendarDateSchema.nullable().optional(),
    priority: prioritySchema.optional(),
    labelIds: z.array(z.string().uuid()).optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.title !== undefined ||
      body.description !== undefined ||
      body.taskListId !== undefined ||
      body.assigneeUserIds !== undefined ||
      body.dueDate !== undefined ||
      body.startDate !== undefined ||
      body.priority !== undefined ||
      body.labelIds !== undefined,
    { message: "At least one field is required" },
  );

export const moveTaskBodySchema = z
  .object({
    stageId: z.string().uuid(),
    /** Insert after this sibling; `null` = start of the (taskListId, stageId) set. */
    afterTaskId: z.string().uuid().nullable().optional(),
    beforeTaskId: z.string().uuid().optional(),
    /** True end of the full sibling set (even when the column is only partially loaded). */
    place: z.literal("end").optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const hasAfter = body.afterTaskId !== undefined;
    const hasBefore = body.beforeTaskId !== undefined;
    const hasPlace = body.place === "end";
    const modes = [hasAfter, hasBefore, hasPlace].filter(Boolean).length;
    if (modes !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide exactly one of afterTaskId, beforeTaskId, or place:"end"',
        path: ["place"],
      });
    }
  });

export const createLabelBodySchema = z
  .object({
    name: nameSchema,
    color: colorSchema.optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict();
