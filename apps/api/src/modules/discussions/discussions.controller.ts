import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  attachmentParamsSchema,
  attachmentDownloadQuerySchema,
  attachmentUrlsQuerySchema,
  categoryParamsSchema,
  completeAttachmentBodySchema,
  initiateAttachmentBodySchema,
  createCategoryBodySchema,
  createDiscussionBodySchema,
  createMessageBodySchema,
  discussionParamsSchema,
  listDiscussionsQuerySchema,
  listMessagesQuerySchema,
  messageParamsSchema,
  patchCategoryBodySchema,
  addParticipantsBodySchema,
  participantParamsSchema,
  patchDiscussionBodySchema,
  patchMessageBodySchema,
  projectParamsSchema,
  reactionParamsSchema,
} from "./discussions.schemas.js";
import type { DiscussionsService } from "./discussions.service.js";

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

export function createDiscussionsController(service: DiscussionsService) {
  return {
    async listDiscussions(request: FastifyRequest, reply: FastifyReply) {
      const query = listDiscussionsQuerySchema.parse(request.query);
      const data = await service.listDiscussions(actor(request), query);
      return ok(reply, data);
    },

    async createDiscussion(request: FastifyRequest, reply: FastifyReply) {
      const body = createDiscussionBodySchema.parse(request.body);
      const data = await service.createDiscussion(actor(request), {
        title: body.title,
        categoryId: body.categoryId,
        visibility: body.visibility,
        participantUserIds: body.participantUserIds,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async getDiscussion(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.getDiscussion(actor(request), params.discussionId);
      return ok(reply, data);
    },

    async patchDiscussion(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const body = patchDiscussionBodySchema.parse(request.body);
      const data = await service.patchDiscussion(actor(request), params.discussionId, {
        title: body.title,
        categoryId: body.categoryId,
        visibility: body.visibility,
        participantUserIds: body.participantUserIds,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },

    async archiveDiscussion(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.archiveDiscussion(actor(request), params.discussionId);
      return ok(reply, data);
    },

    async unarchiveDiscussion(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.unarchiveDiscussion(actor(request), params.discussionId);
      return ok(reply, data);
    },

    async trashDiscussion(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.trashDiscussion(actor(request), params.discussionId);
      return ok(reply, data);
    },

    async restoreDiscussion(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.restoreDiscussion(actor(request), params.discussionId);
      return ok(reply, data);
    },

    async listMessages(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const query = listMessagesQuerySchema.parse(request.query);
      const data = await service.listMessages(actor(request), params.discussionId, query);
      return ok(reply, data);
    },

    async createMessage(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const body = createMessageBodySchema.parse(request.body);
      const data = await service.createMessage(actor(request), params.discussionId, {
        body: body.body,
        mentionUserIds: body.mentionUserIds,
        attachmentIds: body.attachmentIds,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async listReplies(request: FastifyRequest, reply: FastifyReply) {
      const params = messageParamsSchema.parse(request.params);
      const query = listMessagesQuerySchema.parse(request.query);
      const data = await service.listReplies(
        actor(request),
        params.discussionId,
        params.messageId,
        query,
      );
      return ok(reply, data);
    },

    async createReply(request: FastifyRequest, reply: FastifyReply) {
      const params = messageParamsSchema.parse(request.params);
      const body = createMessageBodySchema.parse(request.body);
      const data = await service.createReply(actor(request), params.discussionId, params.messageId, {
        body: body.body,
        mentionUserIds: body.mentionUserIds,
        attachmentIds: body.attachmentIds,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async patchMessage(request: FastifyRequest, reply: FastifyReply) {
      const params = messageParamsSchema.parse(request.params);
      const body = patchMessageBodySchema.parse(request.body);
      const data = await service.patchMessage(
        actor(request),
        params.discussionId,
        params.messageId,
        {
          body: body.body,
          addAttachmentIds: body.addAttachmentIds,
          removeAttachmentIds: body.removeAttachmentIds,
          bodyOrgId: body.orgId,
        },
      );
      return ok(reply, data);
    },

    async initiateAttachmentUpload(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const body = initiateAttachmentBodySchema.parse(request.body);
      const data = await service.initiateAttachmentUpload(actor(request), params.discussionId, {
        filename: body.filename,
        contentType: body.contentType,
        byteSize: body.byteSize,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async completeAttachmentUpload(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const body = completeAttachmentBodySchema.parse(request.body);
      const data = await service.completeAttachmentUpload(actor(request), params.discussionId, {
        attachmentId: body.attachmentId,
        filename: body.filename,
        contentType: body.contentType,
        byteSize: body.byteSize,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async attachmentUrls(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const query = attachmentUrlsQuerySchema.parse(request.query);
      const data = await service.attachmentUrls(actor(request), params.discussionId, query.ids);
      return ok(reply, data);
    },

    async downloadAttachment(request: FastifyRequest, reply: FastifyReply) {
      const params = attachmentParamsSchema.parse(request.params);
      const query = attachmentDownloadQuerySchema.parse(request.query ?? {});
      const data = await service.downloadAttachment(
        actor(request),
        params.discussionId,
        params.attachmentId,
        { disposition: query.disposition },
      );
      return ok(reply, data);
    },

    async deleteAttachment(request: FastifyRequest, reply: FastifyReply) {
      const params = attachmentParamsSchema.parse(request.params);
      const data = await service.deleteAttachment(
        actor(request),
        params.discussionId,
        params.attachmentId,
      );
      return ok(reply, data);
    },

    async deleteMessage(request: FastifyRequest, reply: FastifyReply) {
      const params = messageParamsSchema.parse(request.params);
      const data = await service.deleteMessage(
        actor(request),
        params.discussionId,
        params.messageId,
      );
      return ok(reply, data);
    },

    async addReaction(request: FastifyRequest, reply: FastifyReply) {
      const params = reactionParamsSchema.parse(request.params);
      const data = await service.addReaction(
        actor(request),
        params.discussionId,
        params.messageId,
        params.type,
      );
      return ok(reply, data);
    },

    async removeReaction(request: FastifyRequest, reply: FastifyReply) {
      const params = reactionParamsSchema.parse(request.params);
      const data = await service.removeReaction(
        actor(request),
        params.discussionId,
        params.messageId,
        params.type,
      );
      return ok(reply, data);
    },

    async listCategories(request: FastifyRequest, reply: FastifyReply) {
      const data = await service.listCategories(actor(request));
      return ok(reply, data);
    },

    async createCategory(request: FastifyRequest, reply: FastifyReply) {
      const body = createCategoryBodySchema.parse(request.body);
      const data = await service.createCategory(actor(request), {
        name: body.name,
        color: body.color,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async patchCategory(request: FastifyRequest, reply: FastifyReply) {
      const params = categoryParamsSchema.parse(request.params);
      const body = patchCategoryBodySchema.parse(request.body);
      const data = await service.patchCategory(actor(request), params.categoryId, {
        name: body.name,
        color: body.color,
        position: body.position,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },

    async deleteCategory(request: FastifyRequest, reply: FastifyReply) {
      const params = categoryParamsSchema.parse(request.params);
      const data = await service.deleteCategory(actor(request), params.categoryId);
      return ok(reply, data);
    },

    async subscribeMe(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.subscribeMe(actor(request), params.discussionId);
      return ok(reply, data);
    },

    async unsubscribeMe(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.unsubscribeMe(actor(request), params.discussionId);
      return ok(reply, data);
    },

    async listParticipants(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.listParticipants(actor(request), params.discussionId);
      return ok(reply, data);
    },

    async addParticipants(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const body = addParticipantsBodySchema.parse(request.body);
      const data = await service.addParticipants(actor(request), params.discussionId, body.userIds);
      return ok(reply, data);
    },

    async removeParticipant(request: FastifyRequest, reply: FastifyReply) {
      const params = participantParamsSchema.parse(request.params);
      const data = await service.removeParticipant(
        actor(request),
        params.discussionId,
        params.userId,
      );
      return ok(reply, data);
    },

    async listSubscribers(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionParamsSchema.parse(request.params);
      const data = await service.listSubscribers(actor(request), params.discussionId);
      return ok(reply, data);
    },
  };
}
