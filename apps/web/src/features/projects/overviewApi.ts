import { apiRequest } from "../../lib/api";

export type OverviewDueBuckets = {
  overdue: number;
  dueToday: number;
  upcoming: number;
  noDate: number;
};

export type OverviewTimeLoggedRow = {
  userId: string | null;
  name: string;
  durationSeconds: number;
};

export type OverviewTimesheetBuckets = {
  billableSeconds: number;
  nonBillableSeconds: number;
};

export type OverviewSummary = {
  dueBuckets: OverviewDueBuckets;
  timeLoggedByAssignee: OverviewTimeLoggedRow[];
  timesheets: {
    windowDays: number;
    my: OverviewTimesheetBuckets;
    all: OverviewTimesheetBuckets | null;
    canViewAll: boolean;
  };
  burnup: {
    points: { date: string; totalTasks: number; completedTasks: number }[];
    trackingStartedAt: string | null;
    ready: boolean;
  };
};

export type ProjectActivity = {
  id: string;
  orgId: string | null;
  taskId: string | null;
  taskTitle: string | null;
  taskNumber: number | null;
  actorUserId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  createdAt: string;
  metadata: Record<string, unknown>;
};

export type ProjectActivitiesQuery = {
  limit?: number;
  cursor?: string | null;
  q?: string;
  from?: string;
  to?: string;
};

export function fetchOverviewSummary(
  accessToken: string,
  orgId: string,
  projectId: string,
  today: string,
) {
  return apiRequest<OverviewSummary>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/overview/summary?today=${encodeURIComponent(today)}`,
    { accessToken, orgId },
  );
}

export function fetchProjectActivities(
  accessToken: string,
  orgId: string,
  projectId: string,
  opts?: ProjectActivitiesQuery,
) {
  const params = new URLSearchParams();
  if (opts?.limit) {
    params.set("limit", String(opts.limit));
  }
  if (opts?.cursor) {
    params.set("cursor", opts.cursor);
  }
  if (opts?.q?.trim()) {
    params.set("q", opts.q.trim());
  }
  if (opts?.from) {
    params.set("from", opts.from);
  }
  if (opts?.to) {
    params.set("to", opts.to);
  }
  const q = params.toString();
  return apiRequest<{ activities: ProjectActivity[]; nextCursor: string | null }>(
    `/api/v1/orgs/${orgId}/projects/${projectId}/activities${q ? `?${q}` : ""}`,
    { accessToken, orgId },
  );
}
