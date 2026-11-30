import { CheckCircle2, Trophy } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useUI } from '@/layout/ui-state'
import { Button, Dialog, Field, Input, Select, Textarea } from '@/components/ui'
import { clock, useElapsed, useOppAction } from './bits'
import { MODE_GROUP, MODE_LABEL, MODE_ORDER, type Opp, type OppData, type WonResult } from './types'

/** Paste a lead from anywhere: assisted platforms, tracker platforms, or something a friend sent you. */
export function AddLeadDialog({ open, data, onClose, onAdded }:
  { open: boolean; data: OppData; onClose: () => void; onAdded: (id: string) => void }) {
  const ui = useUI()
  const blank = { platform: 'manual', title: '', url: '', client: '', budget: '', description: '', qualified: true }
  const [f, setF] = useState(blank)
  const [tried, setTried] = useState(false)
  const close = () => { setF(blank); setTried(false); onClose() }
  const m = useOppAction<Opp>(o => { ui.toast(`Lead added: ${o.title}`); setF(blank); setTried(false); onAdded(o.id) })
  const set = (k: keyof typeof blank, v: string | boolean) => setF(x => ({ ...x, [k]: v }))
  const mode = data.platforms[f.platform]?.mode
  const submit = () => {
    if (!f.title.trim()) { setTried(true); return }
    m.mutate({ action: 'add', ...f, title: f.title.trim(), url: f.url.trim() })
  }
  const groups = MODE_ORDER.map(md => ({
    md, ids: Object.keys(data.platforms).filter(id => data.platforms[id].mode === md)
      .sort((a, b) => Number(data.profile.sources.includes(b)) - Number(data.profile.sources.includes(a))),
  })).filter(g => g.ids.length)
  return (
    <Dialog open={open} onClose={close} title="Add a lead" wide
      footer={<><Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="primary" loading={m.isPending} onClick={submit}>Add lead</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Platform" hint={mode ? MODE_GROUP[mode].note : undefined}>
          <Select value={f.platform} onChange={e => set('platform', e.target.value)}>
            {groups.map(g => (
              <optgroup key={g.md} label={MODE_LABEL[g.md]}>
                {g.ids.map(id => <option key={id} value={id}>{data.platforms[id].label}</option>)}
              </optgroup>
            ))}
          </Select>
        </Field>
        <Field label="Title" error={tried && !f.title.trim() ? 'Give the lead a title.' : undefined}>
          <Input autoFocus value={f.title} onChange={e => set('title', e.target.value)} placeholder="e.g. Build a Shopify inventory sync" />
        </Field>
        <Field label="Link" hint="The job page — kept unchanged.">
          <Input type="url" value={f.url} onChange={e => set('url', e.target.value)} placeholder="https://…" />
        </Field>
        <Field label="Client">
          <Input value={f.client} onChange={e => set('client', e.target.value)} placeholder="Company or person" />
        </Field>
        <Field label="Budget">
          <Input value={f.budget} onChange={e => set('budget', e.target.value)} placeholder="e.g. $1,500 fixed or $40–60/h" />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Description" hint="Paste the job text. It is stored as plain text and never re-published.">
            <Textarea rows={6} value={f.description} onChange={e => set('description', e.target.value)} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-[13px] sm:col-span-2">
          <input type="checkbox" checked={f.qualified} onChange={e => set('qualified', e.target.checked)} className="size-4 accent-[var(--c-accent)]" />
          Mark it qualified (skip scoring — you already know it fits)
        </label>
        {mode === 'tracker' && (
          <p className="border border-warn/35 bg-warn-soft px-3 py-2 text-[12.5px] text-warn sm:col-span-2">
            {data.platforms[f.platform].label} forbids outside AI on the work — Foundry will only track this lead, never draft for it.
          </p>
        )}
      </div>
    </Dialog>
  )
}

/** Won → a project start request (brief + proposed team + repo) waiting in the Inbox. */
export function WonDialog({ opp, onClose }: { opp: Opp | null; onClose: () => void }) {
  const ui = useUI()
  const nav = useNavigate()
  const [res, setRes] = useState<WonResult | null>(null)
  const m = useOppAction<WonResult>(r => { setRes(r); ui.toast(`Won — project ${r.project} is waiting for your start approval`) })
  const secs = useElapsed(m.isPending)
  const close = () => { if (m.isPending) return; setRes(null); onClose() }
  return (
    <Dialog open={!!opp} onClose={close} title={res ? 'Project requested' : 'Mark this lead won?'}
      footer={res ? <>
        <Button variant="ghost" onClick={close}>Close</Button>
        <Button onClick={() => { close(); nav(`/projects/${encodeURIComponent(res.project)}`) }}>Open project</Button>
        <Button variant="primary" onClick={() => { close(); nav('/inbox') }}>Review in Inbox</Button>
      </> : <>
        <Button variant="ghost" onClick={close} disabled={m.isPending}>Cancel</Button>
        <Button variant="ok" icon={<Trophy className="size-4" />} loading={m.isPending} onClick={() => opp && m.mutate({ action: 'won', id: opp.id })}>
          {m.isPending ? `Writing the brief… ${clock(secs)}` : 'Mark won'}
        </Button>
      </>}>
      {res ? (
        <div className="space-y-3 text-[13.5px]">
          <p className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" />
            <span>Project <b className="font-mono">{res.project}</b> is drafted. Its start request <b className="font-mono">{res.ask}</b> waits in your Inbox — nothing starts until you approve it.</span></p>
          {!!res.questions?.length && (
            <div>
              <p className="text-[12.5px] font-medium">Open questions from the team proposal</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] text-muted">{res.questions.map(q => <li key={q}>{q}</li>)}</ul>
            </div>
          )}
        </div>
      ) : opp && (
        <div className="space-y-2 text-[13.5px]">
          <p className="font-medium">{opp.title}</p>
          <p className="text-muted">A teammate writes a project brief from the job and your conversation, proposes a small team and a new
            private repository, and puts it all in your Inbox as a <b className="text-ink">project start request</b>. Nothing starts until you approve it.</p>
          <p className="text-[12.5px] text-faint">This uses the model and can take a minute or two.</p>
        </div>
      )}
    </Dialog>
  )
}

/** Close a lead with a reason (lost, or any manual status with a note). */
export function StatusNoteDialog({ value, onClose }:
  { value: { opp: Opp; status: string; title: string; label: string; prompt: string; required?: boolean } | null; onClose: () => void }) {
  const ui = useUI()
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const close = () => { setNote(''); setTried(false); onClose() }
  const m = useOppAction(() => { ui.toast(`${value?.opp.title ?? 'Lead'} — ${value?.label.toLowerCase()}`); close() })
  const submit = () => {
    if (!value) return
    if (value.required && !note.trim()) { setTried(true); return }
    m.mutate({ action: 'status', id: value.opp.id, status: value.status, note: note.trim() })
  }
  return (
    <Dialog open={!!value} onClose={close} title={value?.title ?? ''}
      footer={<><Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant={value?.status === 'lost' ? 'danger' : 'primary'} loading={m.isPending} onClick={submit}>{value?.label}</Button></>}>
      {value && (
        <div className="space-y-3">
          <p className="text-[13.5px] font-medium">{value.opp.title}</p>
          <Field label={value.prompt} error={tried && !note.trim() ? 'Write a short reason.' : undefined}>
            <Textarea autoFocus rows={3} value={note} onChange={e => setNote(e.target.value)} />
          </Field>
        </div>
      )}
    </Dialog>
  )
}
