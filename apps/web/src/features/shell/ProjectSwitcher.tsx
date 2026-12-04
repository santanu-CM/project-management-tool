import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { useProject } from "./ProjectContext";
import { useDismiss } from "./useDismiss";

export function ProjectSwitcher() {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const location = useLocation();
  const { ready, projects, current, setProjectId } = useProject();
  const onBoard = location.pathname.endsWith("/board");
  const onTable = location.pathname.endsWith("/table");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  const label = current?.name ?? (ready ? t("projectSwitcherPlaceholder") : t("loading"));
  const canOpen = projects.length > 0;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("projectSwitcherLabel")}
        disabled={!canOpen}
        onClick={() => setOpen((value) => !value)}
        className="max-w-48 truncate border border-neutral-200 bg-white px-3 py-1.5 text-left text-label font-medium text-neutral-900 hover:bg-neutral-50 disabled:text-neutral-500"
      >
        {label}
      </button>
      {open ? (
        <ul
          role="listbox"
          className="absolute left-0 z-20 mt-1 min-w-48 border border-neutral-200 bg-white py-1"
        >
          {projects.map((project) => {
            const selected = project.id === current?.id;
            return (
              <li key={project.id} role="option" aria-selected={selected}>
                <button
                  type="button"
                  className={`block w-full px-3 py-2 text-left text-body hover:bg-neutral-50 ${
                    selected ? "bg-brand-50 font-medium text-brand-500" : "text-neutral-900"
                  }`}
                  onClick={() => {
                    setProjectId(project.id);
                    if (onTable) {
                      navigate(`/projects/${project.id}/table`);
                    } else if (onBoard) {
                      navigate(`/projects/${project.id}/board`);
                    }
                    setOpen(false);
                  }}
                >
                  {project.name}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
