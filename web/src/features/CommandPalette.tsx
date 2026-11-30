import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity, ArrowRight, BarChart3, Bot, Briefcase, CheckSquare, CornerDownLeft, FileText, FolderKanban, FolderPlus, Hash,
  LayoutDashboard, MessageSquare, MessagesSquare, Pin, Plus, Search, Settings, ShieldCheck, Sparkles, UserPlus, Users, Zap,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, type Task } from '@/lib/api'
import { useSession, type Perm } from '@/lib/session'
import { STATUS_LABEL } from '@/lib/format'
import { useUI } from '@/layout/ui-state'
import { Avatar, Kbd, Spinner, cx } from '@/components/ui'
import { DocDrawer } from '@/features/palette/DocDrawer'
import { Highlight } from '@/features/palette/Highlight'
import { go, PROJECT_ROOM, roomPath } from '@/features/palette/links'

interface Item {
  key: string; group: string; label: string; hint?: string; icon?: ReactNode; avatar?: string
  run: () => void; server?: boolean
}
interface SearchResult {
  messages: { who: string; text: string; room: string; i: number }[]
  tasks: { id: string; title: string; text: string }[]
  docs: { path: string; text: string }[]
  memory: { text: string; member: string; pinned?: boolean }[]
}

const PAGES: { to: string; label: string; icon: ReactNode; perm?: Perm }[] = [
  { to: '/overview', label: 'Overview', icon: <LayoutDashboard /> },
  { to: '/chat', label: 'Chat', icon: <MessagesSquare /> },
  { to: '/tasks', label: 'All tasks', icon: <CheckSquare /> },
  { to: '/projects', label: 'Projects', icon: <FolderKanban /> },
  { to: '/people', label: 'People', icon: <Users /> },
  { to: '/studio', label: 'Agent Studio', icon: <Sparkles />, perm: 'admin' },
  { to: '/clients', label: 'Clients', icon: <Briefcase /> },
  { to: '/approvals', label: 'Approvals', icon: <ShieldCheck /> },
  { to: '/reports', label: 'Reports', icon: <BarChart3 /> },
  { to: '/activity', label: 'Activity & health', icon: <Activity />, perm: 'admin' },
  { to: '/settings', label: 'Settings', icon: <Settings />, perm: 'admin' },
]

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [forcedOpen, setForcedOpen] = useState(false)
  const [doc, setDoc] = useState<string | null>(null)
  const shown = open || forcedOpen

  // ⌘K / Ctrl+K anywhere in the console toggles the palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setForcedOpen(f => !(f || open))
        if (open) onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const close = useCallback(() => { setForcedOpen(false); onClose() }, [onClose])

  return (
    <>
      {shown && <Palette onClose={close} openDoc={setDoc} />}
      <DocDrawer path={doc} onClose={() => setDoc(null)} />
    </>
  )
}

function Palette({ onClose, openDoc }: { onClose: () => void; openDoc: (p: string) => void }) {
  const { state, can, name } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const ref = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [text, setText] = useState('')
  const [debounced, setDebounced] = useState('')
  const [sel, setSel] = useState(0)

  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    input.current?.focus()
  }, [])

  // Tasks for jumping straight to one (cached 30s, like the old console).
  const tasksQ = useQuery({ queryKey: ['tasks', 'palette'], queryFn: () => api.get<Task[]>('/api/tasks'), staleTime: 30_000 })

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(text.trim()), 250)
    return () => window.clearTimeout(t)
  }, [text])
  const searchQ = useQuery({
    queryKey: ['search', debounced], enabled: debounced.length >= 2, staleTime: 15_000,
    queryFn: () => api.get<SearchResult>('/api/search', { q: debounced }),
  })

  const roomName = useCallback((room: string) => {
    if (room === 'team') return 'All hands'
    if (room.startsWith(PROJECT_ROOM)) {
      const id = room.slice(PROJECT_ROOM.length)
      return '# ' + (state.projects?.find(p => p.id === id)?.name ?? id)
    }
    return name(room)
  }, [state.projects, name])

  const run = useCallback((fn: () => void) => { onClose(); fn() }, [onClose])

  const local = useMemo<Item[]>(() => {
    const items: Item[] = []
    for (const p of PAGES) if (!p.perm || can(p.perm)) {
      items.push({ key: 'go' + p.to, group: 'Go to', label: p.label, icon: p.icon, run: () => go(p.to) })
    }
    if (can('task')) items.push({ key: 'a-task', group: 'Actions', label: 'New task', icon: <Plus />, run: () => ui.newTask() })
    if (can('admin')) {
      items.push(
        { key: 'a-work', group: 'Actions', label: 'Run a work session now', icon: <Zap />, run: () => runWork() },
        { key: 'a-report', group: 'Actions', label: 'Write the report now', icon: <FileText />, run: () => runReport() },
        { key: 'a-studio', group: 'Actions', label: 'Hire from the Agent Studio', icon: <Bot />, run: () => go('/studio') },
        { key: 'a-people', group: 'Actions', label: 'Add people', icon: <UserPlus />, run: () => go('/people?add=1') },
        { key: 'a-project', group: 'Actions', label: 'New project', icon: <FolderPlus />, run: () => go('/projects?new=1') },
      )
    }
    for (const m of state.members ?? []) {
      items.push({
        key: 'm-' + m.id, group: 'People', label: m.name, hint: m.role, avatar: m.name,
        run: () => go(can('admin') ? `/chat/${encodeURIComponent(m.id)}` : `/people?id=${encodeURIComponent(m.id)}`),
      })
    }
    for (const p of state.projects ?? []) {
      const c = p.counts as { open?: number } | undefined
      const hint = [`${p.members?.length ?? 0} people`, c?.open !== undefined ? `${c.open} open` : '', p.status].filter(Boolean).join(' · ')
      items.push({ key: 'p-' + p.id, group: 'Projects', label: p.name, hint, icon: <FolderKanban />, run: () => go(`/projects/${encodeURIComponent(p.id)}`) })
    }
    for (const p of state.projects ?? []) {
      items.push({ key: 'r-' + p.id, group: 'Rooms', label: '# ' + p.name, hint: 'project room', icon: <Hash />, run: () => go(roomPath(PROJECT_ROOM + p.id)) })
    }
    for (const t of tasksQ.data ?? []) {
      items.push({
        key: 't-' + t.id, group: 'Tasks', label: `${t.id} · ${t.title}`, hint: `${name(t.owner)} · ${STATUS_LABEL[t.status] ?? t.status}`,
        icon: <CheckSquare />, run: () => ui.openTask(t.id),
      })
    }
    return items
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, can, name, tasksQ.data, ui])

  function runWork() {
    ui.toast('Work session started — each person is moving their top task. This can take a few minutes.')
    api.post<{ digest?: string }>('/api/work').then(r => {
      const digest = (r?.digest || '').trim()
      ui.toast(digest ? clip(digest, 220) : 'Nothing to do — nobody has open to-do or doing tasks.')
      qc.invalidateQueries()
    }).catch(e => ui.toast((e as Error).message, 'bad'))
  }
  function runReport() {
    api.post('/api/report/run').then(() => {
      ui.toast('Report written and posted')
      qc.invalidateQueries()
      go('/reports')
    }).catch(e => ui.toast((e as Error).message, 'bad'))
  }

  const q = text.trim().toLowerCase()
  const found = useMemo<Item[]>(() => {
    const r = searchQ.data
    if (!r || debounced.length < 2 || debounced !== text.trim()) return []
    const lq = debounced.toLowerCase()
    const known = new Set((tasksQ.data ?? []).map(t => t.id))
    return [
      ...(r.messages ?? []).slice(0, 12).map((m, n): Item => ({
        key: `sm-${m.room}-${m.i}-${n}`, group: 'Messages', server: true, icon: <MessageSquare />,
        label: `${m.who === state.me?.id ? 'You' : name(m.who)}: ${m.text}`, hint: roomName(m.room),
        run: () => go(roomPath(m.room, m.i)),
      })),
      ...(r.tasks ?? []).filter(t => !known.has(t.id) || !`${t.id} ${t.title}`.toLowerCase().includes(lq)).slice(0, 8).map((t): Item => ({
        key: 'st-' + t.id, group: 'In task text', server: true, icon: <CheckSquare />,
        label: `${t.id} · ${t.title}`, hint: t.text, run: () => ui.openTask(t.id),
      })),
      ...(r.docs ?? []).slice(0, 8).map((d): Item => ({
        key: 'sd-' + d.path, group: 'Documents', server: true, icon: <FileText />,
        label: d.path, hint: d.text, run: () => openDoc(d.path),
      })),
      ...(r.memory ?? []).slice(0, 6).map((m, n): Item => ({
        key: `sy-${m.member}-${n}`, group: 'Memory', server: true, icon: <Pin />,
        label: m.text, hint: name(m.member) + (m.pinned ? ' · pinned' : ''),
        run: () => go(`/people?id=${encodeURIComponent(m.member)}`),
      })),
    ]
  }, [searchQ.data, debounced, text, tasksQ.data, state.me?.id, name, roomName, ui, openDoc])

  const shown = useMemo(() => {
    const matches = local.filter(i => !q || `${i.label} ${i.hint ?? ''} ${i.group}`.toLowerCase().includes(q)).slice(0, 30)
    return [...matches, ...found].slice(0, 70)
  }, [local, found, q])

  const cur = Math.min(sel, Math.max(0, shown.length - 1))
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-n="${cur}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cur])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(Math.min(cur + 1, shown.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(Math.max(cur - 1, 0)) }
    else if (e.key === 'Enter' && shown[cur]) { e.preventDefault(); run(shown[cur].run) }
  }

  const searching = debounced.length >= 2 && (searchQ.isFetching || debounced !== text.trim())
  let lastGroup = ''

  return (
    <dialog ref={ref} aria-label="Search and jump"
      onClose={onClose} onCancel={e => { e.preventDefault(); onClose() }}
      onClick={e => { if (e.target === ref.current) onClose() }}
      className="mx-auto mt-[10vh] mb-auto w-[calc(100%-32px)] max-w-[640px] overflow-hidden rounded-2xl border border-line-strong bg-surface p-0 text-ink shadow-pop backdrop:bg-black/40 backdrop:backdrop-blur-[2px]">
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 shrink-0 text-muted" />
        <input ref={input} value={text} onKeyDown={onKeyDown}
          onChange={e => { setText(e.target.value); setSel(0) }}
          placeholder="Search messages, tasks, docs, memory… or jump to a page"
          aria-label="Search" role="combobox" aria-expanded aria-controls="palette-list"
          aria-activedescendant={shown[cur] ? `pal-${cur}` : undefined}
          className="h-13 min-w-0 flex-1 bg-transparent text-[15px] text-ink placeholder:text-faint focus:outline-none" />
        {searching ? <Spinner /> : <span className="hidden sm:inline"><Kbd>Esc</Kbd></span>}
      </div>
      <div ref={list} id="palette-list" role="listbox" className="max-h-[min(440px,60vh)] overflow-y-auto p-1.5">
        {shown.length === 0 ? (
          <div className="px-3 py-10 text-center text-[13.5px] text-muted">
            {searching ? 'Searching…' : text.trim() ? 'Nothing matches.' : tasksQ.isPending ? 'Loading…' : 'Nothing here yet.'}
          </div>
        ) : shown.map((it, n) => {
          const head = it.group !== lastGroup ? (lastGroup = it.group) : null
          return (
            <div key={it.key}>
              {head && <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-semibold tracking-wide text-faint uppercase">{head}</div>}
              <div id={`pal-${n}`} data-n={n} role="option" aria-selected={n === cur}
                onMouseMove={() => { if (sel !== n) setSel(n) }}
                onClick={() => run(it.run)}
                className={cx('flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px]',
                  n === cur ? 'bg-accent-soft text-ink' : 'text-ink')}>
                {it.avatar ? <Avatar name={it.avatar} size={20} />
                  : <span className={cx('shrink-0 [&>svg]:size-4', n === cur ? 'text-accent' : 'text-muted')}>{it.icon ?? <ArrowRight />}</span>}
                <span className="min-w-0 flex-1 truncate"><Highlight text={it.label} q={text.trim()} /></span>
                {it.hint && (
                  <span className="hidden max-w-[45%] truncate text-[12px] text-muted sm:block">
                    {it.server ? <Highlight text={it.hint} q={text.trim()} /> : it.hint}
                  </span>
                )}
                {n === cur && <CornerDownLeft className="size-3.5 shrink-0 text-muted" />}
              </div>
            </div>
          )
        })}
      </div>
      <div className="hidden items-center gap-4 border-t border-line px-4 py-2 text-[11.5px] text-muted sm:flex">
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
        <span className="flex items-center gap-1"><Kbd>Enter</Kbd> open</span>
        <span className="flex items-center gap-1"><Kbd>Esc</Kbd> close</span>
        <span className="flex-1" />
        <span className="flex items-center gap-1"><Kbd>{IS_MAC ? '⌘K' : 'Ctrl K'}</Kbd> anywhere</span>
      </div>
    </dialog>
  )
}

function clip(s: string, n: number) {
  const one = s.replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}
