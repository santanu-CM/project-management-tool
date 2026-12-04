import type { FastifyInstance } from "fastify";
import { createAuthController } from "./auth.controller.js";
import type { AuthService } from "./auth.service.js";

const authRateLimit = {
  config: {
    rateLimit: {
      max: 10,
      timeWindow: "1 minute",
    },
  },
};

export async function registerAuthRoutes(
  app: FastifyInstance,
  service: AuthService,
): Promise<void> {
  const controller = createAuthController(service);

  app.post("/api/v1/auth/login", authRateLimit, (request, reply) =>
    controller.login(request, reply),
  );
  app.post("/api/v1/auth/refresh", (request, reply) => controller.refresh(request, reply));
  app.post("/api/v1/auth/logout", (request, reply) => controller.logout(request, reply));
  app.post("/api/v1/auth/password-reset/request", authRateLimit, (request, reply) =>
    controller.requestPasswordReset(request, reply),
  );
  app.post("/api/v1/auth/password-reset/confirm", (request, reply) =>
    controller.confirmPasswordReset(request, reply),
  );
}
