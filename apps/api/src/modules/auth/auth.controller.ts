import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthService } from "./auth.service.js";
import {
  loginBodySchema,
  logoutBodySchema,
  passwordResetConfirmBodySchema,
  passwordResetRequestBodySchema,
  refreshBodySchema,
} from "./auth.schemas.js";

function ok(reply: FastifyReply, data: unknown) {
  return reply.send({ success: true, data, error: null });
}

export function createAuthController(service: AuthService) {
  return {
    async login(request: FastifyRequest, reply: FastifyReply) {
      const body = loginBodySchema.parse(request.body);
      const data = await service.login(body);
      return ok(reply, data);
    },

    async refresh(request: FastifyRequest, reply: FastifyReply) {
      const body = refreshBodySchema.parse(request.body);
      const data = await service.refresh(body);
      return ok(reply, data);
    },

    async logout(request: FastifyRequest, reply: FastifyReply) {
      const body = logoutBodySchema.parse(request.body);
      await service.logout(body);
      return ok(reply, { revoked: true });
    },

    async requestPasswordReset(request: FastifyRequest, reply: FastifyReply) {
      const body = passwordResetRequestBodySchema.parse(request.body);
      await service.requestPasswordReset(body);
      return ok(reply, { accepted: true });
    },

    async confirmPasswordReset(request: FastifyRequest, reply: FastifyReply) {
      const body = passwordResetConfirmBodySchema.parse(request.body);
      await service.confirmPasswordReset(body);
      return ok(reply, { reset: true });
    },
  };
}
