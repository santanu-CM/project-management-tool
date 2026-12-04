import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createTimeController } from "./time.controller.js";
import type { TimeService } from "./time.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

const orgBase = "/api/v1/orgs/:orgId";
const projectBase = `${orgBase}/projects/:projectId`;
const taskBase = `${projectBase}/tasks/:taskId`;

/**
 * Visibility: same as tasks (admin/manager all org projects; member/client
 * need project_members). Writes: admin|manager|member (own entries). Delete
 * any on a visible project: org admin/manager. Client/viewer is GET-only.
 * Running timer is scoped to org+user, not task.
 */
export async function registerTimeRoutes(
  app: FastifyInstance,
  service: TimeService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createTimeController(service);
  const { authenticate, requireOrgContext, requireOrgRoles } = guards;
  const reader = [authenticate, requireOrgContext];
  const writer = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager", "member")];

  app.get(`${orgBase}/timer`, { preHandler: reader }, (request, reply) =>
    controller.getRunningTimer(request, reply),
  );
  app.post(`${orgBase}/timer/stop`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.stopRunningTimer(request, reply),
  );

  app.post(`${taskBase}/timer/start`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.startTimer(request, reply),
  );
  app.get(`${taskBase}/time-entries`, { preHandler: reader }, (request, reply) =>
    controller.listTaskEntries(request, reply),
  );
  app.post(`${taskBase}/time-entries`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.createManualEntry(request, reply),
  );
  app.delete(`${taskBase}/time-entries/:entryId`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.deleteTimeEntry(request, reply),
  );

  app.get(`${projectBase}/time-entries`, { preHandler: reader }, (request, reply) =>
    controller.listProjectEntries(request, reply),
  );
}
