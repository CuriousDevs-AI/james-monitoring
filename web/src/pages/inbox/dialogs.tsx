import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, Dialog, Field, Textarea } from '@/components/ui'
import type { Ask } from '@/pages/home/live'
import { approveEffect, ASK_CHIP } from './askKinds'

export type Decision = { ask: Ask; decision: 'approved' | 'rejected' }

/** Approve / reject an ask — same flow as the Approvals page: approving shows exactly what runs; rejecting needs a reason. */
export function DecideDialog({ value, onClose }: { value: Decision | null; onClose: () => void }) {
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
  const delivery = a?.kind === 'project_delivery'
  const submit = () => {
    if (!a) return
    if (!approve && !note.trim()) { setTried(true); return }
    m.mutate({ id: a.id, decision: value!.decision, note: approve ? '' : note.trim() })
  }
  return (
    <Dialog open={!!value} onClose={close} wide={!!a?.details}
      title={a ? (delivery ? `${approve ? 'Accept' : 'Send back'} project delivery ${a.id}?`
        : `${approve ? 'Approve' : 'Reject'} ${a.kind && ASK_CHIP[a.kind] ? ASK_CHIP[a.kind].label.toLowerCase() + ' ' : ''}${a.id}?`) : ''}
      footer={<>
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant={approve ? 'ok' : 'danger'} loading={m.isPending} onClick={submit}>{approve ? (a?.kind === 'start_project' ? 'Approve and start' : a?.kind === 'award' ? 'Start the project' : a?.kind === 'vault_use' ? 'Allow' : a?.kind === 'proposal' || a?.kind === 'client_reply' ? 'Approve' : delivery ? 'Accept delivery' : 'Approve and run') : delivery ? 'Send back' : 'Reject'}</Button>
      </>}>
      {a && (
        <div className="space-y-3 text-[13.5px]">
          <p className="font-medium">{a.summary}</p>
          {approve ? (
            <>
              <p className="text-muted">{approveEffect(a) ?? (a.kind === 'merge' ? 'This merges the work into main.' : 'This runs once, right away.')} Read exactly what will happen:</p>
              {a.details
                ? <pre className="max-h-72 overflow-auto border border-line bg-sunken px-3 py-2 font-mono text-[12px] leading-snug break-words whitespace-pre-wrap">{a.details}</pre>
                : <p className="text-[12.5px] text-faint">No extra details were attached to this request.</p>}
            </>
          ) : (
            delivery ? (
              <Field label="What's still missing?" hint="This goes to the planner, who adds the next tasks for it."
                error={tried && !note.trim() ? 'Say what is still missing.' : undefined}>
                <Textarea autoFocus rows={4} value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. The pricing page and the onboarding emails aren't done yet" />
              </Field>
            ) : (
            <Field label="Why are you rejecting this?" hint="They'll be told." error={tried && !note.trim() ? 'Give a short reason.' : undefined}>
              <Textarea autoFocus rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Not needed — use the existing doc" />
            </Field>
            )
          )}
        </div>
      )}
    </Dialog>
  )
}

/** Accept a task in review as done — a confirmation, because it closes the task. */
export function AcceptDialog({ task, onClose }: { task: Task | null; onClose: () => void }) {
  const ui = useUI()
  const qc = useQueryClient()
  const m = useMutation({
    mutationFn: (id: string) => api.post<{ message?: string }>('/api/task', { id, action: 'accept' }),
    onSuccess: (r, id) => { ui.toast(r?.message || `${id} accepted`); qc.invalidateQueries(); onClose() },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
  return (
    <Dialog open={!!task} onClose={onClose} title={`Accept ${task?.id ?? ''} as done?`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="ok" loading={m.isPending} onClick={() => task && m.mutate(task.id)}>Accept</Button></>}>
      <p className="text-[13.5px] font-medium">{task?.title}</p>
      <p className="mt-2 text-[13px] text-muted">The task closes as done. Check its output first — an agent saying “done” isn't proof.</p>
    </Dialog>
  )
}

/** Send a task in review back with what has to change. */
export function RequestChangesDialog({ task, onClose }: { task: Task | null; onClose: () => void }) {
  const ui = useUI()
  const qc = useQueryClient()
  const { name } = useSession()
  const [text, setText] = useState('')
  const close = () => { setText(''); onClose() }
  const m = useMutation({
    mutationFn: () => api.post('/api/task', { id: task!.id, action: 'changes', text }),
    onSuccess: () => { ui.toast(`Sent back to ${name(task!.owner)}`); qc.invalidateQueries(); close() },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
  return (
    <Dialog open={!!task} onClose={close} title={`Request changes · ${task?.id ?? ''}`}
      footer={<><Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={!text.trim()} loading={m.isPending} onClick={() => m.mutate()}>Send back</Button></>}>
      <p className="mb-2 text-[13.5px] font-medium">{task?.title}</p>
      <Textarea rows={5} autoFocus value={text} onChange={e => setText(e.target.value)} placeholder="What needs to change before you accept it? The owner sees exactly this." />
    </Dialog>
  )
}
