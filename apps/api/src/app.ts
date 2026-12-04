import Fastify from "fastify";
import { createClient } from "redis";
import type { AppConfig } from "./config.js";
import { systemClock, systemTokenGenerator } from "./lib/crypto.js";
import { prisma } from "./lib/prisma.js";
import { createS3ObjectStore } from "./lib/object-store.js";
import { createRedisAuthEventPublisher } from "./modules/auth/auth.events.js";
import { createJwtSigner } from "./modules/auth/auth.jwt.js";
import { createPrismaAuthRepository } from "./modules/auth/auth.repository.js";
import { registerAuthRoutes } from "./modules/auth/auth.routes.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { createRedisOrgEventPublisher } from "./modules/orgs/orgs.events.js";
import { createPrismaOrgRepository } from "./modules/orgs/orgs.repository.js";
import { registerOrgRoutes } from "./modules/orgs/orgs.routes.js";
import { registerRealtimeRoutes } from "./modules/realtime/realtime.routes.js";
import { OrgService } from "./modules/orgs/orgs.service.js";
import { createPrismaOverviewRepository } from "./modules/overview/overview.repository.js";
import { registerOverviewRoutes } from "./modules/overview/overview.routes.js";
import { OverviewService } from "./modules/overview/overview.service.js";
import { createPrismaProjectsRepository } from "./modules/projects/projects.repository.js";
import { registerProjectRoutes } from "./modules/projects/projects.routes.js";
import { ProjectsService } from "./modules/projects/projects.service.js";
import { createPrismaAttachmentsRepository } from "./modules/attachments/attachments.repository.js";
import { registerAttachmentRoutes } from "./modules/attachments/attachments.routes.js";
import { AttachmentsService, systemIdGenerator } from "./modules/attachments/attachments.service.js";
import {
  createRedisProofingEventPublisher,
  type PublishFailureHandler,
} from "./modules/proofing/proofing.events.js";
import { createPrismaProofingRepository } from "./modules/proofing/proofing.repository.js";
import {
  createRedisDiscussionProofingEventPublisher,
  type PublishFailureHandler as DiscussionProofPublishFailureHandler,
} from "./modules/discussion-proofing/discussion-proofing.events.js";
import { createPrismaDiscussionProofingRepository } from "./modules/discussion-proofing/discussion-proofing.repository.js";
import { registerDiscussionProofingRoutes } from "./modules/discussion-proofing/discussion-proofing.routes.js";
import { DiscussionProofingService } from "./modules/discussion-proofing/discussion-proofing.service.js";
import { registerProofingRoutes } from "./modules/proofing/proofing.routes.js";
import { ProofingService } from "./modules/proofing/proofing.service.js";
import { createPrismaImportsRepository } from "./modules/imports/imports.repository.js";
import { registerImportRoutes } from "./modules/imports/imports.routes.js";
import {
  ImportsService,
  systemIdGenerator as importIdGenerator,
} from "./modules/imports/imports.service.js";
import { createPrismaTimeRepository } from "./modules/time/time.repository.js";
import { registerTimeRoutes } from "./modules/time/time.routes.js";
import { TimeService } from "./modules/time/time.service.js";
import { createRedisCommentEventPublisher } from "./modules/comments/comments.events.js";
import { createPrismaCommentsRepository } from "./modules/comments/comments.repository.js";
import { registerCommentRoutes } from "./modules/comments/comments.routes.js";
import { CommentsService } from "./modules/comments/comments.service.js";
import { createRedisDiscussionEventPublisher } from "./modules/discussions/discussions.events.js";
import { createPrismaDiscussionsRepository } from "./modules/discussions/discussions.repository.js";
import { createPrismaDiscussionAttachmentsRepository } from "./modules/discussions/discussions.attachments.repository.js";
import { registerDiscussionRoutes } from "./modules/discussions/discussions.routes.js";
import { DiscussionsService } from "./modules/discussions/discussions.service.js";
import { createDueDateNotificationConsumer } from "./modules/notifications/notifications.consumer.js";
import { createPrismaNotificationsRepository } from "./modules/notifications/notifications.repository.js";
import { registerNotificationRoutes } from "./modules/notifications/notifications.routes.js";
import { NotificationsService } from "./modules/notifications/notifications.service.js";
import { createPrismaDependenciesRepository } from "./modules/dependencies/dependencies.repository.js";
import { registerDependencyRoutes } from "./modules/dependencies/dependencies.routes.js";
import { DependenciesService } from "./modules/dependencies/dependencies.service.js";
import { createRedisTaskEventPublisher } from "./modules/tasks/tasks.events.js";
import { createPrismaTasksRepository } from "./modules/tasks/tasks.repository.js";
import { registerTaskRoutes } from "./modules/tasks/tasks.routes.js";
import { TasksService } from "./modules/tasks/tasks.service.js";
import {
  createPrismaProfileRepository,
  ProfileService,
  registerProfileRoutes,
} from "./modules/profile/profile.js";
import { createAuthGuards } from "./plugins/auth-guards.js";
import { createSafePublisher } from "./lib/safe-publisher.js";
import { registerCors } from "./plugins/cors.js";
import { registerErrorHandler } from "./plugins/error-handler.js";
import { registerRateLimit } from "./plugins/rate-limit.js";

export async function buildApp(config: AppConfig) {
  const app = Fastify({
    logger: {
      level: config.nodeEnv === "production" ? "info" : "debug",
    },
    // Behind Nginx the socket address is the proxy; without this every user
    // shares one rate-limit bucket. Only enable when our own proxy fronts the API.
    trustProxy: config.trustProxy,
  });

  await registerErrorHandler(app);
  await registerCors(app, config.corsAllowedOrigins);

  // Publishers (XADD) must not share a connection with the blocking consumer -
  // node-redis serializes commands, so xReadGroup BLOCK:5000 stalls every XADD
  // (~5s message/comment create latency). Consumer gets its own connection.
  const redis = createClient({ url: config.redisUrl });
  await redis.connect();
  const redisConsumer = redis.duplicate();
  await redisConsumer.connect();
  // Rate-limit counters live in Redis so all API instances share them.
  await registerRateLimit(app, {
    redis: { eval: (script, options) => redis.eval(script, options) },
  });
  // Every event publisher goes through this wrapper so pm.events is capped
  // (approximate MAXLEN) instead of growing without bound.
  const eventStream = {
    xAdd: (key: string, id: string, message: Record<string, string>) =>
      redis.xAdd(key, id, message, {
        TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: config.eventStreamMaxLen },
      }),
  };
  const logPublishFailure = (meta: { event: string }, error: unknown) => {
    app.log.error({ err: error, event: meta.event }, "event_publish_failed");
  };
  app.addHook("onClose", async () => {
    if (redisConsumer.isOpen) {
      await redisConsumer.quit();
    }
    if (redis.isOpen) {
      await redis.quit();
    }
  });

  const jwt = createJwtSigner(config.jwtSecret, config.jwtExpiresIn, config.sseTicketExpiresIn);
  const authRepo = createPrismaAuthRepository(prisma);
  const orgRepo = createPrismaOrgRepository(prisma);
  const projectsRepo = createPrismaProjectsRepository(prisma);

  const authService = new AuthService(
    authRepo,
    jwt,
    createRedisAuthEventPublisher(eventStream),
    systemClock,
    systemTokenGenerator,
    config,
  );

  const orgService = new OrgService(
    orgRepo,
    createRedisOrgEventPublisher(eventStream),
    systemClock,
    systemTokenGenerator,
    config,
  );
  const projectsService = new ProjectsService(projectsRepo);
  const overviewService = new OverviewService(
    createPrismaOverviewRepository(prisma),
    projectsRepo,
  );
  const notificationsService = new NotificationsService(
    createPrismaNotificationsRepository(prisma),
    systemClock,
  );
  const tasksService = new TasksService(
    createPrismaTasksRepository(prisma),
    createSafePublisher(createRedisTaskEventPublisher(eventStream), logPublishFailure),
    systemClock,
    notificationsService,
  );
  const commentsService = new CommentsService(
    createPrismaCommentsRepository(prisma),
    createSafePublisher(createRedisCommentEventPublisher(eventStream), logPublishFailure),
    systemClock,
  );
  const objectStore = createS3ObjectStore(config);
  const discussionsService = new DiscussionsService(
    createPrismaDiscussionsRepository(prisma),
    createSafePublisher(createRedisDiscussionEventPublisher(eventStream), logPublishFailure),
    systemClock,
    notificationsService,
    {
      repo: createPrismaDiscussionAttachmentsRepository(prisma),
      store: objectStore,
      ids: systemIdGenerator,
      config,
      onStorageDeleteFailed: (meta, error) => {
        app.log.warn(
          { ...meta, err: error instanceof Error ? error.message : String(error) },
          "discussion_attachment_object_delete_failed",
        );
      },
    },
  );
  const proofingEvents = createRedisProofingEventPublisher(eventStream);
  const onProofPublishFailed: PublishFailureHandler = (meta, error) => {
    app.log.warn(
      { ...meta, err: error instanceof Error ? error.message : String(error) },
      "proofing_event_publish_failed",
    );
  };
  const attachmentsService = new AttachmentsService(
    createPrismaAttachmentsRepository(prisma),
    objectStore,
    systemClock,
    systemIdGenerator,
    config,
    proofingEvents,
    onProofPublishFailed,
  );
  const proofingService = new ProofingService(
    createPrismaProofingRepository(prisma),
    objectStore,
    systemClock,
    proofingEvents,
    config,
    onProofPublishFailed,
    systemIdGenerator,
  );
  const discussionProofingEvents = createRedisDiscussionProofingEventPublisher(eventStream);
  const onDiscussionProofPublishFailed: DiscussionProofPublishFailureHandler = (meta, error) => {
    app.log.warn(
      { ...meta, err: error instanceof Error ? error.message : String(error) },
      "discussion_proofing_event_publish_failed",
    );
  };
  const discussionProofingService = new DiscussionProofingService(
    createPrismaDiscussionProofingRepository(prisma),
    objectStore,
    systemClock,
    discussionProofingEvents,
    config,
    onDiscussionProofPublishFailed,
    systemIdGenerator,
  );
  const importsService = new ImportsService(
    createPrismaImportsRepository(prisma),
    objectStore,
    systemClock,
    importIdGenerator,
  );
  const timeService = new TimeService(createPrismaTimeRepository(prisma), systemClock);
  const dependenciesService = new DependenciesService(
    createPrismaDependenciesRepository(prisma),
    systemClock,
  );

  const guards = createAuthGuards({ jwt, authRepo, orgRepo });

  await registerAuthRoutes(app, authService);
  await registerProfileRoutes(app, new ProfileService(createPrismaProfileRepository(prisma)), guards);
  await registerOrgRoutes(app, orgService, guards);
  await registerProjectRoutes(app, projectsService, guards);
  await registerOverviewRoutes(app, overviewService, guards);
  await registerTaskRoutes(app, tasksService, guards);
  await registerDependencyRoutes(app, dependenciesService, guards);
  await registerCommentRoutes(app, commentsService, guards);
  await registerDiscussionRoutes(app, discussionsService, guards);
  await registerAttachmentRoutes(app, attachmentsService, guards);
  await registerProofingRoutes(app, proofingService, guards);
  await registerDiscussionProofingRoutes(app, discussionProofingService, guards);
  await registerImportRoutes(app, importsService, guards);
  await registerTimeRoutes(app, timeService, guards);
  await registerNotificationRoutes(app, notificationsService, guards);
  await registerRealtimeRoutes(app, jwt, guards, config.sseTicketExpiresIn);

  const consumerAbort = new AbortController();
  const dueDateConsumer = createDueDateNotificationConsumer(
    redisConsumer,
    notificationsService,
    undefined,
    { error: (details, message) => app.log.error(details, message) },
  );
  void dueDateConsumer.start(consumerAbort.signal).catch((error) => {
    app.log.error({ err: error }, "notification_consumer_stopped");
  });
  app.addHook("onClose", async () => {
    consumerAbort.abort();
  });

  return app;
}
