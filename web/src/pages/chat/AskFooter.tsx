// The decision strip under an approval card in chat. Shows the outcome once it's decided anywhere (console, Telegram, Slack).
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Clock, ShieldAlert, X } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, Dialog, Field, Textarea } from '@/components/ui'
import type { Ask } from './chat-lib'

export function AskFooter({ id, ask, human }: { id: string; ask?: Ask; human: (s: string) => string }) {
  const { pulse, can } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const [mode, setMode] = useState<'approved' | 'rejected' | null>(null)
  const [note, setNote] = useState('')
  const decide = useMutation({
    mutationFn: (v: { decision: 'approved' | 'rejected'; note: string }) =>
      api.post<{ result?: string }>('/api/ask', { id, decision: v.decision, note: v.note }),
    onSuccess: (r, v) => {
      ui.toast(human(r?.result || (v.decision === 'approved' ? `${id} approved` : `${id} rejected`)), 'ok')
      setMode(null); setNote('')
      qc.invalidateQueries()
    },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })

  const pending = pulse?.asks ? pulse.asks.includes(id) : (!ask || ask.status === 'pending')
  const exec = ask?.execution?.status
  let body
  if (exec && exec !== 'reconciled') {
    body = <p className="flex items-center gap-1.5 text-[12.5px] text-warn"><ShieldAlert className="size-3.5 shrink-0" />
      Running: {exec} · check the record in Approvals. Do not retry.</p>
  } else if (pending && !can('approve')) {
    body = <p className="flex items-center gap-1.5 text-[12.5px] text-muted"><Clock className="size-3.5" />Waiting for a decision</p>
  } else if (pending) {
    body = (
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="ok" icon={<Check className="size-3.5" />} onClick={() => setMode('approved')}>Approve</Button>
        <Button size="sm" variant="secondary" icon={<X className="size-3.5" />} onClick={() => setMode('rejected')}>Reject</Button>
      </div>
    )
  } else if (!ask) {
    body = <p className="text-[12.5px] text-muted">Decided</p>
  } else {
    const ok = ask.status === 'approved'
    body = (
      <p className={ok ? 'text-[12.5px] font-medium text-ok' : ask.status === 'rejected' ? 'text-[12.5px] font-medium text-bad' : 'text-[12.5px] text-muted'}>
        {ok ? 'Approved' : ask.status === 'rejected' ? 'Rejected' : ask.status}
        {ask.decided_by ? ` by ${ask.decided_by}` : ''}
        {ask.decided_at ? ` · ${ask.decided_at.slice(0, 16).replace('T', ' ')}` : ''}
      </p>
    )
  }

  return (
    <div className="mt-2 border-t border-line pt-2">
      {body}
      <Dialog open={mode !== null} onClose={() => setMode(null)}
        title={mode === 'approved' ? `Approve ${id}?` : `Reject ${id}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
          <Button variant={mode === 'approved' ? 'ok' : 'danger'} loading={decide.isPending}
            onClick={() => mode && decide.mutate({ decision: mode, note })}>
            {mode === 'approved' ? 'Approve' : 'Reject'}
          </Button>
        </>}>
        {mode === 'approved' ? (
          <div className="space-y-2 text-[13.5px]">
            {ask?.summary && <p className="font-medium">{human(ask.summary)}</p>}
            <p className="text-muted">This lets it go ahead for real — it can't be undone from here.</p>
          </div>
        ) : (
          <Field label="Why? (optional — they'll be told)">
            <Textarea rows={3} value={note} onChange={e => setNote(e.target.value)} autoFocus />
          </Field>
        )}
      </Dialog>
    </div>
  )
}
