import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../../errors.js";
import type { OrgService } from "./orgs.service.js";
import {
  acceptInviteBodySchema,
  createOrgInviteBodySchema,
  createPlatformOrgBodySchema,
  exportMembersQuerySchema,
  listInvitesQuerySchema,
  listMembersQuerySchema,
  setMemberDisabledBodySchema,
} from "./orgs.schemas.js";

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

function requireSupport(request: FastifyRequest) {
  if (!request.supportContext) {
    throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Support access required", 403);
  }
  return request.supportContext;
}

export function createOrgController(service: OrgService) {
  return {
    async listMyOrgs(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const data = await service.listMyOrgs(auth.memberships);
      return ok(reply, { organizations: data });
    },

    async getOrg(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      const data = await service.getOrg(org.orgId, org.role);
      return ok(reply, data);
    },

    async listMembers(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      const query = listMembersQuerySchema.parse(request.query);
      const data = await service.listMembers(org.orgId, query);
      return ok(reply, data);
    },

    async exportMembers(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      const query = exportMembersQuerySchema.parse(request.query);
      const { csv, filename } = await service.exportMembersCsv(org.orgId, query.q);
      return reply
        .header("Content-Type", "text/csv; charset=utf-8")
        .header("Content-Disposition", `attachment; filename="${filename}"`)
        .send(csv);
    },

    async setMemberDisabled(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const params = request.params as { userId?: string };
      if (typeof params.userId !== "string" || params.userId === "") {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "userId is required", 400);
      }
      const body = setMemberDisabledBodySchema.parse(request.body);
      const member = await service.setMemberDisabled({
        actorUserId: auth.userId,
        actorRole: org.role,
        orgId: org.orgId,
        targetUserId: params.userId,
        disabled: body.disabled,
      });
      return ok(reply, {
        member: {
          ...member,
          disabledAt: member.disabledAt ? member.disabledAt.toISOString() : null,
        },
      });
    },

    async listInvites(request: FastifyRequest, reply: FastifyReply) {
      const org = requireOrg(request);
      const query = listInvitesQuerySchema.parse(request.query);
      const data = await service.listInvites(org.orgId, query);
      return ok(reply, {
        invites: data.invites.map((invite) => ({
          ...invite,
          expiresAt: invite.expiresAt.toISOString(),
          createdAt: invite.createdAt.toISOString(),
        })),
        page: data.page,
      });
    },

    async createPlatformOrg(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const body = createPlatformOrgBodySchema.parse(request.body);
      const data = await service.createOrgWithFirstAdmin({
        actorUserId: auth.userId,
        name: body.name,
        slug: body.slug,
        adminEmail: body.adminEmail,
        adminName: body.adminName,
      });
      return reply.status(201).send({ success: true, data, error: null });
    },

    async createOrgInvite(request: FastifyRequest, reply: FastifyReply) {
      const auth = requireAuth(request);
      const org = requireOrg(request);
      const body = createOrgInviteBodySchema.parse(request.body);
      const data = await service.inviteUser({
        actorUserId: auth.userId,
        actorRole: org.role,
        orgId: org.orgId,
        email: body.email,
        role: body.role,
        bodyOrgId: body.orgId,
      });
      return reply.status(201).send({
        success: true,
        data: {
          ...data,
          expiresAt: data.expiresAt.toISOString(),
          createdAt: data.createdAt.toISOString(),
        },
        error: null,
      });
    },

    async supportGetOrg(request: FastifyRequest, reply: FastifyReply) {
      const support = requireSupport(request);
      const data = await service.getOrg(support.orgId);
      return ok(reply, data);
    },

    async supportListMembers(request: FastifyRequest, reply: FastifyReply) {
      const support = requireSupport(request);
      const query = listMembersQuerySchema.parse(request.query);
      const data = await service.listMembers(support.orgId, query);
      return ok(reply, data);
    },

    async supportListInvites(request: FastifyRequest, reply: FastifyReply) {
      const support = requireSupport(request);
      const query = listInvitesQuerySchema.parse(request.query);
      const data = await service.listInvites(support.orgId, query);
      return ok(reply, {
        invites: data.invites.map((invite) => ({
          ...invite,
          expiresAt: invite.expiresAt.toISOString(),
          createdAt: invite.createdAt.toISOString(),
        })),
        page: data.page,
      });
    },

    async acceptInvite(request: FastifyRequest, reply: FastifyReply) {
      const body = acceptInviteBodySchema.parse(request.body);
      const data = await service.acceptInvite({
        token: body.token,
        name: body.name,
        password: body.password,
        timezone: body.timezone,
        bodyOrgId: body.orgId,
      });
      return ok(reply, data);
    },
  };
}
