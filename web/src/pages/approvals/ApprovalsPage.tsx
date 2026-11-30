import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CheckCircle2, Clock, Inbox, ShieldAlert, X } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, CardHeader, cx, Dialog, Empty, ErrorNote, Field, PageHeader, Spinner, Textarea } from '@/components/ui'
import { RecoveryCard } from './Recovery'
import { EXEC_LABEL, stamp, type Ask, type ScheduleRuns } from './types'

export default function ApprovalsPage() {
  const { can } = useSession()
  const owner = can('owner')
  const asksQ = useQuery({ queryKey: ['asks'], queryFn: () => api.get<Ask[]>('/api/asks') })
  const execQ = useQuery({ queryKey: ['executions'], enabled: owner, queryFn: () => api.get<Ask[]>('/api/executions') })
  const runsQ = useQuery({ queryKey: ['schedule-runs'], enabled: owner, queryFn: () => api.get<ScheduleRuns>('/api/schedule/runs') })
  const [deciding, setDeciding] = useState<{ ask: Ask; decision: 'approved' | 'rejected' } | null>(null)

  const all = asksQ.data ?? []
  const pending = all.filter(a => a.status === 'pending' && !a.execution?.status)
    .sort((x, y) => (x.level === 'red' ? 0 : 1) - (y.level === 'red' ? 0 : 1) || String(x.deadline ?? '').localeCompare(String(y.deadline ?? '')))
  const history = all.filter(a => a.status !== 'pending' || a.execution?.status)

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Approvals"
        sub="Money, anything public, production, deleting, legal, merges — and whatever you set to “Ask me first” — always wait for a person. Approve here, in chat, on Telegram or in Slack." />

      {owner && (
        <div className="mb-6">
          {execQ.isError || runsQ.isError ? <ErrorNote error={execQ.error ?? runsQ.error} />
            : execQ.isPending || runsQ.isPending ? <Card className="flex justify-center py-6"><Spinner /></Card>
              : <RecoveryCard actions={execQ.data} schedules={runsQ.data} />}
        </div>
      )}

      {asksQ.isPending ? <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
        : asksQ.isError ? <ErrorNote error={asksQ.error} />
          : (
            <div className="space-y-6">
              <Card>
                <CardHeader icon={<Inbox />} title="Waiting for a decision" action={pending.length > 0 && <Badge tone="bad">{pending.length}</Badge>} />
                {pending.length ? (
                  <ul className="divide-y divide-line border-t border-line">
                    {pending.map(a => <AskItem key={a.id} ask={a} onDecide={d => setDeciding({ ask: a, decision: d })} />)}
                  </ul>
                ) : (
                  <div className="border-t border-line">
                    <Empty icon={<CheckCircle2 />} title="Nothing waiting">Requests from the team show up here and in their chat.</Empty>
                  </div>
                )}
              </Card>

              <Card>
                <CardHeader icon={<Clock />} title="History" sub={history.length ? `${history.length} decided` : undefined} />
                {history.length ? (
                  <ul className="divide-y divide-line border-t border-line">
                    {history.map(a => <AskItem key={a.id} ask={a} />)}
                  </ul>
                ) : <p className="border-t border-line px-5 py-4 text-[13px] text-muted">None yet.</p>}
              </Card>
            </div>
          )}

      <DecideDialog value={deciding} onClose={() => setDeciding(null)} />
    </div>
  )
}

function AskItem({ ask: a, onDecide }: { ask: Ask; onDecide?: (d: 'approved' | 'rejected') => void }) {
  const { can, name } = useSession()
  const ui = useUI()
  const isPending = a.status === 'pending'
  const overdue = isPending && !!a.deadline && Date.parse(a.deadline) < Date.now()
  const exec = a.execution?.status
  const red = a.level === 'red'
  return (
    <li className="px-5 py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <ShieldAlert className={cx('mt-0.5 hidden size-4 shrink-0 sm:block',
          isPending ? (red ? 'text-bad' : 'text-warn') : a.status === 'approved' ? 'text-ok' : 'text-faint')} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-medium">{a.summary}</span>
            {isPending
              ? <Badge tone={red ? 'bad' : 'warn'} dot>{red ? '🔴 Ask me first' : '🟡 FYI'}</Badge>
              : <Badge tone={a.status === 'approved' ? 'ok' : a.status === 'rejected' ? 'bad' : 'neutral'}>{a.status}</Badge>}
            {exec ? <Badge tone="info">{EXEC_LABEL[exec] ?? exec}</Badge>
              : a.kind === 'action' ? <Badge tone="accent">Runs when approved</Badge>
                : a.kind === 'merge' ? <Badge tone="accent">Merge to main</Badge> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12.5px] text-muted">
            <span className="font-mono">{a.id}</span>
            <span>· from {name(a.from)}</span>
            {a.task && <>· <button className="font-mono text-accent hover:underline" onClick={() => ui.openTask(a.task!)}>{a.task}</button></>}
            {a.created && <span>· asked {stamp(a.created)}</span>}
            {isPending && a.deadline && <span className={cx(overdue && 'font-medium text-bad')}>· {overdue ? 'was due' : 'answer by'} {stamp(a.deadline)}</span>}
            {!isPending && a.decided_by && <span>· {a.status} by {a.decided_by}{a.decided_at ? ` · ${stamp(a.decided_at)}` : ''}</span>}
          </div>
          {a.details && (
            <pre className="mt-3 max-h-80 overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-[12px] leading-snug whitespace-pre-wrap break-words">{a.details}</pre>
          )}
          {a.recommendation && <p className="mt-2 text-[12.5px] text-muted"><span className="font-medium text-ink">{name(a.from)} suggests:</span> {a.recommendation}</p>}
        </div>
        {isPending && !exec && onDecide && (can('approve') ? (
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => onDecide('rejected')}>Reject</Button>
            <Button size="sm" variant="ok" icon={<Check className="size-3.5" />} onClick={() => onDecide('approved')}>Approve</Button>
          </div>
        ) : <span className="shrink-0 text-[12.5px] text-muted">Waiting for a decision</span>)}
      </div>
    </li>
  )
}

function DecideDialog({ value, onClose }: { value: { ask: Ask; decision: 'approved' | 'rejected' } | null; onClose: () => void }) {
  const ui = useUI()
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const close = () => { setNote(''); setTried(false); onClose() }
  const m = useMutation({
    mutationFn: (v: { id: string; decision: string; note: string }) => api.post<{ result: string }>('/api/ask', v),
    onSuccess: r => { ui.toast(r?.result || 'Decision recorded'); qc.invalidateQueries(); close() },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
  const a = value?.ask
  const approve = value?.decision === 'approved'
  const submit = () => {
    if (!a) return
    if (!approve && !note.trim()) { setTried(true); return }
    m.mutate({ id: a.id, decision: value!.decision, note: approve ? '' : note.trim() })
  }
  return (
    <Dialog open={!!value} onClose={close} wide={!!a?.details}
      title={a ? `${approve ? 'Approve' : 'Reject'} ${a.id}?` : ''}
      footer={<>
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant={approve ? 'ok' : 'danger'} loading={m.isPending} onClick={submit}>{approve ? 'Approve and run' : 'Reject'}</Button>
      </>}>
      {a && (
        <div className="space-y-3 text-[13.5px]">
          <p className="font-medium">{a.summary}</p>
          {approve ? (
            <>
              <p className="text-muted">{a.kind === 'merge' ? 'This merges the work into main.' : 'This runs once, right away.'} Read exactly what will happen:</p>
              {a.details && <pre className="max-h-72 overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-[12px] leading-snug whitespace-pre-wrap break-words">{a.details}</pre>}
            </>
          ) : (
            <Field label="Why are you rejecting this?" hint="They'll be told." error={tried && !note.trim() ? 'Give a short reason.' : undefined}>
              <Textarea autoFocus rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Not needed — use the existing doc" />
            </Field>
          )}
        </div>
      )}
    </Dialog>
  )
}
