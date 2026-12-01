import { useMutation, useQuery } from '@tanstack/react-query'
import {
  Activity, AlertTriangle, ArrowRight, CheckCircle2, Eye, FileText, FolderKanban, FolderPlus, GitCommitHorizontal,
  Inbox, MessageSquare, Play, Radio, ShieldAlert, UserPlus, WifiOff,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, Card, CardHeader, cx, Dialog, Empty, ErrorNote, PageHeader, Spinner } from '@/components/ui'
import { elapsed, liveMeta, useLive, waitedFor, type Dashboard, type LiveMember } from '@/pages/home/live'
import { Banner, Tile, tokens, useNow } from '@/pages/home/parts'
import { AcceptDialog, DecideDialog, RequestChangesDialog, type Decision } from '@/pages/inbox/dialogs'
import { useAlertAction, useAlerts } from '@/features/alerts'
import { openLink } from '@/features/palette/links'

const NEEDS_LIMIT = 5

/** Mission control: who is working right now, what needs you, and how the projects are moving. */
export default function Overview() {
  const { state, pulse, can } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dashboard>('/api/dashboard') })
  const live = useLive()
  const tasksQ = useQuery({ queryKey: ['tasks'], queryFn: () => api.get<Task[]>('/api/tasks') })
  const alertsQ = useAlerts()
  const alertAct = useAlertAction()
  const [digest, setDigest] = useState<string | null>(null)

  const work = useMutation({
    mutationFn: () => api.post<{ digest: string }>('/api/work'),
    onSuccess: r => setDigest(r.digest || 'Nobody had work to move.'),
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
  const report = useMutation({
    mutationFn: () => api.post('/api/report/run'),
    onSuccess: () => { ui.toast('Report written'); nav('/reports') },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })

  if (q.isPending) return <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
  if (q.isError) return <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8"><ErrorNote error={q.error} /></div>
  const d = q.data

  const counts = live.data?.counts ?? {}
  const c = (k: keyof typeof counts) => counts[k] ?? 0
  const blockedAgents = c('blocked') + c('waiting_for_you') + c('waiting_for_approval')
  const tokensToday = d.people.reduce((s, p) => s + (p.tokens ?? 0), 0)
  const needs = d.asks.length + d.review.length + d.blocked_on_you.length + d.decisions.length
  const inProgress = tasksQ.data ? tasksQ.data.filter(t => t.status === 'doing' && !t.personal).length : null

  // Incidents: an agent whose model run failed, or a model check that failed.
  const erroring = (live.data?.members ?? []).filter(m => m.live?.state === 'error')
  const modelErrors = erroring.length ? [] : d.people.filter(p => p.error)
  const llmError = state.llm_error ? String(state.llm_error) : ''

  const teammates = (state.members ?? []).filter(m => !m.monitor && !m.assistant)
  const fresh = d.projects.length === 0 || teammates.length === 0

  const hour = new Date().getHours()
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const first = (state.me?.name || state.owner || '').split(' ')[0]

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader
        title={`${greet}${first ? `, ${first}` : ''}`}
        sub={<StatusLine liveOk={!!live.data} working={c('working')} idle={c('idle')} blocked={blockedAgents}
          paused={c('paused')} error={c('error')} tokensToday={tokensToday} pausedAll={!!(pulse?.paused_all ?? state.paused_all)} />}
        actions={can('admin') && <>
          <Button icon={<FileText className="size-4" />} loading={report.isPending} onClick={() => report.mutate()}>Write report</Button>
          <Button variant="primary" icon={<Play className="size-4" />} loading={work.isPending} onClick={() => work.mutate()}>
            {work.isPending ? 'Team is working…' : 'Run work session'}
          </Button>
        </>}
      />

      {(erroring.length > 0 || modelErrors.length > 0 || llmError) && (
        <Banner tone="bad" icon={<ShieldAlert />}
          action={can('admin') && <Button size="sm" onClick={() => nav('/models')}>Check models</Button>}>
          <b className="font-semibold">Incident:</b>{' '}
          {erroring.length > 0
            ? <>{erroring.map(m => m.name).join(', ')} {erroring.length === 1 ? 'has' : 'have'} stopped with an error — {erroring[0].live.detail || 'the model run failed'}</>
            : modelErrors.length > 0
              ? <>{modelErrors.map(p => p.name).join(', ')}: the AI model isn't answering — {modelErrors[0].error}</>
              : <>A model check failed: {llmError}</>}
        </Banner>
      )}
      {(alertsQ.data?.open ?? []).filter(a => a.severity === 'critical' && !a.acked && !a.snoozed).map(a => (
        <Banner key={a.id} tone="bad" icon={<ShieldAlert />}
          action={<div className="flex gap-2">
            {a.link && Object.keys(a.link).length > 0 && <Button size="sm" onClick={() => openLink(a.link, ui.openTask)}>Fix</Button>}
            {can('admin') && <Button size="sm" variant="ghost" loading={alertAct.isPending && alertAct.variables?.id === a.id}
              onClick={() => alertAct.mutate({ action: 'ack', id: a.id })}>Acknowledge</Button>}
          </div>}>
          <b className="font-semibold">{a.title}</b>{a.detail ? <> — {a.detail}</> : null}
        </Banner>
      ))}
      {d.push_error && <Banner tone="bad" icon={<AlertTriangle />}
        action={can('admin') && <Button size="sm" onClick={() => nav('/activity')}>Details</Button>}>Couldn't push to GitHub: {d.push_error}</Banner>}
      {!!d.queued && <Banner tone="warn" icon={<Inbox />}>{d.queued} message{d.queued > 1 ? 's' : ''} waiting for paused or over-budget people — answered when they can work again.</Banner>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Agents working" value={live.data ? c('working') : '—'} tone={c('working') ? 'accent' : undefined}
          parts={live.data ? [{ label: 'paused', n: c('paused'), tone: 'warn' }, { label: 'error', n: c('error'), tone: 'bad' }] : undefined}
          hint={live.isError ? 'Live status unavailable' : undefined} onClick={() => nav('/people')} />
        <Tile label="Tasks in progress" value={inProgress ?? d.tasks.open}
          parts={[{ label: 'blocked', n: d.tasks.blocked, tone: 'bad' }, { label: 'open', n: d.tasks.open }]}
          hint={inProgress === null ? 'Showing open tasks' : undefined} onClick={() => nav('/tasks')} />
        <Tile label="Spend today" value={tokens(tokensToday)}
          hint={d.budget ? `tokens · limit ${tokens(d.budget)} per agent` : 'tokens used today'} />
        <Tile label="Waiting on you" value={needs} tone={needs ? 'warn' : undefined}
          hint={needs ? 'Open your inbox' : "You're clear"} onClick={() => nav('/inbox')} />
      </div>

      {fresh && can('admin') && (
        <div className="mt-6 grid gap-3 md:grid-cols-2">
          {d.projects.length === 0 && (
            <StartCard icon={<FolderPlus />} title="Start your first project" cta="New project" onClick={() => nav('/projects?new=1')}>
              Write a brief. An AI proposes the team and the plan; nothing starts until you approve it.
            </StartCard>
          )}
          {teammates.length === 0 && (
            <StartCard icon={<UserPlus />} title="Hire your first teammate" cta="Open Studio" onClick={() => nav('/studio')}>
              Design an AI teammate with a role, a model and the rules it works under.
            </StartCard>
          )}
        </div>
      )}

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <NeedsYou d={d} />
          <Card>
            <CardHeader icon={<FolderKanban />} title="Projects"
              action={<Button size="sm" variant="ghost" onClick={() => nav('/projects')}>All <ArrowRight className="size-3.5" /></Button>} />
            {d.projects.length === 0 ? (
              <p className="px-3.5 py-4 text-[13px] text-muted">No projects yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {d.projects.map(p => <ProjectRow key={p.id} p={p} working={(live.data?.members ?? []).filter(m => m.live?.state === 'working' && m.projects?.includes(p.id)).length} />)}
              </ul>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <LiveNow members={live.data?.members} pending={live.isPending} error={live.error} />
          <Card>
            <CardHeader icon={<GitCommitHorizontal />} title="Recent activity" sub="From the company's git history"
              action={can('admin') && <Button size="sm" variant="ghost" onClick={() => nav('/activity')}>All <ArrowRight className="size-3.5" /></Button>} />
            {d.commits.length === 0 ? <p className="px-3.5 py-4 text-[13px] text-muted">Nothing recorded yet.</p> : (
              <ol className="relative mx-4 my-3 border-l border-line">
                {d.commits.slice(0, 8).map(cm => {
                  const [hash, date, ...msg] = cm.split(' ')
                  return (
                    <li key={hash} className="relative py-1.5 pl-4">
                      <span className="absolute top-3 -left-[3.5px] size-1.5 rounded-full bg-line-strong" />
                      <p className="text-[13px] leading-snug break-words">{msg.join(' ')}</p>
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
        <div className="space-y-2 text-[13.5px] leading-relaxed whitespace-pre-wrap">{digest}</div>
      </Dialog>
    </div>
  )
}

function StatusLine({ liveOk, working, idle, blocked, paused, error, tokensToday, pausedAll }: {
  liveOk: boolean; working: number; idle: number; blocked: number; paused: number; error: number; tokensToday: number; pausedAll: boolean
}) {
  const parts: ReactNode[] = []
  if (pausedAll) parts.push(<span key="pa" className="font-medium text-warn">Team paused</span>)
  if (liveOk) {
    parts.push(<span key="w"><b className={cx('font-mono font-semibold', working ? 'text-accent' : 'text-ink')}>{working}</b> working</span>)
    parts.push(<span key="i"><b className="font-mono font-semibold text-ink">{idle}</b> idle</span>)
    if (blocked) parts.push(<span key="b"><b className="font-mono font-semibold text-warn">{blocked}</b> waiting or blocked</span>)
    if (paused) parts.push(<span key="p"><b className="font-mono font-semibold text-ink">{paused}</b> paused</span>)
    if (error) parts.push(<span key="e"><b className="font-mono font-semibold text-bad">{error}</b> in error</span>)
  }
  parts.push(<span key="t"><b className="font-mono font-semibold text-ink">{tokens(tokensToday)}</b> tokens today</span>)
  return <span className="flex flex-wrap gap-x-1.5">{parts.map((p, i) => <span key={i}>{i > 0 && <span className="mr-1.5 text-faint">·</span>}{p}</span>)}</span>
}

function StartCard({ icon, title, children, cta, onClick }: { icon: ReactNode; title: string; children: ReactNode; cta: string; onClick: () => void }) {
  return (
    <div className="flex items-start gap-3 border border-dashed border-line-strong bg-surface p-4">
      <span className="flex size-9 shrink-0 items-center justify-center border border-accent/40 bg-accent-soft text-accent [&>svg]:size-4">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-semibold">{title}</p>
        <p className="mt-0.5 text-[12.5px] text-muted">{children}</p>
        <Button size="sm" variant="primary" className="mt-3" onClick={onClick}>{cta} <ArrowRight className="size-3.5" /></Button>
      </div>
    </div>
  )
}

function LiveNow({ members, pending, error }: { members?: LiveMember[]; pending: boolean; error: unknown }) {
  const ui = useUI()
  const nav = useNavigate()
  const now = useNow(1000)
  const list = [...(members ?? [])].sort((a, b) => liveMeta(a.live?.state).order - liveMeta(b.live?.state).order || a.name.localeCompare(b.name))
  const working = list.filter(m => m.live?.state === 'working').length
  return (
    <Card>
      <CardHeader icon={<Radio />} title="Live now" sub="Updates every few seconds"
        action={working > 0 && <Badge tone="accent" dot>{working} working</Badge>} />
      {pending ? <div className="flex justify-center py-6"><Spinner /></div>
        : error ? <p className="flex items-center gap-2 px-3.5 py-4 text-[13px] text-muted"><WifiOff className="size-4" />Live status isn't available right now.</p>
          : list.length === 0 ? <p className="px-3.5 py-4 text-[13px] text-muted">No teammates yet.</p>
            : (
              <ul className="divide-y divide-line">
                {list.map(m => {
                  const meta = liveMeta(m.live?.state)
                  const isWorking = m.live?.state === 'working'
                  const t = isWorking ? elapsed(m.live.since, now) : ''
                  return (
                    <li key={m.id} className="flex items-start gap-2.5 px-3.5 py-2.5">
                      <button onClick={() => nav(`/people?id=${encodeURIComponent(m.id)}`)} className="relative mt-0.5 shrink-0" aria-label={`Open ${m.name}`}>
                        <Avatar name={m.name} size={26} />
                        {isWorking && <span className="absolute -right-0.5 -bottom-0.5 flex size-2.5">
                          <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60" />
                          <span className="relative inline-flex size-2.5 rounded-full border border-surface bg-accent" />
                        </span>}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[13px] font-medium">{m.name}</span>
                          <Badge tone={meta.tone} dot={isWorking}>{meta.label}</Badge>
                          {t && <span className="font-mono text-[11px] text-muted tabular-nums">{t}</span>}
                        </div>
                        {(m.live?.detail || m.live?.task) && (
                          <p className="mt-0.5 truncate text-[12px] text-muted" title={m.live.detail}>
                            {m.live.task && <button className="mr-1 font-mono text-accent hover:underline" onClick={() => ui.openTask(m.live.task!)}>{m.live.task}</button>}
                            {m.live.detail}
                          </p>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
    </Card>
  )
}

function NeedsYou({ d }: { d: Dashboard }) {
  const { can, name } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const [deciding, setDeciding] = useState<Decision | null>(null)
  const [accepting, setAccepting] = useState<Task | null>(null)
  const [changing, setChanging] = useState<Task | null>(null)
  const total = d.asks.length + d.review.length + d.blocked_on_you.length + d.decisions.length

  const rows: ReactNode[] = []
  for (const a of d.asks) rows.push(
    <Row key={`a${a.id}`} icon={<ShieldAlert className={a.level === 'red' ? 'text-bad' : 'text-warn'} />} title={a.summary}
      meta={<><span className="font-mono">{a.id}</span> · from {name(a.from)}{a.task && <> · {a.task}</>}{a.created && <> · waiting {waitedFor(a.created)}</>}</>}
      actions={a.execution?.status ? <Button size="sm" onClick={() => nav('/approvals')}>Review recovery</Button>
        : can('approve') && <>
          <Button size="sm" variant="ghost" onClick={() => setDeciding({ ask: a, decision: 'rejected' })}>Reject</Button>
          <Button size="sm" variant="ok" onClick={() => setDeciding({ ask: a, decision: 'approved' })}>Approve</Button>
        </>} />)
  for (const t of d.review) rows.push(
    <Row key={`r${t.id}`} icon={<Eye className="text-warn" />} title={t.title} onClick={() => ui.openTask(t.id)}
      meta={<><span className="font-mono">{t.id}</span> · {name(t.owner)} · ready for review</>}
      actions={can('approve') && <>
        <Button size="sm" variant="ghost" onClick={() => setChanging(t)}>Request changes</Button>
        <Button size="sm" variant="ok" onClick={() => setAccepting(t)}>Accept</Button>
      </>} />)
  for (const t of d.blocked_on_you) rows.push(
    <Row key={`b${t.id}`} icon={<AlertTriangle className="text-bad" />} title={t.title} onClick={() => ui.openTask(t.id)}
      meta={<><span className="font-mono">{t.id}</span> · {name(t.owner)} is blocked on you{t.blocked_on && <> — {t.blocked_on}</>}</>}
      actions={<Button size="sm" icon={<MessageSquare className="size-3.5" />} onClick={() => nav(`/chat/${encodeURIComponent(t.owner)}`)}>Reply</Button>} />)
  d.decisions.forEach((x, i) => rows.push(
    <Row key={`d${i}`} icon={<FileText className="text-info" />} title={x} meta="Decision needed"
      actions={<Button size="sm" onClick={() => nav('/reports')}>Open</Button>} />))

  return (
    <Card>
      <CardHeader icon={<Inbox />} title="Needs you" sub="Decisions only you can make"
        action={total > 0 && <Button size="sm" variant="ghost" onClick={() => nav('/inbox')}>Inbox · {total} <ArrowRight className="size-3.5" /></Button>} />
      {total === 0 ? (
        <Empty icon={<CheckCircle2 />} title="You're clear">No approvals, reviews or decisions are waiting.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line">{rows.slice(0, NEEDS_LIMIT)}</ul>
          {total > NEEDS_LIMIT && (
            <button onClick={() => nav('/inbox')} className="flex w-full items-center justify-center gap-1.5 border-t border-line py-2 text-[12.5px] text-accent hover:bg-sunken/60">
              {total - NEEDS_LIMIT} more in your inbox <ArrowRight className="size-3.5" />
            </button>
          )}
        </>
      )}
      <DecideDialog value={deciding} onClose={() => setDeciding(null)} />
      <AcceptDialog task={accepting} onClose={() => setAccepting(null)} />
      <RequestChangesDialog task={changing} onClose={() => setChanging(null)} />
    </Card>
  )
}

function ProjectRow({ p, working }: { p: Dashboard['projects'][number]; working: number }) {
  const { name } = useSession()
  const nav = useNavigate()
  const c = p.counts ?? { total: 0, done: 0, open: 0, blocked: 0, review: 0, overdue: 0 }
  const pct = c.total ? Math.round((c.done / c.total) * 100) : 0
  return (
    <li>
      <button onClick={() => nav(`/projects/${p.id}`)} className="flex w-full items-center gap-3.5 px-3.5 py-3 text-left transition hover:bg-sunken/60">
        <span className="flex size-7 shrink-0 items-center justify-center bg-accent text-[11px] font-semibold text-accent-ink uppercase">{p.name?.[0] ?? '#'}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[13.5px] font-medium">{p.name || p.id}</span>
            {working > 0 && <Badge tone="accent" dot><Activity className="size-3" />{working} working</Badge>}
            {p.status === 'paused' && <Badge>Paused</Badge>}
            {c.blocked > 0 && <Badge tone="bad">{c.blocked} blocked</Badge>}
            {c.review > 0 && <Badge tone="warn">{c.review} to review</Badge>}
          </div>
          <div className="mt-1.5 flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden bg-sunken">
              <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
            </div>
            <span className="w-20 text-right font-mono text-[11.5px] text-muted tabular-nums">{c.done}/{c.total} done</span>
          </div>
        </div>
        <div className="hidden -space-x-1.5 sm:flex">
          {(p.members ?? []).slice(0, 4).map(m => <Avatar key={m} name={name(m)} size={22} className="ring-2 ring-surface" />)}
        </div>
      </button>
    </li>
  )
}

function Row({ icon, title, meta, actions, onClick }: { icon: ReactNode; title: ReactNode; meta: ReactNode; actions?: ReactNode; onClick?: () => void }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5">
      <span className="shrink-0 [&>svg]:size-4">{icon}</span>
      <button disabled={!onClick} onClick={onClick} className="min-w-0 flex-1 text-left enabled:hover:[&>p:first-child]:underline">
        <p className="truncate text-[13.5px] font-medium">{title}</p>
        <p className="truncate text-[12px] text-muted">{meta}</p>
      </button>
      {actions && <div className="flex shrink-0 gap-1.5">{actions}</div>}
    </li>
  )
}
