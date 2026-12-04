import type { FastifyInstance } from "fastify";
import type { createAuthGuards } from "../../plugins/auth-guards.js";
import { createProofingController } from "./proofing.controller.js";
import type { ProofingService } from "./proofing.service.js";

type AuthGuards = ReturnType<typeof createAuthGuards>;

const writeRateLimit = {
  config: {
    rateLimit: {
      max: 30,
      timeWindow: "1 minute",
    },
  },
};

const base = "/api/v1/orgs/:orgId/projects/:projectId/tasks/:taskId/attachments/:attachmentId";

/**
 * Proofing. Annotation writes: 30/min per route (IP), same as discussions
 * and task attachment writes. Visibility: same as tasks. Proofable files: Task Files-section
 * images and PDFs (comment attachments -> PROOF_NOT_SUPPORTED). Create: any role that can
 * see the task. Edit body: author. Delete: author or admin/manager.
 * Resolve/reopen: author or admin/manager/member. No response carries r2Key.
 */
export async function registerProofingRoutes(
  app: FastifyInstance,
  service: ProofingService,
  guards: AuthGuards,
): Promise<void> {
  const controller = createProofingController(service);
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
