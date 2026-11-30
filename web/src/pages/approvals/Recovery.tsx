import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, ChevronRight } from 'lucide-react'
import { useId, useState } from 'react'
import { api } from '@/lib/api'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, CardHeader, Field, Select, Textarea } from '@/components/ui'
import { stamp, type Ask, type ScheduleRun, type ScheduleRuns } from './types'

type Rec = { kind: 'action'; r: Ask } | { kind: 'schedule'; r: ScheduleRun & { id: string } }

/** Owner only: execution attempts whose outcome is unknown. Recording an outcome never resends or replays anything. */
export function RecoveryCard({ actions, schedules }: { actions: Ask[]; schedules: ScheduleRuns }) {
  const records: Rec[] = [
    ...actions.map(r => ({ kind: 'action' as const, r })),
    ...(schedules.needs_review ?? []).map(r => ({ kind: 'schedule' as const, r })),
  ]
  const recent = schedules.recent ?? []
  return (
    <Card>
      <CardHeader icon={<AlertTriangle />} title="Execution recovery"
        sub="Approval is not proof of delivery. Check the destination before you resolve an uncertain outcome."
        action={<div className="flex gap-1.5"><Badge>Owner only</Badge>{records.length > 0 && <Badge tone="bad">{records.length} need review</Badge>}</div>} />
      <p className="border-t border-line bg-sunken/60 px-5 py-2 text-[12.5px] text-muted">
        These controls never retry, resend or replay a run — they only record what you verified.
      </p>
      {records.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {records.map(rec => (
            <li key={`${rec.kind}-${rec.r.id}`} className="px-5 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-medium">{rec.kind === 'action' ? rec.r.summary : `Scheduled: ${rec.r.job}`}</span>
                <Badge tone="warn">{rec.kind === 'action' ? rec.r.execution?.status : rec.r.status}</Badge>
              </div>
              <div className="mt-1 font-mono text-[11.5px] break-all text-faint">{rec.r.id}</div>
              <div className="mt-1 text-[12.5px] text-muted">
                {rec.kind === 'action'
                  ? <>Started {rec.r.execution?.started_at ? stamp(rec.r.execution.started_at) : 'at an unknown time'}{rec.r.task && <> · {rec.r.task}</>}</>
                  : <>Scheduled {stamp(rec.r.scheduled_at)} · future runs are held until you acknowledge this</>}
              </div>
              {rec.kind === 'action' && rec.r.details && (
                <pre className="mt-2 max-h-60 overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-[12px] leading-snug whitespace-pre-wrap break-words">{rec.r.details}</pre>
              )}
              <RecoveryForm rec={rec} />
            </li>
          ))}
        </ul>
      ) : <p className="border-t border-line px-5 py-4 text-[13px] text-muted">No unresolved execution attempts recorded.</p>}
      {recent.length > 0 && (
        <details className="group border-t border-line px-5 py-3">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium">
            <ChevronRight className="size-3.5 transition group-open:rotate-90" />Recent scheduled outcomes
          </summary>
          <p className="mt-2 text-xs text-muted">“Completed” means the handler returned — not that every subtask or outside delivery succeeded.</p>
          <ul className="mt-2 space-y-1.5">
            {recent.slice(0, 20).map((r, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 text-[13px]">
                <span>{r.job}</span>
                <Badge tone={r.status === 'completed' ? 'ok' : r.status === 'skipped' ? 'neutral' : 'warn'}>{r.status}</Badge>
                {!!r.acknowledgment && <Badge tone="info">Owner acknowledged</Badge>}
                <span className="text-xs text-faint">{stamp(r.scheduled_at)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  )
}

function RecoveryForm({ rec }: { rec: Rec }) {
  const ui = useUI()
  const qc = useQueryClient()
  const id = useId()
  const action = rec.kind === 'action'
  const [evidence, setEvidence] = useState('')
  const [outcome, setOutcome] = useState('')
  const [verified, setVerified] = useState(false)
  const m = useMutation({
    mutationFn: () => action
      ? api.post('/api/ask/reconcile', { id: rec.r.id, evidence: evidence.trim(), outcome })
      : api.post('/api/schedule/acknowledge', { id: rec.r.id, evidence: evidence.trim() }),
    onSuccess: () => {
      ui.toast(action ? 'Outcome recorded — nothing was retried' : 'Acknowledged — only future scheduled runs may go ahead')
      qc.invalidateQueries()
    },
  })
  const ready = verified && !!evidence.trim() && (!action || !!outcome)
  return (
    <form className="mt-3 space-y-3 rounded-lg border border-line p-3" onSubmit={e => { e.preventDefault(); if (ready && !m.isPending) m.mutate() }}>
      {action && (
        <Field label="Verified outcome">
          <Select required value={outcome} onChange={e => setOutcome(e.target.value)}>
            <option value="">Choose what you found…</option>
            <option value="completed">Confirmed completed</option>
            <option value="not_completed">Confirmed not completed</option>
          </Select>
        </Field>
      )}
      <Field label="Evidence you checked (required)">
        <Textarea required maxLength={4000} rows={3} value={evidence} onChange={e => setEvidence(e.target.value)}
          placeholder="What did you verify at the destination? Don't include passwords or keys." />
      </Field>
      <label htmlFor={`${id}-v`} className="flex items-start gap-2 text-[13px]">
        <input id={`${id}-v`} type="checkbox" required checked={verified} onChange={e => setVerified(e.target.checked)} className="mt-0.5 accent-accent" />
        <span>{action
          ? 'I checked the destination myself. Recording this outcome will not run or retry the action.'
          : 'I checked the destination myself. Only future scheduled runs may go ahead; this one will not be retried.'}</span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" icon={<Check className="size-3.5" />} loading={m.isPending} disabled={!ready}>
          {action ? 'Record verified outcome' : 'Allow future scheduled runs'}
        </Button>
        {m.isError && <span role="status" className="text-[12.5px] text-bad">Couldn't record this. The run may still be active or may have changed — check it before trying again.</span>}
      </div>
    </form>
  )
}
