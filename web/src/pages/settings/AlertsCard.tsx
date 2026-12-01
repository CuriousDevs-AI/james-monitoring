// Settings → Company → Alerts: which alerts, their thresholds, where they go, quiet hours and the daily digest.
// Edits the shared settings draft (saved with the page's Save bar) — config `alerts:`.
import { BellRing } from 'lucide-react'
import { Badge, Card, CardHeader, Field, Input } from '@/components/ui'
import { ALERT_RULES, alertsError, type AlertsDraft, type Draft, type SetDraft } from './draft'
import { Checkbox } from './bits'

type Channels = { telegram?: boolean; slack?: boolean; quiet_hours?: string[] } | undefined

const THRESHOLDS: { key: keyof AlertsDraft; rule: string; label: string; hint: string; step: number; unit: string }[] = [
  { key: 'model_fails', rule: 'model', label: 'Model failures in a row', hint: 'Before “model failing” fires.', step: 1, unit: '×' },
  { key: 'approval_urgent_hours', rule: 'approvals', label: 'Urgent approvals wait', hint: 'Money, bids, project starts, deliveries.', step: 0.5, unit: 'h' },
  { key: 'approval_hours', rule: 'approvals', label: 'Other approvals wait', hint: 'Everything else.', step: 1, unit: 'h' },
  { key: 'stuck_hours', rule: 'stuck', label: 'Task in review / blocked', hint: 'Before it counts as stuck.', step: 1, unit: 'h' },
  { key: 'no_progress_hours', rule: 'no_progress', label: 'Project without progress', hint: 'While the engine is on.', step: 1, unit: 'h' },
  { key: 'disk_min_gb', rule: 'disk', label: 'Minimum free disk', hint: 'Critical below half of it.', step: 0.5, unit: 'GB' },
]

export function AlertsCard({ draft, set, channels }: { draft: Draft; set: SetDraft; channels: Channels }) {
  const a = draft.alerts
  const put = (patch: Partial<AlertsDraft>) => set(d => ({ alerts: { ...d.alerts, ...patch } }))
  const on = Object.values(a.rules).filter(Boolean).length
  const problem = alertsError(a)
  const quiet = channels?.quiet_hours?.length ? channels.quiet_hours.join('–') : ''

  return (
    <Card>
      <CardHeader icon={<BellRing />} title="Alerts" sub={`${on} of ${ALERT_RULES.length} on`} />
      <div className="px-5 pb-4">
        <p className="mb-3 text-xs text-muted">
          You hear about anything that needs you or is broken — once, not on every check. An alert closes by itself when
          the problem clears; critical ones repeat until you acknowledge or snooze them.
        </p>
        <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
          {ALERT_RULES.map(([k, label, hint]) => (
            <Checkbox key={k} checked={a.rules[k] !== false} onChange={v => put({ rules: { ...a.rules, [k]: v } })}>
              <span className="font-medium">{label}</span>
              <span className="block text-xs text-muted">{hint}</span>
            </Checkbox>
          ))}
        </div>
      </div>

      <fieldset className="border-t border-line px-5 py-4">
        <legend className="sr-only">Thresholds</legend>
        <div className="mb-2.5 text-[13px] font-medium">Thresholds</div>
        <div className="grid gap-4 sm:grid-cols-3">
          {THRESHOLDS.map(t => (
            <Field key={t.key} label={`${t.label} (${t.unit})`} hint={t.hint}>
              <Input type="number" min={t.step} step={t.step} value={String(a[t.key])} disabled={a.rules[t.rule] === false}
                onChange={e => put({ [t.key]: e.target.value === '' ? NaN : Number(e.target.value) } as Partial<AlertsDraft>)} />
            </Field>
          ))}
          <Field label="Don’t repeat within (h)" hint="The same alert, after it cleared and came back.">
            <Input type="number" min={0} step={1} value={String(a.cooldown_hours)}
              onChange={e => put({ cooldown_hours: e.target.value === '' ? NaN : Number(e.target.value) })} />
          </Field>
          <Field label="Repeat critical every (h)" hint="While open and not acknowledged. 0 = once.">
            <Input type="number" min={0} step={1} value={String(a.critical_repeat_hours)}
              onChange={e => put({ critical_repeat_hours: e.target.value === '' ? NaN : Number(e.target.value) })} />
          </Field>
        </div>
        {problem && <p role="alert" className="mt-2 text-[12.5px] text-bad">{problem}</p>}
      </fieldset>

      <fieldset className="space-y-2.5 border-t border-line px-5 py-4">
        <legend className="sr-only">Where alerts go</legend>
        <div className="text-[13px] font-medium">Where alerts go</div>
        <div className="flex items-start gap-2.5 text-[13px]">
          <input type="checkbox" checked disabled readOnly aria-label="Console (always on)" className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]" />
          <span className="min-w-0">
            <span className="font-medium">Console</span> <Badge tone="ok">always</Badge>
            <span className="block text-xs text-muted">The bell, a red banner on Mission control for critical alerts, and Activity → Alerts.</span>
          </span>
        </div>
        <Checkbox checked={a.telegram} onChange={v => put({ telegram: v })}>
          <span className="font-medium">Telegram</span>{' '}
          <Badge tone={channels?.telegram ? 'ok' : 'neutral'}>{channels?.telegram ? 'connected' : 'not connected'}</Badge>
          <span className="block text-xs text-muted">Critical and warning alerts, to you in the manager’s chat.</span>
        </Checkbox>
        <Checkbox checked={a.slack} onChange={v => put({ slack: v })}>
          <span className="font-medium">Slack</span>{' '}
          <Badge tone={channels?.slack ? 'ok' : 'neutral'}>{channels?.slack ? 'connected' : 'not connected'}</Badge>
        </Checkbox>
        <Checkbox checked={a.critical_bypass_quiet} onChange={v => put({ critical_bypass_quiet: v })}>
          <span className="font-medium">Critical alerts ring during quiet hours</span>
          <span className="block text-xs text-muted">
            {quiet ? `Quiet hours are ${quiet}. ` : 'No quiet hours are set. '}
            Warnings always wait until quiet hours end. Off = critical alerts wait too.
          </span>
        </Checkbox>
        <Checkbox checked={a.digest} onChange={v => put({ digest: v })}>
          <span className="font-medium">Daily digest</span>
          <span className="block text-xs text-muted">One message at the daily report time listing open warnings and info alerts.</span>
        </Checkbox>
      </fieldset>
    </Card>
  )
}
