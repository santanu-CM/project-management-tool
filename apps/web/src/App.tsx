import { Navigate, Route, Routes } from "react-router-dom";
import { ForgotPasswordPage } from "./features/auth/ForgotPasswordPage";
import { GuestRoute, ProtectedRoute } from "./features/auth/ProtectedRoute";
import { InviteAcceptPage } from "./features/auth/InviteAcceptPage";
import { LoginPage } from "./features/auth/LoginPage";
import { ResetPasswordPage } from "./features/auth/ResetPasswordPage";
import { BoardPage } from "./features/board/BoardPage";
import { GanttPage } from "./features/gantt/GanttPage";
import { DiscussionPage } from "./features/discussion/DiscussionPage";
import { DiscussionProofPage } from "./features/discussion/DiscussionProofPage";
import { LegacyProjectRedirect } from "./features/projects/LegacyProjectRedirect";
import { ProofPage } from "./features/proofing/ProofPage";
import { ProjectLayout } from "./features/projects/ProjectLayout";
import { ProjectOverviewPage } from "./features/projects/ProjectOverviewPage";
import { ProjectsPage } from "./features/projects/ProjectsPage";
import { TasksLayout } from "./features/projects/TasksLayout";
import { AppShell } from "./features/shell/AppShell";
import { ComingSoonPage } from "./features/shell/ComingSoonPage";
import { HomePage } from "./features/shell/HomePage";
import { TablePage } from "./features/table/TablePage";
import { TeamPage } from "./features/team/TeamPage";

export function App() {
  return (
    <Routes>
      <Route element={<GuestRoute />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/invite/accept" element={<InviteAcceptPage />} />
      </Route>
      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/team" element={<TeamPage />} />
          <Route path="/projects/:projectId" element={<ProjectLayout />}>
            <Route index element={<Navigate to="tasks/board" replace />} />
            <Route path="tasks" element={<TasksLayout />}>
              <Route index element={<Navigate to="board" replace />} />
              <Route path="board" element={<BoardPage />} />
              <Route path="table" element={<TablePage />} />
            </Route>
            <Route path="gantt" element={<GanttPage />} />
            <Route path="overview" element={<ProjectOverviewPage />} />
            <Route path="discussion" element={<DiscussionPage />} />
            <Route path="discussion/:discussionId" element={<DiscussionPage />} />
            <Route path="discussion/:discussionId/proof/:attachmentId" element={<DiscussionProofPage />} />
            <Route path="proof/:taskId/:attachmentId" element={<ProofPage />} />
            <Route path="files" element={<ComingSoonPage featureKey="projectTabFiles" />} />
            <Route path="reports" element={<ComingSoonPage featureKey="projectTabReports" />} />
            <Route path="time" element={<ComingSoonPage featureKey="projectTabTime" />} />
            <Route path="calendar" element={<ComingSoonPage featureKey="projectTabCalendar" />} />
            {/* Legacy bookmarked URLs under the same project layout */}
            <Route path="board" element={<LegacyProjectRedirect view="board" />} />
            <Route path="table" element={<LegacyProjectRedirect view="table" />} />
          </Route>
          <Route path="/everything/tasks" element={<ComingSoonPage featureKey="navEverythingTasks" />} />
          <Route path="/everything/time" element={<ComingSoonPage featureKey="navEverythingTime" />} />
          <Route
            path="/everything/activities"
            element={<ComingSoonPage featureKey="navEverythingActivities" />}
          />
          <Route path="/reports" element={<ComingSoonPage featureKey="navReports" />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
