import type { OrgRole } from "@prisma/client";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, ErrorCode } from "../errors.js";
import type { JwtSigner } from "../modules/auth/auth.jwt.js";
import type { AuthRepository, AuthUserRecord } from "../modules/auth/auth.repository.js";
import type { OrgRepository } from "../modules/orgs/orgs.repository.js";

export type RequestAuth = {
  userId: string;
  email: string;
  name: string;
  isPlatformSuperAdmin: boolean;
  jwtOrgId: string | null;
  memberships: { orgId: string; role: OrgRole }[];
};

export type RequestOrg = {
  orgId: string;
  role: OrgRole;
};

export type RequestSupport = {
  orgId: string;
};

export const SUPPORT_ACCESS_ACTION = "support_access.org_viewed";

declare module "fastify" {
  interface FastifyRequest {
    authUser?: RequestAuth;
    orgContext?: RequestOrg;
    supportContext?: RequestSupport;
  }
}

function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1] ?? null;
}

function headerOrgId(request: FastifyRequest): string | null {
  const value = request.headers["x-org-id"];
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  return value.trim();
}

function paramOrgId(request: FastifyRequest): string | null {
  const params = request.params as { orgId?: string };
  return typeof params.orgId === "string" && params.orgId !== "" ? params.orgId : null;
}

function toRequestAuth(user: AuthUserRecord, jwtOrgId: string | null): RequestAuth {
  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    isPlatformSuperAdmin: user.isPlatformSuperAdmin,
    jwtOrgId,
    memberships: user.orgs,
  };
}

export function createAuthGuards(input: {
  jwt: JwtSigner;
  authRepo: AuthRepository;
  orgRepo: OrgRepository;
}) {
  const authenticate = async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const token = bearerToken(request);
    if (!token) {
      throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
    }

    let payload;
    try {
      payload = await input.jwt.verifyAccessToken(token);
    } catch {
      throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
    }

    const user = await input.authRepo.findUserById(payload.sub);
    if (!user || user.deletedAt) {
      throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
    }

    request.authUser = toRequestAuth(user, payload.orgId);
  };

  const requirePlatformSuperAdmin = async (request: FastifyRequest): Promise<void> => {
    if (!request.authUser?.isPlatformSuperAdmin) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Platform super-admin required", 403);
    }
  };

  const requireOrgContext = async (request: FastifyRequest): Promise<void> => {
    const auth = request.authUser;
    if (!auth) {
      throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
    }

    const fromParam = paramOrgId(request);
    const fromHeader = headerOrgId(request);
    // Ignore a stale JWT org claim when that membership is no longer active
    // (e.g. deactivated in that org) so multi-tenant users can still use others.
    const jwtOrgStillValid =
      auth.jwtOrgId !== null &&
      auth.memberships.some((row) => row.orgId === auth.jwtOrgId);
    const effectiveJwtOrgId = jwtOrgStillValid ? auth.jwtOrgId : null;
    const orgId = fromParam ?? fromHeader ?? effectiveJwtOrgId;
    if (!orgId) {
      throw new AppError(ErrorCode.ORG_CONTEXT_REQUIRED, "Organization context is required", 400);
    }

    if (fromParam && fromHeader && fromParam !== fromHeader) {
      throw new AppError(ErrorCode.ORG_ID_MISMATCH, "Organization id does not match", 403);
    }
    if (fromParam && effectiveJwtOrgId && fromParam !== effectiveJwtOrgId) {
      throw new AppError(ErrorCode.ORG_ID_MISMATCH, "Organization id does not match", 403);
    }
    if (fromHeader && effectiveJwtOrgId && fromHeader !== effectiveJwtOrgId) {
      throw new AppError(ErrorCode.ORG_ID_MISMATCH, "Organization id does not match", 403);
    }

    const membership = auth.memberships.find((row) => row.orgId === orgId);
    if (!membership) {
      throw new AppError(ErrorCode.ORG_ACCESS_DENIED, "Not a member of this organization", 403);
    }

    const org = await input.orgRepo.findOrgById(orgId);
    if (!org || org.deletedAt) {
      throw new AppError(ErrorCode.ORG_NOT_FOUND, "Organization not found", 404);
    }

    request.orgContext = { orgId, role: membership.role };
  };

  const requireOrgRoles = (...roles: OrgRole[]) => {
    return async (request: FastifyRequest): Promise<void> => {
      const role = request.orgContext?.role;
      if (!role || !roles.includes(role)) {
        throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
      }
    };
  };

  const requireSupportAccess = async (request: FastifyRequest): Promise<void> => {
    const auth = request.authUser;
    if (!auth) {
      throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
    }
    if (!auth.isPlatformSuperAdmin) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Platform super-admin required", 403);
    }

    const flag = request.headers["x-support-access"];
    if (typeof flag !== "string" || flag.toLowerCase() !== "true") {
      throw new AppError(ErrorCode.SUPPORT_ACCESS_REQUIRED, "Support access header is required", 403);
    }

    const orgId = paramOrgId(request);
    if (!orgId) {
      throw new AppError(ErrorCode.ORG_CONTEXT_REQUIRED, "Organization context is required", 400);
    }

    const org = await input.orgRepo.findOrgById(orgId);
    if (!org || org.deletedAt) {
      throw new AppError(ErrorCode.ORG_NOT_FOUND, "Organization not found", 404);
    }

    await input.orgRepo.writeAuditLog({
      orgId,
      actorUserId: auth.userId,
      action: SUPPORT_ACCESS_ACTION,
      resourceType: "organization",
      resourceId: orgId,
    });

    request.supportContext = { orgId };
  };

  return {
    authenticate,
    requirePlatformSuperAdmin,
    requireOrgContext,
    requireOrgRoles,
    requireSupportAccess,
  };
}
