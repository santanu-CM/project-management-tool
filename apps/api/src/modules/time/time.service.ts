import type { OrgRole } from "@prisma/client";
import type { Clock } from "../../lib/crypto.js";
import { AppError, ErrorCode } from "../../errors.js";
import { AuditAction } from "../../lib/audit.js";
import { isRunningTimerConflict, type TimeEntryRecord, type TimeRepository } from "./time.repository.js";

export type OrgActor = {
  orgId: string;
  userId: string;
  role: OrgRole;
};

export type ProjectActor = OrgActor & {
  projectId: string;
};

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canWriteTime(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

function canModerateTime(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

export function durationSecondsBetween(startedAt: Date, endedAt: Date): number {
  return Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000);
}

function toPublicEntry(row: TimeEntryRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    taskId: row.taskId,
    userId: row.userId,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    durationSeconds: row.durationSeconds,
    billable: row.billable,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function alreadyRunning(): AppError {
  return new AppError(ErrorCode.TIME_TIMER_ALREADY_RUNNING, "A timer is already running in this organization", 409);
}

export class TimeService {
  constructor(
    private readonly repo: TimeRepository,
    private readonly clock: Clock,
  ) {}

  async getRunningTimer(actor: OrgActor) {
    const row = await this.repo.findRunningTimer(actor.orgId, actor.userId);
    return { timer: row ? toPublicEntry(row) : null };
  }

  async stopRunningTimer(actor: OrgActor) {
    this.requireTimeWrite(actor.role);
    const running = await this.repo.findRunningTimer(actor.orgId, actor.userId);
    if (!running) {
      throw new AppError(ErrorCode.TIME_TIMER_NOT_RUNNING, "No timer is running", 409);
    }
    const endedAt = this.clock.now();
    if (endedAt.getTime() < running.startedAt.getTime()) {
      throw new AppError(ErrorCode.TIME_ENTRY_INVALID_RANGE, "Timer end must not be before start", 400);
    }
    const durationSeconds = durationSecondsBetween(running.startedAt, endedAt);
    const stopped = await this.repo.stopRunningTimer({
      orgId: actor.orgId,
      userId: actor.userId,
      endedAt,
      durationSeconds,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.TIME_ENTRY_CREATED,
        resourceType: "time_entry",
        resourceId: running.id,
        taskId: running.taskId,
        metadata: { timeEntryId: running.id, durationSeconds },
      },
    });
    if (!stopped) {
      throw new AppError(ErrorCode.TIME_TIMER_NOT_RUNNING, "No timer is running", 409);
    }
    return toPublicEntry(stopped);
  }

  async startTimer(actor: ProjectActor, taskId: string, input: { billable?: boolean; bodyOrgId?: string }) {
    void input.bodyOrgId;
    await this.requireVisibleTask(actor, taskId);
    this.requireTimeWrite(actor.role);
    const existing = await this.repo.findRunningTimer(actor.orgId, actor.userId);
    if (existing) {
      throw alreadyRunning();
    }
    try {
      const row = await this.repo.createRunningTimer({
        orgId: actor.orgId,
        projectId: actor.projectId,
        taskId,
        userId: actor.userId,
        startedAt: this.clock.now(),
        billable: input.billable ?? true,
      });
      return toPublicEntry(row);
    } catch (error) {
      if (isRunningTimerConflict(error)) {
        throw alreadyRunning();
      }
      throw error;
    }
  }

  async listTaskEntries(actor: ProjectActor, taskId: string) {
    await this.requireVisibleTask(actor, taskId);
    const rows = await this.repo.listTaskEntries(actor.orgId, taskId);
    return rows.map(toPublicEntry);
  }

  async listProjectEntries(actor: ProjectActor, userId?: string) {
    await this.requireVisibleProject(actor);
    const rows = await this.repo.listProjectEntries(actor.orgId, actor.projectId, userId);
    return rows.map(toPublicEntry);
  }

  async createManualEntry(
    actor: ProjectActor,
    taskId: string,
    input: { startedAt: Date; endedAt: Date; billable?: boolean; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleTask(actor, taskId);
    this.requireTimeWrite(actor.role);
    if (input.endedAt.getTime() <= input.startedAt.getTime()) {
      throw new AppError(ErrorCode.TIME_ENTRY_INVALID_RANGE, "End must be after start", 400);
    }
    const durationSeconds = durationSecondsBetween(input.startedAt, input.endedAt);
    const row = await this.repo.createManualEntry({
      orgId: actor.orgId,
      projectId: actor.projectId,
      taskId,
      userId: actor.userId,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      durationSeconds,
      billable: input.billable ?? true,
      audit: {
        orgId: actor.orgId,
        actorUserId: actor.userId,
        action: AuditAction.TIME_ENTRY_CREATED,
        resourceType: "time_entry",
        resourceId: null,
        taskId,
        metadata: { durationSeconds },
      },
    });
    return toPublicEntry(row);
  }

  async deleteTimeEntry(actor: ProjectActor, taskId: string, entryId: string) {
    await this.requireVisibleTask(actor, taskId);
    this.requireTimeWrite(actor.role);
    const existing = await this.repo.findTimeEntry(actor.orgId, taskId, entryId);
    if (!existing) {
      throw new AppError(ErrorCode.TIME_ENTRY_NOT_FOUND, "Time entry not found", 404);
    }
    if (existing.userId !== actor.userId && !canModerateTime(actor.role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
    const deleted = await this.repo.deleteTimeEntry(actor.orgId, taskId, entryId, {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action: AuditAction.TIME_ENTRY_DELETED,
      resourceType: "time_entry",
      resourceId: entryId,
      taskId,
      metadata: { timeEntryId: entryId, durationSeconds: existing.durationSeconds },
    });
    if (!deleted) {
      throw new AppError(ErrorCode.TIME_ENTRY_NOT_FOUND, "Time entry not found", 404);
    }
    return { id: entryId };
  }

  private async requireVisibleProject(actor: ProjectActor) {
    const project = await this.repo.findProject(actor.orgId, actor.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    if (!canSeeAllProjects(actor.role)) {
      const membership = await this.repo.findProjectMember(actor.orgId, actor.projectId, actor.userId);
      if (!membership) {
        throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
      }
    }
    return project;
  }

  private async requireVisibleTask(actor: ProjectActor, taskId: string) {
    await this.requireVisibleProject(actor);
    const task = await this.repo.findTask(actor.orgId, actor.projectId, taskId);
    if (!task) {
      throw new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
    }
    return task;
  }

  private requireTimeWrite(role: OrgRole) {
    if (!canWriteTime(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }
}
