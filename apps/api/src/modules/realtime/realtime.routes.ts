import type { FastifyInstance } from "fastify";
import { parseDurationToMs } from "../../config.js";
import { AppError, ErrorCode } from "../../errors.js";
import type { JwtSigner } from "../auth/auth.jwt.js";
import type { createAuthGuards } from "../../plugins/auth-guards.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const ticketRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

export async function registerRealtimeRoutes(
  app: FastifyInstance,
  jwt: JwtSigner,
  guards: AuthGuards,
  sseTicketExpiresIn: string,
): Promise<void> {
  const { authenticate, requireOrgContext } = guards;

  app.post(
    "/api/v1/realtime/ticket",
    { preHandler: [authenticate, requireOrgContext], ...ticketRateLimit },
    async (request, reply) => {
      const auth = request.authUser;
      const org = request.orgContext;
      if (!auth || !org) {
        throw new AppError(ErrorCode.ORG_CONTEXT_REQUIRED, "Organization context is required", 400);
      }

      const ticket = await jwt.signSseTicket({
        sub: auth.userId,
        orgId: org.orgId,
      });
      const expiresAt = new Date(Date.now() + parseDurationToMs(sseTicketExpiresIn)).toISOString();
      return reply.send({
        success: true,
        data: { ticket, expiresAt, orgId: org.orgId },
        error: null,
      });
    },
  );
}
