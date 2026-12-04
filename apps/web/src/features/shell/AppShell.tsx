import { Outlet } from "react-router-dom";
import { OrgProvider } from "./OrgContext";
import { ProjectProvider } from "./ProjectContext";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

export function AppShell() {
  return (
    <OrgProvider>
      <ProjectProvider>
        <div className="flex h-screen flex-col bg-white">
          <TopBar />
          <div className="flex min-h-0 flex-1">
            <Sidebar />
            <main className="min-h-0 min-w-0 flex-1 overflow-auto">
              <Outlet />
            </main>
          </div>
        </div>
      </ProjectProvider>
    </OrgProvider>
  );
}
