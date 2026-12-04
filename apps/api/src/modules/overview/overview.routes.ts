import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createOverviewController } from "./overview.controller.js";
import type { OverviewService } from "./overview.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

/**
 * Overview Summary + Activities (project-scoped)
 *
 * JWT + requireOrgContext (any project-visible role):
 *   GET .../projects/:projectId/overview/summary?today=YYYY-MM-DD
 *   GET .../projects/:projectId/activities?limit&cursor
 *
 * Summary upserts today's project_daily_stats row (idempotent).
 */
export async function registerOverviewRoutes(
  app: FastifyInstance,
  service: OverviewService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createOverviewController(service);
  const { authenticate, requireOrgContext } = guards;
  const member = [authenticate, requireOrgContext];

  app.get(
    "/api/v1/orgs/:orgId/projects/:projectId/overview/summary",
    { preHandler: member },
    (request, reply) => controller.getSummary(request, reply),
  );
  app.get(
    "/api/v1/orgs/:orgId/projects/:projectId/activities",
    { preHandler: member },
    (request, reply) => controller.listActivities(request, reply),
  );
}
