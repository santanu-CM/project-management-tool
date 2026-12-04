import { describe, expect, it } from "vitest";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type {
  OrgMemberRef,
  ProjectMemberRecord,
  ProjectRecord,
  ProjectsRepository,
} from "./projects.repository.js";
import { ProjectsService } from "./projects.service.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const OTHER_ORG = "00000000-0000-4000-8000-000000000012";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const OUTSIDER = "00000000-0000-4000-8000-000000000004";
const PROJECT_OPEN = "00000000-0000-4000-8000-000000000021";
const PROJECT_HIDDEN = "00000000-0000-4000-8000-000000000023";
const NOW = new Date("2026-09-14T12:00:00.000Z");

function emptyProjectFields() {
  return {
    managerUserId: null as string | null,
    categoryId: null as string | null,
    statusId: null as string | null,
    startDate: null as Date | null,
    endDate: null as Date | null,
    manager: null as { userId: string; name: string; email: string } | null,
    category: null as { id: string; name: string; color: string } | null,
    status: null as { id: string; name: string } | null,
  };
}

class FakeRepo implements ProjectsRepository {
  projects: ProjectRecord[] = [];
  projectMembers: ProjectMemberRecord[] = [];
  orgMembers: OrgMemberRef[] = [];
  categories: { id: string; orgId: string; name: string; color: string; createdAt: Date; updatedAt: Date }[] =
    [];
  statuses: {
    id: string;
    orgId: string;
    name: string;
    position: number;
    createdAt: Date;
    updatedAt: Date;
  }[] = [];
  seq = 0;

  async listProjectsByOrg(orgId: string) {
    return this.projects.filter((row) => row.orgId === orgId && !row.deletedAt);
  }

  async listProjectsForUser(orgId: string, userId: string) {
    const ids = new Set(
      this.projectMembers.filter((row) => row.orgId === orgId && row.userId === userId).map((row) => row.projectId),
    );
    return this.projects.filter((row) => row.orgId === orgId && !row.deletedAt && ids.has(row.id));
  }

  async findProject(orgId: string, projectId: string) {
    return (
      this.projects.find((row) => row.id === projectId && row.orgId === orgId && !row.deletedAt) ?? null
    );
  }

  async createProject(input: {
    orgId: string;
    name: string;
    description: string;
    creatorUserId: string;
    creatorRole: OrgRole;
  }) {
    this.seq += 1;
    const project: ProjectRecord = {
      id: `proj-${this.seq}`,
      orgId: input.orgId,
      name: input.name,
      description: input.description,
      ...emptyProjectFields(),
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };
    this.projects.push(project);
    this.projectMembers.push({
      orgId: input.orgId,
      projectId: project.id,
      userId: input.creatorUserId,
      role: input.creatorRole,
      email: "creator@example.com",
      name: "Creator",
    });
    return project;
  }

  async updateProject(input: {
    orgId: string;
    projectId: string;
    name?: string;
    description?: string;
    managerUserId?: string | null;
    categoryId?: string | null;
    statusId?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  }) {
    const project = await this.findProject(input.orgId, input.projectId);
    if (!project) {
      return null;
    }
    if (input.name !== undefined) {
      project.name = input.name;
    }
    if (input.description !== undefined) {
      project.description = input.description;
    }
    if (input.managerUserId !== undefined) {
      project.managerUserId = input.managerUserId;
      const member = this.projectMembers.find(
        (row) =>
          row.orgId === input.orgId &&
          row.projectId === input.projectId &&
          row.userId === input.managerUserId,
      );
      project.manager = member
        ? { userId: member.userId, name: member.name, email: member.email }
        : null;
    }
    if (input.categoryId !== undefined) {
      project.categoryId = input.categoryId;
      const cat = this.categories.find((row) => row.id === input.categoryId);
      project.category = cat ? { id: cat.id, name: cat.name, color: cat.color } : null;
    }
    if (input.statusId !== undefined) {
      project.statusId = input.statusId;
      const st = this.statuses.find((row) => row.id === input.statusId);
      project.status = st ? { id: st.id, name: st.name } : null;
    }
    if (input.startDate !== undefined) {
      project.startDate = input.startDate ? new Date(`${input.startDate}T00:00:00.000Z`) : null;
    }
    if (input.endDate !== undefined) {
      project.endDate = input.endDate ? new Date(`${input.endDate}T00:00:00.000Z`) : null;
    }
    project.updatedAt = NOW;
    return project;
  }

  async listProjectMembers(orgId: string, projectId: string) {
    return this.projectMembers.filter((row) => row.orgId === orgId && row.projectId === projectId);
  }

  async findProjectMember(orgId: string, projectId: string, userId: string) {
    return (
      this.projectMembers.find(
        (row) => row.orgId === orgId && row.projectId === projectId && row.userId === userId,
      ) ?? null
    );
  }

  async addProjectMember(input: { orgId: string; projectId: string; userId: string; role: OrgRole }) {
    const row: ProjectMemberRecord = {
      ...input,
      email: "added@example.com",
      name: "Added",
    };
    this.projectMembers.push(row);
    return row;
  }

  async removeProjectMember(orgId: string, projectId: string, userId: string) {
    const index = this.projectMembers.findIndex(
      (row) => row.orgId === orgId && row.projectId === projectId && row.userId === userId,
    );
    if (index === -1) {
      return false;
    }
    this.projectMembers.splice(index, 1);
    const project = await this.findProject(orgId, projectId);
    if (project?.managerUserId === userId) {
      project.managerUserId = null;
      project.manager = null;
    }
    return true;
  }

  async findOrgMember(orgId: string, userId: string) {
    return this.orgMembers.find((row) => row.orgId === orgId && row.userId === userId) ?? null;
  }

  async listCategories(orgId: string) {
    return this.categories.filter((row) => row.orgId === orgId);
  }

  async findCategory(orgId: string, categoryId: string) {
    return this.categories.find((row) => row.orgId === orgId && row.id === categoryId) ?? null;
  }

  async findCategoryByName(orgId: string, name: string) {
    return this.categories.find((row) => row.orgId === orgId && row.name === name) ?? null;
  }

  async createCategory(input: { orgId: string; name: string; color: string }) {
    this.seq += 1;
    const row = {
      id: `cat-${this.seq}`,
      orgId: input.orgId,
      name: input.name,
      color: input.color,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.categories.push(row);
    return row;
  }

  async listStatuses(orgId: string) {
    return this.statuses.filter((row) => row.orgId === orgId);
  }

  async findStatus(orgId: string, statusId: string) {
    return this.statuses.find((row) => row.orgId === orgId && row.id === statusId) ?? null;
  }

  async findStatusByName(orgId: string, name: string) {
    return this.statuses.find((row) => row.orgId === orgId && row.name === name) ?? null;
  }

  async createStatus(input: { orgId: string; name: string }) {
    this.seq += 1;
    const position = this.statuses.filter((row) => row.orgId === input.orgId).length;
    const row = {
      id: `st-${this.seq}`,
      orgId: input.orgId,
      name: input.name,
      position,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.statuses.push(row);
    return row;
  }
}

function project(id: string, orgId = ORG): ProjectRecord {
  return {
    id,
    orgId,
    name: id,
    description: "",
    ...emptyProjectFields(),
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

describe("ProjectsService", () => {
  it("lets admin list every org project and member list only memberships", async () => {
    const repo = new FakeRepo();
    repo.projects.push(project(PROJECT_OPEN), project(PROJECT_HIDDEN));
    repo.projectMembers.push({
      orgId: ORG,
      projectId: PROJECT_OPEN,
      userId: MEMBER,
      role: "member",
      email: "m@example.com",
      name: "Member",
    });
    const service = new ProjectsService(repo);

    const asAdmin = await service.listProjects({ orgId: ORG, userId: ADMIN, role: "admin" });
    expect(asAdmin.map((row) => row.id).sort()).toEqual([PROJECT_HIDDEN, PROJECT_OPEN].sort());

    const asManager = await service.listProjects({ orgId: ORG, userId: ADMIN, role: "manager" });
    expect(asManager.map((row) => row.id).sort()).toEqual([PROJECT_HIDDEN, PROJECT_OPEN].sort());

    const asMember = await service.listProjects({ orgId: ORG, userId: MEMBER, role: "member" });
    expect(asMember.map((row) => row.id)).toEqual([PROJECT_OPEN]);
  });

  it("hides unassigned projects from members as PROJECT_NOT_FOUND", async () => {
    const repo = new FakeRepo();
    repo.projects.push(project(PROJECT_HIDDEN));
    const service = new ProjectsService(repo);
    await expect(
      service.getProject({ orgId: ORG, projectId: PROJECT_HIDDEN, userId: MEMBER, role: "member" }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND, statusCode: 404 });
  });

  it("does not return another org's project when orgId is scoped", async () => {
    const repo = new FakeRepo();
    repo.projects.push(project(PROJECT_OPEN, OTHER_ORG));
    const service = new ProjectsService(repo);
    await expect(
      service.getProject({ orgId: ORG, projectId: PROJECT_OPEN, userId: ADMIN, role: "admin" }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NOT_FOUND });
  });

  it("creates a project and records the creator as a member", async () => {
    const repo = new FakeRepo();
    const service = new ProjectsService(repo);
    const created = await service.createProject({
      orgId: ORG,
      userId: ADMIN,
      role: "admin",
      name: "Alpha",
      description: "First",
      bodyOrgId: OTHER_ORG,
    });
    expect(created.name).toBe("Alpha");
    expect(repo.projectMembers).toHaveLength(1);
    expect(repo.projectMembers[0].userId).toBe(ADMIN);
    expect(repo.projectMembers[0].role).toBe("admin");
  });

  it("copies the target's current org role when adding a project member", async () => {
    const repo = new FakeRepo();
    repo.projects.push(project(PROJECT_OPEN));
    repo.orgMembers.push({ orgId: ORG, userId: MEMBER, role: "member" });
    const service = new ProjectsService(repo);
    const added = await service.addMember({
      orgId: ORG,
      projectId: PROJECT_OPEN,
      targetUserId: MEMBER,
      bodyOrgId: OTHER_ORG,
    });
    expect(added.role).toBe("member");
  });

  it("rejects adding a user who is not an org member", async () => {
    const repo = new FakeRepo();
    repo.projects.push(project(PROJECT_OPEN));
    repo.orgMembers.push({ orgId: OTHER_ORG, userId: OUTSIDER, role: "admin" });
    const service = new ProjectsService(repo);
    await expect(
      service.addMember({ orgId: ORG, projectId: PROJECT_OPEN, targetUserId: OUTSIDER }),
    ).rejects.toMatchObject({ code: ErrorCode.USER_NOT_ORG_MEMBER, statusCode: 403 });
  });

  it("rejects a duplicate project member", async () => {
    const repo = new FakeRepo();
    repo.projects.push(project(PROJECT_OPEN));
    repo.orgMembers.push({ orgId: ORG, userId: MEMBER, role: "member" });
    repo.projectMembers.push({
      orgId: ORG,
      projectId: PROJECT_OPEN,
      userId: MEMBER,
      role: "member",
      email: "m@example.com",
      name: "Member",
    });
    const service = new ProjectsService(repo);
    await expect(
      service.addMember({ orgId: ORG, projectId: PROJECT_OPEN, targetUserId: MEMBER }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_MEMBER_EXISTS, statusCode: 409 });
  });

  it("rejects a client as project manager", async () => {
    const repo = new FakeRepo();
    repo.projects.push(project(PROJECT_OPEN));
    repo.projectMembers.push({
      orgId: ORG,
      projectId: PROJECT_OPEN,
      userId: MEMBER,
      role: "client",
      email: "c@example.com",
      name: "Client",
    });
    const service = new ProjectsService(repo);
    await expect(
      service.patchProject({
        orgId: ORG,
        projectId: PROJECT_OPEN,
        managerUserId: MEMBER,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_MANAGER_NOT_ALLOWED, statusCode: 400 });
  });

  it("rejects endDate before startDate", async () => {
    const repo = new FakeRepo();
    repo.projects.push(project(PROJECT_OPEN));
    const service = new ProjectsService(repo);
    await expect(
      service.patchProject({
        orgId: ORG,
        projectId: PROJECT_OPEN,
        startDate: "2026-09-20",
        endDate: "2026-09-10",
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_DATE_RANGE_INVALID, statusCode: 400 });
  });

  it("clears manager when that member is removed", async () => {
    const repo = new FakeRepo();
    const p = project(PROJECT_OPEN);
    p.managerUserId = MEMBER;
    p.manager = { userId: MEMBER, name: "Member", email: "m@example.com" };
    repo.projects.push(p);
    repo.projectMembers.push({
      orgId: ORG,
      projectId: PROJECT_OPEN,
      userId: MEMBER,
      role: "member",
      email: "m@example.com",
      name: "Member",
    });
    const service = new ProjectsService(repo);
    await service.removeMember({ orgId: ORG, projectId: PROJECT_OPEN, targetUserId: MEMBER });
    expect(repo.projects[0].managerUserId).toBeNull();
  });

  it("creates org-scoped categories and project statuses", async () => {
    const repo = new FakeRepo();
    const service = new ProjectsService(repo);
    const category = await service.createCategory({
      orgId: ORG,
      name: "Marketing",
      color: "#185ae8",
    });
    expect(category.name).toBe("Marketing");
    const status = await service.createStatus({ orgId: ORG, name: "Planning" });
    expect(status.name).toBe("Planning");
    await expect(service.createCategory({ orgId: ORG, name: "Marketing" })).rejects.toMatchObject({
      code: ErrorCode.PROJECT_CATEGORY_EXISTS,
    });
  });
});
