// Activity & health → Alerts: open and recently resolved alerts, filters, acknowledge / snooze / resolve.
import { BellOff, BellRing, Check, CheckCircle2, Clock, Moon, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, CardHeader, Empty, ErrorNote, Select, Spinner } from '@/components/ui'
import { SEVERITY_LABEL, SEVERITY_TONE, useAlertAction, useAlerts, type Alert } from '@/features/alerts'
import { openLink } from '@/features/palette/links'

type Status = 'open' | 'resolved' | 'all'

function stamp(at?: string | null) {
  if (!at) return ''
  const t = Date.parse(at)
  if (Number.isNaN(t)) return at.slice(0, 16).replace('T', ' ')
  return new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function AlertsPanel() {
  const q = useAlerts()
  const [status, setStatus] = useState<Status>('open')
  const [severity, setSeverity] = useState('')
  const [rule, setRule] = useState('')

  if (q.isPending) return <Card className="flex items-center justify-center gap-2 py-12 text-[13px] text-muted"><Spinner />Loading alerts…</Card>
  if (q.isError) return <ErrorNote error={q.error} />
  const d = q.data
  const rows = (status === 'open' ? d.open : status === 'resolved' ? d.resolved : [...d.open, ...d.resolved])
    .filter(a => (!severity || a.severity === severity) && (!rule || a.rule === rule))

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select aria-label="Status" className="sm:w-44" value={status} onChange={e => setStatus(e.target.value as Status)}>
          <option value="open">Open ({d.open.length})</option>
          <option value="resolved">Resolved (7 days)</option>
          <option value="all">All</option>
        </Select>
        <Select aria-label="Severity" className="sm:w-40" value={severity} onChange={e => setSeverity(e.target.value)}>
          <option value="">Any severity</option>
          <option value="critical">Critical</option>
          <option value="warn">Warning</option>
          <option value="info">Info</option>
        </Select>
        <Select aria-label="Alert type" className="sm:w-56" value={rule} onChange={e => setRule(e.target.value)}>
          <option value="">Every type</option>
          {Object.entries(d.rules).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}
        </Select>
        <div className="flex-1" />
        {d.quiet && <Badge tone="info"><Moon className="size-3" />Quiet hours — warnings wait</Badge>}
      </div>
      <Card>
        <CardHeader icon={<BellRing />} title={status === 'resolved' ? 'Resolved alerts' : 'Alerts'}
          sub="They close by themselves when the problem clears. Types, thresholds and channels: Settings → Company → Alerts." />
        {rows.length === 0 ? (
          <div className="border-t border-line">
            <Empty icon={<CheckCircle2 />} title={status === 'open' && !severity && !rule ? 'Nothing needs you' : 'Nothing matches'}>
              {status === 'open' ? 'No open alerts.' : 'Try another filter.'}
            </Empty>
          </div>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {rows.map(a => <AlertRow key={a.id} a={a} />)}
          </ul>
        )}
      </Card>
    </div>
  )
}

function AlertRow({ a }: { a: Alert }) {
  const { can } = useSession()
  const ui = useUI()
  const act = useAlertAction()
  const busy = act.isPending && act.variables?.id === a.id
  const hasLink = !!a.link && Object.keys(a.link).length > 0
  return (
    <li className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-start">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13.5px]">
          <Badge tone={a.open ? SEVERITY_TONE[a.severity] : 'neutral'}>{SEVERITY_LABEL[a.severity]}</Badge>
          <span className="font-medium">{a.title}</span>
          {a.acked && <Badge tone="ok"><Check className="size-3" />acknowledged{a.acked_by ? ` by ${a.acked_by}` : ''}</Badge>}
          {a.snoozed && <Badge><BellOff className="size-3" />snoozed until {stamp(a.snoozed_until)}</Badge>}
        </div>
        {a.detail && <p className="mt-0.5 text-[12.5px] break-words text-muted">{a.detail}</p>}
        {!a.detail && a.redacted && <p className="mt-0.5 text-[12.5px] text-faint">Details are visible to the owner and admins.</p>}
        <p className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[11px] text-faint">
          <span>{a.rule_label || a.rule}</span>
          <span><Clock className="mr-0.5 inline size-3" />since {stamp(a.first_seen)}</span>
          {a.open ? <span>last seen {stamp(a.last_seen)}</span>
            : <span>resolved {stamp(a.resolved_at)}{a.resolved_by && a.resolved_by !== 'auto' ? ` (${a.resolved_by})` : ''}</span>}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-1.5">
        {hasLink && <Button size="sm" onClick={() => openLink(a.link, ui.openTask)}>Fix</Button>}
        {can('admin') && a.open && <>
          {!a.acked
            ? <Button size="sm" variant="ghost" loading={busy && act.variables?.action === 'ack'} onClick={() => act.mutate({ action: 'ack', id: a.id })}>Acknowledge</Button>
            : <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} loading={busy && act.variables?.action === 'unack'}
                onClick={() => act.mutate({ action: 'unack', id: a.id })}>Un-acknowledge</Button>}
          <Select aria-label={`Snooze ${a.title}`} className="h-8 w-32 text-[12.5px]" value="" disabled={busy}
            onChange={e => e.target.value && act.mutate({ action: 'snooze', id: a.id, hours: Number(e.target.value) })}>
            <option value="">Snooze…</option>
            <option value="1">1 hour</option>
            <option value="4">4 hours</option>
            <option value="24">1 day</option>
            <option value="168">1 week</option>
          </Select>
          <Button size="sm" variant="ghost" loading={busy && act.variables?.action === 'resolve'}
            onClick={() => act.mutate({ action: 'resolve', id: a.id })}>Resolve</Button>
        </>}
      </div>
    </li>
  )
}
