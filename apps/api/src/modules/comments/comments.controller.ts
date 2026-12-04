import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  commentParamsSchema,
  createCommentBodySchema,
  patchCommentBodySchema,
  projectParamsSchema,
  taskParamsSchema,
} from "./comments.schemas.js";
import type { CommentsService } from "./comments.service.js";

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

export function createCommentsController(service: CommentsService) {
  return {
    async listComments(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const comments = await service.listComments(actor(request), params.taskId);
      return ok(reply, { comments });
    },

    async createComment(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const body = createCommentBodySchema.parse(request.body);
      const data = await service.createComment(actor(request), params.taskId, {
        body: body.body,
        attachmentIds: body.attachmentIds,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async patchComment(request: FastifyRequest, reply: FastifyReply) {
      const params = commentParamsSchema.parse(request.params);
      const body = patchCommentBodySchema.parse(request.body);
      const data = await service.patchComment(actor(request), params.taskId, params.commentId, {
        body: body.body,
        attachmentIds: body.attachmentIds,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },

    async deleteComment(request: FastifyRequest, reply: FastifyReply) {
      const params = commentParamsSchema.parse(request.params);
      const data = await service.deleteComment(actor(request), params.taskId, params.commentId);
      return ok(reply, data);
    },
  };
}
