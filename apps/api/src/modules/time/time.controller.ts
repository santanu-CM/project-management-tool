import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import {
  createManualEntryBodySchema,
  orgParamsSchema,
  projectParamsSchema,
  projectTimeQuerySchema,
  startTimerBodySchema,
  taskParamsSchema,
  timeEntryParamsSchema,
} from "./time.schemas.js";
import type { TimeService } from "./time.service.js";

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

function orgActor(request: FastifyRequest) {
  const auth = requireAuth(request);
  const org = requireOrg(request);
  orgParamsSchema.parse(request.params);
  return {
    orgId: org.orgId,
    userId: auth.userId,
    role: org.role,
  };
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

export function createTimeController(service: TimeService) {
  return {
    async getRunningTimer(request: FastifyRequest, reply: FastifyReply) {
      const data = await service.getRunningTimer(orgActor(request));
      return ok(reply, data);
    },

    async stopRunningTimer(request: FastifyRequest, reply: FastifyReply) {
      const data = await service.stopRunningTimer(orgActor(request));
      return ok(reply, data);
    },

    async startTimer(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const body = startTimerBodySchema.parse(request.body ?? {});
      const data = await service.startTimer(projectActor(request), params.taskId, {
        billable: body.billable,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async listTaskEntries(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const timeEntries = await service.listTaskEntries(projectActor(request), params.taskId);
      return ok(reply, { timeEntries });
    },

    async createManualEntry(request: FastifyRequest, reply: FastifyReply) {
      const params = taskParamsSchema.parse(request.params);
      const body = createManualEntryBodySchema.parse(request.body);
      const data = await service.createManualEntry(projectActor(request), params.taskId, {
        startedAt: new Date(body.startedAt),
        endedAt: new Date(body.endedAt),
        billable: body.billable,
        bodyOrgId: body.orgId,
      });
      return created(reply, data);
    },

    async listProjectEntries(request: FastifyRequest, reply: FastifyReply) {
      const query = projectTimeQuerySchema.parse(request.query);
      const timeEntries = await service.listProjectEntries(projectActor(request), query.userId);
      return ok(reply, { timeEntries });
    },

    async deleteTimeEntry(request: FastifyRequest, reply: FastifyReply) {
      const params = timeEntryParamsSchema.parse(request.params);
      const data = await service.deleteTimeEntry(projectActor(request), params.taskId, params.entryId);
      return ok(reply, data);
    },
  };
}
