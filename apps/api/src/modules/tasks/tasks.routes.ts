import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createTasksController } from "./tasks.controller.js";
import type { TasksService } from "./tasks.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

const base = "/api/v1/orgs/:orgId/projects/:projectId";

/**
 * Visibility: admin/manager see all org projects; member/client only with
 * a project_members row (404 PROJECT_NOT_FOUND otherwise).
 *
 * Stage / task-list writes: admin|manager. Task create: admin|manager|member|client.
 * Task PATCH/move: admin|manager|member, or a client on a task they created.
 * Task DELETE: admin|manager|member. Label create/delete (POST/DELETE /labels):
 * admin|manager only (project-level). Label *assignment* on a task is via
 * PATCH labelIds and follows task mutate rules (client: own tasks only).
 * Clients cannot DELETE tasks, including ones they created, and cannot
 * PATCH/move anyone else's.
 */
export async function registerTaskRoutes(
  app: FastifyInstance,
  service: TasksService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createTasksController(service);
  const { authenticate, requireOrgContext, requireOrgRoles } = guards;
  const reader = [authenticate, requireOrgContext];
  const listWriter = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager")];
  const labelCreator = listWriter;
  const labelMutator = listWriter;
  const taskCreator = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager", "member", "client")];
  const taskMutator = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager", "member", "client")];
  const taskWriter = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager", "member")];

  app.get(`${base}/stages`, { preHandler: reader }, (request, reply) =>
    controller.listStages(request, reply),
  );
  app.post(`${base}/stages`, { preHandler: listWriter, ...writeRateLimit }, (request, reply) =>
    controller.createStage(request, reply),
  );
  app.patch(`${base}/stages/:stageId`, { preHandler: listWriter, ...writeRateLimit }, (request, reply) =>
    controller.patchStage(request, reply),
  );
  app.delete(`${base}/stages/:stageId`, { preHandler: listWriter, ...writeRateLimit }, (request, reply) =>
    controller.deleteStage(request, reply),
  );
  app.post(`${base}/stages/reorder`, { preHandler: listWriter, ...writeRateLimit }, (request, reply) =>
    controller.reorderStages(request, reply),
  );

  app.get(`${base}/task-lists`, { preHandler: reader }, (request, reply) =>
    controller.listTaskLists(request, reply),
  );
  app.post(`${base}/task-lists`, { preHandler: listWriter, ...writeRateLimit }, (request, reply) =>
    controller.createTaskList(request, reply),
  );
  app.patch(`${base}/task-lists/:taskListId`, { preHandler: listWriter, ...writeRateLimit }, (request, reply) =>
    controller.patchTaskList(request, reply),
  );
  app.delete(`${base}/task-lists/:taskListId`, { preHandler: listWriter, ...writeRateLimit }, (request, reply) =>
    controller.deleteTaskList(request, reply),
  );
  app.post(`${base}/task-lists/reorder`, { preHandler: listWriter, ...writeRateLimit }, (request, reply) =>
    controller.reorderTaskLists(request, reply),
  );

  app.get(`${base}/board`, { preHandler: reader }, (request, reply) => controller.getBoard(request, reply));
  app.get(`${base}/board/columns/:stageId/tasks`, { preHandler: reader }, (request, reply) =>
    controller.listBoardColumnTasks(request, reply),
  );
  app.get(`${base}/tasks`, { preHandler: reader }, (request, reply) => controller.listTasks(request, reply));
  app.post(`${base}/tasks`, { preHandler: taskCreator, ...writeRateLimit }, (request, reply) =>
    controller.createTask(request, reply),
  );
  app.get(`${base}/tasks/:taskId`, { preHandler: reader }, (request, reply) => controller.getTask(request, reply));
  app.get(`${base}/tasks/:taskId/history`, { preHandler: reader }, (request, reply) =>
    controller.listTaskHistory(request, reply),
  );
  app.patch(`${base}/tasks/:taskId`, { preHandler: taskMutator, ...writeRateLimit }, (request, reply) =>
    controller.patchTask(request, reply),
  );
  app.delete(`${base}/tasks/:taskId`, { preHandler: taskWriter, ...writeRateLimit }, (request, reply) =>
    controller.deleteTask(request, reply),
  );
  app.post(`${base}/tasks/:taskId/move`, { preHandler: taskMutator, ...writeRateLimit }, (request, reply) =>
    controller.moveTask(request, reply),
  );

  app.get(`${base}/labels`, { preHandler: reader }, (request, reply) => controller.listLabels(request, reply));
  app.post(`${base}/labels`, { preHandler: labelCreator, ...writeRateLimit }, (request, reply) =>
    controller.createLabel(request, reply),
  );
  app.delete(`${base}/labels/:labelId`, { preHandler: labelMutator, ...writeRateLimit }, (request, reply) =>
    controller.deleteLabel(request, reply),
  );
}
