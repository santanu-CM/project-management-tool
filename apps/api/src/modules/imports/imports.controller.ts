import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  batchParamsSchema,
  confirmBodySchema,
  orgParamsSchema,
  previewBodySchema,
  uploadUrlBodySchema,
} from "./imports.schemas.js";
import type { ImportsService } from "./imports.service.js";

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
  return {
    orgId: org.orgId,
    userId: auth.userId,
    role: org.role,
  };
}

export function createImportsController(service: ImportsService) {
  return {
    async createUploadUrl(request: FastifyRequest, reply: FastifyReply) {
      orgParamsSchema.parse(request.params);
      const body = uploadUrlBodySchema.parse(request.body);
      void body.orgId;
      const data = await service.createUploadUrl(actor(request), {
        filename: body.filename,
        contentType: body.contentType,
        byteSize: body.byteSize,
        source: body.source,
      });
      return created(reply, data);
    },

    async parseBatch(request: FastifyRequest, reply: FastifyReply) {
      const params = batchParamsSchema.parse(request.params);
      const data = await service.parseBatch(actor(request), params.batchId);
      return ok(reply, data);
    },

    async previewBatch(request: FastifyRequest, reply: FastifyReply) {
      const params = batchParamsSchema.parse(request.params);
      const body = previewBodySchema.parse(request.body);
      void body.orgId;
      const data = await service.previewBatch(actor(request), params.batchId, body.mapping);
      return ok(reply, data);
    },

    async confirmBatch(request: FastifyRequest, reply: FastifyReply) {
      const params = batchParamsSchema.parse(request.params);
      const body = confirmBodySchema.parse(request.body);
      void body.orgId;
      const data = await service.confirmBatch(actor(request), params.batchId, body.mapping);
      return ok(reply, data);
    },

    async getBatch(request: FastifyRequest, reply: FastifyReply) {
      const params = batchParamsSchema.parse(request.params);
      const data = await service.getBatch(actor(request), params.batchId);
      return ok(reply, data);
    },
  };
}
