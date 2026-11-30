import {
  Radar,
  Activity, BarChart3, Bell, Cpu, FolderKanban, Inbox, KeyRound, LayoutDashboard, ListChecks, LogOut, Menu,
  MessagesSquare, PanelLeftClose, PanelLeftOpen, Pause, Play, Plug, Plus, Search, Settings, Sparkles, Users, Wallet, WifiOff,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useMutation } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { useSession, type Perm } from '@/lib/session'
import { Avatar, Badge, Button, cx, IconButton, Kbd } from '@/components/ui'
import { Logo } from '@/components/Logo'
import { ThemeButton } from '@/components/ThemeButton'
import { useLive } from '@/pages/home/live'
import { useUI } from './ui-state'

interface NavItem { to: string; label: string; icon: ReactNode; perm?: Perm; count?: 'inbox'; end?: boolean }
interface NavGroup { group: string; perm?: Perm; items: NavItem[]; projects?: boolean }
const NAV: NavGroup[] = [
  { group: 'Home', items: [
    { to: '/home', label: 'Mission control', icon: <LayoutDashboard /> },
    { to: '/inbox', label: 'Inbox', icon: <Inbox />, count: 'inbox' },
    { to: '/opportunities', label: 'Opportunities', icon: <Radar />, perm: 'admin' },
  ] },
  { group: 'Work', projects: true, items: [
    { to: '/projects', label: 'Projects', icon: <FolderKanban />, end: true },
    { to: '/tasks', label: 'Tasks', icon: <ListChecks /> },
    { to: '/chat', label: 'Chat', icon: <MessagesSquare /> },
  ] },
  { group: 'Team', items: [
    { to: '/people', label: 'People', icon: <Users /> },
    { to: '/studio', label: 'Studio', icon: <Sparkles />, perm: 'admin' },
  ] },
  { group: 'Setup', perm: 'admin', items: [
    { to: '/models', label: 'Models', icon: <Cpu /> },
    { to: '/vault', label: 'Vault', icon: <KeyRound /> },
    { to: '/integrations', label: 'Integrations', icon: <Plug /> },
    { to: '/settings', label: 'Settings', icon: <Settings /> },
  ] },
  { group: 'Insights', items: [
    { to: '/reports', label: 'Reports', icon: <BarChart3 /> },
    { to: '/money', label: 'Money', icon: <Wallet />, perm: 'owner' },
    { to: '/activity', label: 'Activity', icon: <Activity />, perm: 'admin' },
  ] },
]

const RAIL_KEY = 'jm:rail'
function readRail(): boolean { try { return window.localStorage.getItem(RAIL_KEY) === '1' } catch { return false } }
function writeRail(v: boolean) { try { window.localStorage.setItem(RAIL_KEY, v ? '1' : '0') } catch { /* private mode */ } }

const itemClass = (active: boolean, rail: boolean) => cx(
  'group relative flex h-[30px] items-center gap-2.5 text-[13px] transition [&>svg]:size-3.5 [&>svg]:shrink-0',
  rail ? 'justify-center px-0' : 'px-2',
  active ? 'bg-accent-soft font-medium text-ink [&>svg]:text-accent' : 'text-muted hover:bg-sunken hover:text-ink [&>svg]:text-faint hover:[&>svg]:text-muted')

export default function AppShell() {
  const { state, pulse, offline, can, signOut } = useSession()
  const [open, setOpen] = useState(false)
  const [rail, setRailState] = useState(readRail)
  const setRail = (v: boolean) => { setRailState(v); writeRail(v) }
  const nav = useNavigate()
  const loc = useLocation()
  const ui = useUI()
  const live = useLive()
  const paused = pulse?.paused_all ?? state.paused_all
  const pause = useMutation({
    mutationFn: (p: boolean) => api.post<{ message: string }>('/api/pause', { who: 'all', pause: p }),
    onSuccess: r => ui.toast(r.message),
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
  const counts = { inbox: pulse?.needs_you ?? 0 }
  const projects = (state.projects ?? []).filter(p => p.status !== 'done')
  const workingOn = (pid: string) => (live.data?.members ?? []).filter(m => m.live?.state === 'working' && m.projects?.includes(pid)).length
  const me = state.me?.name || state.owner || 'You'

  const sidebar = (compact: boolean) => (
    <nav className="flex h-full flex-col" aria-label="Main">
      <div className={cx('flex h-14 shrink-0 items-center gap-2.5 border-b border-line', compact ? 'justify-center px-0' : 'px-4')}>
        <Logo className="size-6" />
        {!compact && (
          <div className="min-w-0">
            <div className="truncate text-[13px] leading-tight font-semibold">Foundry</div>
            <div className="truncate text-[11px] text-muted">{state.company || 'Your company'}</div>
          </div>
        )}
      </div>
      <div className={cx('flex-1 overflow-x-hidden overflow-y-auto pb-3', compact ? 'px-2' : 'px-3')}>
        {NAV.map(g => {
          if (g.perm && !can(g.perm)) return null
          const items = g.items.filter(i => !i.perm || can(i.perm))
          if (!items.length) return null
          return (
            <div key={g.group} className="mt-3">
              {compact ? <div className="mx-1 mb-1.5 border-t border-line" aria-hidden />
                : <div className="mb-1 px-2 text-[10px] font-semibold tracking-[.06em] text-faint uppercase">{g.group}</div>}
              {items.map(i => {
                const n = i.count ? counts[i.count] : 0
                return (
                  <div key={i.to}>
                    <NavLink to={i.to} end={i.end} onClick={() => setOpen(false)} title={compact ? i.label : undefined}
                      aria-label={compact ? (n ? `${i.label} (${n})` : i.label) : undefined}
                      className={({ isActive }) => itemClass(isActive, compact)}>
                      {i.icon}
                      {!compact && <span className="flex-1 truncate">{i.label}</span>}
                      {n > 0 && (compact
                        ? <span className="absolute top-1 right-1.5 size-1.5 rounded-full bg-warn" />
                        : <span className="min-w-5 border border-warn/35 bg-warn-soft px-1 text-center font-mono text-[10.5px] leading-4 text-warn tabular-nums">{n > 99 ? '99+' : n}</span>)}
                    </NavLink>
                    {g.projects && i.to === '/projects' && (
                      <ProjectList compact={compact} projects={projects} workingOn={workingOn} onPick={() => setOpen(false)}
                        onNew={can('admin') ? () => { setOpen(false); nav('/projects?new=1') } : undefined} />
                    )}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
      <div className={cx('flex items-center gap-2 border-t border-line', compact ? 'flex-col px-2 py-3' : 'p-3')}>
        <Avatar name={me} size={compact ? 24 : 28} />
        {!compact && (
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12px] leading-tight font-medium">{me}</div>
            <div className="text-[10px] text-muted capitalize">{state.me?.role === 'owner' ? 'Founder' : state.me?.role}</div>
          </div>
        )}
        <ThemeButton />
        <IconButton label="Sign out" onClick={signOut}><LogOut className="size-4" /></IconButton>
      </div>
    </nav>
  )

  return (
    <div className="flex h-full">
      <aside className={cx('hidden shrink-0 border-r border-line bg-surface transition-[width] duration-150 md:block', rail ? 'w-14' : 'w-[248px]')}>{sidebar(rail)}</aside>
      {open && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal>
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[260px] max-w-[85vw] border-r border-line bg-surface shadow-pop">{sidebar(false)}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line bg-canvas/90 px-3 backdrop-blur-md sm:px-5">
          <IconButton label="Menu" className="md:hidden" onClick={() => setOpen(true)}><Menu className="size-4" /></IconButton>
          <IconButton label={rail ? 'Expand sidebar' : 'Collapse sidebar'} className="hidden md:inline-flex" onClick={() => setRail(!rail)}>
            {rail ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
          </IconButton>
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
            <WifiOff className="size-4" /> Can't reach the Foundry server — is <code className="font-mono">jm run</code> still running? Retrying…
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
  opportunities: 'Opportunities',
  home: 'Mission control', inbox: 'Inbox', chat: 'Chat', tasks: 'Tasks', projects: 'Projects', people: 'People',
  studio: 'Studio', approvals: 'Approvals', reports: 'Reports', activity: 'Activity', settings: 'Settings',
  models: 'Models', vault: 'Vault', integrations: 'Integrations', money: 'Money',
}
function Crumb({ path }: { path: string }) {
  const { state } = useSession()
  const [, first, second] = path.split('/')
  const project = first === 'projects' && second ? state.projects?.find(p => p.id === second) : null
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
      <span className="hidden truncate text-muted lg:inline">{state.company || 'Foundry'}</span>
      <span className="hidden text-faint lg:inline">/</span>
      <span className={cx('truncate', project ? 'text-muted' : 'font-medium')}>{TITLES[first] ?? 'Mission control'}</span>
      {project && <><span className="text-faint">/</span><span className="truncate font-medium">{project.name}</span></>}
    </div>
  )
}

type ProjectLite = { id: string; name: string; status?: string; counts?: unknown }
function ProjectList({ compact, projects, workingOn, onPick, onNew }: {
  compact: boolean; projects: ProjectLite[]; workingOn: (id: string) => number; onPick: () => void; onNew?: () => void
}) {
  if (compact) {
    return (
      <div className="mt-0.5 space-y-0.5">
        {projects.slice(0, 6).map(p => {
          const n = workingOn(p.id)
          const blocked = !!(p.counts as { blocked?: number } | undefined)?.blocked
          return (
            <NavLink key={p.id} to={`/projects/${p.id}`} onClick={onPick} title={p.name || p.id} aria-label={p.name || p.id}
              className={({ isActive }) => cx('relative flex h-[28px] items-center justify-center transition', isActive ? 'bg-accent-soft' : 'hover:bg-sunken')}>
              <span className="flex size-4 items-center justify-center bg-line-strong text-[8.5px] font-semibold text-ink uppercase">{p.name?.[0] ?? '#'}</span>
              {(n > 0 || blocked) && <StatusDot working={n} blocked={blocked} className="absolute top-1 right-2" />}
            </NavLink>
          )
        })}
      </div>
    )
  }
  return (
    <div className="mt-0.5 mb-1 ml-[15px] border-l border-line pl-2">
      {projects.length === 0 && (
        onNew ? <button onClick={onNew} className="flex h-[26px] w-full items-center gap-1.5 px-1.5 text-[12px] text-faint hover:text-ink"><Plus className="size-3" />New project</button>
          : <p className="px-1.5 py-1 text-[12px] text-faint">No active projects</p>
      )}
      {projects.map(p => {
        const n = workingOn(p.id)
        const blocked = (p.counts as { blocked?: number } | undefined)?.blocked ?? 0
        return (
          <NavLink key={p.id} to={`/projects/${p.id}`} onClick={onPick}
            className={({ isActive }) => cx('flex h-[26px] items-center gap-2 px-1.5 text-[12.5px] transition',
              isActive ? 'bg-accent-soft font-medium text-ink' : 'text-muted hover:bg-sunken hover:text-ink')}>
            <span className="flex-1 truncate">{p.name || p.id}</span>
            {p.status === 'paused' ? <Pause className="size-3 text-faint" aria-label="Paused" />
              : <StatusDot working={n} blocked={blocked > 0} />}
            {n > 0 && <span className="font-mono text-[10.5px] text-accent tabular-nums" title={`${n} working now`}>{n}</span>}
          </NavLink>
        )
      })}
      {projects.length > 0 && onNew && (
        <button onClick={onNew} className="flex h-[26px] w-full items-center gap-1.5 px-1.5 text-[12px] text-faint transition hover:text-ink"><Plus className="size-3" />New project</button>
      )}
    </div>
  )
}

/** Pulsing accent dot while agents work on it; red when something is blocked; a quiet dot otherwise. */
function StatusDot({ working, blocked, className }: { working: number; blocked: boolean; className?: string }) {
  if (blocked) return <span className={cx('size-1.5 shrink-0 rounded-full bg-bad', className)} title="Something is blocked" />
  if (working > 0) {
    return (
      <span className={cx('relative flex size-1.5 shrink-0', className)} title={`${working} working now`}>
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-70" />
        <span className="relative inline-flex size-1.5 rounded-full bg-accent" />
      </span>
    )
  }
  return <span className={cx('size-1.5 shrink-0 rounded-full bg-line-strong', className)} />
}
