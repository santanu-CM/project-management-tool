import { ChartColumn, FolderKanban, House, Layers, Users } from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useState } from "react";

const iconProps = { size: 16, strokeWidth: 1.75, "aria-hidden": true as const };

const navClass = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-2 border-l-2 px-4 py-2 text-body ${
    isActive
      ? "border-brand-500 bg-brand-50 font-medium text-brand-500"
      : "border-transparent text-neutral-700 hover:bg-neutral-50"
  }`;

const subNavClass = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-2 border-l-2 py-1.5 pl-10 pr-4 text-caption ${
    isActive
      ? "border-brand-500 bg-brand-50 font-medium text-brand-500"
      : "border-transparent text-neutral-600 hover:bg-neutral-50"
  }`;

export function Sidebar() {
  const { t } = useTranslation("common");
  const location = useLocation();
  const everythingActive = location.pathname.startsWith("/everything");
  const [everythingOpen, setEverythingOpen] = useState(everythingActive);

  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-neutral-200 bg-white py-3">
      <NavLink to="/" end className={navClass}>
        <House {...iconProps} />
        {t("navHome")}
      </NavLink>
      <NavLink to="/projects" className={navClass}>
        <FolderKanban {...iconProps} />
        {t("navProjects")}
      </NavLink>
      <NavLink to="/team" className={navClass}>
        <Users {...iconProps} />
        {t("navTeam")}
      </NavLink>

      <div>
        <button
          type="button"
          className={`flex w-full items-center gap-2 border-l-2 px-4 py-2 text-left text-body ${
            everythingActive
              ? "border-brand-500 bg-brand-50 font-medium text-brand-500"
              : "border-transparent text-neutral-700 hover:bg-neutral-50"
          }`}
          aria-expanded={everythingOpen || everythingActive}
          onClick={() => setEverythingOpen((value) => !value)}
        >
          <Layers {...iconProps} />
          {t("navEverything")}
        </button>
        {everythingOpen || everythingActive ? (
          <div className="pb-1">
            <NavLink to="/everything/tasks" className={subNavClass}>
              {t("navEverythingTasks")}
            </NavLink>
            <NavLink to="/everything/time" className={subNavClass}>
              {t("navEverythingTime")}
            </NavLink>
            <NavLink to="/everything/activities" className={subNavClass}>
              {t("navEverythingActivities")}
            </NavLink>
          </div>
        ) : null}
      </div>

      <NavLink to="/reports" className={navClass}>
        <ChartColumn {...iconProps} />
        {t("navReports")}
      </NavLink>
    </aside>
  );
}
