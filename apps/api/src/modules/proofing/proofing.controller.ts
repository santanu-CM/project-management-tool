import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  annotationParamsSchema,
  createAnnotationBodySchema,
  listAnnotationsQuerySchema,
  patchAnnotationBodySchema,
  projectParamsSchema,
  proofParamsSchema,
  approvalBodySchema,
  versionUploadInitBodySchema,
  versionUploadCompleteBodySchema,
} from "./proofing.schemas.js";
import type { ProofingService } from "./proofing.service.js";

function ok(reply: FastifyReply, data: unknown) {
  return reply.send({ success: true, data, error: null });
}

function created(reply: FastifyReply, data: unknown) {
  return reply.status(201).send({ success: true, data, error: null });
}

function actor(request: FastifyRequest) {
  if (!request.authUser) {
    throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
  }
  if (!request.orgContext) {
    throw new AppError(ErrorCode.ORG_CONTEXT_REQUIRED, "Organization context is required", 400);
  }
  const params = projectParamsSchema.parse(request.params);
  return {
    orgId: request.orgContext.orgId,
    projectId: params.projectId,
    userId: request.authUser.userId,
    role: request.orgContext.role,
  };
}

export function createProofingController(service: ProofingService) {
  return {
    async getProof(request: FastifyRequest, reply: FastifyReply) {
      const params = proofParamsSchema.parse(request.params);
      return ok(reply, await service.getProof(actor(request), params.taskId, params.attachmentId));
    },

    async listAnnotations(request: FastifyRequest, reply: FastifyReply) {
      const params = proofParamsSchema.parse(request.params);
      const query = listAnnotationsQuerySchema.parse(request.query ?? {});
      return ok(
        reply,
        await service.listAnnotations(actor(request), params.taskId, params.attachmentId, query),
      );
    },

    async createAnnotation(request: FastifyRequest, reply: FastifyReply) {
      const params = proofParamsSchema.parse(request.params);
      const body = createAnnotationBodySchema.parse(request.body);
      const data = await service.createAnnotation(actor(request), params.taskId, params.attachmentId, {
        kind: body.kind,
        page: body.page,
        x: body.x,
        y: body.y,
        width: body.width,
        height: body.height,
        body: body.body,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async patchAnnotation(request: FastifyRequest, reply: FastifyReply) {
      const params = annotationParamsSchema.parse(request.params);
      const body = patchAnnotationBodySchema.parse(request.body);
      const data = await service.patchAnnotation(
        actor(request),
        params.taskId,
        params.attachmentId,
        params.annotationId,
        { body: body.body, resolved: body.resolved, bodyOrgId: body.orgId },
      );
      return ok(reply, data);
    },

    async deleteAnnotation(request: FastifyRequest, reply: FastifyReply) {
      const params = annotationParamsSchema.parse(request.params);
      const data = await service.deleteAnnotation(
        actor(request),
        params.taskId,
        params.attachmentId,
        params.annotationId,
      );
      return ok(reply, data);
    },

    async setApproval(request: FastifyRequest, reply: FastifyReply) {
      const params = proofParamsSchema.parse(request.params);
      const body = approvalBodySchema.parse(request.body);
      return ok(
        reply,
        await service.setApproval(actor(request), params.taskId, params.attachmentId, body.status),
      );
    },

    async initiateVersionUpload(request: FastifyRequest, reply: FastifyReply) {
      const params = proofParamsSchema.parse(request.params);
      const body = versionUploadInitBodySchema.parse(request.body);
      return ok(
        reply,
        await service.initiateVersionUpload(actor(request), params.taskId, params.attachmentId, body),
      );
    },

    async completeVersionUpload(request: FastifyRequest, reply: FastifyReply) {
      const params = proofParamsSchema.parse(request.params);
      const body = versionUploadCompleteBodySchema.parse(request.body);
      return created(
        reply,
        await service.completeVersionUpload(actor(request), params.taskId, params.attachmentId, body),
      );
    },
  };
}
