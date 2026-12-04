import type { OrgRole } from "@prisma/client";
import { AppError, ErrorCode } from "../../errors.js";
import { formatCalendarDate } from "../tasks/tasks.dates.js";
import type {
  ProjectCategoryRecord,
  ProjectMemberRecord,
  ProjectRecord,
  ProjectStatusRecord,
  ProjectsRepository,
} from "./projects.repository.js";

function canSeeAllProjects(role: OrgRole): boolean {
  return role === "admin" || role === "manager";
}

function toPublicCategory(row: ProjectCategoryRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    color: row.color,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPublicStatus(row: ProjectStatusRecord) {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPublicProject(project: ProjectRecord) {
  return {
    id: project.id,
    orgId: project.orgId,
    name: project.name,
    description: project.description,
    managerUserId: project.managerUserId,
    manager: project.manager,
    categoryId: project.categoryId,
    category: project.category,
    statusId: project.statusId,
    status: project.status,
    startDate: formatCalendarDate(project.startDate),
    endDate: formatCalendarDate(project.endDate),
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  };
}

export class ProjectsService {
  constructor(private readonly repo: ProjectsRepository) {}

  async listProjects(input: { orgId: string; userId: string; role: OrgRole }) {
    const rows = canSeeAllProjects(input.role)
      ? await this.repo.listProjectsByOrg(input.orgId)
      : await this.repo.listProjectsForUser(input.orgId, input.userId);
    return rows.map(toPublicProject);
  }

  async getProject(input: { orgId: string; projectId: string; userId: string; role: OrgRole }) {
    const project = await this.requireVisibleProject(input);
    return toPublicProject(project);
  }

  async createProject(input: {
    orgId: string;
    userId: string;
    role: OrgRole;
    name: string;
    description?: string;
    bodyOrgId?: string;
  }) {
    void input.bodyOrgId;
    const project = await this.repo.createProject({
      orgId: input.orgId,
      name: input.name,
      description: input.description ?? "",
      creatorUserId: input.userId,
      creatorRole: input.role,
    });
    return toPublicProject(project);
  }

  async patchProject(input: {
    orgId: string;
    projectId: string;
    name?: string;
    description?: string;
    managerUserId?: string | null;
    categoryId?: string | null;
    statusId?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    bodyOrgId?: string;
  }) {
    void input.bodyOrgId;
    const existing = await this.repo.findProject(input.orgId, input.projectId);
    if (!existing) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }

    if (input.managerUserId !== undefined && input.managerUserId !== null) {
      const membership = await this.repo.findProjectMember(
        input.orgId,
        input.projectId,
        input.managerUserId,
      );
      if (!membership || membership.role === "client") {
        throw new AppError(
          ErrorCode.PROJECT_MANAGER_NOT_ALLOWED,
          "Project manager must be a non-client project member",
          400,
        );
      }
    }

    if (input.categoryId !== undefined && input.categoryId !== null) {
      const category = await this.repo.findCategory(input.orgId, input.categoryId);
      if (!category) {
        throw new AppError(ErrorCode.PROJECT_CATEGORY_NOT_FOUND, "Project category not found", 404);
      }
    }

    if (input.statusId !== undefined && input.statusId !== null) {
      const status = await this.repo.findStatus(input.orgId, input.statusId);
      if (!status) {
        throw new AppError(ErrorCode.PROJECT_STATUS_NOT_FOUND, "Project status not found", 404);
      }
    }

    const nextStart =
      input.startDate !== undefined ? input.startDate : formatCalendarDate(existing.startDate);
    const nextEnd =
      input.endDate !== undefined ? input.endDate : formatCalendarDate(existing.endDate);
    if (nextStart && nextEnd && nextEnd < nextStart) {
      throw new AppError(
        ErrorCode.PROJECT_DATE_RANGE_INVALID,
        "End date must be on or after start date",
        400,
      );
    }

    const updated = await this.repo.updateProject({
      orgId: input.orgId,
      projectId: input.projectId,
      name: input.name,
      description: input.description,
      managerUserId: input.managerUserId,
      categoryId: input.categoryId,
      statusId: input.statusId,
      startDate: input.startDate,
      endDate: input.endDate,
    });
    if (!updated) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    return toPublicProject(updated);
  }

  async listMembers(input: { orgId: string; projectId: string; userId: string; role: OrgRole }) {
    await this.requireVisibleProject(input);
    return this.repo.listProjectMembers(input.orgId, input.projectId);
  }

  async addMember(input: {
    orgId: string;
    projectId: string;
    targetUserId: string;
    bodyOrgId?: string;
  }): Promise<ProjectMemberRecord> {
    void input.bodyOrgId;
    const project = await this.repo.findProject(input.orgId, input.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }

    const orgMember = await this.repo.findOrgMember(input.orgId, input.targetUserId);
    if (!orgMember) {
      throw new AppError(ErrorCode.USER_NOT_ORG_MEMBER, "User is not a member of this organization", 403);
    }

    const existing = await this.repo.findProjectMember(input.orgId, input.projectId, input.targetUserId);
    if (existing) {
      throw new AppError(ErrorCode.PROJECT_MEMBER_EXISTS, "User is already a member of this project", 409);
    }

    return this.repo.addProjectMember({
      orgId: input.orgId,
      projectId: input.projectId,
      userId: input.targetUserId,
      role: orgMember.role,
    });
  }

  async removeMember(input: { orgId: string; projectId: string; targetUserId: string }) {
    const project = await this.repo.findProject(input.orgId, input.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    const removed = await this.repo.removeProjectMember(
      input.orgId,
      input.projectId,
      input.targetUserId,
    );
    if (!removed) {
      throw new AppError(ErrorCode.PROJECT_MEMBER_NOT_FOUND, "Project member not found", 404);
    }
    return { removed: true };
  }

  async listCategories(input: { orgId: string }) {
    const rows = await this.repo.listCategories(input.orgId);
    return rows.map(toPublicCategory);
  }

  async createCategory(input: { orgId: string; name: string; color?: string; bodyOrgId?: string }) {
    void input.bodyOrgId;
    const name = input.name.trim();
    const existing = await this.repo.findCategoryByName(input.orgId, name);
    if (existing) {
      throw new AppError(ErrorCode.PROJECT_CATEGORY_EXISTS, "Project category already exists", 409);
    }
    const row = await this.repo.createCategory({
      orgId: input.orgId,
      name,
      color: input.color ?? "#185ae8",
    });
    return toPublicCategory(row);
  }

  async listStatuses(input: { orgId: string }) {
    const rows = await this.repo.listStatuses(input.orgId);
    return rows.map(toPublicStatus);
  }

  async createStatus(input: { orgId: string; name: string; bodyOrgId?: string }) {
    void input.bodyOrgId;
    const name = input.name.trim();
    const existing = await this.repo.findStatusByName(input.orgId, name);
    if (existing) {
      throw new AppError(ErrorCode.PROJECT_STATUS_EXISTS, "Project status already exists", 409);
    }
    const row = await this.repo.createStatus({ orgId: input.orgId, name });
    return toPublicStatus(row);
  }

  private async requireVisibleProject(input: {
    orgId: string;
    projectId: string;
    userId: string;
    role: OrgRole;
  }): Promise<ProjectRecord> {
    const project = await this.repo.findProject(input.orgId, input.projectId);
    if (!project) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    if (canSeeAllProjects(input.role)) {
      return project;
    }
    const membership = await this.repo.findProjectMember(input.orgId, input.projectId, input.userId);
    if (!membership) {
      throw new AppError(ErrorCode.PROJECT_NOT_FOUND, "Project not found", 404);
    }
    return project;
  }
}
