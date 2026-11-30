import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle, ArrowRight, CheckCircle2, CircleDot, FileText, FolderKanban, GitCommitHorizontal, Inbox,
  MessageSquare, Play, ShieldAlert, Users,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type Project, type Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { dueText } from '@/lib/format'
import { useUI } from '@/layout/ui-state'
import {
  Avatar, Badge, Button, Card, CardHeader, cx, Dialog, Empty, ErrorNote, PageHeader, Spinner, Stat, Textarea, type Tone,
} from '@/components/ui'

interface Ask { id: string; summary: string; level: string; from: string; task?: string; execution?: { status?: string } }
interface Person { id: string; name: string; status: string; line: string; error?: string; tokens?: number }
interface Dashboard {
  tasks: { open: number; review: number; blocked: number; overdue: number; done: number }
  asks: Ask[]; review: Task[]; blocked_on_you: Task[]; decisions: string[]; attention: Task[]; critical: Task[]
  projects: (Project & { counts?: { total: number; done: number; open: number; blocked: number; review: number; overdue: number } })[]
  people: Person[]; commits: string[]; push_error?: string; queued?: number
  departments?: { id: string; name: string; blocked: number; open: number; people: string[] }[]
}

const PERSON_TONE: Record<string, Tone> = { 'on track': 'ok', 'at risk': 'warn', blocked: 'bad', 'not started': 'neutral' }

export default function Overview() {
  const { state, can, name } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dashboard>('/api/dashboard') })
  const [digest, setDigest] = useState<string | null>(null)
  const [changes, setChanges] = useState<Task | null>(null)

  const done = () => { qc.invalidateQueries(); }
  const work = useMutation({ mutationFn: () => api.post<{ digest: string }>('/api/work'), onSuccess: r => { setDigest(r.digest || 'Nobody had work to move.'); done() }, onError: e => ui.toast((e as Error).message, 'bad') })
  const report = useMutation({ mutationFn: () => api.post('/api/report/run'), onSuccess: () => { ui.toast('Report written'); nav('/reports') }, onError: e => ui.toast((e as Error).message, 'bad') })
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: 'approved' | 'rejected'; note: string }) => api.post<{ result: string }>('/api/ask', v),
    onSuccess: r => { ui.toast(r.result); done() }, onError: e => ui.toast((e as Error).message, 'bad'),
  })
  const accept = useMutation({
    mutationFn: (id: string) => api.post<{ message?: string }>('/api/task', { id, action: 'accept' }),
    onSuccess: (r, id) => { ui.toast(r?.message || `${id} accepted`); done() }, onError: e => ui.toast((e as Error).message, 'bad'),
  })

  const hour = new Date().getHours()
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const first = (state.me?.name || state.owner || '').split(' ')[0]

  if (q.isPending) return <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
  if (q.isError) return <div className="mx-auto max-w-6xl p-8"><ErrorNote error={q.error} /></div>
  const d = q.data
  const needs = d.asks.length + d.review.length + d.blocked_on_you.length + d.decisions.length
  const working = d.people.filter(p => p.status === 'on track' || p.status === 'at risk').length

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader
        title={`${greet}${first ? `, ${first}` : ''}`}
        sub={needs ? <>You have <b className="text-ink">{needs} {needs === 1 ? 'thing' : 'things'}</b> waiting on you · {working} of {d.people.length} people have active work</>
          : <>Nothing is waiting on you · {working} of {d.people.length} people have active work</>}
        actions={can('admin') && <>
          <Button icon={<FileText className="size-4" />} loading={report.isPending} onClick={() => report.mutate()}>Write report</Button>
          <Button variant="primary" icon={<Play className="size-4" />} loading={work.isPending} onClick={() => work.mutate()}>
            {work.isPending ? 'Team is working…' : 'Run work session'}
          </Button>
        </>}
      />

      {d.push_error && <Banner tone="bad" icon={<AlertTriangle />}>Couldn't push to GitHub: {d.push_error}</Banner>}
      {!!state.llm_error && <Banner tone="bad" icon={<ShieldAlert />} action={can('admin') && <Button size="sm" onClick={() => nav('/settings/models')}>Fix it</Button>}>
        A model isn't answering: {String(state.llm_error)}</Banner>}
      {!!d.queued && <Banner tone="warn" icon={<Inbox />}>{d.queued} message{d.queued > 1 ? 's' : ''} waiting for paused or over-budget people — answered when they can work again.</Banner>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat label="Open tasks" value={d.tasks.open} onClick={() => nav('/tasks')} />
        <Stat label="Waiting for your review" value={d.tasks.review} tone={d.tasks.review ? 'warn' : undefined} onClick={() => nav('/tasks')} />
        <Stat label="Blocked" value={d.tasks.blocked} tone={d.tasks.blocked ? 'bad' : undefined} onClick={() => nav('/tasks')} />
        <Stat label="Overdue" value={d.tasks.overdue} tone={d.tasks.overdue ? 'bad' : undefined} onClick={() => nav('/tasks')} />
        <Stat label="Done" value={d.tasks.done} tone={d.tasks.done ? 'ok' : undefined} onClick={() => nav('/tasks')} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          {/* Needs you */}
          <Card>
            <CardHeader icon={<Inbox />} title="Needs you" sub="Decisions only you can make"
              action={needs > 0 && <Badge tone="warn">{needs}</Badge>} />
            {needs === 0 ? (
              <Empty icon={<CheckCircle2 />} title="You're clear">No approvals, reviews or decisions are waiting.</Empty>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {d.asks.map(a => (
                  <Row key={a.id} icon={<ShieldAlert className={a.level === 'red' ? 'text-bad' : 'text-warn'} />}
                    title={a.summary} meta={<>{a.id} · from {name(a.from)}{a.task && <> · {a.task}</>}</>}
                    actions={a.execution?.status ? <Button size="sm" onClick={() => nav('/approvals')}>Review recovery</Button>
                      : can('approve') && <>
                        <Button size="sm" variant="ghost" onClick={() => { const note = prompt('Why are you rejecting this? (the agent sees this)'); if (note !== null) decide.mutate({ id: a.id, decision: 'rejected', note }) }}>Reject</Button>
                        <Button size="sm" variant="primary" onClick={() => { if (confirm(`Approve ${a.id}?\n\n${a.summary}\n\nIt runs once, right away.`)) decide.mutate({ id: a.id, decision: 'approved', note: '' }) }}>Approve</Button>
                      </>} />
                ))}
                {d.review.map(t => (
                  <Row key={t.id} icon={<CircleDot className="text-warn" />} title={t.title} onClick={() => ui.openTask(t.id)}
                    meta={<>{t.id} · {name(t.owner)} · ready for review</>}
                    actions={can('approve') && <>
                      <Button size="sm" variant="ghost" onClick={() => setChanges(t)}>Request changes</Button>
                      <Button size="sm" variant="primary" loading={accept.isPending && accept.variables === t.id}
                        onClick={() => { if (confirm(`Accept ${t.id} as done?`)) accept.mutate(t.id) }}>Accept</Button>
                    </>} />
                ))}
                {d.blocked_on_you.map(t => (
                  <Row key={t.id} icon={<AlertTriangle className="text-bad" />} title={t.title} onClick={() => ui.openTask(t.id)}
                    meta={<>{t.id} · {name(t.owner)} is blocked on you{t.blocked_on && <> — {t.blocked_on}</>}</>}
                    actions={<Button size="sm" icon={<MessageSquare className="size-3.5" />} onClick={() => nav(`/chat/${t.owner}`)}>Reply</Button>} />
                ))}
                {d.decisions.map((x, i) => (
                  <Row key={i} icon={<FileText className="text-info" />} title={x} meta="Decision needed"
                    actions={<Button size="sm" onClick={() => nav('/reports')}>Open</Button>} />
                ))}
              </ul>
            )}
          </Card>

          {/* Projects */}
          <Card>
            <CardHeader icon={<FolderKanban />} title="Projects"
              action={<Button size="sm" variant="ghost" onClick={() => nav('/projects')}>All <ArrowRight className="size-3.5" /></Button>} />
            {d.projects.length === 0 ? (
              <Empty icon={<FolderKanban />} title="No projects yet" action={can('admin') && <Button variant="primary" onClick={() => nav('/projects?new=1')}>New project</Button>}>
                A project gives a team its own room, board and plan.
              </Empty>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {d.projects.map(p => {
                  const c = p.counts ?? { total: 0, done: 0, open: 0, blocked: 0, review: 0, overdue: 0 }
                  const pct = c.total ? Math.round((c.done / c.total) * 100) : 0
                  return (
                    <li key={p.id}>
                      <button onClick={() => nav(`/projects/${p.id}`)} className="flex w-full items-center gap-4 px-5 py-3.5 text-left transition hover:bg-sunken/60">
                        <span className="flex size-7 shrink-0 items-center justify-center bg-accent text-[11px] font-semibold text-white uppercase">{p.name?.[0]}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium">{p.name}</span>
                            {p.status === 'paused' && <Badge>Paused</Badge>}
                            {c.blocked > 0 && <Badge tone="bad">{c.blocked} blocked</Badge>}
                            {c.review > 0 && <Badge tone="warn">{c.review} to review</Badge>}
                          </div>
                          <div className="mt-1.5 flex items-center gap-3">
                            <div className="h-1.5 flex-1 overflow-hidden bg-sunken">
                              <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="w-24 text-right text-[12px] tabular-nums text-muted">{c.done}/{c.total} done</span>
                          </div>
                        </div>
                        <div className="hidden -space-x-1.5 sm:flex">
                          {(p.members ?? []).slice(0, 4).map(m => <Avatar key={m} name={name(m)} size={24} className="ring-2 ring-surface" />)}
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </Card>

          {(d.attention.length > 0 || d.critical.length > 0) && (
            <div className="grid gap-6 md:grid-cols-2">
              <TaskList title="Blocked or late" icon={<AlertTriangle />} tasks={d.attention} empty="Nothing blocked or late." />
              <TaskList title="Critical path" icon={<CircleDot />} tasks={d.critical} empty="No P0 work right now." />
            </div>
          )}
        </div>

        <div className="min-w-0 space-y-6">
          {/* Team */}
          <Card>
            <CardHeader icon={<Users />} title="Team" action={<Button size="sm" variant="ghost" onClick={() => nav('/people')}>All <ArrowRight className="size-3.5" /></Button>} />
            <ul className="space-y-0.5 px-2 pb-3">
              {d.people.map(p => (
                <li key={p.id}>
                  <button onClick={() => nav(`/people?id=${p.id}`)} className="flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left transition hover:bg-sunken/70">
                    <Avatar name={p.name} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13.5px] font-medium">{p.name}</span>
                        <Badge tone={p.error ? 'bad' : PERSON_TONE[p.status] ?? 'neutral'} dot>{p.error ? 'model error' : p.status}</Badge>
                      </div>
                      <p className="truncate text-[12.5px] text-muted" title={p.error || p.line}>{p.error || p.line}</p>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </Card>

          {/* Activity */}
          <Card>
            <CardHeader icon={<GitCommitHorizontal />} title="Recent activity" sub="From the company's git history" />
            {d.commits.length === 0 ? <Empty title="Nothing yet" /> : (
              <ol className="relative mx-5 mb-4 border-l border-line">
                {d.commits.slice(0, 8).map(c => {
                  const [hash, date, ...msg] = c.split(' ')
                  return (
                    <li key={hash} className="relative py-1.5 pl-4">
                      <span className="absolute top-3 -left-[3.5px] size-1.5 rounded-full bg-line-strong" />
                      <p className="text-[13px] leading-snug">{msg.join(' ')}</p>
                      <p className="font-mono text-[11px] text-faint">{hash} · {date}</p>
                    </li>
                  )
                })}
              </ol>
            )}
          </Card>
        </div>
      </div>

      <Dialog open={digest !== null} onClose={() => setDigest(null)} title="Work session finished"
        footer={<Button variant="primary" onClick={() => setDigest(null)}>Done</Button>}>
        <p className="mb-3 text-[12.5px] text-muted">What each person reported. Check task outputs before relying on it.</p>
        <div className="space-y-2 whitespace-pre-wrap text-[13.5px] leading-relaxed">{digest}</div>
      </Dialog>
      <RequestChanges task={changes} onClose={() => setChanges(null)} onDone={done} />
    </div>
  )
}

function Row({ icon, title, meta, actions, onClick }: { icon: ReactNode; title: ReactNode; meta: ReactNode; actions?: ReactNode; onClick?: () => void }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
      <span className="[&>svg]:size-4">{icon}</span>
      <button disabled={!onClick} onClick={onClick} className="min-w-0 flex-1 text-left enabled:hover:underline-offset-2 enabled:hover:[&>p:first-child]:underline">
        <p className="truncate text-[13.5px] font-medium">{title}</p>
        <p className="truncate text-[12px] text-muted">{meta}</p>
      </button>
      {actions && <div className="flex shrink-0 gap-1.5">{actions}</div>}
    </li>
  )
}

function Banner({ tone, icon, children, action }: { tone: 'bad' | 'warn'; icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={cx('mb-4 flex items-center gap-3 border px-4 py-2.5 text-[13.5px] [&>svg]:size-4 [&>svg]:shrink-0',
      tone === 'bad' ? 'border-bad/25 bg-bad-soft text-bad' : 'border-warn/25 bg-warn-soft text-warn')}>
      {icon}<span className="flex-1">{children}</span>{action}
    </div>
  )
}

function TaskList({ title, icon, tasks, empty }: { title: string; icon: ReactNode; tasks: Task[]; empty: string }) {
  const { name } = useSession()
  const ui = useUI()
  return (
    <Card>
      <CardHeader icon={icon} title={title} />
      {tasks.length === 0 ? <p className="px-5 pb-4 text-[13px] text-muted">{empty}</p> : (
        <ul className="divide-y divide-line border-t border-line">
          {tasks.map(t => (
            <li key={t.id}>
              <button onClick={() => ui.openTask(t.id)} className="flex w-full items-center gap-3 px-5 py-2.5 text-left hover:bg-sunken/60">
                <Badge tone={t.priority === 'P0' ? 'bad' : 'neutral'}>{t.priority}</Badge>
                <span className="min-w-0 flex-1 truncate text-[13.5px]">{t.title}</span>
                <span className={cx('text-[12px]', t.overdue ? 'text-bad' : 'text-muted')}>{t.status === 'blocked' ? 'blocked' : dueText(t.due, t.overdue)}</span>
                <Avatar name={name(t.owner)} size={20} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function RequestChanges({ task, onClose, onDone }: { task: Task | null; onClose: () => void; onDone: () => void }) {
  const ui = useUI()
  const [text, setText] = useState('')
  const m = useMutation({
    mutationFn: () => api.post('/api/task', { id: task!.id, action: 'changes', text }),
    onSuccess: () => { ui.toast(`Sent back to ${task!.owner}`); setText(''); onClose(); onDone() },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
  return (
    <Dialog open={!!task} onClose={onClose} title={`Request changes · ${task?.id ?? ''}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!text.trim()} loading={m.isPending} onClick={() => m.mutate()}>Send back</Button></>}>
      <p className="mb-2 text-[13.5px] font-medium">{task?.title}</p>
      <Textarea rows={5} autoFocus value={text} onChange={e => setText(e.target.value)} placeholder="What needs to change before you accept it? The owner sees exactly this." />
    </Dialog>
  )
}
