import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createOrgController } from "./orgs.controller.js";
import type { OrgService } from "./orgs.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const inviteRateLimit = {
  config: {
    rateLimit: {
      max: 10,
      timeWindow: "1 minute",
    },
  },
};

/**
 * Route + permission map
 *
 * Public (no JWT):
 *   POST /api/v1/invites/accept
 *
 * JWT only:
 *   GET  /api/v1/orgs
 *
 * JWT + platform_super_admin:
 *   POST /api/v1/platform/orgs
 *
 * JWT + requireSupportAccess (super-admin AND X-Support-Access: true):
 *   GET /api/v1/support/orgs/:orgId
 *   GET /api/v1/support/orgs/:orgId/members
 *   GET /api/v1/support/orgs/:orgId/invites
 *   GET-only; writes an audit_logs row before the handler.
 *
 * JWT + org member (path :orgId / X-Org-Id / JWT orgId; mismatch -> 403):
 *   GET  /api/v1/orgs/:orgId
 *   GET  /api/v1/orgs/:orgId/members  (?limit&offset&q)
 *
 * JWT + org member + role admin|manager:
 *   GET  /api/v1/orgs/:orgId/invites  (?limit&offset&q&status)
 *   GET  /api/v1/orgs/:orgId/members/export  (?q) -> text/csv
 *   POST /api/v1/orgs/:orgId/invites
 *   PATCH /api/v1/orgs/:orgId/members/:userId
 *
 * Body orgId is never used to choose the tenant. Invite accept binds
 * OrgMember.orgId from the hashed invite row only.
 */
export async function registerOrgRoutes(
  app: FastifyInstance,
  service: OrgService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createOrgController(service);
  const {
    authenticate,
    requirePlatformSuperAdmin,
    requireOrgContext,
    requireOrgRoles,
    requireSupportAccess,
  } = guards;
  const member = [authenticate, requireOrgContext];
  const adminOrManager = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager")];
  const supportRead = [authenticate, requireSupportAccess];

  app.get("/api/v1/orgs", { preHandler: [authenticate] }, (request, reply) =>
    controller.listMyOrgs(request, reply),
  );
  app.get("/api/v1/orgs/:orgId", { preHandler: member }, (request, reply) =>
    controller.getOrg(request, reply),
  );
  app.get("/api/v1/orgs/:orgId/members/export", { preHandler: adminOrManager }, (request, reply) =>
    controller.exportMembers(request, reply),
  );
  app.get("/api/v1/orgs/:orgId/members", { preHandler: member }, (request, reply) =>
    controller.listMembers(request, reply),
  );
  app.get("/api/v1/orgs/:orgId/invites", { preHandler: adminOrManager }, (request, reply) =>
    controller.listInvites(request, reply),
  );
  app.post("/api/v1/orgs/:orgId/invites", { preHandler: adminOrManager, ...inviteRateLimit }, (request, reply) =>
    controller.createOrgInvite(request, reply),
  );
  app.patch("/api/v1/orgs/:orgId/members/:userId", { preHandler: adminOrManager }, (request, reply) =>
    controller.setMemberDisabled(request, reply),
  );

  app.post(
    "/api/v1/platform/orgs",
    { preHandler: [authenticate, requirePlatformSuperAdmin], ...inviteRateLimit },
    (request, reply) => controller.createPlatformOrg(request, reply),
  );

  app.post("/api/v1/invites/accept", inviteRateLimit, (request, reply) =>
    controller.acceptInvite(request, reply),
  );

  app.get("/api/v1/support/orgs/:orgId", { preHandler: supportRead }, (request, reply) =>
    controller.supportGetOrg(request, reply),
  );
  app.get("/api/v1/support/orgs/:orgId/members", { preHandler: supportRead }, (request, reply) =>
    controller.supportListMembers(request, reply),
  );
  app.get("/api/v1/support/orgs/:orgId/invites", { preHandler: supportRead }, (request, reply) =>
    controller.supportListInvites(request, reply),
  );
}
