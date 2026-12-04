import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createProjectsController } from "./projects.controller.js";
import type { ProjectsService } from "./projects.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

/**
 * Route + permission map
 *
 * JWT + requireOrgContext:
 *   GET /api/v1/orgs/:orgId/projects
 *   GET /api/v1/orgs/:orgId/projects/:projectId
 *   GET /api/v1/orgs/:orgId/projects/:projectId/members
 *   GET /api/v1/orgs/:orgId/project-categories
 *   GET /api/v1/orgs/:orgId/project-statuses
 *   Visibility: admin/manager see all org projects; member/client see
 *   only projects they have a project_members row for. Missing access
 *   is PROJECT_NOT_FOUND (no existence leak).
 *
 * JWT + requireOrgContext + admin|manager:
 *   POST   /api/v1/orgs/:orgId/projects
 *   PATCH  /api/v1/orgs/:orgId/projects/:projectId
 *   POST   /api/v1/orgs/:orgId/projects/:projectId/members
 *   DELETE /api/v1/orgs/:orgId/projects/:projectId/members/:userId
 *   POST   /api/v1/orgs/:orgId/project-categories
 *   POST   /api/v1/orgs/:orgId/project-statuses
 *
 * Body orgId is ignored. Lookups always filter by path/header/JWT orgId.
 */
export async function registerProjectRoutes(
  app: FastifyInstance,
  service: ProjectsService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createProjectsController(service);
  const { authenticate, requireOrgContext, requireOrgRoles } = guards;
  const member = [authenticate, requireOrgContext];
  const adminOrManager = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager")];

  app.get("/api/v1/orgs/:orgId/projects", { preHandler: member }, (request, reply) =>
    controller.listProjects(request, reply),
  );
  app.post(
    "/api/v1/orgs/:orgId/projects",
    { preHandler: adminOrManager, ...writeRateLimit },
    (request, reply) => controller.createProject(request, reply),
  );
  app.get("/api/v1/orgs/:orgId/projects/:projectId", { preHandler: member }, (request, reply) =>
    controller.getProject(request, reply),
  );
  app.patch(
    "/api/v1/orgs/:orgId/projects/:projectId",
    { preHandler: adminOrManager, ...writeRateLimit },
    (request, reply) => controller.patchProject(request, reply),
  );
  app.get(
    "/api/v1/orgs/:orgId/projects/:projectId/members",
    { preHandler: member },
    (request, reply) => controller.listMembers(request, reply),
  );
  app.post(
    "/api/v1/orgs/:orgId/projects/:projectId/members",
    { preHandler: adminOrManager, ...writeRateLimit },
    (request, reply) => controller.addMember(request, reply),
  );
  app.delete(
    "/api/v1/orgs/:orgId/projects/:projectId/members/:userId",
    { preHandler: adminOrManager, ...writeRateLimit },
    (request, reply) => controller.removeMember(request, reply),
  );

  app.get(
    "/api/v1/orgs/:orgId/project-categories",
    { preHandler: member },
    (request, reply) => controller.listCategories(request, reply),
  );
  app.post(
    "/api/v1/orgs/:orgId/project-categories",
    { preHandler: adminOrManager, ...writeRateLimit },
    (request, reply) => controller.createCategory(request, reply),
  );
  app.get(
    "/api/v1/orgs/:orgId/project-statuses",
    { preHandler: member },
    (request, reply) => controller.listStatuses(request, reply),
  );
  app.post(
    "/api/v1/orgs/:orgId/project-statuses",
    { preHandler: adminOrManager, ...writeRateLimit },
    (request, reply) => controller.createStatus(request, reply),
  );
}
