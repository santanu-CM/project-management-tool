/**
 * Controlled fan-out latency: R=1 / R=5 / R=20 mentionable recipients.
 * Provisions temporary project-visible users, measures repeated message POSTs,
 * reports p50/p95. Optional Prisma query count via companion N+1 probe.
 *
 * Run: npx tsx --env-file=.env scripts/measure-discussion-fanout.ts
 */
import bcrypt from "bcrypt";
import { OrgRole, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { seedPassword } from "./seed-password.js";

const API = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PASS = seedPassword();
const ORG = "00000000-0000-4000-8000-000000000011";
const PROJECT = "00000000-0000-4000-8000-000000000021";
const ADMIN_EMAIL = "admin-a@acme.example";
const SAMPLES = Number(process.env.C3_PERF_SAMPLES ?? "12");
const WARMUP = Number(process.env.C3_PERF_WARMUP ?? "2");
const FIXTURE_TAG = "c3perf";

type Envelope<T> = { success: boolean; data: T | null; error: { code: string } | null };

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

async function req<T>(
  path: string,
  opts: { method?: string; token?: string; orgId?: string; body?: unknown } = {},
): Promise<{ status: number; ms: number; body: Envelope<T> }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.orgId) headers["X-Org-Id"] = opts.orgId;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const t0 = performance.now();
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const ms = performance.now() - t0;
  const body = (await res.json()) as Envelope<T>;
  return { status: res.status, ms, body };
}

async function login(email: string) {
  const { status, body } = await req<{ accessToken: string; user: { id: string } }>(
    "/api/v1/auth/login",
    { method: "POST", body: { email, password: PASS } },
  );
  if (status !== 200 || !body.data) throw new Error(`login failed ${email} ${status}`);
  return body.data;
}

async function ensureFixtureUsers(prisma: PrismaClient, count: number) {
  const passwordHash = await bcrypt.hash(PASS, 10);
  const users: { id: string; email: string; name: string }[] = [];
  for (let i = 0; i < count; i++) {
    const email = `${FIXTURE_TAG}-${i}@acme.example`;
    const name = `Notify Perf ${i}`;
    let row = await prisma.user.findFirst({ where: { email } });
    if (!row) {
      row = await prisma.user.create({
        data: {
          id: randomUUID(),
          email,
          name,
          passwordHash,
          timezone: "UTC",
        },
      });
    } else {
      row = await prisma.user.update({
        where: { id: row.id },
        data: { deletedAt: null, passwordHash, name },
      });
    }
    await prisma.orgMember.upsert({
      where: { orgId_userId: { orgId: ORG, userId: row.id } },
      create: { orgId: ORG, userId: row.id, role: OrgRole.member, disabledAt: null },
      update: { disabledAt: null, role: OrgRole.member },
    });
    await prisma.projectMember.upsert({
      where: {
        projectId_userId: { projectId: PROJECT, userId: row.id },
      },
      create: {
        orgId: ORG,
        projectId: PROJECT,
        userId: row.id,
        role: OrgRole.member,
      },
      update: { role: OrgRole.member },
    });
    users.push({ id: row.id, email, name });
  }
  return users;
}

async function cleanupFixtureUsers(prisma: PrismaClient) {
  const rows = await prisma.user.findMany({
    where: { email: { startsWith: `${FIXTURE_TAG}-` } },
    select: { id: true },
  });
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return 0;
  await prisma.discussionSubscriber.deleteMany({ where: { userId: { in: ids } } });
  await prisma.projectMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.orgMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  return ids.length;
}

async function measureSeries(input: {
  token: string;
  discussionId: string;
  mentionUserIds: string[];
  samples: number;
  warmup: number;
  label: string;
}) {
  const times: number[] = [];
  const statuses: number[] = [];
  const messageIds: string[] = [];
  const total = input.samples + input.warmup;
  for (let i = 0; i < total; i++) {
    let attempt = 0;
    let status = 0;
    let ms = 0;
    let body: Envelope<{ id: string }> = { success: false, data: null, error: null };
    while (attempt < 6) {
      const res = await req<{ id: string }>(
        `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${input.discussionId}/messages`,
        {
          method: "POST",
          token: input.token,
          orgId: ORG,
          body: {
            body: `${input.label} sample=${i} R=${input.mentionUserIds.length} t=${Date.now()}`,
            mentionUserIds: input.mentionUserIds,
          },
        },
      );
      status = res.status;
      ms = res.ms;
      body = res.body;
      if (status !== 429) break;
      attempt += 1;
      const waitMs = 15_000 * attempt;
      console.log(`  rate-limited ${input.label} i=${i} attempt=${attempt}; sleep ${waitMs}ms`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
    if (status !== 201 && status !== 200) {
      throw new Error(
        `${input.label} post failed status=${status} code=${body.error?.code} i=${i}`,
      );
    }
    // Pace under discussions route rate limit (30/min) without skewing RTT timing.
    await new Promise((r) => setTimeout(r, 2100));
    if (i >= input.warmup) {
      times.push(ms);
      statuses.push(status);
      if (body.data?.id) messageIds.push(body.data.id);
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  return {
    label: input.label,
    recipientCount: input.mentionUserIds.length,
    recipientSource: "mentions" as const,
    sampleCount: times.length,
    p50: Math.round(percentile(sorted, 50)),
    p95: Math.round(percentile(sorted, 95)),
    min: Math.round(sorted[0] ?? NaN),
    max: Math.round(sorted[sorted.length - 1] ?? NaN),
    mean: Math.round(times.reduce((a, b) => a + b, 0) / times.length),
    timesMs: times.map((t) => Math.round(t)),
    messageIds,
  };
}

async function main() {
  const prisma = new PrismaClient();
  const keep = process.env.C3_PERF_KEEP === "1";
  try {
    if (!keep) {
      const cleaned = await cleanupFixtureUsers(prisma);
      if (cleaned > 0) console.log(`cleaned prior fixtures: ${cleaned}`);
    }

    console.log(`provisioning ${20} fixture recipients…`);
    const recipients = await ensureFixtureUsers(prisma, 20);
    const visible = await prisma.projectMember.count({
      where: {
        orgId: ORG,
        projectId: PROJECT,
        user: {
          deletedAt: null,
          orgMembers: { some: { orgId: ORG, disabledAt: null } },
        },
      },
    });
    console.log(`project-visible members (incl. seed + fixtures): ${visible}`);

    const admin = await login(ADMIN_EMAIL);
    const topic = await req<{ id: string }>(`/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions`, {
      method: "POST",
      token: admin.accessToken,
      orgId: ORG,
      body: { title: `Notify perf fixture ${Date.now()}` },
    });
    if (topic.status !== 201 && topic.status !== 200) {
      throw new Error(`create topic ${topic.status} ${topic.body.error?.code}`);
    }
    const discussionId = topic.body.data!.id;

    const series = [
      { R: 1, ids: recipients.slice(0, 1).map((u) => u.id) },
      { R: 5, ids: recipients.slice(0, 5).map((u) => u.id) },
      { R: 20, ids: recipients.slice(0, 20).map((u) => u.id) },
    ];

    const results = [];
    for (const s of series) {
      console.log(`measuring R=${s.R} samples=${SAMPLES} warmup=${WARMUP}…`);
      const row = await measureSeries({
        token: admin.accessToken,
        discussionId,
        mentionUserIds: s.ids,
        samples: SAMPLES,
        warmup: WARMUP,
        label: `mentions_R${s.R}`,
      });
      // Confirm one notification per (messageId, recipient) for last sample
      const lastMsg = row.messageIds[row.messageIds.length - 1];
      if (lastMsg) {
        const notifCount = await prisma.notification.count({
          where: {
            orgId: ORG,
            payload: { path: ["messageId"], equals: lastMsg },
          },
        });
        results.push({ ...row, lastMessageNotifCount: notifCount, targetP95: 300, pass: row.p95 < 300 });
      } else {
        results.push({ ...row, lastMessageNotifCount: null, targetP95: 300, pass: row.p95 < 300 });
      }
    }

    // Subscriber-only path for R=5 (no mentions): subscribe 5 fixtures, post without mentions
    const subUsers = recipients.slice(0, 5);
    for (const u of subUsers) {
      await prisma.discussionSubscriber.createMany({
        data: [{ orgId: ORG, discussionId, userId: u.id }],
        skipDuplicates: true,
      });
    }
    console.log(`measuring subscriber-only R=5…`);
    const subTimes: number[] = [];
    for (let i = 0; i < SAMPLES + WARMUP; i++) {
      let attempt = 0;
      let status = 0;
      let ms = 0;
      let body: Envelope<{ id: string }> = { success: false, data: null, error: null };
      while (attempt < 6) {
        const res = await req<{ id: string }>(
          `/api/v1/orgs/${ORG}/projects/${PROJECT}/discussions/${discussionId}/messages`,
          {
            method: "POST",
            token: admin.accessToken,
            orgId: ORG,
            body: { body: `sub-only sample=${i} t=${Date.now()}` },
          },
        );
        status = res.status;
        ms = res.ms;
        body = res.body;
        if (status !== 429) break;
        attempt += 1;
        await new Promise((r) => setTimeout(r, 15_000 * attempt));
      }
      if (status !== 201 && status !== 200) {
        throw new Error(`sub-only failed ${status} ${body.error?.code}`);
      }
      await new Promise((r) => setTimeout(r, 2100));
      if (i >= WARMUP) subTimes.push(ms);
    }
    const subSorted = [...subTimes].sort((a, b) => a - b);
    results.push({
      label: "subscribers_R5",
      recipientCount: 5,
      recipientSource: "subscribers",
      sampleCount: subTimes.length,
      p50: Math.round(percentile(subSorted, 50)),
      p95: Math.round(percentile(subSorted, 95)),
      min: Math.round(subSorted[0]!),
      max: Math.round(subSorted[subSorted.length - 1]!),
      mean: Math.round(subTimes.reduce((a, b) => a + b, 0) / subTimes.length),
      timesMs: subTimes.map((t) => Math.round(t)),
      targetP95: 300,
      pass: percentile(subSorted, 95) < 300,
    });

    console.log(JSON.stringify({ discussionId, SAMPLES, WARMUP, results }, null, 2));
    const fail = results.filter((r) => !r.pass);
    if (fail.length) {
      console.log(`FAIL: ${fail.map((f) => `${f.label} p95=${f.p95}`).join(", ")}`);
      process.exitCode = 2;
    } else {
      console.log("PASS: all series p95 < 300ms");
    }
  } finally {
    if (!keep) {
      const n = await cleanupFixtureUsers(prisma);
      console.log(`cleanup fixtures removed=${n}`);
    }
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
