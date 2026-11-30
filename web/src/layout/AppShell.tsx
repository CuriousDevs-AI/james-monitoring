import {
  Activity, BarChart3, Bell, Briefcase, CheckSquare, FolderKanban, LayoutDashboard, LogOut, Menu, MessagesSquare,
  Pause, Play, Plus, Search, Settings, ShieldCheck, Sparkles, Users, WifiOff,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useMutation } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { useSession, type Perm } from '@/lib/session'
import { Avatar, Badge, Button, cx, IconButton, Kbd } from '@/components/ui'
import { Logo } from '@/components/Logo'
import { ThemeButton } from '@/components/ThemeButton'
import { useUI } from './ui-state'

interface NavItem { to: string; label: string; icon: ReactNode; perm?: Perm; count?: 'asks' | 'needs' }
const NAV: { group: string; items: NavItem[] }[] = [
  { group: 'Workspace', items: [
    { to: '/overview', label: 'Overview', icon: <LayoutDashboard />, count: 'needs' },
    { to: '/chat', label: 'Chat', icon: <MessagesSquare /> },
    { to: '/tasks', label: 'Tasks', icon: <CheckSquare /> },
    { to: '/projects', label: 'Projects', icon: <FolderKanban /> },
  ] },
  { group: 'Company', items: [
    { to: '/people', label: 'People', icon: <Users /> },
    { to: '/studio', label: 'Agent Studio', icon: <Sparkles />, perm: 'admin' },
    { to: '/clients', label: 'Clients', icon: <Briefcase /> },
    { to: '/approvals', label: 'Approvals', icon: <ShieldCheck />, count: 'asks' },
    { to: '/reports', label: 'Reports', icon: <BarChart3 /> },
  ] },
  { group: 'System', items: [
    { to: '/activity', label: 'Activity & health', icon: <Activity />, perm: 'admin' },
    { to: '/settings', label: 'Settings', icon: <Settings />, perm: 'admin' },
  ] },
]

export default function AppShell() {
  const { state, pulse, offline, can, signOut } = useSession()
  const [open, setOpen] = useState(false)
  const nav = useNavigate()
  const loc = useLocation()
  const ui = useUI()
  const paused = pulse?.paused_all ?? state.paused_all
  const pause = useMutation({
    mutationFn: (p: boolean) => api.post<{ message: string }>('/api/pause', { who: 'all', pause: p }),
    onSuccess: r => ui.toast(r.message),
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
  const counts = { asks: pulse?.asks?.length ?? 0, needs: pulse?.needs_you ?? 0 }
  const projects = (state.projects ?? []).filter(p => p.status !== 'done')

  const sidebar = (
    <nav className="flex h-full flex-col" aria-label="Main">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <Logo className="size-6" letter={state.company || 'J'} />
        <div className="min-w-0">
          <div className="truncate text-[13px] leading-tight font-semibold">{state.company || 'Your company'}</div>
          <div className="text-[10px] text-muted">Team console</div>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-3 pb-3">
        {NAV.map(g => {
          const items = g.items.filter(i => !i.perm || can(i.perm))
          if (!items.length) return null
          return (
            <div key={g.group} className="mt-3">
              <div className="mb-1 px-2 text-[10px] font-semibold tracking-[.06em] text-muted uppercase">{g.group}</div>
              {items.map(i => {
                const n = i.count ? counts[i.count] : 0
                return (
                  <NavLink key={i.to} to={i.to} onClick={() => setOpen(false)}
                    className={({ isActive }) => cx('group flex h-[30px] items-center gap-2.5 px-2 text-[13px] transition [&>svg]:size-3.5',
                      isActive ? 'bg-accent-soft text-ink [&>svg]:text-accent' : 'text-muted hover:bg-sunken hover:text-ink')}>
                    {i.icon}<span className="flex-1">{i.label}</span>
                    {n > 0 && <Badge tone={i.count === 'asks' ? 'bad' : 'warn'} className="tabular-nums">{n}</Badge>}
                  </NavLink>
                )
              })}
            </div>
          )
        })}
        <div className="mt-4">
          <div className="mb-1 flex items-center px-2">
            <span className="flex-1 text-[10px] font-semibold tracking-[.06em] text-muted uppercase">Your projects</span>
            {can('admin') && <IconButton label="New project" className="size-6" onClick={() => nav('/projects?new=1')}><Plus className="size-3.5" /></IconButton>}
          </div>
          {projects.length === 0 && <p className="px-2.5 py-1 text-[12.5px] text-faint">No projects yet</p>}
          {projects.map(p => {
            const c = (p.counts ?? {}) as { open?: number; blocked?: number }
            return (
              <NavLink key={p.id} to={`/projects/${p.id}`} onClick={() => setOpen(false)}
                className={({ isActive }) => cx('flex h-[30px] items-center gap-2.5 px-2 text-[13px] transition',
                  isActive ? 'bg-accent-soft text-ink' : 'text-muted hover:bg-sunken hover:text-ink')}>
                <span className="flex size-4 items-center justify-center bg-accent text-[8px] font-semibold text-white uppercase">{p.name?.[0] ?? '#'}</span>
                <span className="flex-1 truncate">{p.name || p.id}</span>
                {p.status === 'paused' ? <Pause className="size-3 text-faint" />
                  : c.blocked ? <span className="size-1.5 rounded-full bg-bad" title={`${c.blocked} blocked`} />
                  : c.open ? <span className="text-[11px] tabular-nums text-faint">{c.open}</span> : null}
              </NavLink>
            )
          })}
        </div>
      </div>
      <div className="flex items-center gap-2 border-t border-line p-3">
        <Avatar name={state.me?.name || state.owner || 'You'} size={28} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12px] leading-tight font-medium">{state.me?.name || state.owner}</div>
          <div className="text-[10px] text-muted capitalize">{state.me?.role === 'owner' ? 'Founder' : state.me?.role}</div>
        </div>
        <ThemeButton />
        <IconButton label="Sign out" onClick={signOut}><LogOut className="size-4" /></IconButton>
      </div>
    </nav>
  )

  return (
    <div className="flex h-full">
      <aside className="hidden w-[248px] shrink-0 border-r border-line bg-surface md:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal>
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[260px] border-r border-line bg-surface shadow-pop">{sidebar}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line bg-canvas/90 px-3 backdrop-blur-md sm:px-5">
          <IconButton label="Menu" className="md:hidden" onClick={() => setOpen(true)}><Menu className="size-4" /></IconButton>
          <Crumb path={loc.pathname} />
          {paused && <Badge tone="warn" dot>Team paused</Badge>}
          <div className="flex-1" />
          <button onClick={() => ui.openPalette()} aria-label="Search"
            className="flex h-8 items-center gap-2 border border-line bg-sunken px-2.5 text-[12px] text-muted transition hover:border-line-strong hover:text-ink sm:min-w-[220px]">
            <Search className="size-3.5" /><span className="hidden flex-1 text-left sm:inline">Search everything…</span><span className="hidden sm:inline"><Kbd>⌘K</Kbd></span>
          </button>
          <IconButton label="Notifications" onClick={() => ui.openNotifications()} className="relative">
            <Bell className="size-4" />
            {ui.unread > 0 && <span className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-bad px-1 text-center text-[10px] leading-4 font-semibold text-white">{ui.unread > 99 ? '99+' : ui.unread}</span>}
          </IconButton>
          {can('admin') && (
            <Button size="sm" variant={paused ? 'ok' : 'secondary'} loading={pause.isPending}
              icon={paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              onClick={() => { if (confirm(paused ? 'Resume the whole team?' : 'Pause the whole team? Agents stop picking up work until you resume.')) pause.mutate(!paused) }}
              className="hidden sm:inline-flex">
              {paused ? 'Resume' : 'Pause'}
            </Button>
          )}
          {can('task') && <Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={() => ui.newTask()}>New task</Button>}
        </header>
        {offline && (
          <div className="flex items-center gap-2 border-b border-warn/35 bg-warn-soft px-5 py-2 text-[13px] text-warn">
            <WifiOff className="size-4" /> Can't reach the console server — is <code className="font-mono">jm run</code> still running? Retrying…
          </div>
        )}
        <main className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  )
}

const TITLES: Record<string, string> = {
  overview: 'Overview', chat: 'Chat', tasks: 'Tasks', projects: 'Projects', people: 'People', studio: 'Agent Studio',
  clients: 'Clients', approvals: 'Approvals', reports: 'Reports', activity: 'Activity & health', settings: 'Settings',
}
function Crumb({ path }: { path: string }) {
  const { state } = useSession()
  const [, first, second] = path.split('/')
  const project = first === 'projects' && second ? state.projects?.find(p => p.id === second) : null
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
      <span className="hidden truncate text-muted lg:inline">{state.company}</span>
      <span className="hidden text-muted lg:inline">/</span>
      <span className={cx('truncate', project ? 'text-faint' : 'font-medium')}>{TITLES[first] ?? 'Overview'}</span>
      {project && <><span className="text-faint">/</span><span className="truncate font-medium">{project.name}</span></>}
    </div>
  )
}
