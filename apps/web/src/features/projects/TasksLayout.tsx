import { NavLink, Outlet, useLocation, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { TaskListsRail } from "./TaskListsRail";

export function TasksLayout() {
  const { t } = useTranslation("common");
  const { projectId } = useParams();
  const location = useLocation();
  const base = `/projects/${projectId}/tasks`;
  const search = location.search;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-neutral-200 px-6 py-2">
        <NavLink
          to={{ pathname: `${base}/board`, search }}
          className={({ isActive }) =>
            `px-2.5 py-1 text-caption font-medium ${
              isActive
                ? "bg-brand-50 text-brand-500"
                : "text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
            }`
          }
        >
          {t("taskViewBoard")}
        </NavLink>
        <NavLink
          to={{ pathname: `${base}/table`, search }}
          className={({ isActive }) =>
            `px-2.5 py-1 text-caption font-medium ${
              isActive
                ? "bg-brand-50 text-brand-500"
                : "text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
            }`
          }
        >
          {t("taskViewTable")}
        </NavLink>
      </div>
      <div className="flex min-h-0 flex-1">
        <TaskListsRail />
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
