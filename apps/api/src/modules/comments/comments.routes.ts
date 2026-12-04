import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createCommentsController } from "./comments.controller.js";
import type { CommentsService } from "./comments.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

const base = "/api/v1/orgs/:orgId/projects/:projectId/tasks/:taskId/comments";

/**
 * Visibility: same as tasks (admin/manager all org projects; member/client
 * need project_members). Writes: admin|manager|member|client. Edit/delete:
 * author, or org admin/manager.
 */
export async function registerCommentRoutes(
  app: FastifyInstance,
  service: CommentsService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createCommentsController(service);
  const { authenticate, requireOrgContext } = guards;
  const reader = [authenticate, requireOrgContext];
  const writer = [authenticate, requireOrgContext];

  app.get(base, { preHandler: reader }, (request, reply) => controller.listComments(request, reply));
  app.post(base, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.createComment(request, reply),
  );
  app.patch(`${base}/:commentId`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.patchComment(request, reply),
  );
  app.delete(`${base}/:commentId`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.deleteComment(request, reply),
  );
}
