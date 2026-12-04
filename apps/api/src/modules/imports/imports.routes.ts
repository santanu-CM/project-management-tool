import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createImportsController } from "./imports.controller.js";
import type { ImportsService } from "./imports.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 20,
      timeWindow: "1 minute",
    },
  },
};

const base = "/api/v1/orgs/:orgId/imports";

/**
 * team_members_csv import API (upload -> parse -> preview -> confirm).
 * Admin|manager only. Does not enqueue processing or create invites.
 */
export async function registerImportRoutes(
  app: FastifyInstance,
  service: ImportsService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createImportsController(service);
  const { authenticate, requireOrgContext, requireOrgRoles } = guards;
  const adminOrManager = [authenticate, requireOrgContext, requireOrgRoles("admin", "manager")];

  app.post(`${base}/upload-url`, { preHandler: adminOrManager, ...writeRateLimit }, (request, reply) =>
    controller.createUploadUrl(request, reply),
  );
  app.post(`${base}/:batchId/parse`, { preHandler: adminOrManager, ...writeRateLimit }, (request, reply) =>
    controller.parseBatch(request, reply),
  );
  app.post(`${base}/:batchId/preview`, { preHandler: adminOrManager, ...writeRateLimit }, (request, reply) =>
    controller.previewBatch(request, reply),
  );
  app.post(`${base}/:batchId/confirm`, { preHandler: adminOrManager, ...writeRateLimit }, (request, reply) =>
    controller.confirmBatch(request, reply),
  );
  app.get(`${base}/:batchId`, { preHandler: adminOrManager }, (request, reply) =>
    controller.getBatch(request, reply),
  );
}
