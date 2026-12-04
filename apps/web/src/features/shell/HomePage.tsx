import { useTranslation } from "react-i18next";
import { useAuth } from "../auth/AuthContext";
import { useOrg } from "./OrgContext";
import { useProject } from "./ProjectContext";

export function HomePage() {
  const { t } = useTranslation("common");
  const { user } = useAuth();
  const { ready, organizations, current } = useOrg();
  const { current: project } = useProject();

  if (ready && organizations.length === 0) {
    return (
      <div className="mx-auto max-w-xl px-8 py-10">
        <h1 className="text-heading font-semibold text-neutral-900">{t("noOrgTitle")}</h1>
        <p className="mt-2 text-body text-neutral-700">{t("noOrgBody")}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl px-8 py-10">
      <h1 className="text-heading font-semibold text-neutral-900">{t("appName")}</h1>
      <p className="mt-2 text-body text-neutral-700">{t("signedInAs", { name: user?.name ?? "" })}</p>
      {current ? (
        <p className="mt-2 text-body text-neutral-700">{current.name}</p>
      ) : (
        <p className="mt-2 text-body text-neutral-500">{t("loading")}</p>
      )}
      {project ? <p className="mt-2 text-body text-neutral-700">{project.name}</p> : null}
      <p className="mt-6 text-body text-neutral-700">{t("homePlaceholder")}</p>
    </div>
  );
}
