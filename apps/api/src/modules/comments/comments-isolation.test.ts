import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import type { AuthRepository, AuthUserRecord } from "../auth/auth.repository.js";
import { createJwtSigner } from "../auth/auth.jwt.js";
import { createAuthGuards } from "../../plugins/auth-guards.js";
import { registerErrorHandler } from "../../plugins/error-handler.js";
import type { OrgMemberRecord, OrgRecord, OrgRepository } from "../orgs/orgs.repository.js";
import { noopCommentEventPublisher } from "./comments.events.js";
import {
  CommentAttachmentLinkError,
  type CommentAttachmentRecord,
  type CommentRecord,
  type CommentsRepository,
  type MemberRef,
  type ProjectRef,
  type TaskRef,
} from "./comments.repository.js";
import { registerCommentRoutes } from "./comments.routes.js";
import { CommentsService } from "./comments.service.js";

const ORG_A = "00000000-0000-4000-8000-000000000011";
const ORG_B = "00000000-0000-4000-8000-000000000012";
const ADMIN_A = "00000000-0000-4000-8000-000000000002";
const MEMBER_A = "00000000-0000-4000-8000-000000000003";
const ADMIN_B = "00000000-0000-4000-8000-000000000004";
const CLIENT_A = "00000000-0000-4000-8000-000000000006";
const PROJECT_A1 = "00000000-0000-4000-8000-000000000021";
const PROJECT_A2 = "00000000-0000-4000-8000-000000000023";
const PROJECT_B = "00000000-0000-4000-8000-000000000022";
const TASK_A = "00000000-0000-4000-8000-000000000041";
const TASK_A2 = "00000000-0000-4000-8000-000000000043";
const TASK_B = "00000000-0000-4000-8000-000000000042";
const COMMENT_A = "00000000-0000-4000-8000-000000000081";
const COMMENT_B = "00000000-0000-4000-8000-000000000082";
const ATTACH_A = "00000000-0000-4000-8000-000000000091";
const ATTACH_B = "00000000-0000-4000-8000-000000000092";
const NOW = new Date("2026-09-15T12:00:00.000Z");

class Store implements AuthRepository, OrgRepository, CommentsRepository {
  users: AuthUserRecord[] = [];
  orgs: OrgRecord[] = [];
  members: OrgMemberRecord[] = [];
  projects: ProjectRef[] = [];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [];
  tasks: TaskRef[] = [];
  comments: CommentRecord[] = [];
  attachments: CommentAttachmentRecord[] = [];
  seq = 90;

  async findUserByEmail(email: string) {
    return this.users.find((user) => user.email.toLowerCase() === email.toLowerCase()) ?? null;
  }
  async findUserById(id: string) {
    return this.users.find((user) => user.id === id) ?? null;
  }
  async createRefreshToken(): Promise<void> {}
  async findRefreshTokenByHash() {
    return null;
  }
  async rotateRefreshToken(): Promise<void> {}
  async revokeRefreshToken(): Promise<void> {}
  async createPasswordResetToken(): Promise<void> {}
  async findPasswordResetByHash() {
    return null;
  }
  async completePasswordReset(): Promise<void> {}
  async findOrgById(id: string) {
    return this.orgs.find((org) => org.id === id) ?? null;
  }
  async findOrgBySlug() {
    return null;
  }
  async listOrgsByIds(ids: string[]) {
    return this.orgs.filter((org) => ids.includes(org.id));
  }
  async listMembersPage(orgId: string, query: { limit: number; offset: number; q: string }) {
    const all = this.members.filter((row: { orgId: string }) => row.orgId === orgId);
    void query.q;
    return { rows: all.slice(query.offset, query.offset + query.limit), total: all.length };
  }
  async listMembersForExport(orgId: string, _q: string, max: number) {
    return this.members.filter((row: { orgId: string }) => row.orgId === orgId).slice(0, max);
  }
  async findMember(orgId: string, userId: string) {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    return row
      ? { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt }
      : null;
  }
  async countActiveAdmins(orgId: string) {
    return this.members.filter(
      (member) => member.orgId === orgId && member.role === "admin" && member.disabledAt === null,
    ).length;
  }
  async setMemberDisabledAt(orgId: string, userId: string, disabledAt: Date | null) {
    const row = this.members.find((member) => member.orgId === orgId && member.userId === userId);
    if (!row) throw new Error("member not found");
    row.disabledAt = disabledAt;
    return { orgId: row.orgId, userId: row.userId, role: row.role, disabledAt: row.disabledAt };
  }
  async findPendingInvite() {
    return null;
  }
  async findInviteByTokenHash() {
    return null;
  }
  async listInvitesPage() {
    return { rows: [] as never[], total: 0 };
  }
  async createOrgWithInvite(): Promise<never> {
    throw new Error("unused");
  }
  async createInvite(): Promise<never> {
    throw new Error("unused");
  }
  async writeAuditLog(): Promise<void> {}
  async acceptInvite(): Promise<never> {
    throw new Error("unused");
  }

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string): Promise<MemberRef | null> {
    const row = this.projectMembers.find(
      (member) => member.orgId === orgId && member.projectId === projectId && member.userId === userId,
    );
    return row ? { userId: row.userId, role: row.role } : null;
  }
  async findTask(orgId: string, projectId: string, taskId: string) {
    return this.tasks.find((row) => row.id === taskId && row.orgId === orgId && row.projectId === projectId) ?? null;
  }
  async listComments(orgId: string, taskId: string) {
    return this.comments
      .filter((row) => row.orgId === orgId && row.taskId === taskId)
      .map((row) => ({
        ...row,
        attachments: this.attachments.filter((item) => item.commentId === row.id),
      }));
  }
  async findComment(orgId: string, taskId: string, commentId: string) {
    return (
      this.comments.find((row) => row.id === commentId && row.orgId === orgId && row.taskId === taskId) ?? null
    );
  }
  async createComment(input: {
    orgId: string;
    taskId: string;
    authorId: string;
    body: string;
    attachmentIds?: string[];
  }) {
    const attachmentIds = [...new Set(input.attachmentIds ?? [])];
    const linked: CommentAttachmentRecord[] = [];
    for (const id of attachmentIds) {
      const row = this.attachments.find(
        (item) =>
          item.id === id &&
          item.orgId === input.orgId &&
          item.taskId === input.taskId &&
          item.uploadedByUserId === input.authorId &&
          item.commentId === null,
      );
      if (!row) {
        throw new CommentAttachmentLinkError();
      }
      linked.push(row);
    }
    const row: CommentRecord = {
      id: `00000000-0000-4000-8000-0000000000${this.seq++}`,
      orgId: input.orgId,
      taskId: input.taskId,
      authorId: input.authorId,
      body: input.body,
      createdAt: NOW,
      updatedAt: NOW,
      attachments: linked,
    };
    for (const attachment of linked) {
      attachment.commentId = row.id;
    }
    this.comments.push(row);
    return row;
  }
  async updateComment(input: {
    orgId: string;
    taskId: string;
    commentId: string;
    body: string;
    attachmentIds?: string[];
    authorId: string;
  }) {
    const row = await this.findComment(input.orgId, input.taskId, input.commentId);
    if (!row) {
      return null;
    }
    row.body = input.body;
    const attachmentIds = [...new Set(input.attachmentIds ?? [])];
    if (attachmentIds.length > 0) {
      for (const id of attachmentIds) {
        const attachment = this.attachments.find(
          (item) =>
            item.id === id &&
            item.orgId === input.orgId &&
            item.taskId === input.taskId &&
            item.uploadedByUserId === input.authorId &&
            item.commentId === null,
        );
        if (!attachment) {
          throw new CommentAttachmentLinkError();
        }
        attachment.commentId = input.commentId;
        row.attachments.push(attachment);
      }
    }
    return row;
  }
  async deleteComment(orgId: string, taskId: string, commentId: string) {
    const index = this.comments.findIndex(
      (row) => row.id === commentId && row.orgId === orgId && row.taskId === taskId,
    );
    if (index < 0) {
      return false;
    }
    this.comments.splice(index, 1);
    for (const attachment of this.attachments) {
      if (attachment.commentId === commentId) {
        attachment.commentId = null;
      }
    }
    return true;
  }
}

function seedUser(id: string, email: string, name: string, orgId: string, role: OrgRole): AuthUserRecord {
  return {
    id,
    email,
    name,
    timezone: "UTC",
    passwordHash: "hashed",
    deletedAt: null,
    isPlatformSuperAdmin: false,
    orgs: [{ orgId, role }],
  };
}

async function createHarness() {
  const store = new Store();
  store.orgs.push(
    { id: ORG_A, name: "Acme", slug: "acme", deletedAt: null },
    { id: ORG_B, name: "Globex", slug: "globex", deletedAt: null },
  );
  const adminA = seedUser(ADMIN_A, "admin-a@acme.example", "Acme Admin", ORG_A, "admin");
  const memberA = seedUser(MEMBER_A, "member-a@acme.example", "Acme Member", ORG_A, "member");
  const clientA = seedUser(CLIENT_A, "client-a@acme.example", "Acme Client", ORG_A, "client");
  const adminB = seedUser(ADMIN_B, "admin-b@globex.example", "Globex Admin", ORG_B, "admin");
  store.users.push(adminA, memberA, clientA, adminB);
  store.members.push(
    { orgId: ORG_A, userId: ADMIN_A, role: "admin", email: adminA.email, name: adminA.name, disabledAt: null },
    { orgId: ORG_A, userId: MEMBER_A, role: "member", email: memberA.email, name: memberA.name, disabledAt: null },
    { orgId: ORG_A, userId: CLIENT_A, role: "client", email: clientA.email, name: clientA.name, disabledAt: null },
    { orgId: ORG_B, userId: ADMIN_B, role: "admin", email: adminB.email, name: adminB.name, disabledAt: null },
  );
  store.projects.push(
    { id: PROJECT_A1, orgId: ORG_A },
    { id: PROJECT_A2, orgId: ORG_A },
    { id: PROJECT_B, orgId: ORG_B },
  );
  store.projectMembers.push(
    { orgId: ORG_A, projectId: PROJECT_A1, userId: ADMIN_A, role: "admin" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: MEMBER_A, role: "member" },
    { orgId: ORG_A, projectId: PROJECT_A1, userId: CLIENT_A, role: "client" },
    { orgId: ORG_B, projectId: PROJECT_B, userId: ADMIN_B, role: "admin" },
  );
  store.tasks.push(
    { id: TASK_A, orgId: ORG_A, projectId: PROJECT_A1 },
    { id: TASK_A2, orgId: ORG_A, projectId: PROJECT_A2 },
    { id: TASK_B, orgId: ORG_B, projectId: PROJECT_B },
  );
  store.comments.push(
    {
      id: COMMENT_A,
      orgId: ORG_A,
      taskId: TASK_A,
      authorId: CLIENT_A,
      body: "Acme client note",
      createdAt: NOW,
      updatedAt: NOW,
      attachments: [],
    },
    {
      id: COMMENT_B,
      orgId: ORG_B,
      taskId: TASK_B,
      authorId: ADMIN_B,
      body: "Globex secret comment",
      createdAt: NOW,
      updatedAt: NOW,
      attachments: [],
    },
  );
  store.attachments.push(
    {
      id: ATTACH_A,
      orgId: ORG_A,
      projectId: PROJECT_A1,
      taskId: TASK_A,
      commentId: null,
      uploadedByUserId: CLIENT_A,
      originalFilename: "acme.png",
      contentType: "image/png",
      byteSize: 12,
      version: 1,
      approvalStatus: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: ATTACH_B,
      orgId: ORG_B,
      projectId: PROJECT_B,
      taskId: TASK_B,
      commentId: null,
      uploadedByUserId: ADMIN_B,
      originalFilename: "globex-secret.png",
      contentType: "image/png",
      byteSize: 12,
      version: 1,
      approvalStatus: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    },
  );

  const jwt = createJwtSigner("comments-isolation-secret", "15m");
  const guards = createAuthGuards({ jwt, authRepo: store, orgRepo: store });
  const app = Fastify({ logger: false });
  await registerErrorHandler(app);
  await registerCommentRoutes(app, new CommentsService(store, noopCommentEventPublisher, { now: () => NOW }), guards);
  const token = async (user: AuthUserRecord) =>
    jwt.signAccessToken({
      sub: user.id,
      orgId: user.orgs[0].orgId,
      isPlatformSuperAdmin: false,
    });
  return {
    app,
    tokenA: await token(adminA),
    tokenMember: await token(memberA),
    tokenClient: await token(clientA),
    tokenB: await token(adminB),
  };
}

function commentsUrl(orgId: string, projectId: string, taskId: string, commentId?: string) {
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/comments`;
  return commentId ? `${base}/${commentId}` : base;
}

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("error" in body)) {
    return undefined;
  }
  return (body as { error?: { code?: string } }).error?.code;
}

describe("comment tenant isolation", () => {
  let harness: Awaited<ReturnType<typeof createHarness>>;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  it("returns 404 when Org A lists comments using Org B's task id", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_B),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("does not leak Globex comment bodies on an Acme task list", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_A },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.stringify(res.json());
    expect(body).toContain("Acme client note");
    expect(body).not.toContain("Globex");
    expect(body).not.toContain(COMMENT_B);
  });

  it("returns 404 when Org A posts a comment onto Org B's task id under Acme", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_B),
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: { body: "Stolen" },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.TASK_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("rejects Org A using Org B path/header to read Globex comments", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: commentsUrl(ORG_B, PROJECT_B, TASK_B),
      headers: { authorization: `Bearer ${harness.tokenA}`, "x-org-id": ORG_B },
    });
    expect(res.statusCode).toBe(403);
    expect([ErrorCode.ORG_ACCESS_DENIED, ErrorCode.ORG_ID_MISMATCH]).toContain(errorCode(res.json()));
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("returns 404 when Org A patches Org B's comment id under an Acme task", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "PATCH",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_A, COMMENT_B),
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "x-org-id": ORG_A,
        "content-type": "application/json",
      },
      payload: { body: "Stolen" },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.COMMENT_NOT_FOUND);
    expect(JSON.stringify(res.json())).not.toContain("Globex");
  });

  it("hides an unassigned project from an org member", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "GET",
      url: commentsUrl(ORG_A, PROJECT_A2, TASK_A2),
      headers: { authorization: `Bearer ${harness.tokenMember}` },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.json())).toBe(ErrorCode.PROJECT_NOT_FOUND);
  });

  it("lets a client create a comment and forbids a member from editing it", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: {
        authorization: `Bearer ${harness.tokenClient}`,
        "content-type": "application/json",
      },
      payload: { body: "Client feedback" },
    });
    expect(created.statusCode).toBe(201);
    const commentId = (created.json() as { data: { id: string } }).data.id;

    const stolen = await harness.app.inject({
      method: "PATCH",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_A, commentId),
      headers: {
        authorization: `Bearer ${harness.tokenMember}`,
        "content-type": "application/json",
      },
      payload: { body: "Member overwrite" },
    });
    expect(stolen.statusCode).toBe(403);
    expect(errorCode(stolen.json())).toBe(ErrorCode.AUTH_FORBIDDEN);
  });

  it("returns 400 VALIDATION_ERROR for an empty comment body", async () => {
    harness = await createHarness();
    const res = await harness.app.inject({
      method: "POST",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "content-type": "application/json",
      },
      payload: { body: "   " },
    });
    expect(res.statusCode).toBe(400);
    expect(errorCode(res.json())).toBe(ErrorCode.VALIDATION_ERROR);
  });

  it("links a client-owned Acme file and rejects a Globex attachment id", async () => {
    harness = await createHarness();
    const created = await harness.app.inject({
      method: "POST",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: {
        authorization: `Bearer ${harness.tokenClient}`,
        "content-type": "application/json",
      },
      payload: { body: "", attachmentIds: [ATTACH_A] },
    });
    expect(created.statusCode).toBe(201);
    const data = (created.json() as { data: { id: string; attachments: { id: string; commentId: string }[] } }).data;
    expect(data.attachments).toEqual([
      expect.objectContaining({ id: ATTACH_A, commentId: data.id, taskId: TASK_A }),
    ]);

    const listed = await harness.app.inject({
      method: "GET",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: { authorization: `Bearer ${harness.tokenClient}` },
    });
    expect(listed.statusCode).toBe(200);
    const body = JSON.stringify(listed.json());
    expect(body).toContain(ATTACH_A);
    expect(body).toContain(data.id);
    expect(body).not.toContain(ATTACH_B);
    expect(body).not.toContain("Globex");

    const stolen = await harness.app.inject({
      method: "POST",
      url: commentsUrl(ORG_A, PROJECT_A1, TASK_A),
      headers: {
        authorization: `Bearer ${harness.tokenA}`,
        "content-type": "application/json",
      },
      payload: { body: "Stolen file", attachmentIds: [ATTACH_B] },
    });
    expect(stolen.statusCode).toBe(400);
    expect(errorCode(stolen.json())).toBe(ErrorCode.COMMENT_ATTACHMENT_INVALID);
    expect(JSON.stringify(stolen.json())).not.toContain("Globex");
    expect(JSON.stringify(stolen.json())).not.toContain(ATTACH_B);
  });
});
