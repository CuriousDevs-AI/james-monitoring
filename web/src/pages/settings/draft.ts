// The shared settings form: one draft, edited across tabs, saved with one POST /api/settings.

export interface SettingsData {
  company?: string; timezone?: string
  owner?: { name?: string; telegram_user_id?: number | string; git_name?: string; git_email?: string }
  monitor?: { daily_report?: string; work_sessions?: string[]; ask_default_hours?: number }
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
  }
}

export function toBody(d: Draft) {
  return {
    company: d.company, owner_name: d.owner_name, timezone: d.timezone,
    daily_report: d.daily_report, work_sessions: d.work_sessions, budget: d.budget,
    coding_tool: d.coding_tool, owner_telegram_id: d.owner_telegram_id, group_chat_id: d.group_chat_id,
    git_name: d.git_name, git_email: d.git_email, permissions: d.permissions,
    mirror_owner: d.mirror_owner, slack_owner_ids: d.slack_owner_ids, channel: d.channel,
  }
}

export const same = (a: Draft | null, b: Draft | null) => JSON.stringify(a) === JSON.stringify(b)
