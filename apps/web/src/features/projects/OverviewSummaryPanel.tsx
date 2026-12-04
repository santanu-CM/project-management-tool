import { useTranslation } from "react-i18next";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatDuration } from "../task-detail/files";
import type { OverviewSummary } from "./overviewApi";

const BRAND = "#185ae8";
const NEUTRAL = "#64748b";
const DANGER = "#dc2626";
const WARN = "#d97706";
const MUTED = "#94a3b8";

const DUE_COLORS = {
  overdue: DANGER,
  dueToday: WARN,
  upcoming: BRAND,
  noDate: MUTED,
};

function hoursLabel(seconds: number): string {
  return `${(seconds / 3600).toFixed(1)}h`;
}

export function OverviewSummaryPanel({
  data,
  timesheetScope,
  onTimesheetScopeChange,
}: {
  data: OverviewSummary;
  timesheetScope: "my" | "all";
  onTimesheetScopeChange: (scope: "my" | "all") => void;
}) {
  const { t } = useTranslation("projects");

  const dueData = [
    { key: "overdue", name: t("summary.due.overdue"), value: data.dueBuckets.overdue },
    { key: "dueToday", name: t("summary.due.dueToday"), value: data.dueBuckets.dueToday },
    { key: "upcoming", name: t("summary.due.upcoming"), value: data.dueBuckets.upcoming },
    { key: "noDate", name: t("summary.due.noDate"), value: data.dueBuckets.noDate },
  ];
  const dueTotal = dueData.reduce((sum, row) => sum + row.value, 0);

  const timeData = data.timeLoggedByAssignee.map((row) => ({
    name: row.name,
    hours: Number((row.durationSeconds / 3600).toFixed(2)),
    seconds: row.durationSeconds,
  }));

  const sheet =
    timesheetScope === "all" && data.timesheets.all
      ? data.timesheets.all
      : data.timesheets.my;
  const sheetData = [
    {
      name: t("summary.timesheets.billable"),
      hours: Number((sheet.billableSeconds / 3600).toFixed(2)),
      seconds: sheet.billableSeconds,
    },
    {
      name: t("summary.timesheets.nonBillable"),
      hours: Number((sheet.nonBillableSeconds / 3600).toFixed(2)),
      seconds: sheet.nonBillableSeconds,
    },
  ];

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <section className="min-w-0">
        <h3 className="text-subtitle font-medium text-neutral-900">{t("summary.burnupTitle")}</h3>
        <p className="mt-1 text-caption text-neutral-600">{t("summary.burnupHint")}</p>
        {!data.burnup.ready ? (
          <p className="mt-4 rounded border border-neutral-200 bg-neutral-50 px-3 py-4 text-body text-neutral-700">
            {t("summary.burnupEmpty")}
          </p>
        ) : (
          <div className="mt-4 h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.burnup.points}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Area
                  type="monotone"
                  dataKey="totalTasks"
                  name={t("summary.burnupTotal")}
                  stroke={NEUTRAL}
                  fill={NEUTRAL}
                  fillOpacity={0.15}
                />
                <Area
                  type="monotone"
                  dataKey="completedTasks"
                  name={t("summary.burnupCompleted")}
                  stroke={BRAND}
                  fill={BRAND}
                  fillOpacity={0.25}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="min-w-0">
        <h3 className="text-subtitle font-medium text-neutral-900">{t("summary.dueTitle")}</h3>
        <p className="mt-1 text-caption text-neutral-600">{t("summary.dueHint")}</p>
        {dueTotal === 0 ? (
          <p className="mt-4 text-body text-neutral-700">{t("summary.dueEmpty")}</p>
        ) : (
          <div className="mt-4 h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={dueData}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={55}
                  outerRadius={90}
                  paddingAngle={2}
                >
                  {dueData.map((row) => (
                    <Cell
                      key={row.key}
                      fill={DUE_COLORS[row.key as keyof typeof DUE_COLORS]}
                    />
                  ))}
                </Pie>
                <Tooltip />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="min-w-0">
        <h3 className="text-subtitle font-medium text-neutral-900">{t("summary.timeLoggedTitle")}</h3>
        <p className="mt-1 text-caption text-neutral-600">{t("summary.timeLoggedHint")}</p>
        {timeData.length === 0 ? (
          <p className="mt-4 text-body text-neutral-700">{t("summary.timeLoggedEmpty")}</p>
        ) : (
          <div className="mt-4 h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={timeData} layout="vertical" margin={{ left: 8, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis type="number" tick={{ fontSize: 11 }} unit="h" />
                <YAxis type="category" dataKey="name" width={88} tick={{ fontSize: 11 }} />
                <Tooltip
                  formatter={(value: number, _name, item) => {
                    const seconds = (item?.payload as { seconds?: number } | undefined)?.seconds;
                    return seconds != null ? formatDuration(seconds) : hoursLabel(value * 3600);
                  }}
                />
                <Bar dataKey="hours" fill={BRAND} name={t("summary.timeLoggedSeries")} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="min-w-0">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="text-subtitle font-medium text-neutral-900">
              {t("summary.timesheetsTitle")}
            </h3>
            <p className="mt-1 text-caption text-neutral-600">
              {t("summary.timesheetsHint", { days: data.timesheets.windowDays })}
            </p>
          </div>
          {data.timesheets.canViewAll ? (
            <div className="flex gap-1 rounded border border-neutral-200 p-0.5">
              <button
                type="button"
                className={`px-2.5 py-1 text-caption ${
                  timesheetScope === "my"
                    ? "bg-brand-500 text-white"
                    : "text-neutral-700 hover:bg-neutral-50"
                }`}
                onClick={() => onTimesheetScopeChange("my")}
              >
                {t("summary.timesheets.my")}
              </button>
              <button
                type="button"
                className={`px-2.5 py-1 text-caption ${
                  timesheetScope === "all"
                    ? "bg-brand-500 text-white"
                    : "text-neutral-700 hover:bg-neutral-50"
                }`}
                onClick={() => onTimesheetScopeChange("all")}
              >
                {t("summary.timesheets.all")}
              </button>
            </div>
          ) : null}
        </div>
        {sheet.billableSeconds + sheet.nonBillableSeconds === 0 ? (
          <p className="mt-4 text-body text-neutral-700">{t("summary.timesheetsEmpty")}</p>
        ) : (
          <div className="mt-4 h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={sheetData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} unit="h" />
                <Tooltip
                  formatter={(value: number, _name, item) => {
                    const seconds = (item?.payload as { seconds?: number } | undefined)?.seconds;
                    return seconds != null ? formatDuration(seconds) : hoursLabel(value * 3600);
                  }}
                />
                <Bar dataKey="hours" fill={BRAND} name={t("summary.timesheets.hours")} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </div>
  );
}
