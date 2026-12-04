import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import type { OverviewService } from "./overview.service.js";
import {
  overviewActivitiesQuerySchema,
  overviewProjectParamsSchema,
  overviewSummaryQuerySchema,
} from "./overview.schemas.js";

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

export function createOverviewController(service: OverviewService) {
  return {
    async getSummary(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const params = overviewProjectParamsSchema.parse(request.params);
      const query = overviewSummaryQuerySchema.parse(request.query);
      const data = await service.getSummary({
        orgId: org.orgId,
        projectId: params.projectId,
        userId: auth.userId,
        role: org.role,
        today: query.today,
      });
      return ok(reply, data);
    },

    async listActivities(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const params = overviewProjectParamsSchema.parse(request.params);
      const query = overviewActivitiesQuerySchema.parse(request.query);
      const data = await service.listActivities({
        orgId: org.orgId,
        projectId: params.projectId,
        userId: auth.userId,
        role: org.role,
        limit: query.limit,
        cursor: query.cursor,
        q: query.q,
        from: query.from,
        to: query.to,
      });
      return ok(reply, data);
    },
  };
}
