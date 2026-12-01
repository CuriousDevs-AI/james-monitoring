// Alerts (james_monitoring/alerts.py): GET /api/alerts, POST /api/alerts {action, id, hours?}.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { useUI } from '@/layout/ui-state'
import type { Link } from '@/features/palette/links'

export type Severity = 'info' | 'warn' | 'critical'
export interface Alert {
  id: string; rule: string; rule_label?: string; severity: Severity; title: string; detail?: string; link?: Link
  first_seen?: string; last_seen?: string; resolved_at?: string | null; resolved_by?: string | null
  acked_at?: string | null; acked_by?: string | null; snoozed_until?: string | null
  open: boolean; acked: boolean; snoozed: boolean; notify_count?: number
  redacted?: boolean   // members/viewers: detail withheld by the server
}
export interface AlertList {
  open: Alert[]; resolved: Alert[]; critical: number; quiet?: boolean
  rules: Record<string, { label: string; detail: string }>
}
export type AlertAction = { action: 'ack' | 'snooze' | 'resolve' | 'unack'; id: string; hours?: number }

export function useAlerts(enabled = true) {
  return useQuery({
    queryKey: ['alerts'], queryFn: () => api.get<AlertList>('/api/alerts'), enabled,
    refetchInterval: 60_000, refetchIntervalInBackground: false,
  })
}

export function useAlertAction() {
  const qc = useQueryClient()
  const ui = useUI()
  return useMutation({
    mutationFn: (b: AlertAction) => api.post<AlertList & { alert: Alert }>('/api/alerts', b),
    onSuccess: (d, b) => {
      qc.setQueryData(['alerts'], { open: d.open, resolved: d.resolved, critical: d.critical, quiet: d.quiet, rules: d.rules })
      qc.invalidateQueries({ queryKey: ['notifications'] })
      ui.toast(b.action === 'ack' ? 'Acknowledged — no more pings for this one'
        : b.action === 'snooze' ? `Snoozed for ${b.hours ?? 4}h` : b.action === 'resolve' ? 'Marked resolved' : 'Re-opened')
    },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
}

export const SEVERITY_TONE: Record<Severity, 'bad' | 'warn' | 'info'> = { critical: 'bad', warn: 'warn', info: 'info' }
export const SEVERITY_LABEL: Record<Severity, string> = { critical: 'Critical', warn: 'Warning', info: 'Info' }
