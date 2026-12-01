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
  alerts?: Partial<AlertsDraft> & { channels?: { telegram?: boolean; slack?: boolean } }
  alert_channels?: { telegram?: boolean; slack?: boolean; quiet_hours?: string[] }
}

/** Settings → Company → Alerts (config `alerts:`, validated by alerts.parse_alert_settings). */
export interface AlertsDraft {
  rules: Record<string, boolean>
  model_fails: number; approval_hours: number; approval_urgent_hours: number; stuck_hours: number
  no_progress_hours: number; disk_min_gb: number; cooldown_hours: number; critical_repeat_hours: number
  telegram: boolean; slack: boolean; critical_bypass_quiet: boolean; digest: boolean
}

export const ALERT_RULES: [string, string, string][] = [
  ['model', 'Model failing', 'An agent’s model keeps failing, or the Models check found a broken model.'],
  ['signin', 'CLI sign-in expired', 'Claude/Codex CLI or a provider key was rejected.'],
  ['budget', 'Over token budget', 'An agent used today’s budget and stopped.'],
  ['engine', 'Engine & scheduled jobs', 'An engine tick failed, or a scheduled job waits for your acknowledgement.'],
  ['approvals', 'Approvals waiting', 'Approvals waiting longer than the hours below.'],
  ['stuck', 'Tasks stuck', 'Tasks in review or blocked too long.'],
  ['no_progress', 'Project not moving', 'An active project with no task change while the engine is on.'],
  ['push', 'Repo sync failing', 'The team repo can’t push or commit, or GitHub sync fails.'],
  ['vault', 'Vault credential missing', 'A configured connector’s Vault entry or secret is missing.'],
  ['disk', 'Disk space low', 'Free disk space below the limit below.'],
]

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)

export function toAlertsDraft(a: SettingsData['alerts']): AlertsDraft {
  const rules: Record<string, boolean> = {}
  for (const [k] of ALERT_RULES) rules[k] = a?.rules?.[k] !== false
  return {
    rules,
    model_fails: num(a?.model_fails, 3), approval_hours: num(a?.approval_hours, 8),
    approval_urgent_hours: num(a?.approval_urgent_hours, 2), stuck_hours: num(a?.stuck_hours, 48),
    no_progress_hours: num(a?.no_progress_hours, 12), disk_min_gb: num(a?.disk_min_gb, 2),
    cooldown_hours: num(a?.cooldown_hours, 6), critical_repeat_hours: num(a?.critical_repeat_hours, 4),
    telegram: a?.channels?.telegram !== false, slack: a?.channels?.slack !== false,
    critical_bypass_quiet: a?.critical_bypass_quiet !== false, digest: a?.digest !== false,
  }
}

export function alertsBody(a: AlertsDraft) {
  const { telegram, slack, ...rest } = a
  return { ...rest, channels: { telegram, slack } }
}

export function alertsError(a: AlertsDraft): string | null {
  const pos = (n: number) => Number.isFinite(n) && n > 0
  if (!Number.isInteger(a.model_fails) || a.model_fails < 1) return 'Alerts: model failures must be a whole number, at least 1.'
  if (![a.approval_hours, a.approval_urgent_hours, a.stuck_hours, a.no_progress_hours, a.disk_min_gb].every(pos))
    return 'Alerts: thresholds must be more than 0.'
  if (a.approval_urgent_hours > a.approval_hours) return 'Alerts: urgent approvals can’t wait longer than other approvals.'
  if (!(a.cooldown_hours >= 0) || !(a.critical_repeat_hours >= 0)) return 'Alerts: cooldown and repeat can’t be negative.'
  return null
}

export interface Draft {
  company: string; owner_name: string; timezone: string; git_name: string; git_email: string
  daily_report: string; work_sessions: string[]; budget: string; coding_tool: string
  owner_telegram_id: string; group_chat_id: string
  permissions: Record<string, string>
  mirror_owner: boolean; slack_owner_ids: string; channel: string
  /** Autonomy: minutes between flow ticks (0 = off) and when it may run ("" = always). */
  flow_minutes: number; working_hours: string
  alerts: AlertsDraft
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
    alerts: toAlertsDraft(s.alerts),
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
    alerts: alertsBody(d.alerts),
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
