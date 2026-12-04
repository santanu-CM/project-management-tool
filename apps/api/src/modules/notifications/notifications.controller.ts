import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  listQuerySchema,
  notificationParamsSchema,
  orgParamsSchema,
} from "./notifications.schemas.js";
import type { NotificationsService } from "./notifications.service.js";

function ok(reply: FastifyReply, data: unknown) {
  return reply.send({ success: true, data, error: null });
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

export function createNotificationsController(service: NotificationsService) {
  return {
    async list(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      orgParamsSchema.parse(request.params);
      const query = listQuerySchema.parse(request.query);
      const data = await service.list(org.orgId, auth.userId, query.limit);
      return ok(reply, data);
    },

    async unreadCount(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      orgParamsSchema.parse(request.params);
      const data = await service.unreadCount(org.orgId, auth.userId);
      return ok(reply, data);
    },

    async markRead(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const params = notificationParamsSchema.parse(request.params);
      const data = await service.markRead(org.orgId, auth.userId, params.notificationId);
      return ok(reply, data);
    },

    async markAllRead(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      orgParamsSchema.parse(request.params);
      const data = await service.markAllRead(org.orgId, auth.userId);
      return ok(reply, data);
    },
  };
}
