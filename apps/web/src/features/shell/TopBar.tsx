import { useTranslation } from "react-i18next";
import logo from "../../assets/logo.svg";
import { NotificationsMenu } from "./NotificationsMenu";
import { OrgSwitcher } from "./OrgSwitcher";
import { SearchBar } from "./SearchBar";
import { UserMenu } from "./UserMenu";

export function TopBar() {
  const { t } = useTranslation("common");

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-4">
      <img src={logo} alt={t("appName")} className="h-8 w-auto shrink-0" />
      <OrgSwitcher />
      <div className="min-w-0 flex-1">
        <SearchBar />
      </div>
      <NotificationsMenu />
      <UserMenu />
    </header>
  );
}
