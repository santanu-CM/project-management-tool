import type { OrgRole } from "@prisma/client";
import { AppError, ErrorCode } from "../../errors.js";
import { systemClock, type Clock } from "../../lib/crypto.js";
import type { ProjectsRepository } from "../projects/projects.repository.js";
import type { OverviewRepository } from "./overview.repository.js";

const TIME_LOGGED_TOP_N = 8;
const TIMESHEET_WINDOW_DAYS = 30;

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canSeeAllTimesheets(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

function encodeActivityCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, "utf8").toString("base64url");
}

function decodeActivityCursor(cursor: string): { createdAt: Date; id: string } {
  let raw: string;
  try {
    raw = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid activities cursor", 400);
  }
  const sep = raw.lastIndexOf("|");
  if (sep <= 0) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid activities cursor", 400);
  }
  const createdAtIso = raw.slice(0, sep);
  const id = raw.slice(sep + 1);
  const createdAt = new Date(createdAtIso);
  if (!id || Number.isNaN(createdAt.getTime())) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid activities cursor", 400);
  }
  return { createdAt, id };
}

function windowStartUtc(todayYmd: string): Date {
  const end = new Date(`${todayYmd}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() - (TIMESHEET_WINDOW_DAYS - 1));
  return end;
}

function collapseTopN(
  rows: { userId: string | null; name: string; durationSeconds: number }[],
  topN: number,
) {
  if (rows.length <= topN) {
    return rows.map((row) => ({
      userId: row.userId,
      name: row.name,
      durationSeconds: row.durationSeconds,
    }));
  }
  const head = rows.slice(0, topN);
  const otherSeconds = rows.slice(topN).reduce((sum, row) => sum + row.durationSeconds, 0);
  return [
    ...head.map((row) => ({
      userId: row.userId,
      name: row.name,
      durationSeconds: row.durationSeconds,
    })),
    { userId: null, name: "Other", durationSeconds: otherSeconds },
  ];
}

export class OverviewService {
  constructor(
    private readonly overviewRepo: OverviewRepository,
    private readonly projectsRepo: ProjectsRepository,
    private readonly clock: Clock = systemClock,
  ) {}

  async getSummary(input: {
    orgId: string;
    projectId: string;
    userId: string;
    role: OrgRole;
    today: string;
  }) {
    await this.requireVisibleProject(input);

    const totals = await this.overviewRepo.countTaskTotals(input.orgId, input.projectId);
    await this.overviewRepo.upsertDailyStat({
      orgId: input.orgId,
      projectId: input.projectId,
      // Snapshot date is the server's UTC day (same as the job-service nightly
      // upsert). The client-supplied `today` only drives the due-date buckets;
      // using it here would let any reader write burnup rows for arbitrary dates.
      statDate: this.clock.now().toISOString().slice(0, 10),
      totalTasks: totals.totalTasks,
      completedTasks: totals.completedTasks,
    });

    const [dueBuckets, timeRows, burnupPoints, timesheetsMy, timesheetsAll] = await Promise.all([
      this.overviewRepo.countDueBuckets(input.orgId, input.projectId, input.today),
      this.overviewRepo.sumTimeLoggedByAssignee(input.orgId, input.projectId),
      this.overviewRepo.listBurnupPoints(input.orgId, input.projectId),
      this.overviewRepo.sumTimesheets({
        orgId: input.orgId,
        projectId: input.projectId,
        userId: input.userId,
        windowStart: windowStartUtc(input.today),
      }),
      canSeeAllTimesheets(input.role)
        ? this.overviewRepo.sumTimesheets({
            orgId: input.orgId,
            projectId: input.projectId,
            windowStart: windowStartUtc(input.today),
          })
        : Promise.resolve(null),
    ]);

    return {
      dueBuckets,
      timeLoggedByAssignee: collapseTopN(timeRows, TIME_LOGGED_TOP_N),
      timesheets: {
        windowDays: TIMESHEET_WINDOW_DAYS,
        my: timesheetsMy,
        all: timesheetsAll,
        canViewAll: canSeeAllTimesheets(input.role),
      },
      burnup: {
        points: burnupPoints,
        trackingStartedAt: burnupPoints[0]?.date ?? null,
        ready: burnupPoints.length >= 2,
      },
    };
  }

  async listActivities(input: {
    orgId: string;
    projectId: string;
    userId: string;
    role: OrgRole;
    limit: number;
    cursor?: string;
    q?: string;
    from?: string;
    to?: string;
  }) {
    await this.requireVisibleProject(input);

    const decoded = input.cursor ? decodeActivityCursor(input.cursor) : null;
    const rows = await this.overviewRepo.listProjectActivities({
      orgId: input.orgId,
      projectId: input.projectId,
      limit: input.limit + 1,
      cursorCreatedAt: decoded?.createdAt,
      cursorId: decoded?.id,
      q: input.q,
      from: input.from,
      to: input.to,
    });

    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeActivityCursor(last.createdAt, last.id) : null;

    return {
      activities: page.map((row) => ({
        id: row.id,
        orgId: row.orgId,
        taskId: row.taskId,
        taskTitle: row.taskTitle,
        taskNumber: row.taskNumber,
        actorUserId: row.actorUserId,
        actorName: row.actorName,
        actorEmail: row.actorEmail,
        action: row.action,
        createdAt: row.createdAt.toISOString(),
        metadata: row.metadata,
      })),
      nextCursor,
    };
  }

  private async requireVisibleProject(input: {
    orgId: string;
    projectId: string;
    userId: string;
    role: OrgRole;
  }) {
    const project = await this.projectsRepo.findProject(input.orgId, input.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    if (canSeeAllProjects(input.role)) {
      return project;
    }
    const membership = await this.projectsRepo.findProjectMember(
      input.orgId,
      input.projectId,
      input.userId,
    );
    if (!membership) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    return project;
  }
}
