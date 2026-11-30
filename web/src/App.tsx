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
import ClientsPage from '@/pages/clients/ClientsPage'
import ApprovalsPage from '@/pages/approvals/ApprovalsPage'
import ReportsPage from '@/pages/reports/ReportsPage'
import ActivityPage from '@/pages/activity/ActivityPage'
import SettingsPage from '@/pages/settings/SettingsPage'
import SetupPage from '@/pages/setup/SetupPage'
import PortalPage from '@/pages/portal/PortalPage'

export default function App() {
  const { key, setKey } = useBootKey()
  if (!key) return <SignIn onSignedIn={setKey} />
  return (
    <SessionProvider key={key} onSignedOut={() => setKey('')} fallback={<Loading />}>
      {s => s.state.setup_needed ? <SetupPage />
        : s.state.me?.role === 'client' ? <PortalPage />
        : <UIProvider><Routes /></UIProvider>}
    </SessionProvider>
  )
}

function Routes() {
  const router = useMemo(() => createHashRouter([{
    path: '/', element: <AppShell />, children: [
      { index: true, element: <Navigate to="/overview" replace /> },
      { path: 'overview', element: <Overview /> },
      { path: 'chat/:room?', element: <ChatPage /> },
      { path: 'tasks', element: <TasksPage /> },
      { path: 'projects', element: <ProjectsPage /> },
      { path: 'projects/:id/:tab?', element: <ProjectPage /> },
      { path: 'people', element: <PeoplePage /> },
      { path: 'studio', element: <StudioPage /> },
      { path: 'clients', element: <ClientsPage /> },
      { path: 'approvals', element: <ApprovalsPage /> },
      { path: 'reports', element: <ReportsPage /> },
      { path: 'activity', element: <ActivityPage /> },
      { path: 'settings/:tab?', element: <SettingsPage /> },
      { path: '*', element: <Navigate to="/overview" replace /> },
    ],
  }]), [])
  return <RouterProvider router={router} />
}

function Loading() {
  return <div className="flex h-full items-center justify-center"><Spinner className="size-5" /></div>
}
