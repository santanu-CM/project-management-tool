import { createHash } from "node:crypto";
import bcrypt from "bcrypt";
import {
  InviteStatus,
  NotificationType,
  OrgRole,
  PrismaClient,
  TaskPriority,
  TimeEntrySource,
} from "@prisma/client";

const prisma = new PrismaClient();

const SEED_PASSWORD = process.env.SEED_PASSWORD ?? "";
if (!SEED_PASSWORD) throw new Error("Set SEED_PASSWORD in apps/api/.env before seeding");

const ids = {
  superUser: "00000000-0000-4000-8000-000000000001",
  adminA: "00000000-0000-4000-8000-000000000002",
  memberA: "00000000-0000-4000-8000-000000000003",
  adminB: "00000000-0000-4000-8000-000000000004",
  memberB: "00000000-0000-4000-8000-000000000005",
  clientA: "00000000-0000-4000-8000-000000000007",
  orgA: "00000000-0000-4000-8000-000000000011",
  orgB: "00000000-0000-4000-8000-000000000012",
  projectA: "00000000-0000-4000-8000-000000000021",
  projectB: "00000000-0000-4000-8000-000000000022",
} as const;

async function seedOrg(params: {
  orgId: string;
  orgName: string;
  slug: string;
  admin: { id: string; email: string; name: string; timezone: string };
  member: { id: string; email: string; name: string; timezone: string };
  client?: { id: string; email: string; name: string; timezone: string };
  projectId: string;
  projectName: string;
  withInvite: boolean;
}) {
  const org = await prisma.organization.create({
    data: {
      id: params.orgId,
      name: params.orgName,
      slug: params.slug,
    },
  });

  await prisma.orgMember.createMany({
    data: [
      { orgId: org.id, userId: params.admin.id, role: OrgRole.admin },
      { orgId: org.id, userId: params.member.id, role: OrgRole.member },
      ...(params.client
        ? [{ orgId: org.id, userId: params.client.id, role: OrgRole.client }]
        : []),
    ],
  });

  const project = await prisma.project.create({
    data: {
      id: params.projectId,
      orgId: org.id,
      name: params.projectName,
      description: `Seed project for ${params.orgName}`,
    },
  });

  await prisma.projectMember.createMany({
    data: [
      {
        orgId: org.id,
        projectId: project.id,
        userId: params.admin.id,
        role: OrgRole.admin,
      },
      {
        orgId: org.id,
        projectId: project.id,
        userId: params.member.id,
        role: OrgRole.member,
      },
      ...(params.client
        ? [
            {
              orgId: org.id,
              projectId: project.id,
              userId: params.client.id,
              role: OrgRole.client,
            },
          ]
        : []),
    ],
  });

  const [todo, inProgress, done] = await prisma.$transaction([
    prisma.stage.create({
      data: {
        orgId: org.id,
        projectId: project.id,
        name: "To do",
        position: 0,
      },
    }),
    prisma.stage.create({
      data: {
        orgId: org.id,
        projectId: project.id,
        name: "In progress",
        position: 1,
      },
    }),
    prisma.stage.create({
      data: {
        orgId: org.id,
        projectId: project.id,
        name: "Done",
        position: 2,
        isDoneColumn: true,
      },
    }),
  ]);

  const general = await prisma.taskList.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      name: "General",
      position: 0,
    },
  });

  const parent = await prisma.task.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      stageId: todo.id,
      taskListId: general.id,
      number: 1,
      title: "Plan website redesign",
      description: "Parent task with a single subtask",
      position: 0,
      startDate: new Date("2026-09-01T00:00:00.000Z"),
      endDate: new Date("2026-09-30T00:00:00.000Z"),
      priority: TaskPriority.high,
      assignees: {
        create: [{ userId: params.admin.id, assignedByUserId: params.admin.id }],
      },
    },
  });

  const subtask = await prisma.task.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      stageId: todo.id,
      taskListId: general.id,
      parentTaskId: parent.id,
      number: 2,
      title: "Draft homepage wireframes",
      description: "Subtask of the redesign",
      position: 1,
      priority: TaskPriority.medium,
      assignees: {
        create: [{ userId: params.member.id, assignedByUserId: params.admin.id }],
      },
    },
  });

  const overdue = await prisma.task.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      stageId: inProgress.id,
      taskListId: general.id,
      number: 3,
      title: "Fix overdue billing copy",
      description: "Due date is a calendar DATE in the past",
      position: 0,
      dueDate: new Date("2026-09-01T00:00:00.000Z"),
      startDate: new Date("2026-08-20T00:00:00.000Z"),
      priority: TaskPriority.urgent,
      assignees: {
        create: [{ userId: params.member.id, assignedByUserId: params.admin.id }],
      },
    },
  });

  const completed = await prisma.task.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      stageId: done.id,
      taskListId: general.id,
      number: 4,
      title: "Kickoff notes",
      description: "Completed seed task",
      position: 0,
      completedAt: new Date("2026-09-05T12:00:00.000Z"),
      priority: TaskPriority.low,
      assignees: {
        create: [{ userId: params.admin.id, assignedByUserId: params.admin.id }],
      },
    },
  });

  const extra = await prisma.task.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      stageId: todo.id,
      taskListId: general.id,
      number: 5,
      title: "Collect brand assets",
      description: "Has a comment, label, attachment, and time log",
      position: 2,
      dueDate: new Date("2026-09-20T00:00:00.000Z"),
      assignees: {
        create: [
          { userId: params.member.id, assignedByUserId: params.admin.id },
          { userId: params.admin.id, assignedByUserId: params.admin.id },
        ],
      },
    },
  });

  await prisma.taskDependency.create({
    data: {
      orgId: org.id,
      predecessorId: extra.id,
      successorId: parent.id,
    },
  });

  const label = await prisma.label.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      name: "seed",
      color: "#185ae8",
    },
  });

  await prisma.taskLabel.create({
    data: { orgId: org.id, taskId: extra.id, labelId: label.id },
  });

  await prisma.taskComment.create({
    data: {
      orgId: org.id,
      taskId: extra.id,
      authorId: params.admin.id,
      body: "Please log time against this task.",
    },
  });

  const attachment = await prisma.taskAttachment.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      taskId: extra.id,
      uploadedByUserId: params.admin.id,
      r2Key: `orgs/${org.id}/projects/${project.id}/tasks/${extra.id}/seed-mockup.png`,
      originalFilename: "seed-mockup.png",
      contentType: "image/png",
      byteSize: 1024,
    },
  });

  await prisma.proofAnnotation.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      taskId: extra.id,
      attachmentId: attachment.id,
      authorId: params.member.id,
      number: 1,
      kind: "rect",
      page: 1,
      x: 0.25,
      y: 0.4,
      width: 0.1,
      height: 0.05,
      body: "Increase contrast on the CTA.",
    },
  });

  await prisma.timeEntry.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      taskId: extra.id,
      userId: params.member.id,
      startedAt: new Date("2026-09-08T09:00:00.000Z"),
      endedAt: new Date("2026-09-08T10:30:00.000Z"),
      durationSeconds: 5400,
      source: TimeEntrySource.manual,
    },
  });

  const discussion = await prisma.discussion.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      title: "Kickoff thread",
      createdByUserId: params.admin.id,
    },
  });

  await prisma.discussionMessage.create({
    data: {
      orgId: org.id,
      discussionId: discussion.id,
      authorId: params.admin.id,
      body: "Welcome to the seed project.",
    },
  });

  await prisma.notification.create({
    data: {
      orgId: org.id,
      userId: params.member.id,
      type: NotificationType.task_assigned,
      payload: {
        taskId: overdue.id,
        projectId: project.id,
        title: overdue.title,
        projectName: project.name,
      },
    },
  });

  await prisma.auditLog.create({
    data: {
      orgId: org.id,
      actorUserId: params.admin.id,
      action: "seed.project_created",
      resourceType: "project",
      resourceId: project.id,
    },
  });

  if (params.withInvite) {
    await prisma.invite.create({
      data: {
        orgId: org.id,
        email: "newbie@acme.example",
        role: OrgRole.member,
        tokenHash: createHash("sha256").update("seed-invite-token-acme").digest("hex"),
        expiresAt: new Date("2026-09-13T00:00:00.000Z"),
        status: InviteStatus.pending,
        invitedByUserId: params.admin.id,
      },
    });
  }

  return { org, project, parent, subtask, overdue, completed };
}

async function main() {
  const passwordHash = await bcrypt.hash(SEED_PASSWORD, 10);

  await prisma.user.createMany({
    data: [
      {
        id: ids.superUser,
        email: "platform@codersmind.local",
        name: "Platform Super Admin",
        passwordHash,
        timezone: "UTC",
      },
      {
        id: ids.adminA,
        email: "admin-a@acme.example",
        name: "Acme Admin",
        passwordHash,
        timezone: "America/New_York",
      },
      {
        id: ids.memberA,
        email: "member-a@acme.example",
        name: "Acme Member",
        passwordHash,
        timezone: "Asia/Kolkata",
      },
      {
        id: ids.clientA,
        email: "client-a@acme.example",
        name: "Acme Client",
        passwordHash,
        timezone: "UTC",
      },
      {
        id: ids.adminB,
        email: "admin-b@globex.example",
        name: "Globex Admin",
        passwordHash,
        timezone: "UTC",
      },
      {
        id: ids.memberB,
        email: "member-b@globex.example",
        name: "Globex Member",
        passwordHash,
        timezone: "UTC",
      },
    ],
  });

  await prisma.platformSuperAdmin.create({
    data: { userId: ids.superUser },
  });

  await seedOrg({
    orgId: ids.orgA,
    orgName: "Acme Corp",
    slug: "acme",
    admin: {
      id: ids.adminA,
      email: "admin-a@acme.example",
      name: "Acme Admin",
      timezone: "America/New_York",
    },
    member: {
      id: ids.memberA,
      email: "member-a@acme.example",
      name: "Acme Member",
      timezone: "Asia/Kolkata",
    },
    client: {
      id: ids.clientA,
      email: "client-a@acme.example",
      name: "Acme Client",
      timezone: "UTC",
    },
    projectId: ids.projectA,
    projectName: "Acme Website",
    withInvite: true,
  });

  await seedOrg({
    orgId: ids.orgB,
    orgName: "Globex Inc",
    slug: "globex",
    admin: {
      id: ids.adminB,
      email: "admin-b@globex.example",
      name: "Globex Admin",
      timezone: "UTC",
    },
    member: {
      id: ids.memberB,
      email: "member-b@globex.example",
      name: "Globex Member",
      timezone: "UTC",
    },
    projectId: ids.projectB,
    projectName: "Globex Launch",
    withInvite: false,
  });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error: unknown) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
