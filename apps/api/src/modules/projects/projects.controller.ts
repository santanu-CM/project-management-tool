import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import type { ProjectsService } from "./projects.service.js";
import {
  addProjectMemberBodySchema,
  createProjectBodySchema,
  createProjectCategoryBodySchema,
  createProjectStatusBodySchema,
  orgIdParamsSchema,
  patchProjectBodySchema,
  projectIdParamsSchema,
  projectMemberParamsSchema,
} from "./projects.schemas.js";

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

export function createProjectsController(service: ProjectsService) {
  return {
    async listProjects(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const projects = await service.listProjects({
        orgId: org.orgId,
        userId: auth.userId,
        role: org.role,
      });
      return ok(reply, { projects });
    },

    async getProject(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const params = projectIdParamsSchema.parse(request.params);
      const data = await service.getProject({
        orgId: org.orgId,
        projectId: params.projectId,
        userId: auth.userId,
        role: org.role,
      });
      return ok(reply, data);
    },

    async createProject(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const body = createProjectBodySchema.parse(request.body);
      const data = await service.createProject({
        orgId: org.orgId,
        userId: auth.userId,
        role: org.role,
        name: body.name,
        description: body.description,
        bodyOrgId: body.orgId,
      });
      return reply.status(201).send({ success: true, data, error: null });
    },

    async patchProject(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      const params = projectIdParamsSchema.parse(request.params);
      const body = patchProjectBodySchema.parse(request.body);
      const data = await service.patchProject({
        orgId: org.orgId,
        projectId: params.projectId,
        name: body.name,
        description: body.description,
        managerUserId: body.managerUserId,
        categoryId: body.categoryId,
        statusId: body.statusId,
        startDate: body.startDate,
        endDate: body.endDate,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },

    async listMembers(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const params = projectIdParamsSchema.parse(request.params);
      const members = await service.listMembers({
        orgId: org.orgId,
        projectId: params.projectId,
        userId: auth.userId,
        role: org.role,
      });
      return ok(reply, { members });
    },

    async addMember(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      const params = projectIdParamsSchema.parse(request.params);
      const body = addProjectMemberBodySchema.parse(request.body);
      const data = await service.addMember({
        orgId: org.orgId,
        projectId: params.projectId,
        targetUserId: body.userId,
        bodyOrgId: body.orgId,
      });
      return reply.status(201).send({ success: true, data, error: null });
    },

    async removeMember(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      const params = projectMemberParamsSchema.parse(request.params);
      const data = await service.removeMember({
        orgId: org.orgId,
        projectId: params.projectId,
        targetUserId: params.userId,
      });
      return ok(reply, data);
    },

    async listCategories(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      orgIdParamsSchema.parse(request.params);
      const categories = await service.listCategories({ orgId: org.orgId });
      return ok(reply, { categories });
    },

    async createCategory(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      orgIdParamsSchema.parse(request.params);
      const body = createProjectCategoryBodySchema.parse(request.body);
      const data = await service.createCategory({
        orgId: org.orgId,
        name: body.name,
        color: body.color,
        bodyOrgId: body.orgId,
      });
      return reply.status(201).send({ success: true, data, error: null });
    },

    async listStatuses(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      orgIdParamsSchema.parse(request.params);
      const statuses = await service.listStatuses({ orgId: org.orgId });
      return ok(reply, { statuses });
    },

    async createStatus(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      orgIdParamsSchema.parse(request.params);
      const body = createProjectStatusBodySchema.parse(request.body);
      const data = await service.createStatus({
        orgId: org.orgId,
        name: body.name,
        bodyOrgId: body.orgId,
      });
      return reply.status(201).send({ success: true, data, error: null });
    },
  };
}
