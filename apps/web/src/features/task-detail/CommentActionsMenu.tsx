import { Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ActionsMenu } from "../shell/ActionsMenu";

export function CommentActionsMenu({
  disabled,
  onEdit,
  onDelete,
}: {
  disabled?: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("task");

  return (
    <ActionsMenu
      label={t("commentActions")}
      disabled={disabled}
      className="ml-auto"
      items={[
        { id: "edit", label: t("commentEdit"), icon: Pencil, onSelect: onEdit },
        { id: "delete", label: t("commentDelete"), icon: Trash2, danger: true, onSelect: onDelete },
      ]}
    />
  );
}
