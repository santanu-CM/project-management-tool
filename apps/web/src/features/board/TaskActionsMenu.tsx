import { Eye, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { canMutateTask, canWriteTasks } from "../board/permissions";
import { ActionsMenu, type ActionsMenuItem } from "../shell/ActionsMenu";

export function TaskActionsMenu({
  role,
  userId,
  createdByUserId,
  disabled,
  onView,
  onEdit,
  onDelete,
  className,
}: {
  role: string | undefined;
  userId: string | undefined;
  createdByUserId: string | null | undefined;
  disabled?: boolean;
  onView: () => void;
  onEdit: () => void;
  onDelete: () => void;
  className?: string;
}) {
  const { t } = useTranslation("board");
  const items: ActionsMenuItem[] = [{ id: "view", label: t("taskActions.view"), icon: Eye, onSelect: onView }];
  if (canMutateTask(role, userId, createdByUserId)) {
    items.push({ id: "edit", label: t("taskActions.edit"), icon: Pencil, onSelect: onEdit });
  }
  if (canWriteTasks(role)) {
    items.push({
      id: "delete",
      label: t("taskActions.delete"),
      icon: Trash2,
      danger: true,
      onSelect: onDelete,
    });
  }

  return (
    <ActionsMenu
      label={t("taskActions.menu")}
      items={items}
      disabled={disabled}
      className={className}
    />
  );
}
