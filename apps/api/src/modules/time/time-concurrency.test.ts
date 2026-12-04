import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { createPrismaTimeRepository, isRunningTimerConflict, type TimeRepository } from "./time.repository.js";
import { TimeService } from "./time.service.js";

function loadDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }
  const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (!existsSync(envPath)) {
    throw new Error(`DATABASE_URL is required for timer concurrency tests (${envPath} missing)`);
  }
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq === -1) {
      continue;
    }
    if (trimmed.slice(0, eq) === "DATABASE_URL") {
      const value = trimmed.slice(eq + 1);
      process.env.DATABASE_URL = value;
      return value;
    }
  }
  throw new Error("DATABASE_URL is missing from apps/api/.env");
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type Fixture = {
  orgId: string;
  projectId: string;
  userId: string;
  taskIds: string[];
};

async function seedTimerFixture(prisma: PrismaClient, label: string): Promise<Fixture> {
  const orgId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const listId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const taskIds = [crypto.randomUUID(), crypto.randomUUID()];
  await prisma.organization.create({
    data: { id: orgId, name: `Timer ${label}`, slug: `timer-${label}-${orgId.slice(0, 8)}` },
  });
  await prisma.user.create({
    data: {
      id: userId,
      email: `timer-${label}-${userId.slice(0, 8)}@example.test`,
      name: `Timer ${label}`,
    },
  });
  await prisma.project.create({
    data: { id: projectId, orgId, name: `Timer ${label}` },
  });
  await prisma.stage.create({
    data: { id: listId, orgId, projectId, name: "To do", position: 0 },
  });
  const taskListId = crypto.randomUUID();
  await prisma.taskList.create({
    data: { id: taskListId, orgId, projectId, name: "General", position: 0 },
  });
  await prisma.task.createMany({
    data: taskIds.map((id, position) => ({
      id,
      orgId,
      projectId,
      stageId: listId,
      taskListId,
      number: position + 1,
      title: `T${position}`,
      position,
    })),
  });
  return { orgId, projectId, userId, taskIds };
}

function delayFindRunning(inner: TimeRepository, ms: number): TimeRepository {
  return {
    ...inner,
    async findRunningTimer(orgId, userId) {
      await sleep(ms);
      return inner.findRunningTimer(orgId, userId);
    },
  };
}

describe("time_entries_one_running_timer concurrency", () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    loadDatabaseUrl();
    prisma = new PrismaClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it(
    "rejects a second concurrent insert with P2002 mapped as TIME_TIMER_ALREADY_RUNNING and keeps one running row",
    async () => {
      const fixture = await seedTimerFixture(prisma, "race");
      try {
        const delayed = delayFindRunning(createPrismaTimeRepository(prisma), 80);
        const service = new TimeService(delayed, { now: () => new Date("2026-09-16T12:00:00.000Z") });
        const actor = {
          orgId: fixture.orgId,
          projectId: fixture.projectId,
          userId: fixture.userId,
          role: "admin" as const,
        };

        const results = await Promise.allSettled([
          service.startTimer(actor, fixture.taskIds[0], {}),
          service.startTimer(actor, fixture.taskIds[1], {}),
        ]);

        const fulfilled = results.filter((row) => row.status === "fulfilled");
        const rejected = results.filter((row) => row.status === "rejected");
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toMatchObject({
          status: "rejected",
          reason: expect.objectContaining({
            code: ErrorCode.TIME_TIMER_ALREADY_RUNNING,
            statusCode: 409,
          }),
        });

        const running = await prisma.timeEntry.findMany({
          where: { orgId: fixture.orgId, userId: fixture.userId, endedAt: null },
        });
        expect(running).toHaveLength(1);
      } finally {
        await prisma.organization.delete({ where: { id: fixture.orgId } }).catch(() => undefined);
        await prisma.user.delete({ where: { id: fixture.userId } }).catch(() => undefined);
      }
    },
    20_000,
  );

  it(
    "surfaces P2002 from two parallel prisma inserts against the unique index",
    async () => {
      const fixture = await seedTimerFixture(prisma, "p2002");
      try {
        const startedAt = new Date("2026-09-16T12:00:00.000Z");
        const results = await Promise.allSettled([
          prisma.timeEntry.create({
            data: {
              orgId: fixture.orgId,
              projectId: fixture.projectId,
              taskId: fixture.taskIds[0],
              userId: fixture.userId,
              startedAt,
              endedAt: null,
              source: "timer",
            },
          }),
          prisma.timeEntry.create({
            data: {
              orgId: fixture.orgId,
              projectId: fixture.projectId,
              taskId: fixture.taskIds[1],
              userId: fixture.userId,
              startedAt,
              endedAt: null,
              source: "timer",
            },
          }),
        ]);

        const fulfilled = results.filter((row) => row.status === "fulfilled");
        const rejected = results.filter((row) => row.status === "rejected");
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].status).toBe("rejected");
        if (rejected[0].status === "rejected") {
          expect(isRunningTimerConflict(rejected[0].reason)).toBe(true);
        }

        const running = await prisma.timeEntry.count({
          where: { orgId: fixture.orgId, userId: fixture.userId, endedAt: null },
        });
        expect(running).toBe(1);
      } finally {
        await prisma.organization.delete({ where: { id: fixture.orgId } }).catch(() => undefined);
        await prisma.user.delete({ where: { id: fixture.userId } }).catch(() => undefined);
      }
    },
    20_000,
  );
});
