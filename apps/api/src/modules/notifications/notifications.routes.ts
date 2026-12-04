import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createNotificationsController } from "./notifications.controller.js";
import type { NotificationsService } from "./notifications.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 60,
      timeWindow: "1 minute",
    },
  },
};

const base = "/api/v1/orgs/:orgId/notifications";

export async function registerNotificationRoutes(
  app: FastifyInstance,
  service: NotificationsService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createNotificationsController(service);
  const { authenticate, requireOrgContext } = guards;
  const reader = [authenticate, requireOrgContext];
  const writer = [authenticate, requireOrgContext];

  app.get(base, { preHandler: reader }, (request, reply) => controller.list(request, reply));
  app.get(`${base}/unread-count`, { preHandler: reader }, (request, reply) =>
    controller.unreadCount(request, reply),
  );
  app.post(`${base}/read-all`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.markAllRead(request, reply),
  );
  app.post(`${base}/:notificationId/read`, { preHandler: writer, ...writeRateLimit }, (request, reply) =>
    controller.markRead(request, reply),
  );
}
