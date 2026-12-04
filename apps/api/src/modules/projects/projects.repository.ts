import type { OrgRole, PrismaClient } from "@prisma/client";
import { parseCalendarDate } from "../tasks/tasks.dates.js";

export type ProjectCategoryRecord = {
  id: string;
  orgId: string;
  name: string;
  color: string;
  createdAt: Date;
  updatedAt: Date;
};

export type ProjectStatusRecord = {
  id: string;
  orgId: string;
  name: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
};

export type ProjectRecord = {
  id: string;
  orgId: string;
  name: string;
  description: string;
  managerUserId: string | null;
  categoryId: string | null;
  statusId: string | null;
  startDate: Date | null;
  endDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  manager: { userId: string; name: string; email: string } | null;
  category: { id: string; name: string; color: string } | null;
  status: { id: string; name: string } | null;
};

export type ProjectMemberRecord = {
  orgId: string;
  projectId: string;
  userId: string;
  role: OrgRole;
  email: string;
  name: string;
};

export type OrgMemberRef = {
  orgId: string;
  userId: string;
  role: OrgRole;
};

export type ProjectsRepository = {
  listProjectsByOrg: (orgId: string) => Promise<ProjectRecord[]>;
  listProjectsForUser: (orgId: string, userId: string) => Promise<ProjectRecord[]>;
  findProject: (orgId: string, projectId: string) => Promise<ProjectRecord | null>;
  createProject: (input: {
    orgId: string;
    name: string;
    description: string;
    creatorUserId: string;
    creatorRole: OrgRole;
  }) => Promise<ProjectRecord>;
  updateProject: (input: {
    orgId: string;
    projectId: string;
    name?: string;
    description?: string;
    managerUserId?: string | null;
    categoryId?: string | null;
    statusId?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  }) => Promise<ProjectRecord | null>;
  listProjectMembers: (orgId: string, projectId: string) => Promise<ProjectMemberRecord[]>;
  findProjectMember: (
    orgId: string,
    projectId: string,
    userId: string,
  ) => Promise<{ orgId: string; projectId: string; userId: string; role: OrgRole } | null>;
  addProjectMember: (input: {
    orgId: string;
    projectId: string;
    userId: string;
    role: OrgRole;
  }) => Promise<ProjectMemberRecord>;
  removeProjectMember: (orgId: string, projectId: string, userId: string) => Promise<boolean>;
  findOrgMember: (orgId: string, userId: string) => Promise<OrgMemberRef | null>;
  listCategories: (orgId: string) => Promise<ProjectCategoryRecord[]>;
  findCategory: (orgId: string, categoryId: string) => Promise<ProjectCategoryRecord | null>;
  findCategoryByName: (orgId: string, name: string) => Promise<ProjectCategoryRecord | null>;
  createCategory: (input: {
    orgId: string;
    name: string;
    color: string;
  }) => Promise<ProjectCategoryRecord>;
  listStatuses: (orgId: string) => Promise<ProjectStatusRecord[]>;
  findStatus: (orgId: string, statusId: string) => Promise<ProjectStatusRecord | null>;
  findStatusByName: (orgId: string, name: string) => Promise<ProjectStatusRecord | null>;
  createStatus: (input: { orgId: string; name: string }) => Promise<ProjectStatusRecord>;
};

const projectInclude = {
  manager: { select: { id: true, name: true, email: true } },
  category: { select: { id: true, name: true, color: true } },
  status: { select: { id: true, name: true } },
} as const;

function mapProject(row: {
  id: string;
  orgId: string;
  name: string;
  description: string;
  managerUserId: string | null;
  categoryId: string | null;
  statusId: string | null;
  startDate: Date | null;
  endDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  manager: { id: string; name: string; email: string } | null;
  category: { id: string; name: string; color: string } | null;
  status: { id: string; name: string } | null;
}): ProjectRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    description: row.description,
    managerUserId: row.managerUserId,
    categoryId: row.categoryId,
    statusId: row.statusId,
    startDate: row.startDate,
    endDate: row.endDate,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
    manager: row.manager
      ? { userId: row.manager.id, name: row.manager.name, email: row.manager.email }
      : null,
    category: row.category,
    status: row.status,
  };
}

export function createPrismaProjectsRepository(prisma: PrismaClient): ProjectsRepository {
  return {
    async listProjectsByOrg(orgId) {
      const rows = await prisma.project.findMany({
        where: { orgId, deletedAt: null },
        include: projectInclude,
        orderBy: { name: "asc" },
      });
      return rows.map(mapProject);
    },

    async listProjectsForUser(orgId, userId) {
      const rows = await prisma.project.findMany({
        where: { orgId, deletedAt: null, members: { some: { userId } } },
        include: projectInclude,
        orderBy: { name: "asc" },
      });
      return rows.map(mapProject);
    },

    async findProject(orgId, projectId) {
      const row = await prisma.project.findFirst({
        where: { id: projectId, orgId, deletedAt: null },
        include: projectInclude,
      });
      return row ? mapProject(row) : null;
    },

    async createProject(input) {
      return prisma.$transaction(async (tx) => {
        const project = await tx.project.create({
          data: {
            orgId: input.orgId,
            name: input.name,
            description: input.description,
          },
          include: projectInclude,
        });
        await tx.projectMember.create({
          data: {
            orgId: input.orgId,
            projectId: project.id,
            userId: input.creatorUserId,
            role: input.creatorRole,
          },
        });
        await tx.stage.createMany({
          data: [
            {
              orgId: input.orgId,
              projectId: project.id,
              name: "To do",
              position: 0,
            },
            {
              orgId: input.orgId,
              projectId: project.id,
              name: "In progress",
              position: 1,
            },
            {
              orgId: input.orgId,
              projectId: project.id,
              name: "Done",
              position: 2,
              isDoneColumn: true,
            },
          ],
        });
        await tx.taskList.create({
          data: {
            orgId: input.orgId,
            projectId: project.id,
            name: "General",
            position: 0,
          },
        });
        return mapProject(project);
      });
    },

    async updateProject(input) {
      const existing = await prisma.project.findFirst({
        where: { id: input.projectId, orgId: input.orgId, deletedAt: null },
        select: { id: true },
      });
      if (!existing) {
        return null;
      }
      const row = await prisma.project.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.managerUserId !== undefined ? { managerUserId: input.managerUserId } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.statusId !== undefined ? { statusId: input.statusId } : {}),
          ...(input.startDate !== undefined
            ? { startDate: input.startDate === null ? null : parseCalendarDate(input.startDate) }
            : {}),
          ...(input.endDate !== undefined
            ? { endDate: input.endDate === null ? null : parseCalendarDate(input.endDate) }
            : {}),
        },
        include: projectInclude,
      });
      return mapProject(row);
    },

    async listProjectMembers(orgId, projectId) {
      const rows = await prisma.projectMember.findMany({
        where: { orgId, projectId },
        include: { user: { select: { email: true, name: true } } },
        orderBy: { createdAt: "asc" },
      });
      return rows.map((row) => ({
        orgId: row.orgId,
        projectId: row.projectId,
        userId: row.userId,
        role: row.role,
        email: row.user.email,
        name: row.user.name,
      }));
    },

    async findProjectMember(orgId, projectId, userId) {
      return prisma.projectMember.findFirst({
        where: { orgId, projectId, userId },
        select: { orgId: true, projectId: true, userId: true, role: true },
      });
    },

    async addProjectMember(input) {
      const row = await prisma.projectMember.create({
        data: {
          orgId: input.orgId,
          projectId: input.projectId,
          userId: input.userId,
          role: input.role,
        },
        include: { user: { select: { email: true, name: true } } },
      });
      return {
        orgId: row.orgId,
        projectId: row.projectId,
        userId: row.userId,
        role: row.role,
        email: row.user.email,
        name: row.user.name,
      };
    },

    async removeProjectMember(orgId, projectId, userId) {
      return prisma.$transaction(async (tx) => {
        const result = await tx.projectMember.deleteMany({
          where: { orgId, projectId, userId },
        });
        if (result.count === 0) {
          return false;
        }
        await tx.project.updateMany({
          where: { id: projectId, orgId, managerUserId: userId },
          data: { managerUserId: null },
        });
        return true;
      });
    },

    async findOrgMember(orgId, userId) {
      return prisma.orgMember.findFirst({
        where: { orgId, userId, disabledAt: null },
        select: { orgId: true, userId: true, role: true },
      });
    },

    async listCategories(orgId) {
      return prisma.projectCategory.findMany({
        where: { orgId },
        orderBy: { name: "asc" },
      });
    },

    async findCategory(orgId, categoryId) {
      return prisma.projectCategory.findFirst({
        where: { id: categoryId, orgId },
      });
    },

    async findCategoryByName(orgId, name) {
      return prisma.projectCategory.findFirst({
        where: { orgId, name },
      });
    },

    async createCategory(input) {
      return prisma.projectCategory.create({
        data: {
          orgId: input.orgId,
          name: input.name,
          color: input.color,
        },
      });
    },

    async listStatuses(orgId) {
      return prisma.projectStatus.findMany({
        where: { orgId },
        orderBy: [{ position: "asc" }, { name: "asc" }],
      });
    },

    async findStatus(orgId, statusId) {
      return prisma.projectStatus.findFirst({
        where: { id: statusId, orgId },
      });
    },

    async findStatusByName(orgId, name) {
      return prisma.projectStatus.findFirst({
        where: { orgId, name },
      });
    },

    async createStatus(input) {
      const max = await prisma.projectStatus.aggregate({
        where: { orgId: input.orgId },
        _max: { position: true },
      });
      const position = (max._max.position ?? -1) + 1;
      return prisma.projectStatus.create({
        data: {
          orgId: input.orgId,
          name: input.name,
          position,
        },
      });
    },
  };
}
