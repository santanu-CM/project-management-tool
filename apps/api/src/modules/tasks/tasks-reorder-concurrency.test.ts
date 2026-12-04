import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { compactMove, resolveMoveIndex } from "./tasks.order.js";
import { createPrismaTasksRepository } from "./tasks.repository.js";

function loadDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }
  const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (!existsSync(envPath)) {
    throw new Error(`DATABASE_URL is required for reorder concurrency tests (${envPath} missing)`);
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

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function lockListTasks(
  tx: { $queryRaw: PrismaClient["$queryRaw"] },
  orgId: string,
  taskListId: string,
  stageId: string,
) {
  await tx.$queryRaw`
    SELECT id FROM tasks
    WHERE org_id = ${orgId}::uuid
      AND task_list_id = ${taskListId}::uuid
      AND stage_id = ${stageId}::uuid
      AND deleted_at IS NULL
    ORDER BY position ASC, id ASC
    FOR UPDATE
  `;
}

type Fixture = {
  orgId: string;
  projectId: string;
  listId: string;
  taskListId: string;
  taskIds: string[];
};

async function seedList(prisma: PrismaClient, label: string, count = 4): Promise<Fixture> {
  const orgId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const listId = crypto.randomUUID();
  const taskListId = crypto.randomUUID();
  const taskIds = Array.from({ length: count }, () => crypto.randomUUID());
  await prisma.organization.create({
    data: { id: orgId, name: `Lock ${label}`, slug: `lock-${label}-${orgId.slice(0, 8)}` },
  });
  await prisma.project.create({
    data: { id: projectId, orgId, name: `Lock ${label}` },
  });
  await prisma.stage.create({
    data: { id: listId, orgId, projectId, name: "To do", position: 0 },
  });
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
  return { orgId, projectId, listId, taskListId, taskIds };
}

async function positions(prisma: PrismaClient, listId: string, taskListId: string) {
  const rows = await prisma.task.findMany({
    where: { stageId: listId, taskListId, deletedAt: null },
    select: { id: true, position: true },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  });
  return rows;
}

describe("task reorder FOR UPDATE concurrency (anchor move contract)", () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    loadDatabaseUrl();
    prisma = new PrismaClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it(
    "holds a second overlapping transaction on FOR UPDATE until the first commits, then both compact without duplicate positions",
    async () => {
      const fixture = await seedList(prisma, "overlap");
      try {
        const releaseFirst = deferred();
        const firstLocked = deferred();
        let secondAcquiredAt: number | undefined;

        const first = prisma.$transaction(
          async (tx) => {
            await lockListTasks(tx, fixture.orgId, fixture.taskListId, fixture.listId);
            firstLocked.resolve();
            await releaseFirst.promise;
            const destRows = await tx.task.findMany({
              where: {
                orgId: fixture.orgId,
                projectId: fixture.projectId,
                taskListId: fixture.taskListId,
                stageId: fixture.listId,
                deletedAt: null,
              },
              select: { id: true },
              orderBy: [{ position: "asc" }, { id: "asc" }],
            });
            const ids = destRows.map((row) => row.id);
            const index = resolveMoveIndex(ids, fixture.taskIds[0], { place: "end" });
            const destIds = compactMove(ids, fixture.taskIds[0], index);
            await Promise.all(
              destIds.map((id, position) => tx.task.update({ where: { id }, data: { position } })),
            );
          },
          { timeout: 15_000 },
        );

        await firstLocked.promise;

        const secondStartedAt = Date.now();
        const second = prisma.$transaction(
          async (tx) => {
            await lockListTasks(tx, fixture.orgId, fixture.taskListId, fixture.listId);
            secondAcquiredAt = Date.now();
            const destRows = await tx.task.findMany({
              where: {
                orgId: fixture.orgId,
                projectId: fixture.projectId,
                taskListId: fixture.taskListId,
                stageId: fixture.listId,
                deletedAt: null,
              },
              select: { id: true },
              orderBy: [{ position: "asc" }, { id: "asc" }],
            });
            const ids = destRows.map((row) => row.id);
            const index = resolveMoveIndex(ids, fixture.taskIds[3], { afterTaskId: null });
            const destIds = compactMove(ids, fixture.taskIds[3], index);
            await Promise.all(
              destIds.map((id, position) => tx.task.update({ where: { id }, data: { position } })),
            );
          },
          { timeout: 15_000 },
        );

        await sleep(250);
        expect(secondAcquiredAt).toBeUndefined();

        releaseFirst.resolve();
        await Promise.all([first, second]);

        expect(secondAcquiredAt).toBeDefined();
        expect(secondAcquiredAt! - secondStartedAt).toBeGreaterThanOrEqual(200);

        const rows = await positions(prisma, fixture.listId, fixture.taskListId);
        expect(rows.map((row) => row.position)).toEqual([0, 1, 2, 3]);
        expect(new Set(rows.map((row) => row.id)).size).toBe(4);
        expect(rows.map((row) => row.id).sort()).toEqual([...fixture.taskIds].sort());
      } finally {
        await prisma.organization.delete({ where: { id: fixture.orgId } }).catch(() => undefined);
      }
    },
    20_000,
  );

  it(
    "serializes two concurrent repository moveTask calls (anchor contract) without corrupting compact positions",
    async () => {
      const fixture = await seedList(prisma, "repo");
      try {
        const repo = createPrismaTasksRepository(prisma);
        const now = new Date("2026-09-14T12:00:00.000Z");

        await Promise.all([
          repo.moveTask({
            orgId: fixture.orgId,
            projectId: fixture.projectId,
            taskId: fixture.taskIds[0],
            destStageId: fixture.listId,
            placement: { place: "end" },
            now,
          }),
          repo.moveTask({
            orgId: fixture.orgId,
            projectId: fixture.projectId,
            taskId: fixture.taskIds[3],
            destStageId: fixture.listId,
            placement: { afterTaskId: null },
            now,
          }),
        ]);

        const rows = await positions(prisma, fixture.listId, fixture.taskListId);
        expect(rows.map((row) => row.position)).toEqual([0, 1, 2, 3]);
        expect(new Set(rows.map((row) => row.id)).size).toBe(4);
        expect(rows.map((row) => row.id).sort()).toEqual([...fixture.taskIds].sort());
      } finally {
        await prisma.organization.delete({ where: { id: fixture.orgId } }).catch(() => undefined);
      }
    },
    20_000,
  );

  it(
    "concurrent moves from two users on a partially loaded column stay compact (anchor + place:end)",
    async () => {
      // 12 tasks: client would only load a prefix of 3; moves still resolve against the full set.
      const fixture = await seedList(prisma, "partial", 12);
      try {
        const repo = createPrismaTasksRepository(prisma);
        const now = new Date("2026-09-14T12:00:00.000Z");
        const loadedPrefix = fixture.taskIds.slice(0, 3);

        const prefixPage = await repo.listBoardColumnTasks(fixture.orgId, fixture.projectId, {
          stageId: fixture.listId,
          taskListId: fixture.taskListId,
          limit: 3,
          offset: 0,
        });
        expect(prefixPage.total).toBe(12);
        expect(prefixPage.rows.map((row) => row.id)).toEqual(loadedPrefix);

        await Promise.all([
          // User A: reorder within the loaded prefix via afterTaskId of a loaded neighbor.
          repo.moveTask({
            orgId: fixture.orgId,
            projectId: fixture.projectId,
            taskId: loadedPrefix[2],
            destStageId: fixture.listId,
            placement: { afterTaskId: loadedPrefix[0] },
            now,
          }),
          // User B: drop at true end while hasMore would be true on the client.
          repo.moveTask({
            orgId: fixture.orgId,
            projectId: fixture.projectId,
            taskId: loadedPrefix[1],
            destStageId: fixture.listId,
            placement: { place: "end" },
            now,
          }),
        ]);

        const rows = await positions(prisma, fixture.listId, fixture.taskListId);
        expect(rows.map((row) => row.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
        expect(new Set(rows.map((row) => row.id)).size).toBe(12);
        expect(rows.map((row) => row.id).sort()).toEqual([...fixture.taskIds].sort());
        // Whichever commit won the race for place:end, that task is at the true end.
        expect([loadedPrefix[1], loadedPrefix[2]]).toContain(rows.at(-1)?.id);
      } finally {
        await prisma.organization.delete({ where: { id: fixture.orgId } }).catch(() => undefined);
      }
    },
    20_000,
  );

  it(
    "listBoardColumnTasks (load-more) during an in-flight FOR UPDATE move does not leave duplicate positions",
    async () => {
      const fixture = await seedList(prisma, "loadmore", 10);
      try {
        const repo = createPrismaTasksRepository(prisma);
        const releaseMove = deferred();
        const moveLocked = deferred();

        const moveTx = prisma.$transaction(
          async (tx) => {
            await lockListTasks(tx, fixture.orgId, fixture.taskListId, fixture.listId);
            moveLocked.resolve();
            await releaseMove.promise;
            const destRows = await tx.task.findMany({
              where: {
                orgId: fixture.orgId,
                projectId: fixture.projectId,
                taskListId: fixture.taskListId,
                stageId: fixture.listId,
                deletedAt: null,
              },
              select: { id: true },
              orderBy: [{ position: "asc" }, { id: "asc" }],
            });
            const ids = destRows.map((row) => row.id);
            const index = resolveMoveIndex(ids, fixture.taskIds[0], { place: "end" });
            const destIds = compactMove(ids, fixture.taskIds[0], index);
            await Promise.all(
              destIds.map((id, position) => tx.task.update({ where: { id }, data: { position } })),
            );
          },
          { timeout: 15_000 },
        );

        await moveLocked.promise;

        // Load-more while the move still holds the row locks - must not corrupt; after commit, compact.
        const midPage = await repo.listBoardColumnTasks(fixture.orgId, fixture.projectId, {
          stageId: fixture.listId,
          taskListId: fixture.taskListId,
          limit: 3,
          offset: 3,
        });
        expect(midPage.total).toBe(10);
        expect(midPage.rows.length).toBe(3);

        releaseMove.resolve();
        await moveTx;

        const rows = await positions(prisma, fixture.listId, fixture.taskListId);
        expect(rows.map((row) => row.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(rows.at(-1)?.id).toBe(fixture.taskIds[0]);
        expect(new Set(rows.map((row) => row.id)).size).toBe(10);
      } finally {
        await prisma.organization.delete({ where: { id: fixture.orgId } }).catch(() => undefined);
      }
    },
    20_000,
  );
});
