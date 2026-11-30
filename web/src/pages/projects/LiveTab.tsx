import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle, ArrowRight, Bot, GitCommitHorizontal, Hash, Loader, MessageSquare, Pause, Play,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { ago, STATUS_LABEL, STATUS_TONE } from '@/lib/format'
import { Avatar, Badge, Button, Card, CardHeader, cx, Empty, ErrorNote, Spinner, Stat, type Tone } from '@/components/ui'
import {
  errMsg, estimateOf, fmtMin, P_STATUS_LABEL, P_STATUS_TONE, Progress, spentMinOf, TaskTime, type AgentTime,
} from './shared'

/* ---------- response shape of GET /api/project/live ---------- */
type LiveState = 'working' | 'idle' | 'waiting_for_you' | 'waiting_for_approval' | 'blocked' | 'error' | 'paused'
interface Live { state: LiveState | string; detail?: string; task?: string; room?: string; since?: number }
interface LiveAgent {
  id: string; name: string; role: string; lead: boolean; live: Live; tokens_today: number; tasks: Task[]; log: string[]
}
interface Commit { hash: string; at: string; author: string; subject: string }
interface RoomMsg { i?: number; who: string; text: string; ts: number; kind?: string }
interface ProjectLive {
  id: string; status: string; repo: string; agent_time: AgentTime; counts: Record<string, number>
  agents: LiveAgent[]; commits: Commit[]; room: RoomMsg[]; doing: Task[]; blocked: (Task & { since?: string })[]
}

/* Live-state chip — same colours as People, defined locally on purpose. */
const STATE_LABEL: Record<string, string> = {
  working: 'Working', idle: 'Idle', waiting_for_you: 'Waiting on you', waiting_for_approval: 'Needs approval',
  blocked: 'Blocked', error: 'Error', paused: 'Paused',
}
const STATE_TONE: Record<string, Tone> = {
  working: 'accent', idle: 'neutral', waiting_for_you: 'warn', waiting_for_approval: 'warn',
  blocked: 'bad', error: 'bad', paused: 'neutral',
}

function StateChip({ state }: { state: string }) {
  return (
    <Badge tone={STATE_TONE[state] ?? 'neutral'}>
      <span className={cx('size-1.5 rounded-full bg-current', state === 'working' && 'animate-pulse')} />
      {STATE_LABEL[state] ?? state}
    </Badge>
  )
}

/** "4m 12s" ticking from an epoch-seconds start. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const s = Math.max(0, Math.floor(now / 1000 - since))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  const txt = h ? `${h}h ${m}m` : m ? `${m}m ${String(sec).padStart(2, '0')}s` : `${sec}s`
  return <span className="font-mono tabular-nums" title="Time on the current turn">{txt}</span>
}

/** How long a task has been stuck, from its status_since (a date or a date-time string). */
function stuckFor(since?: string): string {
  if (!since) return ''
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(since)
  const t = Date.parse(dateOnly ? since + 'T00:00:00' : since)
  if (Number.isNaN(t)) return ''
  const s = (Date.now() - t) / 1000
  if (dateOnly) {
    const d = Math.floor(s / 86400)
    return d <= 0 ? 'stuck since today' : `stuck for ${d}d`
  }
  if (s < 3600) return `stuck for ${Math.max(1, Math.round(s / 60))}m`
  if (s < 86400 * 2) return `stuck for ${Math.round(s / 3600)}h`
  return `stuck for ${Math.round(s / 86400)}d`
}

export function LiveTab({ id, goRoom }: { id: string; goRoom: () => void }) {
  const q = useQuery({
    queryKey: ['project-live', id],
    queryFn: () => api.get<ProjectLive>('/api/project/live', { id }),
    refetchInterval: 3000,
  })

  if (q.isPending) return <div className="flex justify-center py-12"><Spinner className="size-5" /></div>
  if (q.isError) return <ErrorNote error={q.error} />
  const d = q.data
  const at = d.agent_time
  const c = d.counts ?? {}
  const n = (...k: string[]) => k.reduce((a, x) => a + (c[x] ?? 0), 0)
  const agents = [...d.agents].sort((a, b) => Number(b.lead) - Number(a.lead))

  return (
    <div className="space-y-6">
      {/* Top strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Agent work left" value={at.minutes_left > 0 ? `≈ ${fmtMin(at.minutes_left)}` : at.unestimated ? '—' : '0 min'}
          hint={at.unestimated > 0 ? `+ ${at.unestimated} ${at.unestimated === 1 ? 'task' : 'tasks'} without an estimate` : 'From estimates and measured run time'} />
        <Stat label="Agent time spent" value={fmtMin(at.spent_min)} hint="Measured on this project's tasks" />
        <Stat label="Agents" value={`${n('working')} working`}
          hint={[`${n('idle')} idle`, `${n('blocked', 'error')} blocked`,
            n('waiting_for_you', 'waiting_for_approval') ? `${n('waiting_for_you', 'waiting_for_approval')} waiting` : '',
            n('paused') ? `${n('paused')} paused` : ''].filter(Boolean).join(' · ')} />
        <div className="flex flex-col gap-1.5 border border-line bg-surface px-3.5 py-3">
          <div className="text-[11px] font-medium tracking-[.04em] text-muted uppercase">Project</div>
          <div><Badge tone={P_STATUS_TONE[d.status] ?? 'neutral'} dot>{P_STATUS_LABEL[d.status] ?? d.status}</Badge></div>
          <div className="flex items-center gap-1.5 text-[11.5px] text-faint">
            {q.isFetching ? <Loader className="size-3 animate-spin" /> : <span className="size-1.5 rounded-full bg-ok" />}
            Updates every 3 seconds
          </div>
        </div>
      </div>

      {/* Agent cards */}
      <section>
        <h2 className="mb-3 text-[12px] font-semibold tracking-wide text-muted uppercase">Agents</h2>
        {agents.length === 0 ? (
          <Card><Empty icon={<Bot />} title="No one on this project">Add teammates on the Team tab to see them work here.</Empty></Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {agents.map(a => <AgentCard key={a.id} a={a} />)}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Blocked */}
        <Card>
          <CardHeader icon={<AlertTriangle />} title="Blocked" sub="What's stuck, on what, and for how long"
            action={d.blocked.length > 0 && <Badge tone="bad">{d.blocked.length}</Badge>} />
          {d.blocked.length === 0 ? <p className="px-3.5 py-4 text-[13px] text-muted">Nothing is blocked.</p> : (
            <ul className="divide-y divide-line">
              {d.blocked.map(t => <BlockedRow key={t.id} t={t} />)}
            </ul>
          )}
        </Card>

        {/* In progress */}
        <Card>
          <CardHeader icon={<Play />} title="In progress" sub="Agent time spent against the estimate"
            action={d.doing.length > 0 && <Badge tone="info">{d.doing.length}</Badge>} />
          {d.doing.length === 0 ? <p className="px-3.5 py-4 text-[13px] text-muted">Nothing is in progress right now.</p> : (
            <ul className="divide-y divide-line">
              {d.doing.map(t => <DoingRow key={t.id} t={t} />)}
            </ul>
          )}
        </Card>

        {/* Repo activity */}
        <Card>
          <CardHeader icon={<GitCommitHorizontal />} title="Repo activity" sub={d.repo ? <span className="font-mono">{d.repo}</span> : 'No repo set'} />
          {d.commits.length === 0 ? (
            <p className="px-3.5 py-4 text-[13px] text-muted">
              No commits yet{d.repo ? <> in <span className="font-mono text-[12px]">{d.repo}</span></> : ' — set a repo in Settings'}.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {d.commits.map(cm => (
                <li key={cm.hash + cm.at} className="flex items-baseline gap-3 px-3.5 py-2 text-[13px]">
                  <span className="shrink-0 font-mono text-[12px] text-accent">{cm.hash}</span>
                  <span className="min-w-0 flex-1 truncate" title={cm.subject}>{cm.subject}</span>
                  <span className="hidden shrink-0 truncate text-[12px] text-muted sm:inline max-w-[120px]">{cm.author}</span>
                  <span className="shrink-0 text-[12px] tabular-nums text-faint">{ago(cm.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Room */}
        <RoomCard msgs={d.room} goRoom={goRoom} />
      </div>
    </div>
  )
}

function AgentCard({ a }: { a: LiveAgent }) {
  const { can } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const logRef = useRef<HTMLPreElement>(null)
  const st = a.live?.state || 'idle'
  const paused = st === 'paused'
  const lines = a.log.map(l => l.replace(/^-\s*/, '')).filter(Boolean)

  useEffect(() => {
    const el = logRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines.join('\n')])

  const pause = useMutation({
    mutationFn: (p: boolean) => api.post<{ message?: string }>('/api/pause', { who: a.id, pause: p }),
    onSuccess: (r, p) => { ui.toast(r?.message || (p ? `${a.name} paused` : `${a.name} resumed`)); qc.invalidateQueries() },
    onError: e => ui.toast(errMsg(e), 'bad'),
  })

  return (
    <Card className="flex min-w-0 flex-col">
      <div className="flex items-start gap-3 px-3.5 pt-3.5">
        <Avatar name={a.name} size={34} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[14px] font-semibold">{a.name}</span>
            {a.lead && <Badge tone="info">Lead</Badge>}
            <StateChip state={st} />
          </div>
          <p className="truncate text-[12px] text-muted">{a.role || 'No role set'}</p>
        </div>
        <div className="shrink-0 text-right text-[11.5px] text-muted">
          {st === 'working' && a.live.since ? <div className="text-[12.5px] text-ink"><Elapsed since={a.live.since} /></div> : null}
          <div className="tabular-nums" title="Tokens used today">{a.tokens_today.toLocaleString()} tokens today</div>
        </div>
      </div>

      <div className="space-y-2.5 px-3.5 pt-2.5 pb-3.5">
        {a.live?.detail && <p className="text-[13px] leading-snug">{a.live.detail}</p>}
        {a.live?.task && (
          <p className="text-[12.5px] text-muted">
            On <button onClick={() => ui.openTask(a.live.task!)} className="font-mono text-accent hover:underline">{a.live.task}</button>
          </p>
        )}

        {a.tasks.length > 0 && (
          <ul className="divide-y divide-line border border-line">
            {a.tasks.map(t => (
              <li key={t.id}>
                <button onClick={() => ui.openTask(t.id)} className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-sunken/60">
                  <span className="shrink-0 font-mono text-[11.5px] text-faint">{t.id}</span>
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">{t.title}</span>
                  <TaskTime t={t} />
                  <Badge tone={STATUS_TONE[t.status] ?? 'neutral'}>{STATUS_LABEL[t.status] ?? t.status}</Badge>
                </button>
              </li>
            ))}
          </ul>
        )}

        {lines.length > 0 ? (
          <pre ref={logRef} aria-label={`${a.name}'s latest log lines`}
            className="max-h-36 overflow-auto border border-line bg-sunken px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-muted">
            {lines.join('\n')}
          </pre>
        ) : <p className="text-[12px] text-faint">Nothing in the log yet.</p>}
      </div>

      {(can('admin') || can('chat')) && (
        <div className="mt-auto flex flex-wrap items-center gap-1 border-t border-line px-2.5 py-2">
          {can('admin') && (
            <Button size="sm" variant="ghost" loading={pause.isPending}
              icon={paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              onClick={() => pause.mutate(!paused)}>
              {paused ? 'Resume' : 'Pause'}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<MessageSquare className="size-3.5" />} onClick={() => nav(`/chat/${a.id}`)}>Message</Button>
        </div>
      )}
    </Card>
  )
}

function BlockedRow({ t }: { t: Task & { since?: string } }) {
  const { name } = useSession()
  const ui = useUI()
  const stuck = stuckFor(t.since)
  return (
    <li>
      <button onClick={() => ui.openTask(t.id)} className="flex w-full items-start gap-3 px-3.5 py-2.5 text-left hover:bg-sunken/60">
        <Avatar name={name(t.owner)} size={22} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium">{t.title}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
            <span className="font-mono">{t.id}</span>
            <span>· {name(t.owner)}</span>
            {stuck && <Badge tone="bad">{stuck}</Badge>}
          </div>
          <p className={cx('mt-1 text-[12.5px]', t.blocked_on ? 'text-ink' : 'text-faint')}>
            {t.blocked_on ? <>Blocked on: {t.blocked_on}</> : 'No reason recorded'}
          </p>
        </div>
      </button>
    </li>
  )
}

function DoingRow({ t }: { t: Task }) {
  const { name } = useSession()
  const ui = useUI()
  const est = estimateOf(t)
  const spent = spentMinOf(t)
  const pct = est > 0 ? Math.min(100, Math.round((100 * spent) / est)) : 0
  return (
    <li>
      <button onClick={() => ui.openTask(t.id)} className="w-full px-3.5 py-2.5 text-left hover:bg-sunken/60">
        <div className="flex items-center gap-2">
          <Avatar name={name(t.owner)} size={20} />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{t.title}</span>
          <span className="shrink-0 font-mono text-[11.5px] text-faint">{t.id}</span>
        </div>
        <div className="mt-1.5 flex items-center gap-3">
          {est > 0 ? <>
            <Progress pct={pct} className={spent > est ? '[&>div]:bg-warn' : undefined} />
            <TaskTime t={t} className="shrink-0" />
          </> : <span className="text-[12px] text-faint">{spent > 0 ? `${spent} min spent · no estimate` : 'No estimate'}</span>}
        </div>
      </button>
    </li>
  )
}

function RoomCard({ msgs, goRoom }: { msgs: RoomMsg[]; goRoom: () => void }) {
  const { state, name } = useSession()
  const who = (w: string) => (w === state.owner_key ? 'You' : name(w))
  return (
    <Card>
      <CardHeader icon={<Hash />} title="Room" sub="Latest messages"
        action={<Button size="sm" variant="ghost" onClick={goRoom}>Open room <ArrowRight className="size-3.5" /></Button>} />
      {msgs.length === 0 ? <p className="px-3.5 py-4 text-[13px] text-muted">No messages yet.</p> : (
        <ul className="divide-y divide-line">
          {msgs.map((m, i) => (
            <li key={m.i ?? i} className="flex gap-2.5 px-3.5 py-2">
              <Avatar name={who(m.who)} size={20} />
              <div className="min-w-0 flex-1">
                <p className="text-[12px] text-muted"><b className="font-medium text-ink">{who(m.who)}</b> · {ago(m.ts)}</p>
                <p className="line-clamp-2 text-[13px] leading-snug whitespace-pre-wrap">{m.text}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
