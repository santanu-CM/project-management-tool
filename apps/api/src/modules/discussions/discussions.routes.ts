import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createDiscussionsController } from "./discussions.controller.js";
import type { DiscussionsService } from "./discussions.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

const base = "/api/v1/orgs/:orgId/projects/:projectId/discussions";
const categoriesBase = "/api/v1/orgs/:orgId/projects/:projectId/discussion-categories";

/**
 * Categories + title edit + archive/trash.
 * Visibility: admin/manager all org projects; member/client need project_members.
 * Lifecycle moderate: admin|manager. Title: creator OR admin|manager.
 * updatedAt remains last-new-message only.
 * GET /messages is top-level only; one-level replies live under
 * /messages/:messageId/replies with the same topic gates as posting.
 * PUT/DELETE /messages/:messageId/reactions/:type (idempotent) share
 * those gates and the write rate limit; no notification or realtime event.
 * Attachments use presigned direct upload (initiate -> PUT -> complete).
 * Writes share the posting gates; reads share the message-read gates. Responses
 * carry metadata or short-lived URLs only, never the storage key.
 */
export async function registerDiscussionRoutes(
  app: FastifyInstance,
  service: DiscussionsService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createDiscussionsController(service);
  const { authenticate, requireOrgContext } = guards;
  const reader = [authenticate, requireOrgContext];
  const writer = [authenticate, requireOrgContext];

  app.get(categoriesBase, { preHandler: reader }, (request, reply) =>
    controller.listCategories(request, reply),
  );
  app.post(categoriesBase, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.createCategory(request, reply),
  );
  app.patch(
    `${categoriesBase}/:categoryId`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.patchCategory(request, reply),
  );
  app.delete(
    `${categoriesBase}/:categoryId`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.deleteCategory(request, reply),
  );

  app.get(base, { preHandler: reader }, (request, reply) =>
    controller.listDiscussions(request, reply),
  );
  app.post(base, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.createDiscussion(request, reply),
  );
  app.get(`${base}/:discussionId`, { preHandler: reader }, (request, reply) =>
    controller.getDiscussion(request, reply),
  );
  app.patch(`${base}/:discussionId`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.patchDiscussion(request, reply),
  );
  app.post(
    `${base}/:discussionId/archive`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.archiveDiscussion(request, reply),
  );
  app.post(
    `${base}/:discussionId/unarchive`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.unarchiveDiscussion(request, reply),
  );
  app.post(
    `${base}/:discussionId/trash`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.trashDiscussion(request, reply),
  );
  app.post(
    `${base}/:discussionId/restore`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.restoreDiscussion(request, reply),
  );
  app.get(`${base}/:discussionId/messages`, { preHandler: reader }, (request, reply) =>
    controller.listMessages(request, reply),
  );
  app.post(
    `${base}/:discussionId/messages`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.createMessage(request, reply),
  );
  app.patch(
    `${base}/:discussionId/messages/:messageId`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.patchMessage(request, reply),
  );
  app.delete(
    `${base}/:discussionId/messages/:messageId`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.deleteMessage(request, reply),
  );
  app.get(
    `${base}/:discussionId/messages/:messageId/replies`,
    { preHandler: reader },
    (request, reply) => controller.listReplies(request, reply),
  );
  app.post(
    `${base}/:discussionId/messages/:messageId/replies`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.createReply(request, reply),
  );
  app.put(
    `${base}/:discussionId/messages/:messageId/reactions/:type`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.addReaction(request, reply),
  );
  app.delete(
    `${base}/:discussionId/messages/:messageId/reactions/:type`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.removeReaction(request, reply),
  );
  app.post(
    `${base}/:discussionId/attachments/uploads`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.initiateAttachmentUpload(request, reply),
  );
  app.post(
    `${base}/:discussionId/attachments`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.completeAttachmentUpload(request, reply),
  );
  app.get(`${base}/:discussionId/attachments/urls`, { preHandler: reader }, (request, reply) =>
    controller.attachmentUrls(request, reply),
  );
  app.get(
    `${base}/:discussionId/attachments/:attachmentId/download`,
    { preHandler: reader },
    (request, reply) => controller.downloadAttachment(request, reply),
  );
  app.delete(
    `${base}/:discussionId/attachments/:attachmentId`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.deleteAttachment(request, reply),
  );
  app.get(`${base}/:discussionId/participants`, { preHandler: reader }, (request, reply) =>
    controller.listParticipants(request, reply),
  );
  app.post(
    `${base}/:discussionId/participants`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.addParticipants(request, reply),
  );
  app.delete(
    `${base}/:discussionId/participants/:userId`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.removeParticipant(request, reply),
  );
  app.get(`${base}/:discussionId/subscribers`, { preHandler: reader }, (request, reply) =>
    controller.listSubscribers(request, reply),
  );
  app.post(
    `${base}/:discussionId/subscribers/me`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.subscribeMe(request, reply),
  );
  app.delete(
    `${base}/:discussionId/subscribers/me`,
    { preHandler: writer, ...writeRateLimit },
    (request, reply) => controller.unsubscribeMe(request, reply),
  );
}
