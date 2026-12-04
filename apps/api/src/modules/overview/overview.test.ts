import { describe, expect, it } from "vitest";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type {
  ProjectMemberRecord,
  ProjectRecord,
  ProjectsRepository,
} from "../projects/projects.repository.js";
import type {
  BurnupPoint,
  DueBuckets,
  OverviewRepository,
  ProjectActivityRecord,
  TimeLoggedByAssigneeRow,
  TimesheetBuckets,
} from "./overview.repository.js";
import { OverviewService } from "./overview.service.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const CLIENT = "00000000-0000-4000-8000-000000000005";
const OUTSIDER = "00000000-0000-4000-8000-000000000004";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const NOW = new Date("2026-09-25T12:00:00.000Z");

function projectRow(): ProjectRecord {
  return {
    id: PROJECT,
    orgId: ORG,
    name: "Alpha",
    description: "",
    managerUserId: null,
    categoryId: null,
    statusId: null,
    startDate: null,
    endDate: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    manager: null,
    category: null,
    status: null,
  };
}

class FakeProjectsRepo implements Partial<ProjectsRepository> {
  projects: ProjectRecord[] = [projectRow()];
  members: ProjectMemberRecord[] = [
    {
      orgId: ORG,
      projectId: PROJECT,
      userId: MEMBER,
      role: "member",
      email: "m@example.com",
      name: "Member",
    },
    {
      orgId: ORG,
      projectId: PROJECT,
      userId: CLIENT,
      role: "client",
      email: "c@example.com",
      name: "Client",
    },
  ];

  async findProject(orgId: string, projectId: string) {
    return (
      this.projects.find((row) => row.id === projectId && row.orgId === orgId && !row.deletedAt) ??
      null
    );
  }

  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.members.find(
      (m) => m.orgId === orgId && m.projectId === projectId && m.userId === userId,
    );
    return row
      ? { orgId: row.orgId, projectId: row.projectId, userId: row.userId, role: row.role }
      : null;
  }
}

class FakeOverviewRepo implements OverviewRepository {
  upserts: { orgId: string; projectId: string; statDate: string; totalTasks: number; completedTasks: number }[] =
    [];
  burnup: BurnupPoint[] = [];
  due: DueBuckets = { overdue: 1, dueToday: 2, upcoming: 3, noDate: 4 };
  timeByAssignee: TimeLoggedByAssigneeRow[] = [
    { userId: "u1", name: "A", durationSeconds: 100 },
    { userId: "u2", name: "B", durationSeconds: 50 },
  ];
  activities: ProjectActivityRecord[] = [];

  async countTaskTotals() {
    return { totalTasks: 10, completedTasks: 4 };
  }

  async upsertDailyStat(input: {
    orgId: string;
    projectId: string;
    statDate: string;
    totalTasks: number;
    completedTasks: number;
  }) {
    this.upserts.push(input);
    const existing = this.burnup.find((p) => p.date === input.statDate);
    if (existing) {
      existing.totalTasks = input.totalTasks;
      existing.completedTasks = input.completedTasks;
    } else {
      this.burnup.push({
        date: input.statDate,
        totalTasks: input.totalTasks,
        completedTasks: input.completedTasks,
      });
    }
  }

  async listBurnupPoints() {
    return [...this.burnup].sort((a, b) => a.date.localeCompare(b.date));
  }

  async countDueBuckets() {
    return this.due;
  }

  async sumTimeLoggedByAssignee() {
    return this.timeByAssignee;
  }

  async sumTimesheets(input: {
    orgId: string;
    projectId: string;
    userId?: string;
    windowStart: Date;
  }): Promise<TimesheetBuckets> {
    void input.windowStart;
    if (input.userId) {
      return { billableSeconds: 30, nonBillableSeconds: 10 };
    }
    return { billableSeconds: 90, nonBillableSeconds: 20 };
  }

  async listProjectActivities(input: {
    orgId: string;
    projectId: string;
    limit: number;
    cursorCreatedAt?: Date;
    cursorId?: string;
    q?: string;
    from?: string;
    to?: string;
  }) {
    let rows = this.activities.filter((a) => a.orgId === input.orgId);
    if (input.from) {
      const from = new Date(`${input.from}T00:00:00.000Z`);
      rows = rows.filter((row) => row.createdAt >= from);
    }
    if (input.to) {
      const exclusive = new Date(`${input.to}T00:00:00.000Z`);
      exclusive.setUTCDate(exclusive.getUTCDate() + 1);
      rows = rows.filter((row) => row.createdAt < exclusive);
    }
    const q = input.q?.trim().toLowerCase() ?? "";
    if (q) {
      const numberMatch = /^#?(\d+)$/.exec(q);
      rows = rows.filter((row) => {
        if (numberMatch && row.taskNumber === Number(numberMatch[1])) {
          return true;
        }
        return (
          (row.taskTitle ?? "").toLowerCase().includes(q) ||
          (row.actorName ?? "").toLowerCase().includes(q) ||
          (row.actorEmail ?? "").toLowerCase().includes(q)
        );
      });
    }
    if (input.cursorCreatedAt && input.cursorId) {
      rows = rows.filter(
        (row) =>
          row.createdAt < input.cursorCreatedAt! ||
          (row.createdAt.getTime() === input.cursorCreatedAt!.getTime() &&
            row.id < input.cursorId!),
      );
    }
    return rows
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
      )
      .slice(0, input.limit);
  }
}

describe("OverviewService", () => {
  it("upserts the server-day burnup snapshot and returns summary for visible member", async () => {
    const projects = new FakeProjectsRepo() as unknown as ProjectsRepository;
    const overview = new FakeOverviewRepo();
    const service = new OverviewService(overview, projects, {
      now: () => new Date("2026-09-24T23:30:00.000Z"),
    });

    const data = await service.getSummary({
      orgId: ORG,
      projectId: PROJECT,
      userId: MEMBER,
      role: "member" as OrgRole,
      today: "2026-09-25",
    });

    expect(overview.upserts).toHaveLength(1);
    // Client said 2026-09-25 (ahead of UTC); the snapshot must use the server UTC day.
    expect(overview.upserts[0]?.statDate).toBe("2026-09-24");
    expect(data.dueBuckets.overdue).toBe(1);
    expect(data.timesheets.canViewAll).toBe(true);
    expect(data.timesheets.all?.billableSeconds).toBe(90);
    expect(data.burnup.ready).toBe(false);
  });

  it("hides all-timesheets for client role", async () => {
    const projects = new FakeProjectsRepo() as unknown as ProjectsRepository;
    const overview = new FakeOverviewRepo();
    const service = new OverviewService(overview, projects);

    const data = await service.getSummary({
      orgId: ORG,
      projectId: PROJECT,
      userId: CLIENT,
      role: "client",
      today: "2026-09-25",
    });

    expect(data.timesheets.canViewAll).toBe(false);
    expect(data.timesheets.all).toBeNull();
    expect(data.timesheets.my.billableSeconds).toBe(30);
  });

  it("rejects outsider without project membership", async () => {
    const projects = new FakeProjectsRepo() as unknown as ProjectsRepository;
    const overview = new FakeOverviewRepo();
    const service = new OverviewService(overview, projects);

    await expect(
      service.getSummary({
        orgId: ORG,
        projectId: PROJECT,
        userId: OUTSIDER,
        role: "member",
        today: "2026-09-25",
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND });
  });

  it("paginates activities with cursor", async () => {
    const projects = new FakeProjectsRepo() as unknown as ProjectsRepository;
    const overview = new FakeOverviewRepo();
    overview.activities = [
      {
        id: "a3",
        orgId: ORG,
        actorUserId: ADMIN,
        action: "task.created",
        resourceType: "task",
        resourceId: "t1",
        taskId: "t1",
        metadata: {},
        createdAt: new Date("2026-09-25T10:00:00.000Z"),
        actorName: "Admin",
        actorEmail: "a@example.com",
        taskTitle: "One",
        taskNumber: 1,
      },
      {
        id: "a2",
        orgId: ORG,
        actorUserId: ADMIN,
        action: "task.moved",
        resourceType: "task",
        resourceId: "t2",
        taskId: "t2",
        metadata: {},
        createdAt: new Date("2026-09-24T10:00:00.000Z"),
        actorName: "Admin",
        actorEmail: "a@example.com",
        taskTitle: "Two",
        taskNumber: 2,
      },
      {
        id: "a1",
        orgId: ORG,
        actorUserId: MEMBER,
        action: "comment.created",
        resourceType: "comment",
        resourceId: "c1",
        taskId: "t1",
        metadata: {},
        createdAt: new Date("2026-09-23T10:00:00.000Z"),
        actorName: "Member",
        actorEmail: "m@example.com",
        taskTitle: "One",
        taskNumber: 1,
      },
    ];
    const service = new OverviewService(overview, projects);

    const page1 = await service.listActivities({
      orgId: ORG,
      projectId: PROJECT,
      userId: ADMIN,
      role: "admin",
      limit: 2,
    });
    expect(page1.activities).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await service.listActivities({
      orgId: ORG,
      projectId: PROJECT,
      userId: ADMIN,
      role: "admin",
      limit: 2,
      cursor: page1.nextCursor!,
    });
    expect(page2.activities).toHaveLength(1);
    expect(page2.activities[0]?.id).toBe("a1");
    expect(page2.nextCursor).toBeNull();
  });

  it("filters activities by q and date range, and resets paging within the filtered set", async () => {
    const projects = new FakeProjectsRepo() as unknown as ProjectsRepository;
    const overview = new FakeOverviewRepo();
    overview.activities = [
      {
        id: "b1",
        orgId: ORG,
        actorUserId: ADMIN,
        action: "task.created",
        resourceType: "task",
        resourceId: "t9",
        taskId: "t9",
        metadata: {},
        createdAt: new Date("2026-09-25T12:00:00.000Z"),
        actorName: "Admin",
        actorEmail: "a@example.com",
        taskTitle: "Alpha kickoff",
        taskNumber: 9,
      },
      {
        id: "b2",
        orgId: ORG,
        actorUserId: MEMBER,
        action: "comment.created",
        resourceType: "comment",
        resourceId: "c2",
        taskId: "t9",
        metadata: {},
        createdAt: new Date("2026-09-24T12:00:00.000Z"),
        actorName: "Member",
        actorEmail: "m@example.com",
        taskTitle: "Alpha kickoff",
        taskNumber: 9,
      },
      {
        id: "b3",
        orgId: ORG,
        actorUserId: ADMIN,
        action: "task.created",
        resourceType: "task",
        resourceId: "t3",
        taskId: "t3",
        metadata: {},
        createdAt: new Date("2026-09-20T12:00:00.000Z"),
        actorName: "Admin",
        actorEmail: "a@example.com",
        taskTitle: "Other",
        taskNumber: 3,
      },
    ];
    const service = new OverviewService(overview, projects);

    const byNumber = await service.listActivities({
      orgId: ORG,
      projectId: PROJECT,
      userId: ADMIN,
      role: "admin",
      limit: 50,
      q: "#9",
    });
    expect(byNumber.activities.map((row) => row.id)).toEqual(["b1", "b2"]);

    const ranged = await service.listActivities({
      orgId: ORG,
      projectId: PROJECT,
      userId: ADMIN,
      role: "admin",
      limit: 50,
      from: "2026-09-24",
      to: "2026-09-25",
    });
    expect(ranged.activities.map((row) => row.id)).toEqual(["b1", "b2"]);

    const page1 = await service.listActivities({
      orgId: ORG,
      projectId: PROJECT,
      userId: ADMIN,
      role: "admin",
      limit: 1,
      q: "Alpha",
    });
    expect(page1.activities).toHaveLength(1);
    expect(page1.activities[0]?.id).toBe("b1");
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await service.listActivities({
      orgId: ORG,
      projectId: PROJECT,
      userId: ADMIN,
      role: "admin",
      limit: 1,
      q: "Alpha",
      cursor: page1.nextCursor!,
    });
    expect(page2.activities.map((row) => row.id)).toEqual(["b2"]);
  });
});
