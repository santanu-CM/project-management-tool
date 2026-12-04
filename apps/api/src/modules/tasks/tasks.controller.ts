import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  boardColumnParamsSchema,
  boardColumnTasksQuerySchema,
  boardQuerySchema,
  createLabelBodySchema,
  createTaskBodySchema,
  createTaskListBodySchema,
  createStageBodySchema,
  labelParamsSchema,
  listTasksQuerySchema,
  moveTaskBodySchema,
  patchTaskBodySchema,
  patchTaskListBodySchema,
  patchStageBodySchema,
  projectParamsSchema,
  reorderStagesBodySchema,
  reorderTaskListsBodySchema,
  stageParamsSchema,
  taskListParamsSchema,
  taskParamsSchema,
} from "./tasks.schemas.js";
import type { TasksService } from "./tasks.service.js";

function ok(reply: FastifyReply, data: unknown) {
  return reply.send({ success: true, data, error: null });
}

function created(reply: FastifyReply, data: unknown) {
  return reply.status(201).send({ success: true, data, error: null });
}

function requireAuth(request: FastifyRequest) {
  if (!request.authUser) {
    throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
  }
  return request.authUser;
}

function requireOrg(request: FastifyRequest) {
  if (!request.orgContext) {
    throw new AppError(ErrorCode.ORG_CONTEXT_REQUIRED, "Organization context is required", 400);
  }
  return request.orgContext;
}

function actor(request: FastifyRequest) {
  const auth = requireAuth(request);
  const org = requireOrg(request);
  const params = projectParamsSchema.parse(request.params);
  return {
    orgId: org.orgId,
    projectId: params.projectId,
    userId: auth.userId,
    role: org.role,
  };
}

export function createTasksController(service: TasksService) {
  return {
    async listStages(request: FastifyRequest, reply: FastifyReply) {
      const lists = await service.listStages(actor(request));
      return ok(reply, { stages: lists });
    },

    async createStage(request: FastifyRequest, reply: FastifyReply) {
      const body = createStageBodySchema.parse(request.body);
      const data = await service.createStage(actor(request), {
        name: body.name,
        isDoneColumn: body.isDoneColumn,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async patchStage(request: FastifyRequest, reply: FastifyReply) {
      const params = stageParamsSchema.parse(request.params);
      const body = patchStageBodySchema.parse(request.body);
      const data = await service.patchStage(actor(request), params.stageId, {
        name: body.name,
        isDoneColumn: body.isDoneColumn,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },

    async deleteStage(request: FastifyRequest, reply: FastifyReply) {
      const params = stageParamsSchema.parse(request.params);
      const data = await service.deleteStage(actor(request), params.stageId);
      return ok(reply, data);
    },

    async reorderStages(request: FastifyRequest, reply: FastifyReply) {
      const body = reorderStagesBodySchema.parse(request.body);
      const data = await service.reorderStages(actor(request), {
        orderedIds: body.orderedIds,
        bodyOrgId: body.orgId,
      });
      return ok(reply, { stages: data });
    },

    async listTaskLists(request: FastifyRequest, reply: FastifyReply) {
      const taskLists = await service.listTaskLists(actor(request));
      return ok(reply, { taskLists });
    },

    async createTaskList(request: FastifyRequest, reply: FastifyReply) {
      const body = createTaskListBodySchema.parse(request.body);
      const data = await service.createTaskList(actor(request), {
        name: body.name,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async patchTaskList(request: FastifyRequest, reply: FastifyReply) {
      const params = taskListParamsSchema.parse(request.params);
      const body = patchTaskListBodySchema.parse(request.body);
      const data = await service.patchTaskList(actor(request), params.taskListId, {
        name: body.name,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },

    async deleteTaskList(request: FastifyRequest, reply: FastifyReply) {
      const params = taskListParamsSchema.parse(request.params);
      const data = await service.deleteTaskList(actor(request), params.taskListId);
      return ok(reply, data);
    },

    async reorderTaskLists(request: FastifyRequest, reply: FastifyReply) {
      const body = reorderTaskListsBodySchema.parse(request.body);
      const data = await service.reorderTaskLists(actor(request), {
        orderedIds: body.orderedIds,
        bodyOrgId: body.orgId,
      });
      return ok(reply, { taskLists: data });
    },

    async getBoard(request: FastifyRequest, reply: FastifyReply) {
      const query = boardQuerySchema.parse(request.query ?? {});
      const data = await service.getBoard(actor(request), {
        taskListId: query.taskListId ?? null,
        limitPerColumn: query.limitPerColumn,
      });
      return ok(reply, data);
    },

    async listBoardColumnTasks(request: FastifyRequest, reply: FastifyReply) {
      const params = boardColumnParamsSchema.parse(request.params);
      const query = boardColumnTasksQuerySchema.parse(request.query ?? {});
      const data = await service.listBoardColumnTasks(actor(request), {
        stageId: params.stageId,
        taskListId: query.taskListId ?? null,
        limit: query.limit,
        offset: query.offset,
      });
      return ok(reply, data);
    },

    async listTasks(request: FastifyRequest, reply: FastifyReply) {
      const query = listTasksQuerySchema.parse(request.query ?? {});
      const data = await service.listTasks(actor(request), {
        limit: query.limit,
        offset: query.offset,
        taskListId: query.taskListId,
        stageId: query.stageId,
        parentTaskId: query.parentTaskId,
        assignee: query.assignee,
        priority: query.priority,
        due: query.due,
        today: query.today,
        sort: query.sort,
        sortDir: query.sortDir,
      });
      return ok(reply, data);
    },

    async getTask(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const data = await service.getTask(actor(request), params.taskId);
      return ok(reply, data);
    },

    async listTaskHistory(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const history = await service.listTaskHistory(actor(request), params.taskId);
      return ok(reply, { history });
    },

    async createTask(request: FastifyRequest, reply: FastifyReply) {
      const body = createTaskBodySchema.parse(request.body);
      const data = await service.createTask(actor(request), {
        title: body.title,
        stageId: body.stageId,
        taskListId: body.taskListId,
        description: body.description,
        parentTaskId: body.parentTaskId,
        assigneeUserIds: body.assigneeUserIds,
        dueDate: body.dueDate,
        priority: body.priority,
        labelIds: body.labelIds,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async patchTask(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const body = patchTaskBodySchema.parse(request.body);
      const data = await service.patchTask(actor(request), params.taskId, {
        title: body.title,
        description: body.description,
        taskListId: body.taskListId,
        assigneeUserIds: body.assigneeUserIds,
        dueDate: body.dueDate,
        startDate: body.startDate,
        priority: body.priority,
        labelIds: body.labelIds,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },

    async deleteTask(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const data = await service.deleteTask(actor(request), params.taskId);
      return ok(reply, data);
    },

    async moveTask(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const body = moveTaskBodySchema.parse(request.body);
      const placement =
        body.place === "end"
          ? ({ place: "end" } as const)
          : body.beforeTaskId !== undefined
            ? ({ beforeTaskId: body.beforeTaskId } as const)
            : ({ afterTaskId: body.afterTaskId ?? null } as const);
      const data = await service.moveTask(actor(request), params.taskId, {
        stageId: body.stageId,
        placement,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },

    async listLabels(request: FastifyRequest, reply: FastifyReply) {
      const labels = await service.listLabels(actor(request));
      return ok(reply, { labels });
    },

    async createLabel(request: FastifyRequest, reply: FastifyReply) {
      const body = createLabelBodySchema.parse(request.body);
      const data = await service.createLabel(actor(request), {
        name: body.name,
        color: body.color,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async deleteLabel(request: FastifyRequest, reply: FastifyReply) {
      const params = labelParamsSchema.parse(request.params);
      const data = await service.deleteLabel(actor(request), params.labelId);
      return ok(reply, data);
    },
  };
}
