import type { OrgRole } from "@prisma/client";
import type { Clock } from "../../lib/crypto.js";
import { AppError, ErrorCode } from "../../errors.js";
import { AuditAction } from "../../lib/audit.js";
import { formatCalendarDate } from "../tasks/tasks.dates.js";
import { wouldCreateCycle } from "./dependencies.cycle.js";
import {
  isDependencyDuplicate,
  type DependenciesRepository,
  type DependencyRecord,
  type GanttTaskRecord,
} from "./dependencies.repository.js";

export type ProjectActor = {
  orgId: string;
  projectId: string;
  userId: string;
  role: OrgRole;
};

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function canWriteDependencies(role: OrgRole): boolean {
  return role === "admin" || role === "manager" || role === "member";
}

function toPublicDependency(row: DependencyRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    predecessorId: row.predecessorId,
    successorId: row.successorId,
    type: row.type,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPublicGanttTask(task: GanttTaskRecord) {
  return {
    id: task.id,
    orgId: task.orgId,
    projectId: task.projectId,
    stageId: task.stageId,
    parentTaskId: task.parentTaskId,
    number: task.number,
    title: task.title,
    priority: task.priority,
    position: task.position,
    assigneeUserIds: task.assigneeUserIds,
    createdByUserId: task.createdByUserId,
    dueDate: formatCalendarDate(task.dueDate),
    startDate: formatCalendarDate(task.startDate),
    completedAt: task.completedAt ? task.completedAt.toISOString() : null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

export class DependenciesService {
  constructor(
    private readonly repo: DependenciesRepository,
    private readonly clock: Clock,
  ) {}

  async getGantt(actor: ProjectActor) {
    await this.requireVisibleProject(actor);
    const [tasks, dependencies] = await Promise.all([
      this.repo.listGanttTasks(actor.orgId, actor.projectId),
      this.repo.listProjectDependencies(actor.orgId, actor.projectId),
    ]);
    return {
      tasks: tasks.map(toPublicGanttTask),
      dependencies: dependencies.map(toPublicDependency),
    };
  }

  async listDependencies(actor: ProjectActor) {
    await this.requireVisibleProject(actor);
    const rows = await this.repo.listProjectDependencies(actor.orgId, actor.projectId);
    return rows.map(toPublicDependency);
  }

  async createDependency(
    actor: ProjectActor,
    input: { predecessorId: string; successorId: string; bodyOrgId?: string },
  ) {
    void input.bodyOrgId;
    await this.requireVisibleProject(actor);
    this.requireDepWrite(actor.role);

    if (input.predecessorId === input.successorId) {
      throw new AppError(
        ErrorCode.DEPENDENCY_SELF_NOT_ALLOWED,
        "A task cannot depend on itself",
        400,
      );
    }

    const [predecessor, successor] = await Promise.all([
      this.repo.findTask(actor.orgId, actor.projectId, input.predecessorId),
      this.repo.findTask(actor.orgId, actor.projectId, input.successorId),
    ]);

    if (!predecessor || !successor) {
      throw await this.resolveMissingEndpoint(actor.orgId, actor.projectId, input.predecessorId, input.successorId);
    }

    const edges = await this.repo.listProjectDependencies(actor.orgId, actor.projectId);
    if (
      wouldCreateCycle(
        edges.map((e) => ({ predecessorId: e.predecessorId, successorId: e.successorId })),
        input.predecessorId,
        input.successorId,
      )
    ) {
      throw new AppError(ErrorCode.DEPENDENCY_CYCLE, "Dependency would create a cycle", 409);
    }

    try {
      const row = await this.repo.createDependency({
        orgId: actor.orgId,
        predecessorId: input.predecessorId,
        successorId: input.successorId,
        audit: {
          orgId: actor.orgId,
          actorUserId: actor.userId,
          action: AuditAction.DEPENDENCY_CREATED,
          resourceType: "task_dependency",
          resourceId: null,
          taskId: input.successorId,
          metadata: {
            predecessorId: input.predecessorId,
            successorId: input.successorId,
            at: this.clock.now().toISOString(),
          },
        },
      });
      return toPublicDependency(row);
    } catch (error) {
      if (isDependencyDuplicate(error)) {
        throw new AppError(ErrorCode.DEPENDENCY_ALREADY_EXISTS, "Dependency already exists", 409);
      }
      throw error;
    }
  }

  async deleteDependency(actor: ProjectActor, dependencyId: string) {
    await this.requireVisibleProject(actor);
    this.requireDepWrite(actor.role);
    const existing = await this.repo.findDependency(actor.orgId, actor.projectId, dependencyId);
    if (!existing) {
      throw new AppError(ErrorCode.DEPENDENCY_NOT_FOUND, "Dependency not found", 404);
    }
    const deleted = await this.repo.deleteDependency(actor.orgId, dependencyId, {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      action: AuditAction.DEPENDENCY_DELETED,
      resourceType: "task_dependency",
      resourceId: dependencyId,
      taskId: existing.successorId,
      metadata: {
        predecessorId: existing.predecessorId,
        successorId: existing.successorId,
      },
    });
    if (!deleted) {
      throw new AppError(ErrorCode.DEPENDENCY_NOT_FOUND, "Dependency not found", 404);
    }
    return { id: dependencyId };
  }

  private async resolveMissingEndpoint(
    orgId: string,
    projectId: string,
    predecessorId: string,
    successorId: string,
  ): Promise<AppError> {
    for (const taskId of [predecessorId, successorId]) {
      const inOrg = await this.repo.findTaskInOrg(orgId, taskId);
      if (inOrg && inOrg.projectId !== projectId) {
        return new AppError(
          ErrorCode.DEPENDENCY_CROSS_PROJECT,
          "Dependencies cannot link tasks across projects",
          400,
        );
      }
    }
    return new AppError(ErrorCode.TASK_NOT_FOUND, "Task not found", 404);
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

  private requireDepWrite(role: OrgRole) {
    if (!canWriteDependencies(role)) {
      throw new AppError(ErrorCode.AUTH_FORBIDDEN, "Insufficient organization role", 403);
    }
  }
}
