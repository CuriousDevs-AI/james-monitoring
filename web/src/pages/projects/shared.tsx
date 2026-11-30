import type { ReactNode } from 'react'
import type { Project, Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Avatar, cx, type Tone } from '@/components/ui'

export interface Counts { total: number; done: number; open: number; blocked: number; review: number; overdue: number }
export interface AgentTime { minutes_left: number; unestimated: number; spent_min: number }
export type ProjectRow = Project & { counts?: Counts; agent_time?: AgentTime; room?: string; home?: string; repo?: string; channel?: string; telegram_chat_id?: string | number }
export interface ProjectPerson { id: string; name: string; role: string; lead: boolean; status: string; other_projects: string[]; open: number }
export interface ProjectDetail extends ProjectRow {
  members: string[]; counts: Counts; people: ProjectPerson[]; tasks: Task[]
  last: { who: string; ts: number; text: string }[]; room: string; home?: string
}

export const EMPTY_COUNTS: Counts = { total: 0, done: 0, open: 0, blocked: 0, review: 0, overdue: 0 }
export const pctOf = (c?: Counts) => (c && c.total ? Math.round((100 * c.done) / c.total) : 0)

export const P_STATUS_LABEL: Record<string, string> = { proposed: 'Waiting to start', active: 'Active', paused: 'Paused', done: 'Done' }
export const P_STATUS_TONE: Record<string, Tone> = { proposed: 'info', active: 'ok', paused: 'warn', done: 'neutral' }
export const PERSON_TONE: Record<string, Tone> = { 'on track': 'ok', 'at risk': 'warn', blocked: 'bad', 'not started': 'neutral' }

export const LEVEL_TXT: Record<string, string> = { green: 'Just do it', yellow: 'Do it, tell me', red: 'Ask me first' }
export const LEVEL_TONE: Record<string, Tone> = { green: 'ok', yellow: 'warn', red: 'bad' }
export const ACTION_TXT: Record<string, string> = {
  create_task: 'Create tasks', update_task: 'Update tasks (status, dates)', write_file: 'Save documents (docs/)',
  message_agent: 'Message a teammate', post_group: 'Post in All hands', post_room: 'Post in a project room',
  run_code: 'Run the coding agent (branch only)',
}
export const SRC_TXT: Record<string, string> = { person_project: 'set for them here', project: 'this project', person: 'their own', company: 'company' }

export function modelLabel(raw?: string): string {
  const s = String(raw || '')
  let m: RegExpExecArray | null
  if ((m = /^opencode:opencode\/(.+)$/.exec(s))) return 'OpenCode free · ' + m[1]
  if ((m = /^opencode:(.+)$/.exec(s))) return 'OpenCode · ' + m[1]
  const [p, ...rest] = s.split('/')
  const names: Record<string, string> = { 'claude-code': 'Claude', 'codex-cli': 'Codex', anthropic: 'Anthropic API', openai: 'OpenAI API', openrouter: 'OpenRouter', ollama: 'Ollama', fake: 'Test model' }
  const name = names[p] || p
  return rest.length ? `${name} · ${rest.join('/')}` : name || 'Not set'
}

export function ProjectMark({ name, size = 'md' }: { name?: string; size?: 'md' | 'lg' }) {
  return (
    <span className={cx('flex shrink-0 items-center justify-center rounded-lg bg-accent-soft font-bold text-accent uppercase',
      size === 'lg' ? 'size-12 text-lg' : 'size-9 text-[13px]')} aria-hidden>
      {(name || '?').trim()[0] ?? '?'}
    </span>
  )
}

export function Progress({ pct, className }: { pct: number; className?: string }) {
  return (
    <div className={cx('h-1.5 flex-1 overflow-hidden rounded-full bg-sunken', className)} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
    </div>
  )
}

export function Facepile({ ids, max = 5, size = 24 }: { ids: string[]; max?: number; size?: number }) {
  const { name } = useSession()
  if (!ids.length) return null
  const extra = ids.length - max
  return (
    <span className="flex items-center -space-x-1.5" title={ids.map(name).join(', ')}>
      {ids.slice(0, max).map(id => <Avatar key={id} name={name(id)} size={size} className="ring-2 ring-surface" />)}
      {extra > 0 && (
        <span className="inline-flex items-center justify-center rounded-full bg-sunken font-medium text-muted ring-2 ring-surface"
          style={{ width: size, height: size, fontSize: size * 0.38 }}>+{extra}</span>
      )}
    </span>
  )
}

export function Banner({ tone, icon, children, action }: { tone: 'bad' | 'warn' | 'info'; icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={cx('flex items-center gap-3 rounded-xl border px-4 py-2.5 text-[13.5px] [&>svg]:size-4 [&>svg]:shrink-0',
      tone === 'bad' ? 'border-bad/25 bg-bad-soft text-bad' : tone === 'warn' ? 'border-warn/25 bg-warn-soft text-warn' : 'border-info/25 bg-info-soft text-info')}>
      {icon}<span className="flex-1">{children}</span>{action}
    </div>
  )
}

export const errMsg = (e: unknown) => String((e as Error)?.message ?? e)

/* ---------- agent-speed time (PRODUCT §4.3, §11.6) ---------- */
export const fmtMin = (n: number) => {
  const m = Math.max(0, Math.round(n))
  if (m < 120) return `${m} min`
  const h = Math.floor(m / 60), r = m % 60
  return r ? `${h} h ${r} min` : `${h} h`
}

/** "≈ 40 min agent work left · + 2 tasks without an estimate", or null when there's nothing to say. */
export function agentLeftText(at?: AgentTime): string | null {
  if (!at || (!at.minutes_left && !at.unestimated)) return null
  const parts: string[] = []
  if (at.minutes_left > 0) parts.push(`≈ ${fmtMin(at.minutes_left)} agent work left`)
  if (at.unestimated > 0) parts.push(`${parts.length ? '+ ' : ''}${at.unestimated} ${at.unestimated === 1 ? 'task' : 'tasks'} without an estimate`)
  return parts.join(' · ')
}

export const estimateOf = (t: Task) => Number(t.estimate_min) || 0
export const spentMinOf = (t: Task) => Math.round((Number(t.spent_sec) || 0) / 60)

/** "12/30 min" for a task with an agent-time estimate; nothing otherwise. Over-estimate shows in warn. */
export function TaskTime({ t, className }: { t: Task; className?: string }) {
  const est = estimateOf(t)
  if (est <= 0) return null
  const spent = spentMinOf(t)
  return (
    <span className={cx('font-mono text-[11.5px] tabular-nums', spent > est ? 'text-warn' : 'text-muted', className)}
      title={`${spent} min of agent time spent of a ${est} min estimate`}>
      {spent}/{est} min
    </span>
  )
}
