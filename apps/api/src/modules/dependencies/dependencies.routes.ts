import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createDependenciesController } from "./dependencies.controller.js";
import type { DependenciesService } from "./dependencies.service.js";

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
 * Gantt + TaskDependency CRUD.
 * Visibility: same as tasks (admin/manager all org projects; member/client
 * need project_members). Dependency writes: admin|manager|member only -
 * clients are GET-only on Gantt (read deps / tasks; no create/delete).
 * Reschedule uses existing PATCH /tasks/:taskId (Gantt UI disables drag for clients).
 */
export async function registerDependencyRoutes(
  app: FastifyInstance,
  service: DependenciesService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createDependenciesController(service);
  const { authenticate, requireOrgContext, requireOrgRoles } = guards;
  const reader = [authenticate, requireOrgContext];
  const writer = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager", "member")];

  app.get(`${base}/gantt`, { preHandler: reader }, (request, reply) =>
    controller.getGantt(request, reply),
  );
  app.get(`${base}/dependencies`, { preHandler: reader }, (request, reply) =>
    controller.listDependencies(request, reply),
  );
  app.post(`${base}/dependencies`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.createDependency(request, reply),
  );
  app.delete(
    `${base}/dependencies/:dependencyId`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.deleteDependency(request, reply),
  );
}
