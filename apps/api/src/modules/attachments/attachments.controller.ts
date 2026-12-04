import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  attachmentParamsSchema,
  completeUploadBodySchema,
  initiateUploadBodySchema,
  projectParamsSchema,
  taskParamsSchema,
} from "./attachments.schemas.js";
import type { AttachmentsService } from "./attachments.service.js";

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

export function createAttachmentsController(service: AttachmentsService) {
  return {
    async listAttachments(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const attachments = await service.listAttachments(actor(request), params.taskId);
      return ok(reply, { attachments });
    },

    async initiateUpload(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const body = initiateUploadBodySchema.parse(request.body);
      const data = await service.initiateUpload(actor(request), params.taskId, {
        filename: body.filename,
        contentType: body.contentType,
        byteSize: body.byteSize,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async completeUpload(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const body = completeUploadBodySchema.parse(request.body);
      const data = await service.completeUpload(actor(request), params.taskId, {
        attachmentId: body.attachmentId,
        filename: body.filename,
        contentType: body.contentType,
        byteSize: body.byteSize,
        purpose: body.purpose,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async downloadAttachment(request: FastifyRequest, reply: FastifyReply) {
      const params = attachmentParamsSchema.parse(request.params);
      const data = await service.downloadAttachment(actor(request), params.taskId, params.attachmentId);
      return ok(reply, data);
    },

    async deleteAttachment(request: FastifyRequest, reply: FastifyReply) {
      const params = attachmentParamsSchema.parse(request.params);
      const data = await service.deleteAttachment(actor(request), params.taskId, params.attachmentId);
      return ok(reply, data);
    },
  };
}
