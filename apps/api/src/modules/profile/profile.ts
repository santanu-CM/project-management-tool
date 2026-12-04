import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError, ErrorCode } from "../../errors.js";
import { timeZoneSchema } from "../../lib/timezone.js";
import type { createAuthGuards } from "../../plugins/auth-guards.js";

/**
 * The signed-in user's own profile. The only editable field today is the display
 * time zone. Always scoped to the authenticated user; there is no user id in the
 * path or body, so one user can never edit another.
 */

export type ProfileRecord = {
  id: string;
  email: string;
  name: string;
  timezone: string;
};

export type ProfileRepository = {
  findProfile: (userId: string) => Promise<ProfileRecord | null>;
  updateTimezone: (userId: string, timezone: string) => Promise<ProfileRecord | null>;
};

const profileSelect = { id: true, email: true, name: true, timezone: true } as const;

export function createPrismaProfileRepository(prisma: PrismaClient): ProfileRepository {
  return {
    async findProfile(userId) {
      return prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: profileSelect });
    },
    async updateTimezone(userId, timezone) {
      const result = await prisma.user.updateMany({
        where: { id: userId, deletedAt: null },
        data: { timezone },
      });
      if (result.count === 0) {
        return null;
      }
      return prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: profileSelect });
    },
  };
}

export class ProfileService {
  constructor(private readonly repo: ProfileRepository) {}

  async getProfile(userId: string): Promise<ProfileRecord> {
    const profile = await this.repo.findProfile(userId);
    if (!profile) {
      throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
    }
    return profile;
  }

  async updateTimezone(userId: string, timezone: string): Promise<ProfileRecord> {
    const profile = await this.repo.updateTimezone(userId, timezone);
    if (!profile) {
      throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
    }
    return profile;
  }
}

export const patchProfileBodySchema = z.object({ timezone: timeZoneSchema }).strict();

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
};

function requireAuth(request: FastifyRequest) {
  if (!request.authUser) {
    throw new AppError(ErrorCode.AUTH_UNAUTHORIZED, "Authentication required", 401);
  }
  return request.authUser;
}

function ok(reply: FastifyReply, data: unknown) {
  return reply.send({ success: true, data, error: null });
}

export async function registerProfileRoutes(
  app: FastifyInstance,
  service: ProfileService,
  guards: AuthGuards,
): Promise<void> {
  const { authenticate } = guards;

  app.get("/api/v1/me", { preHandler: [authenticate] }, async (request, reply) => {
    const auth = requireAuth(request);
    return ok(reply, { user: await service.getProfile(auth.userId) });
  });

  app.patch("/api/v1/me", { preHandler: [authenticate], ...writeRateLimit }, async (request, reply) => {
    const auth = requireAuth(request);
    const body = patchProfileBodySchema.parse(request.body);
    return ok(reply, { user: await service.updateTimezone(auth.userId, body.timezone) });
  });
}
