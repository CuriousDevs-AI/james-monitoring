import { createHashRouter, Navigate, RouterProvider } from 'react-router-dom'
import { useMemo } from 'react'
import { SessionProvider, useBootKey } from '@/lib/session'
import { Spinner } from '@/components/ui'
import AppShell from '@/layout/AppShell'
import { UIProvider } from '@/layout/ui-state'
import SignIn from '@/pages/SignIn'
import Overview from '@/pages/Overview'
import ChatPage from '@/pages/chat/ChatPage'
import TasksPage from '@/pages/tasks/TasksPage'
import ProjectsPage from '@/pages/projects/ProjectsPage'
import ProjectPage from '@/pages/projects/ProjectPage'
import PeoplePage from '@/pages/people/PeoplePage'
import StudioPage from '@/pages/studio/StudioPage'
import ApprovalsPage from '@/pages/approvals/ApprovalsPage'
import ReportsPage from '@/pages/reports/ReportsPage'
import ActivityPage from '@/pages/activity/ActivityPage'
import SettingsPage from '@/pages/settings/SettingsPage'
import SetupPage from '@/pages/setup/SetupPage'
import ModelsPage from '@/pages/models/ModelsPage'
import IntegrationsPage from '@/pages/integrations/IntegrationsPage'
import VaultPage from '@/pages/vault/VaultPage'
import InboxPage from '@/pages/inbox/InboxPage'
import OpportunitiesPage from '@/pages/opportunities/OpportunitiesPage'
import MoneyPage from '@/pages/money/MoneyPage'

export default function App() {
  const { key, setKey } = useBootKey()
  if (!key) return <SignIn onSignedIn={setKey} />
  return (
    <SessionProvider key={key} onSignedOut={() => setKey('')} fallback={<Loading />}>
      {s => s.state.setup_needed ? <SetupPage />
        : <UIProvider><Routes /></UIProvider>}
    </SessionProvider>
  )
}

function Routes() {
  const router = useMemo(() => createHashRouter([{
    path: '/', element: <AppShell />, children: [
      { index: true, element: <Navigate to="/home" replace /> },
      { path: 'home', element: <Overview /> },
      { path: 'overview', element: <Navigate to="/home" replace /> },
      { path: 'inbox', element: <InboxPage /> },
      { path: 'opportunities/:tab?', element: <OpportunitiesPage /> },
      { path: 'models', element: <ModelsPage /> },
      { path: 'integrations/:tab?', element: <IntegrationsPage /> },
      { path: 'vault', element: <VaultPage /> },
      { path: 'chat/:room?', element: <ChatPage /> },
      { path: 'tasks', element: <TasksPage /> },
      { path: 'projects', element: <ProjectsPage /> },
      { path: 'projects/:id/:tab?', element: <ProjectPage /> },
      { path: 'people', element: <PeoplePage /> },
      { path: 'studio', element: <StudioPage /> },
      { path: 'approvals', element: <ApprovalsPage /> },
      { path: 'reports', element: <ReportsPage /> },
      { path: 'money/:tab?', element: <MoneyPage /> },
      { path: 'activity/:tab?', element: <ActivityPage /> },
      { path: 'settings/:tab?', element: <SettingsPage /> },
      { path: '*', element: <Navigate to="/home" replace /> },
    ],
  }]), [])
  return <RouterProvider router={router} />
}

function Loading() {
  return <div className="flex h-full items-center justify-center"><Spinner className="size-5" /></div>
}
