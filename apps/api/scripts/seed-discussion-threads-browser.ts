/**
 * Threading browser fixture (local dev only): public topic with 55 top-level
 * messages (one root has 23 replies), a private topic, and an archived topic.
 * Inserted directly so the shared write rate limit does not apply.
 * Run: npx tsx --env-file=.env scripts/seed-discussion-threads-browser.ts
 */
import { PrismaClient } from "@prisma/client";

const PROJECT_ID = "00000000-0000-4000-8000-000000000021";

async function main() {
  const prisma = new PrismaClient();
  const users = await prisma.user.findMany({
    where: { email: { in: ["admin-a@acme.example", "member-a@acme.example", "client-a@acme.example"] } },
  });
  const byEmail = (email: string) => users.find((u) => u.email === email)!;
  const admin = byEmail("admin-a@acme.example");
  const member = byEmail("member-a@acme.example");
  const client = byEmail("client-a@acme.example");
  const project = await prisma.project.findUniqueOrThrow({ where: { id: PROJECT_ID } });
  const orgId = project.orgId;
  const runId = Date.now();
  const t0 = Date.now() - 3 * 60 * 60 * 1000;
  const at = (minutes: number) => new Date(t0 + minutes * 60 * 1000);

  const publicTopic = await prisma.discussion.create({
    data: {
      orgId,
      projectId: PROJECT_ID,
      title: `Threads Browser threads ${runId}`,
      createdByUserId: admin.id,
      createdAt: at(0),
      updatedAt: at(120),
    },
  });
  await prisma.discussionSubscriber.create({
    data: { orgId, discussionId: publicTopic.id, userId: admin.id },
  });
  const authors = [admin, member, client];
  const roots: string[] = [];
  for (let i = 1; i <= 55; i += 1) {
    const row = await prisma.discussionMessage.create({
      data: {
        orgId,
        discussionId: publicTopic.id,
        authorId: authors[i % 3]!.id,
        body: `Top-level message #${i}`,
        createdAt: at(i),
        updatedAt: at(i),
      },
    });
    roots.push(row.id);
  }
  const bigRoot = roots[54]!;
  for (let j = 1; j <= 23; j += 1) {
    await prisma.discussionMessage.create({
      data: {
        orgId,
        discussionId: publicTopic.id,
        parentMessageId: bigRoot,
        authorId: (j % 2 ? member : client).id,
        body: `Reply #${j} on message #55`,
        createdAt: at(60 + j),
        updatedAt: at(60 + j),
      },
    });
  }
  await prisma.discussionMessage.create({
    data: {
      orgId,
      discussionId: publicTopic.id,
      parentMessageId: roots[53]!,
      authorId: member.id,
      body: "Only reply on message #54",
      createdAt: at(100),
      updatedAt: at(100),
    },
  });

  const privateTopic = await prisma.discussion.create({
    data: {
      orgId,
      projectId: PROJECT_ID,
      title: `Threads Browser private ${runId}`,
      visibility: "private",
      createdByUserId: admin.id,
    },
  });
  await prisma.discussionParticipant.createMany({
    data: [
      { orgId, discussionId: privateTopic.id, userId: admin.id },
      { orgId, discussionId: privateTopic.id, userId: member.id },
    ],
  });
  const privRoot = await prisma.discussionMessage.create({
    data: { orgId, discussionId: privateTopic.id, authorId: admin.id, body: "Private root" },
  });
  await prisma.discussionMessage.create({
    data: {
      orgId,
      discussionId: privateTopic.id,
      parentMessageId: privRoot.id,
      authorId: member.id,
      body: "Private reply by member",
    },
  });

  const archivedTopic = await prisma.discussion.create({
    data: {
      orgId,
      projectId: PROJECT_ID,
      title: `Threads Browser archived ${runId}`,
      createdByUserId: admin.id,
      archivedAt: new Date(),
    },
  });
  const archRoot = await prisma.discussionMessage.create({
    data: { orgId, discussionId: archivedTopic.id, authorId: admin.id, body: "Archived root" },
  });
  await prisma.discussionMessage.create({
    data: {
      orgId,
      discussionId: archivedTopic.id,
      parentMessageId: archRoot.id,
      authorId: member.id,
      body: "Archived reply",
    },
  });

  console.log(
    JSON.stringify(
      {
        orgId,
        projectId: PROJECT_ID,
        publicTopicId: publicTopic.id,
        bigRootId: bigRoot,
        root54Id: roots[53],
        privateTopicId: privateTopic.id,
        privateRootId: privRoot.id,
        archivedTopicId: archivedTopic.id,
      },
      null,
      2,
    ),
  );
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
