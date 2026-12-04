import bcrypt from "bcrypt";
import { OrgRole, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { seedPassword } from "./seed-password.js";

const p = new PrismaClient();
const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const email = "manager-a@acme.example";
const hash = await bcrypt.hash(seedPassword(), 10);
let u = await p.user.findFirst({ where: { email } });
if (!u) {
  u = await p.user.create({
    data: { id: randomUUID(), email, name: "Acme Manager", passwordHash: hash, timezone: "UTC" },
  });
} else {
  await p.user.update({ where: { id: u.id }, data: { passwordHash: hash, deletedAt: null } });
}
await p.orgMember.upsert({
  where: { orgId_userId: { orgId: ORG, userId: u.id } },
  create: { orgId: ORG, userId: u.id, role: OrgRole.manager },
  update: { role: OrgRole.manager, disabledAt: null },
});
await p.projectMember.upsert({
  where: { projectId_userId: { projectId: PROJECT, userId: u.id } },
  create: { orgId: ORG, projectId: PROJECT, userId: u.id, role: OrgRole.manager },
  update: { role: OrgRole.manager },
});
console.log("manager ready", u.id);
await p.$disconnect();
