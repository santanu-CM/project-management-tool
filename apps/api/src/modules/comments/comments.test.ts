import { describe, expect, it } from "vitest";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { noopCommentEventPublisher, type CommentEventPublisher } from "./comments.events.js";
import {
  CommentAttachmentLinkError,
  type CommentAttachmentRecord,
  type CommentRecord,
  type CommentsRepository,
  type MemberRef,
  type ProjectRef,
  type TaskRef,
} from "./comments.repository.js";
import { CommentsService } from "./comments.service.js";
import { AuditAction, createMemoryAudits, type AuditWriteInput } from "../../lib/audit.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const HIDDEN_PROJECT = "00000000-0000-4000-8000-000000000023";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const CLIENT = "00000000-0000-4000-8000-000000000006";
const TASK = "00000000-0000-4000-8000-000000000041";
const NOW = new Date("2026-09-15T12:00:00.000Z");

class RecordingPublisher implements CommentEventPublisher {
  added: Parameters<CommentEventPublisher["commentAdded"]>[0][] = [];
  async commentAdded(input: Parameters<CommentEventPublisher["commentAdded"]>[0]) {
    this.added.push(input);
  }
}

class FakeRepo implements CommentsRepository {
  projects: ProjectRef[] = [{ id: PROJECT, orgId: ORG }];
  projectMembers: { orgId: string; projectId: string; userId: string; role: OrgRole }[] = [
    { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" },
    { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" },
    { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" },
  ];
  tasks: TaskRef[] = [{ id: TASK, orgId: ORG, projectId: PROJECT }];
  comments: CommentRecord[] = [];
  attachments: CommentAttachmentRecord[] = [];
  seq = 0;
  audits = createMemoryAudits();

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((row) => row.id === projectId && row.orgId === orgId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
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
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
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
    audit?: AuditWriteInput;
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
      id: `00000000-0000-4000-8000-0000000001${String(++this.seq).padStart(2, "0")}`,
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
    if (input.audit) {
      await this.audits.write({
        ...input.audit,
        orgId: input.orgId,
        resourceId: row.id,
        taskId: input.taskId,
        metadata: { ...(input.audit.metadata ?? {}), commentId: row.id },
      });
    }
    return row;
  }
  async updateComment(input: {
    orgId: string;
    taskId: string;
    commentId: string;
    body: string;
    attachmentIds?: string[];
    authorId: string;
    audit?: AuditWriteInput;
  }) {
    const row = await this.findComment(input.orgId, input.taskId, input.commentId);
    if (!row) {
      return null;
    }
    row.body = input.body;
    row.updatedAt = NOW;
    const attachmentIds = [...new Set(input.attachmentIds ?? [])];
    if (attachmentIds.length > 0) {
      const linked: CommentAttachmentRecord[] = [];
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
        linked.push(attachment);
      }
      row.attachments = [...row.attachments, ...linked];
    }
    if (input.audit) {
      await this.audits.write(input.audit);
    }
    return row;
  }
  async deleteComment(orgId: string, taskId: string, commentId: string, audit?: AuditWriteInput) {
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
    if (audit) {
      await this.audits.write(audit);
    }
    return true;
  }
  async writeAuditLog(input: AuditWriteInput) {
    await this.audits.write(input);
  }
}

function svc(repo = new FakeRepo(), events: CommentEventPublisher = noopCommentEventPublisher) {
  return { repo, events, service: new CommentsService(repo, events, { now: () => NOW }) };
}

const admin = { orgId: ORG, projectId: PROJECT, userId: ADMIN, role: "admin" as const };
const member = { orgId: ORG, projectId: PROJECT, userId: MEMBER, role: "member" as const };
const client = { orgId: ORG, projectId: PROJECT, userId: CLIENT, role: "client" as const };

describe("CommentsService", () => {
  it("lists comments for a visible task", async () => {
    const { repo, service } = svc();
    await repo.createComment({ orgId: ORG, taskId: TASK, authorId: ADMIN, body: "First" });
    const rows = await service.listComments(admin, TASK);
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toBe("First");
    expect(rows[0].attachments).toEqual([]);
    expect(rows[0].createdAt).toBe("2026-09-15T12:00:00.000Z");
  });

  it("lets a client create a comment and publishes comment_added with orgId", async () => {
    const events = new RecordingPublisher();
    const { service } = svc(new FakeRepo(), events);
    const created = await service.createComment(client, TASK, { body: "Looks good", bodyOrgId: "ignored" });
    expect(created.authorId).toBe(CLIENT);
    expect(created.body).toBe("Looks good");
    expect(events.added).toEqual([
      {
        orgId: ORG,
        projectId: PROJECT,
        taskId: TASK,
        commentId: created.id,
        authorUserId: CLIENT,
        occurredAt: NOW,
      },
    ]);
  });

  it("audits comment create/edit/delete without storing the body", async () => {
    const { repo, service } = svc();
    const created = await service.createComment(member, TASK, { body: "Sensitive note" });
    expect(repo.audits.rows[0]?.action).toBe(AuditAction.COMMENT_CREATED);
    expect(repo.audits.rows[0]?.metadata).toEqual({ commentId: created.id });
    expect(JSON.stringify(repo.audits.rows[0]?.metadata)).not.toContain("Sensitive");

    await service.patchComment(member, TASK, created.id, { body: "Edited secret" });
    expect(repo.audits.rows[1]?.action).toBe(AuditAction.COMMENT_UPDATED);
    expect(JSON.stringify(repo.audits.rows[1]?.metadata)).not.toContain("Edited");

    await service.deleteComment(member, TASK, created.id);
    expect(repo.audits.rows[2]?.action).toBe(AuditAction.COMMENT_DELETED);
    expect(repo.audits.rows[2]?.metadata).toEqual({ commentId: created.id });
  });

  it("forbids a member from editing another author's comment", async () => {
    const { repo, service } = svc();
    const row = await repo.createComment({ orgId: ORG, taskId: TASK, authorId: CLIENT, body: "Mine" });
    await expect(service.patchComment(member, TASK, row.id, { body: "Stolen" })).rejects.toMatchObject({
      code: ErrorCode.AUTH_FORBIDDEN,
      statusCode: 403,
    });
  });

  it("lets an admin moderate another author's comment and does not publish on patch", async () => {
    const events = new RecordingPublisher();
    const { repo, service } = svc(new FakeRepo(), events);
    const row = await repo.createComment({ orgId: ORG, taskId: TASK, authorId: CLIENT, body: "Mine" });
    const updated = await service.patchComment(admin, TASK, row.id, { body: "Edited" });
    expect(updated.body).toBe("Edited");
    expect(events.added).toHaveLength(0);
  });

  it("lets the author delete their comment", async () => {
    const { repo, service } = svc();
    const row = await repo.createComment({ orgId: ORG, taskId: TASK, authorId: CLIENT, body: "Mine" });
    await expect(service.deleteComment(client, TASK, row.id)).resolves.toEqual({ id: row.id });
    expect(await repo.listComments(ORG, TASK)).toHaveLength(0);
  });

  it("returns COMMENT_NOT_FOUND for an unknown comment on a visible task", async () => {
    const { service } = svc();
    await expect(
      service.patchComment(admin, TASK, "00000000-0000-4000-8000-000000000099", { body: "Nope" }),
    ).rejects.toMatchObject({
      code: ErrorCode.COMMENT_NOT_FOUND,
      statusCode: 404,
    });
  });

  it("hides an unassigned project from a client", async () => {
    const { repo, service } = svc();
    repo.projects.push({ id: HIDDEN_PROJECT, orgId: ORG });
    repo.tasks.push({ id: "00000000-0000-4000-8000-000000000048", orgId: ORG, projectId: HIDDEN_PROJECT });
    await expect(
      service.listComments({ ...client, projectId: HIDDEN_PROJECT }, "00000000-0000-4000-8000-000000000048"),
    ).rejects.toMatchObject({
      code: ErrorCode.PROJECT_NOT_FOUND,
      statusCode: 404,
    });
  });

  it("returns TASK_NOT_FOUND when the task is missing in this org/project", async () => {
    const { service } = svc();
    await expect(service.listComments(admin, "00000000-0000-4000-8000-000000000042")).rejects.toMatchObject({
      code: ErrorCode.TASK_NOT_FOUND,
      statusCode: 404,
    });
  });

  it("links actor-owned attachments on create and rejects foreign ids", async () => {
    const { repo, service } = svc();
    const own: CommentAttachmentRecord = {
      id: "00000000-0000-4000-8000-000000000091",
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      commentId: null,
      uploadedByUserId: CLIENT,
      originalFilename: "shot.png",
      contentType: "image/png",
      byteSize: 12,
      version: 1,
      approvalStatus: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    };
    const otherUser: CommentAttachmentRecord = {
      ...own,
      id: "00000000-0000-4000-8000-000000000092",
      uploadedByUserId: MEMBER,
      originalFilename: "member.png",
    };
    const otherTask: CommentAttachmentRecord = {
      ...own,
      id: "00000000-0000-4000-8000-000000000093",
      taskId: "00000000-0000-4000-8000-000000000048",
      originalFilename: "other-task.png",
    };
    repo.attachments.push(own, otherUser, otherTask);

    const created = await service.createComment(client, TASK, {
      body: "",
      attachmentIds: [own.id],
    });
    expect(created.body).toBe("");
    expect(created.attachments).toHaveLength(1);
    expect(created.attachments[0].id).toBe(own.id);
    expect(created.attachments[0].commentId).toBe(created.id);
    expect(own.commentId).toBe(created.id);

    await expect(
      service.createComment(client, TASK, { body: "Nope", attachmentIds: [otherUser.id] }),
    ).rejects.toMatchObject({ code: ErrorCode.COMMENT_ATTACHMENT_INVALID, statusCode: 400 });
    expect(otherUser.commentId).toBeNull();

    await expect(
      service.createComment(client, TASK, { body: "Nope", attachmentIds: [otherTask.id] }),
    ).rejects.toMatchObject({ code: ErrorCode.COMMENT_ATTACHMENT_INVALID, statusCode: 400 });
    expect(otherTask.commentId).toBeNull();
  });

  it("links additional attachments on patch and keeps them on subsequent list", async () => {
    const { repo, service } = svc();
    const created = await service.createComment(member, TASK, { body: "Has text" });
    const png: CommentAttachmentRecord = {
      id: "00000000-0000-4000-8000-000000000094",
      orgId: ORG,
      projectId: PROJECT,
      taskId: TASK,
      commentId: null,
      uploadedByUserId: MEMBER,
      originalFilename: "extra.png",
      contentType: "image/png",
      byteSize: 12,
      version: 1,
      approvalStatus: "pending",
      createdAt: NOW,
      updatedAt: NOW,
    };
    const pdf: CommentAttachmentRecord = {
      ...png,
      id: "00000000-0000-4000-8000-000000000095",
      originalFilename: "notes.pdf",
      contentType: "application/pdf",
    };
    repo.attachments.push(png, pdf);
    const updated = await service.patchComment(member, TASK, created.id, {
      body: "Has text and files",
      attachmentIds: [png.id, pdf.id],
    });
    expect(updated.attachments.map((row) => row.id).sort()).toEqual([png.id, pdf.id].sort());
    expect(png.commentId).toBe(created.id);
    expect(pdf.commentId).toBe(created.id);

    const listed = await service.listComments(member, TASK);
    const row = listed.find((item) => item.id === created.id);
    expect(row?.attachments.map((item) => item.id).sort()).toEqual([png.id, pdf.id].sort());
    // Simulate post-save: linked rows must not be treated as deletable Files orphans.
    expect(repo.attachments.filter((item) => item.commentId === created.id)).toHaveLength(2);
  });
});
