import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, FileText, Hash, Hourglass, Inbox, KanbanSquare, Pause, Pencil, Play, Plus, Users,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, type Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { dueText, STATUS_LABEL, STATUS_TONE } from '@/lib/format'
import {
  Avatar, Badge, Button, Card, CardHeader, cx, Dialog, Empty, Select, Spinner, Stat, Tabs,
} from '@/components/ui'
import { ChatPanel } from '@/pages/chat/ChatPanel'
import { Board } from '@/pages/tasks/Board'
import {
  agentLeftText, Banner, Facepile, fmtMin, P_STATUS_LABEL, P_STATUS_TONE, PERSON_TONE, pctOf, Progress, ProjectMark, errMsg, TaskTime, type ProjectDetail,
} from './shared'
import { ResourcesTab } from './ResourcesTab'
import { PlanTab } from './PlanTab'
import { TeamTab } from './TeamTab'
import { LiveTab } from './LiveTab'
import { SettingsTab } from './SettingsTab'
import { BRIEF_FIELDS, parseBriefDoc } from './newProject'

type Tab = 'overview' | 'live' | 'chat' | 'board' | 'resources' | 'plan' | 'team' | 'settings'
const ADMIN_TABS: Tab[] = ['plan', 'settings']
const ALL_TABS: Tab[] = ['overview', 'live', 'chat', 'board', 'resources', 'plan', 'team', 'settings']

export default function ProjectPage() {
  const { id = '', tab: rawTab } = useParams()
  const { can, name } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [confirmPause, setConfirmPause] = useState(false)

  const q = useQuery({ queryKey: ['project', id], queryFn: () => api.get<ProjectDetail>('/api/project', { id }), retry: false, enabled: !!id })

  useEffect(() => {
    if (q.isError) { ui.toast(`That project couldn't be opened: ${errMsg(q.error)}`, 'bad'); nav('/projects', { replace: true }) }
  }, [q.isError])

  const proposed = (q.data?.status || 'active') === 'proposed'
  let tab: Tab = ALL_TABS.includes(rawTab as Tab) ? (rawTab as Tab) : 'overview'
  if (ADMIN_TABS.includes(tab) && !can('admin')) tab = 'overview'
  if (proposed && (tab === 'board' || tab === 'plan' || tab === 'live')) tab = 'overview'
  const setTab = (t: Tab) => nav(`/projects/${id}${t === 'overview' ? '' : '/' + t}`)

  const pause = useMutation({
    mutationFn: (p: boolean) => api.post<{ message?: string }>('/api/project/pause', { id, pause: p }),
    onSuccess: r => { ui.toast(r?.message || 'Saved'); setConfirmPause(false); qc.invalidateQueries() },
    onError: e => ui.toast(errMsg(e), 'bad'),
  })

  if (q.isPending || q.isError) return <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
  const p = q.data
  const status = p.status || 'active'
  const paused = status === 'paused'
  const pct = pctOf(p.counts)
  const home = p.home ? p.home[0].toUpperCase() + p.home.slice(1) : 'console only'

  const tabs: { value: Tab; label: ReactNode; count?: number }[] = [
    { value: 'overview', label: 'Overview' },
    ...(proposed ? [] : [{ value: 'live' as Tab, label: 'Live' }]),
    { value: 'chat', label: 'Room' },
    ...(proposed ? [] : [{ value: 'board' as Tab, label: 'Board', count: p.counts.open }]),
    { value: 'resources', label: 'Resources' },
    { value: 'team', label: 'Team', count: p.members.length },
    ...(can('admin') && !proposed ? [{ value: 'plan' as Tab, label: 'AI task drafts' }] : []),
    ...(can('admin') ? [{ value: 'settings' as Tab, label: 'Settings' }] : []),
  ]

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <button onClick={() => nav('/projects')} className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-ink">
        <ArrowLeft className="size-3.5" /> Projects
      </button>

      {/* Header */}
      <div className="flex flex-wrap items-start gap-4">
        <ProjectMark name={p.name} size="lg" />
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] font-semibold tracking-tight">{p.name}</h1>
            <Badge tone={P_STATUS_TONE[status]} dot>{P_STATUS_LABEL[status] ?? status}</Badge>
            <Badge>room on {home}</Badge>
          </div>
          <p className={cx('mt-1 max-w-3xl text-[13.5px]', p.description ? 'text-muted' : 'text-faint')}>
            {p.description || 'No brief yet — add one so everyone knows the goal.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {proposed && can('admin') && (
            <Button icon={<Pencil className="size-4" />} onClick={() => nav(`/projects?new=1&edit=${encodeURIComponent(p.id)}`)}>Edit draft</Button>
          )}
          {proposed && can('approve') && (
            <Button variant="primary" icon={<Inbox className="size-4" />} onClick={() => nav('/inbox')}>Review &amp; approve</Button>
          )}
          {can('admin') && status !== 'done' && !proposed && (
            <Button icon={paused ? <Play className="size-4" /> : <Pause className="size-4" />} loading={pause.isPending}
              title={paused ? 'Everyone can work on it again; what waited is answered' : 'Nobody works on it: messages, tasks and coding wait until you resume'}
              onClick={() => paused ? pause.mutate(false) : setConfirmPause(true)}>
              {paused ? 'Resume project' : 'Pause project'}
            </Button>
          )}
          {can('task') && !proposed && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => ui.newTask({ project: p.id })}>Task</Button>}
        </div>
      </div>

      {proposed && (
        <div className="mt-4">
          <Banner tone="info" icon={<Hourglass />}
            action={<span className="flex flex-wrap gap-2">
              {can('approve') && <Button size="sm" onClick={() => nav('/inbox')}>Open Inbox</Button>}
              {can('admin') && <Button size="sm" variant="ghost" onClick={() => nav(`/projects?new=1&edit=${encodeURIComponent(p.id)}`)}>Edit draft</Button>}
            </span>}>
            <b>This project hasn't started.</b> It starts when you approve it.
          </Banner>
        </div>
      )}

      {paused && (
        <div className="mt-4">
          <Banner tone="warn" icon={<Pause />}>
            <b>Paused.</b> Nobody works on this project: messages in its room, its tasks and coding wait in the queue until you resume it.
          </Banner>
        </div>
      )}

      {/* Meta row */}
      <div className="mt-5 flex flex-wrap items-center gap-x-8 gap-y-3 text-[13px]">
        <Meta label="Lead">
          {p.lead ? <span className="flex items-center gap-2"><Avatar name={name(p.lead)} size={22} />{name(p.lead)}</span> : <span className="text-muted">Not set</span>}
        </Meta>
        <Meta label="Team">{p.members.length ? <Facepile ids={p.members} max={8} /> : <span className="text-muted">Nobody yet</span>}</Meta>
        {!proposed && <div className="min-w-[200px] flex-1">
          <Meta label="Progress">
            <span className="flex items-center gap-3">
              <Progress pct={pct} />
              <span className="text-[12px] tabular-nums text-muted">{p.counts.done}/{p.counts.total} · {pct}%</span>
            </span>
          </Meta>
        </div>}
      </div>

      <div className="mt-5"><Tabs value={tab} onChange={setTab} items={tabs} /></div>

      <div className="mt-6">
        {tab === 'overview' && (proposed ? <BriefCard id={p.id} /> : <OverviewTab p={p} goTab={setTab} />)}
        {tab === 'live' && <LiveTab id={p.id} goRoom={() => setTab('chat')} />}
        {tab === 'chat' && (
          <Card className="overflow-hidden">
            <ChatPanel room={p.room || `p-${p.id}`} className="h-[min(640px,calc(100dvh-260px))] min-h-[420px]" />
          </Card>
        )}
        {tab === 'board' && <BoardTab p={p} />}
        {tab === 'resources' && <ResourcesTab id={p.id} />}
        {tab === 'plan' && <PlanTab id={p.id} />}
        {tab === 'team' && <TeamTab p={p} />}
        {tab === 'settings' && <SettingsTab p={p} />}
      </div>

      <Dialog open={confirmPause} onClose={() => setConfirmPause(false)} title={`Pause ${p.name}?`}
        footer={<><Button variant="ghost" onClick={() => setConfirmPause(false)}>Cancel</Button>
          <Button variant="primary" icon={<Pause className="size-4" />} loading={pause.isPending} onClick={() => pause.mutate(true)}>Pause project</Button></>}>
        <p className="text-[13.5px] leading-relaxed">
          Nobody works on it until you resume — messages in its room, its tasks and coding runs wait in the queue.
        </p>
      </Dialog>
    </div>
  )
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[11.5px] font-medium tracking-wide text-faint uppercase">{label}</div>
      {children}
    </div>
  )
}

/* ---------- Brief (a project that hasn't started) ---------- */
function BriefCard({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['doc', `projects/${id}/brief.md`], queryFn: () => api.get<{ text: string }>('/api/doc', { path: `projects/${id}/brief.md` }), retry: false })
  const brief = q.data ? parseBriefDoc(q.data.text) : {}
  const rows = BRIEF_FIELDS.filter(f => (brief[f.key] ?? '').trim())
  return (
    <Card>
      <CardHeader icon={<FileText />} title="Brief" sub="What the team will work from once the project starts" />
      {q.isPending ? <div className="flex justify-center py-8"><Spinner /></div>
        : rows.length === 0 ? <Empty icon={<FileText />} title="No brief found">Edit the draft to write one.</Empty> : (
          <dl className="divide-y divide-line">
            {rows.map(f => (
              <div key={f.key} className="grid gap-1 px-3.5 py-2.5 sm:grid-cols-[160px_minmax(0,1fr)] sm:gap-4">
                <dt className="text-[12px] font-medium text-muted">{f.label}</dt>
                <dd className="text-[13px] leading-relaxed break-words whitespace-pre-wrap">{brief[f.key]}</dd>
              </div>
            ))}
          </dl>
        )}
    </Card>
  )
}

/* ---------- Overview ---------- */
function OverviewTab({ p, goTab }: { p: ProjectDetail; goTab: (t: Tab) => void }) {
  const { state, can, name } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [accepting, setAccepting] = useState<Task | null>(null)
  const accept = useMutation({
    mutationFn: (tid: string) => api.post<{ message?: string }>('/api/task', { id: tid, action: 'accept' }),
    onSuccess: (r, tid) => { ui.toast(r?.message || `${tid} accepted`); setAccepting(null); qc.invalidateQueries() },
    onError: e => ui.toast(errMsg(e), 'bad'),
  })

  const attention = p.tasks.filter(t => t.status === 'blocked' || t.overdue || t.status === 'review')
  const open = p.tasks.filter(t => !['done', 'cut'].includes(t.status)).sort((a, b) => (a.priority + a.id).localeCompare(b.priority + b.id))
  const projName = (pid: string) => state.projects?.find(x => x.id === pid)?.name ?? pid
  const c = p.counts
  const left = agentLeftText(p.agent_time)

  const line = (t: Task) => (
    <li key={t.id} className="flex items-center gap-3 px-5 py-2.5">
      <button onClick={() => ui.openTask(t.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <Avatar name={name(t.owner)} size={24} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13.5px] font-medium hover:underline">{t.title}</span>
          </div>
          <div className="truncate text-[12px] text-muted">
            <span className="font-mono">{t.id}</span> · {name(t.owner)}
            {t.blocked_on && <> · blocked on {t.blocked_on}</>}
            {t.due && <> · <span className={t.overdue ? 'text-bad' : ''}>{dueText(t.due, t.overdue)}</span></>}
            {Number(t.estimate_min) > 0 && <span className="sm:hidden"> · <TaskTime t={t} /></span>}
          </div>
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-1.5">
        <TaskTime t={t} className="hidden sm:inline" />
        <span className="hidden sm:inline-flex"><Badge tone={STATUS_TONE[t.status] ?? 'neutral'}>{STATUS_LABEL[t.status] ?? t.status}</Badge></span>
        {t.overdue && <Badge tone="bad">Overdue</Badge>}
        {t.status === 'review' && can('approve') && (
          <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} onClick={() => setAccepting(t)}>Accept</Button>
        )}
      </div>
    </li>
  )

  return (
    <>
      {(left || (p.agent_time?.spent_min ?? 0) > 0) && (
        <button onClick={() => goTab('live')}
          className="mb-4 flex w-full flex-wrap items-center gap-x-4 gap-y-1 border border-line bg-surface px-3.5 py-2.5 text-left text-[13px] transition hover:border-line-strong">
          <Hourglass className="size-3.5 text-muted" aria-hidden />
          {left && <span className="font-medium">{left}</span>}
          {(p.agent_time?.spent_min ?? 0) > 0 && <span className="text-muted">{fmtMin(p.agent_time!.spent_min)} of agent time spent</span>}
          <span className="flex-1" />
          <span className="inline-flex items-center gap-1 text-[12px] text-muted">Live <ArrowRight className="size-3.5" /></span>
        </button>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat label="Open" value={c.open} onClick={() => goTab('board')} />
        <Stat label="In review" value={c.review} tone={c.review ? 'warn' : undefined} onClick={() => goTab('board')} />
        <Stat label="Blocked" value={c.blocked} tone={c.blocked ? 'bad' : undefined} onClick={() => goTab('board')} />
        <Stat label="Overdue" value={c.overdue} tone={c.overdue ? 'bad' : undefined} onClick={() => goTab('board')} />
        <Stat label="Done" value={c.done} tone="ok" onClick={() => goTab('board')} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader icon={<AlertTriangle />} title="Needs attention" sub="Blocked, late or waiting for review"
              action={attention.length > 0 && <Badge tone="warn">{attention.length}</Badge>} />
            {attention.length === 0
              ? <Empty icon={<CheckCircle2 />} title="All clear">Nothing blocked, late or waiting for review.</Empty>
              : <ul className="divide-y divide-line border-t border-line">{attention.map(line)}</ul>}
          </Card>
          <Card>
            <CardHeader icon={<KanbanSquare />} title="Open work" sub={open.length > 8 ? `Top 8 of ${open.length}, by priority` : undefined}
              action={<Button size="sm" variant="ghost" onClick={() => goTab('board')}>Board <ArrowRight className="size-3.5" /></Button>} />
            {open.length === 0 ? (
              <Empty icon={<KanbanSquare />} title="No open tasks"
                action={can('task') && <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => ui.newTask({ project: p.id })}>New task</Button>}>
                Give the team something to do.
              </Empty>
            ) : <ul className="divide-y divide-line border-t border-line">{open.slice(0, 8).map(line)}</ul>}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader icon={<Users />} title="Team"
              action={<Button size="sm" variant="ghost" onClick={() => goTab('team')}>Manage <ArrowRight className="size-3.5" /></Button>} />
            {p.people.length === 0 ? (
              <Empty icon={<Users />} title="No one on this project"
                action={can('admin') && <Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={() => goTab('team')}>Add people</Button>}>
                Add people so they get its room and tasks.
              </Empty>
            ) : (
              <ul className="space-y-0.5 px-2 pb-3">
                {p.people.map(x => (
                  <li key={x.id}>
                    <button onClick={() => nav(`/people?id=${x.id}`)} className="flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left transition hover:bg-sunken/70">
                      <Avatar name={x.name} size={30} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[13.5px] font-medium">{x.name}</span>
                          {x.lead && <Badge tone="info">Lead</Badge>}
                          <Badge tone={PERSON_TONE[x.status] ?? 'neutral'} dot>{x.status}</Badge>
                        </div>
                        <p className="truncate text-[12px] text-muted">
                          {x.role}{x.other_projects.length > 0 && ` · also on ${x.other_projects.map(projName).join(', ')}`}
                        </p>
                      </div>
                      <span className="shrink-0 pt-0.5 text-[12px] tabular-nums text-muted">{x.open} open</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader icon={<Hash />} title="Latest in the room"
              action={<Button size="sm" variant="ghost" onClick={() => goTab('chat')}>Open room <ArrowRight className="size-3.5" /></Button>} />
            {p.last.length === 0 ? <p className="px-5 pb-4 text-[13px] text-muted">No messages yet.</p> : (
              <ul className="divide-y divide-line border-t border-line">
                {p.last.map((m, i) => (
                  <li key={i} className="flex gap-3 px-5 py-3">
                    <Avatar name={m.who === state.owner_key ? (state.owner ?? 'You') : name(m.who)} size={24} />
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] text-muted">
                        {m.who === state.owner_key ? 'You' : name(m.who)} · {new Date(m.ts * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </p>
                      <p className="line-clamp-3 text-[13px] leading-snug whitespace-pre-wrap">{m.text}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <Dialog open={!!accepting} onClose={() => setAccepting(null)} title={`Accept ${accepting?.id ?? ''} as done?`}
        footer={<><Button variant="ghost" onClick={() => setAccepting(null)}>Cancel</Button>
          <Button variant="primary" icon={<Check className="size-4" />} loading={accept.isPending} onClick={() => accepting && accept.mutate(accepting.id)}>Accept</Button></>}>
        <p className="text-[13.5px] font-medium">{accepting?.title}</p>
        <p className="mt-1 text-[13px] text-muted">It moves to Done and {accepting ? name(accepting.owner) : ''} is told it was accepted.</p>
      </Dialog>
    </>
  )
}

/* ---------- Board ---------- */
function BoardTab({ p }: { p: ProjectDetail }) {
  const { state } = useSession()
  const [owner, setOwner] = useState('')
  const people = (state.members ?? []).filter(m => p.members.includes(m.id))
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select aria-label="Filter by person" className="w-auto min-w-[180px]" value={owner} onChange={e => setOwner(e.target.value)}>
          <option value="">Everyone on it</option>
          {people.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </Select>
        <span className="flex-1" />
        <span className="text-[12px] text-muted">Drag cards between columns · Done = accepted by you</span>
      </div>
      <Board project={p.id} owner={owner || undefined} />
    </div>
  )
}
