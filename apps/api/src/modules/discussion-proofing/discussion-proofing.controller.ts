import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  createAnnotationBodySchema,
  listAnnotationsQuerySchema,
  patchAnnotationBodySchema,
  projectParamsSchema,
  approvalBodySchema,
  versionUploadInitBodySchema,
  versionUploadCompleteBodySchema,
  discussionProofParamsSchema,
  discussionAnnotationParamsSchema,
} from "./discussion-proofing.schemas.js";
import type { DiscussionProofingService } from "./discussion-proofing.service.js";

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

export function createDiscussionProofingController(service: DiscussionProofingService) {
  return {
    async getProof(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionProofParamsSchema.parse(request.params);
      return ok(
        reply,
        await service.getProof(actor(request), params.discussionId, params.attachmentId),
      );
    },

    async listAnnotations(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionProofParamsSchema.parse(request.params);
      const query = listAnnotationsQuerySchema.parse(request.query ?? {});
      return ok(
        reply,
        await service.listAnnotations(actor(request), params.discussionId, params.attachmentId, query),
      );
    },

    async createAnnotation(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionProofParamsSchema.parse(request.params);
      const body = createAnnotationBodySchema.parse(request.body);
      const data = await service.createAnnotation(actor(request), params.discussionId, params.attachmentId, {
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
      const params = discussionAnnotationParamsSchema.parse(request.params);
      const body = patchAnnotationBodySchema.parse(request.body);
      const data = await service.patchAnnotation(
        actor(request),
        params.discussionId,
        params.attachmentId,
        params.annotationId,
        { body: body.body, resolved: body.resolved, bodyOrgId: body.orgId },
      );
      return ok(reply, data);
    },

    async deleteAnnotation(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionAnnotationParamsSchema.parse(request.params);
      const data = await service.deleteAnnotation(
        actor(request),
        params.discussionId,
        params.attachmentId,
        params.annotationId,
      );
      return ok(reply, data);
    },

    async setApproval(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionProofParamsSchema.parse(request.params);
      const body = approvalBodySchema.parse(request.body);
      return ok(
        reply,
        await service.setApproval(actor(request), params.discussionId, params.attachmentId, body.status),
      );
    },

    async initiateVersionUpload(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionProofParamsSchema.parse(request.params);
      const body = versionUploadInitBodySchema.parse(request.body);
      return ok(
        reply,
        await service.initiateVersionUpload(actor(request), params.discussionId, params.attachmentId, body),
      );
    },

    async completeVersionUpload(request: FastifyRequest, reply: FastifyReply) {
      const params = discussionProofParamsSchema.parse(request.params);
      const body = versionUploadCompleteBodySchema.parse(request.body);
      return created(
        reply,
        await service.completeVersionUpload(
          actor(request),
          params.discussionId,
          params.attachmentId,
          body,
        ),
      );
    },
  };
}
