import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createAttachmentsController } from "./attachments.controller.js";
import type { AttachmentsService } from "./attachments.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

const base = "/api/v1/orgs/:orgId/projects/:projectId/tasks/:taskId/attachments";

/**
 * Visibility: same as tasks. Initiate/complete: admin|manager|member|client
 * (comment attach/paste). Delete route allows client too; service enforces
 * Files-section delete = member+ only, comment-attachment delete = comment
 * mutate (author or admin/manager). List metadata never includes r2Key or a
 * download URL.
 */
export async function registerAttachmentRoutes(
  app: FastifyInstance,
  service: AttachmentsService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createAttachmentsController(service);
  const { authenticate, requireOrgContext, requireOrgRoles } = guards;
  const reader = [authenticate, requireOrgContext];
  const uploader = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager", "member", "client")];
  const deleter = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager", "member", "client")];

  app.get(base, { preHandler: reader }, (request, reply) => controller.listAttachments(request, reply));
  app.post(`${base}/uploads`, { preHandler: uploader, ...writeRateLimit }, (request, reply) =>
    controller.initiateUpload(request, reply),
  );
  app.post(base, { preHandler: uploader, ...writeRateLimit }, (request, reply) =>
    controller.completeUpload(request, reply),
  );
  app.get(`${base}/:attachmentId/download`, { preHandler: reader }, (request, reply) =>
    controller.downloadAttachment(request, reply),
  );
  app.delete(`${base}/:attachmentId`, { preHandler: deleter, ...writeRateLimit }, (request, reply) =>
    controller.deleteAttachment(request, reply),
  );
}
