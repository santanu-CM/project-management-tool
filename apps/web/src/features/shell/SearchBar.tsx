import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDismiss } from "./useDismiss";

type SearchGroups = {
  tasks: never[];
  projects: never[];
  people: never[];
};

const EMPTY_GROUPS: SearchGroups = { tasks: [], projects: [], people: [] };

function stubSearch(_query: string): Promise<SearchGroups> {
  return new Promise((resolve) => {
    window.setTimeout(() => resolve(EMPTY_GROUPS), 80);
  });
}

export function SearchBar() {
  const { t } = useTranslation("common");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [groups, setGroups] = useState<SearchGroups | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setGroups(null);
      setLoading(false);
      return;
    }

    setOpen(true);
    setLoading(true);
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void stubSearch(trimmed).then((result) => {
        if (!cancelled) {
          setGroups(result);
          setLoading(false);
        }
      });
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [query]);

  const showPanel = open && query.trim().length > 0;

  return (
    <div ref={rootRef} className="relative w-full max-w-xl">
      <label htmlFor="global-search" className="sr-only">
        {t("searchPlaceholder")}
      </label>
      <input
        id="global-search"
        type="search"
        value={query}
        placeholder={t("searchPlaceholder")}
        autoComplete="off"
        onChange={(event) => setQuery(event.target.value)}
        onFocus={() => {
          if (query.trim()) {
            setOpen(true);
          }
        }}
        className="field w-full px-3 py-1.5 placeholder:text-neutral-500"
      />
      {showPanel ? (
        <div className="absolute left-0 right-0 z-20 mt-1 border border-neutral-200 bg-white py-2">
          {loading || !groups ? (
            <p className="px-3 py-2 text-caption text-neutral-500">{t("loading")}</p>
          ) : (
            <div className="px-3 py-1">
              <p className="text-caption font-medium text-neutral-500">{t("searchTasks")}</p>
              <p className="mt-3 text-caption font-medium text-neutral-500">{t("searchProjects")}</p>
              <p className="mt-3 text-caption font-medium text-neutral-500">{t("searchPeople")}</p>
              <p className="mt-3 text-caption text-neutral-700">{t("searchEmpty")}</p>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
