// The shared settings form: one draft, edited across tabs, saved with one POST /api/settings.

export interface SettingsData {
  company?: string; timezone?: string
  owner?: { name?: string; telegram_user_id?: number | string; git_name?: string; git_email?: string }
  monitor?: { daily_report?: string; work_sessions?: string[]; ask_default_hours?: number; flow_minutes?: number; working_hours?: string }
  budget?: { daily_tokens_per_agent?: number }
  executor?: { command?: string[] }
  telegram?: { group_chat_id?: number | string }
  permissions?: Record<string, string>
  sync?: { mirror_owner?: boolean; channel?: string }
  slack?: { owner_user_ids?: string[] }
}

export interface Draft {
  company: string; owner_name: string; timezone: string; git_name: string; git_email: string
  daily_report: string; work_sessions: string[]; budget: string; coding_tool: string
  owner_telegram_id: string; group_chat_id: string
  permissions: Record<string, string>
  mirror_owner: boolean; slack_owner_ids: string; channel: string
  /** Autonomy: minutes between flow ticks (0 = off) and when it may run ("" = always). */
  flow_minutes: number; working_hours: string
}

export type SetDraft = (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => void

const idOrBlank = (v: unknown) => (v && String(v) !== '0' ? String(v) : '')

export function toDraft(s: SettingsData, git?: { name?: string; email?: string }): Draft {
  const cmd = s.executor?.command ?? []
  const cur = cmd[0] || 'none'
  return {
    company: s.company ?? '',
    owner_name: s.owner?.name ?? '',
    timezone: s.timezone ?? '',
    git_name: s.owner?.git_name || git?.name || '',
    git_email: s.owner?.git_email || git?.email || '',
    daily_report: s.monitor?.daily_report || '18:30',
    work_sessions: [...(s.monitor?.work_sessions ?? [])].sort(),
    budget: String(s.budget?.daily_tokens_per_agent ?? 300000),
    coding_tool: ['none', 'claude', 'codex'].includes(cur) ? cur : 'custom',
    owner_telegram_id: idOrBlank(s.owner?.telegram_user_id),
    group_chat_id: idOrBlank(s.telegram?.group_chat_id),
    permissions: { ...(s.permissions ?? {}) },
    mirror_owner: s.sync?.mirror_owner !== false,
    slack_owner_ids: (s.slack?.owner_user_ids ?? []).join(', '),
    channel: s.sync?.channel ?? '',
    flow_minutes: Number(s.monitor?.flow_minutes ?? 0) || 0,
    working_hours: (s.monitor?.working_hours ?? '').split(/\s+/).filter(Boolean).join(' '),
  }
}

export function toBody(d: Draft) {
  return {
    company: d.company, owner_name: d.owner_name, timezone: d.timezone,
    daily_report: d.daily_report, work_sessions: d.work_sessions, budget: d.budget,
    coding_tool: d.coding_tool, owner_telegram_id: d.owner_telegram_id, group_chat_id: d.group_chat_id,
    git_name: d.git_name, git_email: d.git_email, permissions: d.permissions,
    mirror_owner: d.mirror_owner, slack_owner_ids: d.slack_owner_ids, channel: d.channel,
    flow_minutes: d.flow_minutes, working_hours: d.working_hours,
  }
}

export const same = (a: Draft | null, b: Draft | null) => JSON.stringify(a) === JSON.stringify(b)

/* ---------- Working hours — mirrors engine.parse_working_hours ---------- */
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
export interface WorkingHours { from: string; to: string; start: string; end: string }

const validTime = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t)
  return !!m && Number(m[1]) < 24 && Number(m[2]) < 60
}
const day = (d: string) => DAYS.find(x => x.toLowerCase() === d.toLowerCase())

/** null = always (24×7). Throws with the engine's wording if malformed. */
export function parseWorkingHours(spec: string): WorkingHours | null {
  const s = spec.split(/\s+/).filter(Boolean).join(' ')
  if (!s || ['24x7', '24/7', 'always'].includes(s.toLowerCase())) return null
  const m = /^([a-z]{3})(?:-([a-z]{3}))?\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/i.exec(s)
  const from = m && day(m[1])
  const to = m && (m[2] ? day(m[2]) : from)
  if (!m || !from || !to || !validTime(m[3]) || !validTime(m[4])) throw new Error('Working hours look like "Mon-Sat 09:00-21:00" or "24x7".')
  return { from, to, start: m[3], end: m[4] }
}

export function formatWorkingHours(w: WorkingHours): string {
  return `${w.from === w.to ? w.from : `${w.from}-${w.to}`} ${w.start}-${w.end}`
}

/** A problem that must be fixed before the draft can be saved, or null. */
export function draftError(d: Draft): string | null {
  try {
    const w = parseWorkingHours(d.working_hours)
    if (w && w.start === w.end) return 'Working hours: the start and end time are the same, so the team would never work on its own.'
  } catch (e) { return (e as Error).message }
  if (!Number.isInteger(d.flow_minutes) || d.flow_minutes < 0) return 'Pick how often to keep work moving.'
  return null
}
