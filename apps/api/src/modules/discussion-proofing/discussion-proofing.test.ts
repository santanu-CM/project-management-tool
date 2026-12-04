import { describe, expect, it } from "vitest";
import type { OrgRole } from "@prisma/client";
import { ErrorCode } from "../../errors.js";
import { AuditAction, createMemoryAudits, type AuditWriteInput } from "../../lib/audit.js";
import type { ObjectStore } from "../../lib/object-store.js";
import {
  buildDiscussionProofAnnotationChangedEvent,
  buildDiscussionProofFileUploadedEvent,
  type DiscussionProofAnnotationChangedInput,
  type DiscussionProofingEventPublisher,
} from "./discussion-proofing.events.js";
import type {
  AnnotationGeometry,
  AnnotationPatch,
  DiscussionAnnotationRecord,
  DiscussionProofAttachmentRecord,
  DiscussionProofingRepository,
  DiscussionRef,
  ProjectRef,
  MemberRef,
} from "./discussion-proofing.repository.js";
import { DiscussionProofingService } from "./discussion-proofing.service.js";

const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const DISCUSSION = "00000000-0000-4000-8000-000000000031";
const PRIVATE_DISCUSSION = "00000000-0000-4000-8000-000000000032";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const OUTSIDER = "00000000-0000-4000-8000-000000000099";
const CLIENT = "00000000-0000-4000-8000-000000000007";
const IMAGE = "00000000-0000-4000-8000-000000000091";
const DRAFT = "00000000-0000-4000-8000-000000000092";
const NOW = new Date("2026-10-08T12:00:00.000Z");
const KEY = `orgs/${ORG}/projects/${PROJECT}/discussions/${DISCUSSION}/${IMAGE}/mock.png`;

const NAMES: Record<string, string> = {
  [MEMBER]: "Max Member",
  [CLIENT]: "Cy Client",
};

function attachment(
  id: string,
  overrides: Partial<DiscussionProofAttachmentRecord> = {},
): DiscussionProofAttachmentRecord {
  return {
    id,
    orgId: ORG,
    projectId: PROJECT,
    discussionId: DISCUSSION,
    messageId: "00000000-0000-4000-8000-000000000041",
    uploadedByUserId: MEMBER,
    r2Key: KEY,
    originalFilename: "mock.png",
    contentType: "image/png",
    byteSize: 100,
    version: 1,
    approvalStatus: "pending",
    proofRootId: null,
    approvalDecidedByUserId: null,
    approvalDecidedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

class FakeRepo implements DiscussionProofingRepository {
  projects: ProjectRef[] = [{ id: PROJECT, orgId: ORG }];
  members: MemberRef[] = [
    { userId: MEMBER, role: "member" },
    { userId: CLIENT, role: "client" },
    { userId: OUTSIDER, role: "member" },
  ];
  discussions: DiscussionRef[] = [
    {
      id: DISCUSSION,
      orgId: ORG,
      projectId: PROJECT,
      visibility: "public",
      archivedAt: null,
      deletedAt: null,
    },
    {
      id: PRIVATE_DISCUSSION,
      orgId: ORG,
      projectId: PROJECT,
      visibility: "private",
      archivedAt: null,
      deletedAt: null,
    },
  ];
  participants = new Set<string>([MEMBER]);
  attachments: DiscussionProofAttachmentRecord[] = [
    attachment(IMAGE),
    attachment(DRAFT, { messageId: null, discussionId: DISCUSSION }),
    attachment("00000000-0000-4000-8000-000000000093", {
      discussionId: PRIVATE_DISCUSSION,
      messageId: "00000000-0000-4000-8000-000000000042",
    }),
  ];
  annotations: DiscussionAnnotationRecord[] = [];
  seq = new Map<string, number>();
  audits = createMemoryAudits();

  async findProject(orgId: string, projectId: string) {
    return this.projects.find((p) => p.orgId === orgId && p.id === projectId) ?? null;
  }
  async findProjectMember(orgId: string, projectId: string, userId: string) {
    const row = this.members.find((m) => m.userId === userId);
    return row && orgId === ORG && projectId === PROJECT ? row : null;
  }
  async findDiscussion(orgId: string, projectId: string, discussionId: string) {
    return this.discussions.find((d) => d.id === discussionId && d.orgId === orgId && d.projectId === projectId) ?? null;
  }
  async isParticipant(_orgId: string, discussionId: string, userId: string) {
    return discussionId === PRIVATE_DISCUSSION ? this.participants.has(userId) : true;
  }
  async listEligibleParticipantIds() {
    return [...this.participants];
  }
  async listActiveAdminManagerIds() {
    return [];
  }
  async findAttachment(orgId: string, discussionId: string, attachmentId: string) {
    return (
      this.attachments.find(
        (a) => a.id === attachmentId && a.orgId === orgId && a.discussionId === discussionId,
      ) ?? null
    );
  }
  async listVersionFamily(orgId: string, discussionId: string, rootId: string) {
    return this.attachments.filter(
      (a) =>
        a.orgId === orgId &&
        a.discussionId === discussionId &&
        (a.id === rootId || a.proofRootId === rootId),
    );
  }
  async createVersionRow(): Promise<never> {
    throw new Error("not implemented in unit test");
  }
  async setApprovalDecision(): Promise<never> {
    throw new Error("not implemented");
  }
  async countAnnotations(orgId: string, attachmentId: string) {
    return this.annotations.filter((a) => a.orgId === orgId && a.attachmentId === attachmentId).length;
  }
  async listAnnotations(orgId: string, attachmentId: string, page: { afterNumber: number; limit: number }) {
    return this.annotations
      .filter((a) => a.orgId === orgId && a.attachmentId === attachmentId && a.number > page.afterNumber)
      .slice(0, page.limit);
  }
  async findAnnotation(orgId: string, attachmentId: string, annotationId: string) {
    return (
      this.annotations.find(
        (a) => a.id === annotationId && a.orgId === orgId && a.attachmentId === attachmentId,
      ) ?? null
    );
  }
  async createAnnotation(input: {
    orgId: string;
    projectId: string;
    discussionId: string;
    attachmentId: string;
    authorId: string;
    body: string;
    geometry: AnnotationGeometry;
    audit: AuditWriteInput;
  }) {
    const number = (this.seq.get(input.attachmentId) ?? 0) + 1;
    this.seq.set(input.attachmentId, number);
    const row: DiscussionAnnotationRecord = {
      id: `ann-${number}`,
      orgId: input.orgId,
      projectId: input.projectId,
      discussionId: input.discussionId,
      attachmentId: input.attachmentId,
      number,
      author: { id: input.authorId, name: NAMES[input.authorId] ?? "?" },
      body: input.body,
      resolvedAt: null,
      resolvedBy: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...input.geometry,
    };
    this.annotations.push(row);
    await this.audits.write(input.audit);
    return row;
  }
  async updateAnnotation() {
    return null;
  }
  async deleteAnnotation() {
    return false;
  }
}

class FakeStore implements ObjectStore {
  async presignPut() {
    return "https://minio.test/put";
  }
  async presignGet(input: { key: string }) {
    return `https://minio.test/${input.key}`;
  }
  async head() {
    return null;
  }
  async get() {
    return null;
  }
  async getRange() {
    return null;
  }
  async delete() {}
}

class RecordingPublisher implements DiscussionProofingEventPublisher {
  changes: DiscussionProofAnnotationChangedInput[] = [];
  async annotationChanged(input: DiscussionProofAnnotationChangedInput) {
    this.changes.push(input);
  }
  async fileUploaded() {}
}

function setup() {
  const repo = new FakeRepo();
  const store = new FakeStore();
  const events = new RecordingPublisher();
  const service = new DiscussionProofingService(
    repo,
    store,
    { now: () => NOW },
    events,
    { r2PresignGetExpiresIn: "5m", r2PresignPutExpiresIn: "15m" },
  );
  return { repo, service, events };
}

const actor = (userId: string, role: OrgRole = "member") => ({
  orgId: ORG,
  projectId: PROJECT,
  userId,
  role,
});

describe("discussion-proofing events", () => {
  it("builds ID-only v1 payloads", () => {
    const changed = buildDiscussionProofAnnotationChangedEvent({
      orgId: ORG,
      projectId: PROJECT,
      discussionId: DISCUSSION,
      attachmentId: IMAGE,
      annotationId: "a",
      change: "created",
      actorUserId: MEMBER,
      occurredAt: NOW,
      recipientUserId: MEMBER,
    });
    expect(changed.name).toBe("discussion_proof_annotation_changed");
    expect(changed.payload.recipientUserId).toBe(MEMBER);
    const uploaded = buildDiscussionProofFileUploadedEvent({
      orgId: ORG,
      projectId: PROJECT,
      discussionId: DISCUSSION,
      attachmentId: IMAGE,
      proofRootId: IMAGE,
      version: 1,
      contentType: "image/png",
      uploadedByUserId: MEMBER,
      occurredAt: NOW,
    });
    expect(uploaded.name).toBe("discussion_proof_file_uploaded");
  });
});

describe("DiscussionProofingService", () => {
  it("rejects draft and non-proofable attachments", async () => {
    const { service } = setup();
    await expect(service.getProof(actor(MEMBER), DISCUSSION, DRAFT)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_PROOF_NOT_SUPPORTED,
    });
  });

  it("returns proof metadata without storage key", async () => {
    const { service } = setup();
    const proof = await service.getProof(actor(MEMBER), DISCUSSION, IMAGE);
    expect(proof.attachment.id).toBe(IMAGE);
    expect(proof.attachment).not.toHaveProperty("r2Key");
    expect(proof.permissions.canAnnotate).toBe(true);
  });

  it("private non-participant gets DISCUSSION_NOT_FOUND", async () => {
    const { service, repo } = setup();
    const privateFile = "00000000-0000-4000-8000-000000000093";
    await expect(service.getProof(actor(OUTSIDER), PRIVATE_DISCUSSION, privateFile)).rejects.toMatchObject({
      code: ErrorCode.DISCUSSION_NOT_FOUND,
    });
    repo.participants.add(OUTSIDER);
    await expect(service.getProof(actor(OUTSIDER), PRIVATE_DISCUSSION, privateFile)).resolves.toBeDefined();
  });

  it("creates annotation and publishes change", async () => {
    const { service, events } = setup();
    const row = await service.createAnnotation(actor(MEMBER), DISCUSSION, IMAGE, {
      kind: "pin",
      x: 0.5,
      y: 0.5,
      body: "Fix logo",
    });
    expect(row.number).toBe(1);
    expect(events.changes).toHaveLength(1);
    expect(events.changes[0]?.change).toBe("created");
  });

  it("blocks writes on archived discussion", async () => {
    const { service, repo } = setup();
    repo.discussions[0]!.archivedAt = NOW;
    await expect(
      service.createAnnotation(actor(MEMBER), DISCUSSION, IMAGE, {
        kind: "pin",
        x: 0.5,
        y: 0.5,
        body: "nope",
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DISCUSSION_ARCHIVED });
  });

  it("writes audit on annotation create", async () => {
    const { service, repo } = setup();
    await service.createAnnotation(actor(MEMBER), DISCUSSION, IMAGE, {
      kind: "pin",
      x: 0.5,
      y: 0.5,
      body: "note",
    });
    const actions = repo.audits.rows.map((e) => e.action);
    expect(actions).toContain(AuditAction.DISCUSSION_PROOF_ANNOTATION_CREATED);
  });
});
