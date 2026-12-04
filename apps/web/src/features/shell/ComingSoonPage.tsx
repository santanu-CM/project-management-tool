import { useTranslation } from "react-i18next";

export function ComingSoonPage({ featureKey }: { featureKey: string }) {
  const { t } = useTranslation("common");

  return (
    <div className="px-8 py-10">
      <h1 className="text-heading font-semibold text-neutral-900">{t(featureKey)}</h1>
      <p className="mt-2 text-body text-neutral-700">{t("comingSoonBody")}</p>
    </div>
  );
}
