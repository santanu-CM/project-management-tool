import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  createDependencyBodySchema,
  dependencyParamsSchema,
  projectParamsSchema,
} from "./dependencies.schemas.js";
import type { DependenciesService } from "./dependencies.service.js";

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

function projectActor(request: FastifyRequest) {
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

export function createDependenciesController(service: DependenciesService) {
  return {
    async getGantt(request: FastifyRequest, reply: FastifyReply) {
      const data = await service.getGantt(projectActor(request));
      return ok(reply, data);
    },

    async listDependencies(request: FastifyRequest, reply: FastifyReply) {
      const data = await service.listDependencies(projectActor(request));
      return ok(reply, data);
    },

    async createDependency(request: FastifyRequest, reply: FastifyReply) {
      const body = createDependencyBodySchema.parse(request.body ?? {});
      const data = await service.createDependency(projectActor(request), {
        predecessorId: body.predecessorId,
        successorId: body.successorId,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async deleteDependency(request: FastifyRequest, reply: FastifyReply) {
      const params = dependencyParamsSchema.parse(request.params);
      const data = await service.deleteDependency(projectActor(request), params.dependencyId);
      return ok(reply, data);
    },
  };
}
