import { useTranslation } from "react-i18next";
import type { OrgMember } from "../board/api";
import { formatInstant } from "./files";
import type { TaskHistoryEntry } from "./api";

type Change = { field?: string; from?: unknown; to?: unknown };

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asChanges(value: unknown): Change[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((row) => row && typeof row === "object") as Change[];
}

function asText(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join(", ") || "—";
  }
  return String(value);
}

function memberName(members: OrgMember[], userId: string | null, fallback: (id: string) => string) {
  if (!userId) {
    return fallback("—");
  }
  return members.find((member) => member.userId === userId)?.name ?? fallback(userId.slice(0, 8));
}

export function HistorySection({
  entries,
  members,
  timeZone,
  pending,
  error,
}: {
  entries: TaskHistoryEntry[];
  members: OrgMember[];
  timeZone: string;
  pending: boolean;
  error?: string;
}) {
  const { t } = useTranslation("task");

  const actorLabel = (userId: string | null) => memberName(members, userId, (id) => t("byUser", { name: id }));

  const changeLine = (change: Change) => {
    if (change.field === "description") {
      return t("history.changedDescription");
    }
    if (change.field === "title") {
      return t("history.changedTitle", { from: asText(change.from), to: asText(change.to) });
    }
    if (change.field === "assigneeUserIds" || change.field === "assigneeUserId") {
      const nameList = (value: unknown) => {
        if (Array.isArray(value)) {
          if (value.length === 0) {
            return t("unassigned");
          }
          return value
            .map((id) =>
              typeof id === "string"
                ? memberName(members, id, (fallback) => t("byUser", { name: fallback }))
                : t("unassigned"),
            )
            .join(", ");
        }
        if (typeof value === "string") {
          return memberName(members, value, (id) => t("byUser", { name: id }));
        }
        return t("unassigned");
      };
      return t("history.changedAssignee", {
        from: nameList(change.from),
        to: nameList(change.to),
      });
    }
    if (change.field === "priority") {
      return t("history.changedPriority", { from: asText(change.from), to: asText(change.to) });
    }
    if (change.field === "dueDate") {
      return t("history.changedDueDate", { from: asText(change.from), to: asText(change.to) });
    }
    if (change.field === "startDate") {
      return t("history.changedStartDate", { from: asText(change.from), to: asText(change.to) });
    }
    if (change.field === "labels") {
      return t("history.changedLabels", { from: asText(change.from), to: asText(change.to) });
    }
    return t("history.changedField", { field: asText(change.field) });
  };

  const summary = (entry: TaskHistoryEntry): string[] => {
    const meta = asRecord(entry.metadata);
    if (entry.action === "task.created") {
      return [meta.parentTaskId ? t("history.createdSubtask") : t("history.createdTask")];
    }
    if (entry.action === "task.updated") {
      const lines = asChanges(meta.changes).map(changeLine);
      return lines.length > 0 ? lines : [t("history.updatedTask")];
    }
    if (entry.action === "task.moved") {
      return [t("history.movedTask", { from: asText(meta.fromName), to: asText(meta.toName) })];
    }
    if (entry.action === "task.deleted") {
      return [t("history.deletedTask")];
    }
    if (entry.action === "comment.created") {
      return [t("history.commentAdded")];
    }
    if (entry.action === "comment.updated") {
      return [t("history.commentEdited")];
    }
    if (entry.action === "comment.deleted") {
      return [t("history.commentDeleted")];
    }
    if (entry.action === "attachment.created") {
      return [t("history.attachmentAdded", { filename: asText(meta.filename) })];
    }
    if (entry.action === "attachment.deleted") {
      return [t("history.attachmentDeleted", { filename: asText(meta.filename) })];
    }
    if (entry.action === "attachment.version_created") {
      return [
        t("history.attachmentVersionAdded", {
          filename: asText(meta.filename),
          version: asText(meta.version ?? meta.versionFrom),
        }),
      ];
    }
    if (entry.action === "proof.approval_changed") {
      return [
        t("history.proofApprovalChanged", {
          filename: asText(meta.filename),
          version: asText(meta.version),
          status: asText(meta.status),
        }),
      ];
    }
    if (entry.action.startsWith("proof_annotation.")) {
      const values = { number: asText(meta.number), filename: asText(meta.filename) };
      if (entry.action === "proof_annotation.created") {
        return [t("history.proofAnnotationAdded", values)];
      }
      if (entry.action === "proof_annotation.updated") {
        return [t("history.proofAnnotationEdited", values)];
      }
      if (entry.action === "proof_annotation.resolved") {
        return [
          meta.resolved === false
            ? t("history.proofAnnotationReopened", values)
            : t("history.proofAnnotationResolved", values),
        ];
      }
      if (entry.action === "proof_annotation.deleted") {
        return [t("history.proofAnnotationDeleted", values)];
      }
    }
    if (entry.action === "time_entry.created") {
      return [t("history.timeAdded")];
    }
    if (entry.action === "time_entry.deleted") {
      return [t("history.timeDeleted")];
    }
    return [t("history.unknownAction")];
  };

  if (pending && entries.length === 0) {
    return <p className="mt-2 text-body text-neutral-700">{t("loading")}</p>;
  }
  if (error) {
    return <p className="mt-2 text-caption text-danger">{error}</p>;
  }
  if (entries.length === 0) {
    return <p className="mt-2 text-caption text-neutral-500">{t("historyEmpty")}</p>;
  }

  return (
    <ul className="mt-2 space-y-3">
      {entries.map((entry) => (
        <li
          key={entry.id}
          data-focus-id={entry.id}
          className="border border-neutral-200 bg-white px-2 py-2"
        >
          <p className="text-caption text-neutral-500">
            {actorLabel(entry.actorUserId)}
            {" · "}
            {formatInstant(entry.createdAt, timeZone)}
          </p>
          {summary(entry).map((line, index) => (
            <p key={`${entry.id}-${index}`} className="mt-1 text-body text-neutral-900">
              {line}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}
