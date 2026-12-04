import { describe, expect, it } from "vitest";
import type { OrgRole, TimeEntrySource } from "@prisma/client";
import { Prisma as PrismaNS } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { isRunningTimerConflict, RUNNING_TIMER_INDEX, type MemberRef, type ProjectRef, type TaskRef, type TimeEntryRecord, type TimeRepository } from "./time.repository.js";
import { durationSecondsBetween, TimeService } from "./time.service.js";
import { AuditAction, createMemoryAudits, type AuditWriteInput } from "../../lib/audit.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const HIDDEN_PROJECT = "00000000-0000-4000-8000-000000000023";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const CLIENT = "00000000-0000-4000-8000-000000000007";
const TASK = "00000000-0000-4000-8000-000000000041";
const TASK_B = "00000000-0000-4000-8000-000000000044";
const NOW = new Date("2026-09-16T12:00:00.000Z");

class FakeRepo implements TimeRepository {
  projects: ProjectRef[] = [{ id: PROJECT, orgId: ORG }];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [
    { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" },
    { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" },
    { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" },
  ];
  tasks: TaskRef[] = [
    { id: TASK, orgId: ORG, projectId: PROJECT },
    { id: TASK_B, orgId: ORG, projectId: PROJECT },
  ];
  entries: TimeEntryRecord[] = [];
  seq = 0;
  createRunningCalls = 0;
  throwOnCreate: unknown = null;
  audits = createMemoryAudits();

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null> {
    const row = this.projectMembers.find(
      (member) => member.orgId === orgId && member.projectId === projectId && member.userId === userId,
    );
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findTask(orgId: string, projectId: string, taskId: string) {
    return this.tasks.find((row) => row.id === taskId && row.orgId === orgId && row.projectId === projectId) ?? null;
  }
  async findRunningTimer(orgId: string, userId: string) {
    return this.entries.find((row) => row.orgId === orgId && row.userId === userId && row.endedAt === null) ?? null;
  }
  async findTimeEntry(orgId: string, taskId: string, entryId: string) {
    return this.entries.find((row) => row.id === entryId && row.orgId === orgId && row.taskId === taskId) ?? null;
  }
  async listTaskEntries(orgId: string, taskId: string) {
    return this.entries
      .filter((row) => row.orgId === orgId && row.taskId === taskId)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || b.id.localeCompare(a.id));
  }
  async listProjectEntries(orgId: string, projectId: string, userId?: string) {
    return this.entries
      .filter((row) => row.orgId === orgId && row.projectId === projectId && (!userId || row.userId === userId))
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || b.id.localeCompare(a.id));
  }
  async createRunningTimer(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    userId: string;
    startedAt: Date;
    billable: boolean;
  }) {
    this.createRunningCalls += 1;
    if (this.throwOnCreate) {
      throw this.throwOnCreate;
    }
    return this.push({
      ...input,
      endedAt: null,
      durationSeconds: null,
      source: "timer",
    });
  }
  async stopRunningTimer(input: {
    orgId: string;
    userId: string;
    endedAt: Date;
    durationSeconds: number;
    audit?: AuditWriteInput;
  }) {
    const row = await this.findRunningTimer(input.orgId, input.userId);
    if (!row) {
      return null;
    }
    row.endedAt = input.endedAt;
    row.durationSeconds = input.durationSeconds;
    row.updatedAt = input.endedAt;
    if (input.audit) {
      await this.audits.write({
        ...input.audit,
        resourceId: row.id,
        taskId: row.taskId,
        metadata: {
          ...(input.audit.metadata ?? {}),
          timeEntryId: row.id,
          durationSeconds: row.durationSeconds,
        },
      });
    }
    return row;
  }
  async createManualEntry(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    userId: string;
    startedAt: Date;
    endedAt: Date;
    durationSeconds: number;
    billable: boolean;
    audit?: AuditWriteInput;
  }) {
    const { audit, ...data } = input;
    const row = this.push({
      ...data,
      source: "manual",
    });
    if (audit) {
      await this.audits.write({
        ...audit,
        resourceId: row.id,
        taskId: row.taskId,
        metadata: {
          ...(audit.metadata ?? {}),
          timeEntryId: row.id,
          durationSeconds: row.durationSeconds,
        },
      });
    }
    return row;
  }
  async deleteTimeEntry(orgId: string, taskId: string, entryId: string, audit?: AuditWriteInput) {
    const index = this.entries.findIndex(
      (row) => row.id === entryId && row.orgId === orgId && row.taskId === taskId,
    );
    if (index < 0) {
      return false;
    }
    this.entries.splice(index, 1);
    if (audit) {
      await this.audits.write(audit);
    }
    return true;
  }
  async writeAuditLog(input: AuditWriteInput) {
    await this.audits.write(input);
  }

  push(input: {
    orgId: string;
    projectId: string;
    taskId: string;
    userId: string;
    startedAt: Date;
    endedAt: Date | null;
    durationSeconds: number | null;
    billable: boolean;
    source: TimeEntrySource;
  }): TimeEntryRecord {
    const row: TimeEntryRecord = {
      id: `00000000-0000-4000-8000-0000000002${String(++this.seq).padStart(2, "0")}`,
      orgId: input.orgId,
      projectId: input.projectId,
      taskId: input.taskId,
      userId: input.userId,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      durationSeconds: input.durationSeconds,
      billable: input.billable,
      source: input.source,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.entries.push(row);
    return row;
  }
}

function p2002Timer() {
  return new PrismaNS.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "6.0.0",
    meta: { modelName: "TimeEntry", target: RUNNING_TIMER_INDEX },
  });
}

function svc(repo = new FakeRepo(), now = NOW) {
  return { repo, service: new TimeService(repo, { now: () => now }) };
}

const admin = { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" as const };
const member = { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" as const };
const client = { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" as const };

describe("TimeService", () => {
  it("starts a timer with billable default true and source timer", async () => {
    const { service } = svc();
    const row = await service.startTimer(member, TASK, {});
    expect(row.userId).toBe(MEMBER);
    expect(row.taskId).toBe(TASK);
    expect(row.endedAt).toBeNull();
    expect(row.durationSeconds).toBeNull();
    expect(row.billable).toBe(true);
    expect(row.source).toBe("timer");
    expect(row.startedAt).toBe("2026-09-16T12:00:00.000Z");
  });

  it("pre-checks a second start and does not insert", async () => {
    const { repo, service } = svc();
    await service.startTimer(member, TASK, {});
    await expect(service.startTimer(member, TASK_B, {})).rejects.toMatchObject({
      code: ErrorCode.TIME_TIMER_ALREADY_RUNNING,
      statusCode: 409,
    });
    expect(repo.createRunningCalls).toBe(1);
    expect(repo.entries.filter((row) => row.endedAt === null)).toHaveLength(1);
  });

  it("maps P2002 on createRunningTimer to TIME_TIMER_ALREADY_RUNNING", async () => {
    const { repo, service } = svc();
    repo.throwOnCreate = p2002Timer();
    await expect(service.startTimer(member, TASK, {})).rejects.toMatchObject({
      code: ErrorCode.TIME_TIMER_ALREADY_RUNNING,
      statusCode: 409,
    });
  });

  it("stops a timer and derives durationSeconds including zero", async () => {
    const { repo, service } = svc();
    await service.startTimer(member, TASK, {});
    expect(repo.audits.rows).toHaveLength(0);
    const stopped = await service.stopRunningTimer(member);
    expect(stopped.endedAt).toBe("2026-09-16T12:00:00.000Z");
    expect(stopped.durationSeconds).toBe(0);
    expect(stopped.source).toBe("timer");
    expect(repo.audits.rows).toHaveLength(1);
    expect(repo.audits.rows[0]?.action).toBe(AuditAction.TIME_ENTRY_CREATED);
  });

  it("returns TIME_TIMER_NOT_RUNNING when nothing is running", async () => {
    const { service } = svc();
    await expect(service.stopRunningTimer(member)).rejects.toMatchObject({
      code: ErrorCode.TIME_TIMER_NOT_RUNNING,
      statusCode: 409,
    });
  });

  it("creates a manual entry with derived duration and default billable", async () => {
    const { repo, service } = svc();
    const row = await service.createManualEntry(member, TASK, {
      startedAt: new Date("2026-09-16T09:00:00.000Z"),
      endedAt: new Date("2026-09-16T10:30:00.000Z"),
    });
    expect(row.source).toBe("manual");
    expect(row.durationSeconds).toBe(5400);
    expect(row.billable).toBe(true);
    expect(repo.audits.rows[0]?.action).toBe(AuditAction.TIME_ENTRY_CREATED);
    expect(repo.audits.rows[0]?.metadata).toMatchObject({ durationSeconds: 5400 });
  });

  it("rejects a manual range where end is not after start", async () => {
    const { service } = svc();
    await expect(
      service.createManualEntry(member, TASK, {
        startedAt: new Date("2026-09-16T10:00:00.000Z"),
        endedAt: new Date("2026-09-16T10:00:00.000Z"),
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.TIME_ENTRY_INVALID_RANGE,
      statusCode: 400,
    });
  });

  it("forbids a client from starting a timer", async () => {
    const { service } = svc();
    await expect(service.startTimer(client, TASK, {})).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
      statusCode: 403,
    });
  });

  it("lets a client list everyone's time on a visible task", async () => {
    const { repo, service } = svc();
    await service.createManualEntry(admin, TASK, {
      startedAt: new Date("2026-09-16T09:00:00.000Z"),
      endedAt: new Date("2026-09-16T09:15:00.000Z"),
    });
    await repo.push({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      userId: MEMBER,
      startedAt: new Date("2026-09-16T11:00:00.000Z"),
      endedAt: new Date("2026-09-16T11:10:00.000Z"),
      durationSeconds: 600,
      billable: true,
      source: "manual",
    });
    const rows = await service.listTaskEntries(client, TASK);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.userId).sort()).toEqual([ADMIN, MEMBER].sort());
  });

  it("forbids a member from deleting another user's entry", async () => {
    const { repo, service } = svc();
    const row = await repo.push({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      userId: ADMIN,
      startedAt: new Date("2026-09-16T09:00:00.000Z"),
      endedAt: new Date("2026-09-16T09:15:00.000Z"),
      durationSeconds: 900,
      billable: true,
      source: "manual",
    });
    await expect(service.deleteTimeEntry(member, TASK, row.id)).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
      statusCode: 403,
    });
  });

  it("lets an admin delete another user's entry", async () => {
    const { repo, service } = svc();
    const row = await repo.push({
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      userId: MEMBER,
      startedAt: new Date("2026-09-16T09:00:00.000Z"),
      endedAt: new Date("2026-09-16T09:15:00.000Z"),
      durationSeconds: 900,
      billable: true,
      source: "manual",
    });
    await expect(service.deleteTimeEntry(admin, TASK, row.id)).resolves.toEqual({ id: row.id });
    expect(await repo.listTaskEntries(ORG, TASK)).toHaveLength(0);
  });

  it("hides an unassigned project from a client", async () => {
    const { repo, service } = svc();
    repo.projects.push({ id: HIDDEN_PROJECT, orgId: ORG });
    repo.tasks.push({ id: "00000000-0000-4000-8000-000000000048", orgId: ORG, projectId: HIDDEN_PROJECT });
    await expect(
      service.listTaskEntries({ ...client, projectId: HIDDEN_PROJECT }, "00000000-0000-4000-8000-000000000048"),
    ).rejects.toMatchObject({
      code: ErrorCode.PROJECT_NOT_FOUND,
      statusCode: 404,
    });
  });

  it("filters project time entries by userId without leaking other users", async () => {
    const { service } = svc();
    await service.createManualEntry(admin, TASK, {
      startedAt: new Date("2026-09-16T09:00:00.000Z"),
      endedAt: new Date("2026-09-16T09:10:00.000Z"),
    });
    await service.createManualEntry(member, TASK, {
      startedAt: new Date("2026-09-16T10:00:00.000Z"),
      endedAt: new Date("2026-09-16T10:10:00.000Z"),
    });
    const rows = await service.listProjectEntries(admin, MEMBER);
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(MEMBER);
  });

  it("returns TIME_ENTRY_NOT_FOUND for an unknown entry on a visible task", async () => {
    const { service } = svc();
    await expect(service.deleteTimeEntry(admin, TASK, "00000000-0000-4000-8000-000000000099")).rejects.toMatchObject({
      code: ErrorCode.TIME_ENTRY_NOT_FOUND,
      statusCode: 404,
    });
  });
});

describe("isRunningTimerConflict", () => {
  it("detects P2002 on time_entries_one_running_timer", () => {
    expect(isRunningTimerConflict(p2002Timer())).toBe(true);
    expect(isRunningTimerConflict(new Error("nope"))).toBe(false);
  });

  it("detects Prisma's live P2002 target fields user_id + org_id", () => {
    const error = new PrismaNS.PrismaClientKnownRequestError(
      "Unique constraint failed on the fields: (`user_id`,`org_id`)",
      {
        code: "P2002",
        clientVersion: "6.0.0",
        meta: { modelName: "TimeEntry", target: ["user_id", "org_id"] },
      },
    );
    expect(isRunningTimerConflict(error)).toBe(true);
  });
});

describe("durationSecondsBetween", () => {
  it("floors to whole seconds", () => {
    expect(
      durationSecondsBetween(new Date("2026-09-16T10:00:00.000Z"), new Date("2026-09-16T10:00:01.900Z")),
    ).toBe(1);
  });
});
