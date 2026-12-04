import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const org = await prisma.organization.findFirst({ where: { slug: "acme" } });
const proj = await prisma.project.findFirst({ where: { orgId: org!.id, deletedAt: null } });
const row = await prisma.discussionMessageAttachment.findFirst({
  where: {
    orgId: org!.id,
    messageId: { not: null },
    contentType: { startsWith: "image/" },
    approvalStatus: "pending",
  },
  orderBy: { createdAt: "desc" },
});
if (!row) {
  console.error("no linked pending image attachment");
  process.exit(1);
}
console.log(
  `http://127.0.0.1:5173/projects/${row.projectId}/discussion/${row.discussionId}/proof/${row.id}`,
);
await prisma.$disconnect();
