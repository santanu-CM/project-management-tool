import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createDiscussionProofingController } from "./discussion-proofing.controller.js";
import type { DiscussionProofingService } from "./discussion-proofing.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

const base =
  "/api/v1/orgs/:orgId/projects/:projectId/discussions/:discussionId/attachments/:attachmentId";

/**
 * Discussion proofing: proof on linked message attachments (images/PDF).
 * Reads follow discussion visibility (private non-participant -> 404).
 * Writes require writable topic (not archived/trashed). Annotation writes: 30/min per route.
 */
export async function registerDiscussionProofingRoutes(
  app: FastifyInstance,
  service: DiscussionProofingService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createDiscussionProofingController(service);
  const { authenticate, requireOrgContext } = guards;
  const pre = [authenticate, requireOrgContext];

  app.get(`${base}/proof`, { preHandler: pre }, (request, reply) => controller.getProof(request, reply));
  app.get(`${base}/annotations`, { preHandler: pre }, (request, reply) =>
    controller.listAnnotations(request, reply),
  );
  app.post(`${base}/annotations`, { preHandler: pre, ...writeRateLimit }, (request, reply) =>
    controller.createAnnotation(request, reply),
  );
  app.patch(`${base}/annotations/:annotationId`, { preHandler: pre, ...writeRateLimit }, (request, reply) =>
    controller.patchAnnotation(request, reply),
  );
  app.delete(`${base}/annotations/:annotationId`, { preHandler: pre, ...writeRateLimit }, (request, reply) =>
    controller.deleteAnnotation(request, reply),
  );
  app.put(`${base}/approval`, { preHandler: pre, ...writeRateLimit }, (request, reply) =>
    controller.setApproval(request, reply),
  );
  app.post(`${base}/versions/uploads`, { preHandler: pre, ...writeRateLimit }, (request, reply) =>
    controller.initiateVersionUpload(request, reply),
  );
  app.post(`${base}/versions`, { preHandler: pre, ...writeRateLimit }, (request, reply) =>
    controller.completeVersionUpload(request, reply),
  );
}
