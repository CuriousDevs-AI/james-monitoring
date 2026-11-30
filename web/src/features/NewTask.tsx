import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, Dialog, Field, Input, Select, Textarea } from '@/components/ui'

export interface NewTaskPrefill {
  title?: string; project?: string; owner?: string; plan_id?: string; draft_id?: string
  priority?: string; due?: string; description?: string; done_means?: string[]; depends_on?: string[]
  [k: string]: unknown
}

/** New task dialog. With `prefill.plan_id` it accepts a reviewed plan draft instead of creating a task directly. */
export function NewTaskDialog({ prefill, onClose }: { prefill: NewTaskPrefill | null; onClose: () => void }) {
  if (!prefill) return null
  return <NewTaskForm prefill={prefill} onClose={onClose} />
}

/** The project page the user is on, when the dialog was opened without a project (it sits outside the router). */
function projectFromHash(): string {
  const m = /^#\/projects\/([^/?]+)/.exec(window.location.hash)
  return m ? decodeURIComponent(m[1]) : ''
}

function NewTaskForm({ prefill: pre, onClose }: { prefill: NewTaskPrefill; onClose: () => void }) {
  const { state, name } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const planMode = !!pre.plan_id
  const projects = state.projects ?? []
  const members = state.members ?? []
  const priorities = (state.priorities as string[] | undefined) ?? ['P0', 'P1', 'P2']

  const [title, setTitle] = useState(pre.title ?? '')
  const [project, setProject] = useState(() => {
    const p = pre.project ?? projectFromHash()
    return projects.some(x => x.id === p) ? p : ''
  })
  const lead = (pid: string) => projects.find(p => p.id === pid)?.lead ?? ''
  const [owner, setOwner] = useState(() => pre.owner ?? lead(pre.project ?? project))
  const [priority, setPriority] = useState(pre.priority || 'P1')
  const [due, setDue] = useState(pre.due ?? '')
  const [description, setDescription] = useState(pre.description ?? '')
  const [doneMeans, setDoneMeans] = useState((pre.done_means ?? []).join('\n'))
  const [reviewed, setReviewed] = useState(false)
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const ownerRef = useRef<HTMLSelectElement>(null)

  useEffect(() => { titleRef.current?.focus() }, [])

  const p = projects.find(x => x.id === project)
  const pm = p?.members ?? []
  const on = p ? members.filter(m => pm.includes(m.id) && (!planMode || !m.assistant)) : members
  const others = p && !planMode ? members.filter(m => !pm.includes(m.id)) : []
  const joins = p && owner && !pm.includes(owner) ? `${name(owner)} will be added to ${p.name}.` : ''

  const changeProject = (id: string) => {
    setProject(id)
    // Keep the chosen owner; otherwise default to the new project's lead.
    if (!owner) setOwner(lead(id))
  }

  const submit = async () => {
    if (saving) return
    setErr('')
    if (planMode && !reviewed) { setErr('Confirm you reviewed the draft.'); return }
    if (!title.trim()) { setErr('Give the task a title.'); titleRef.current?.focus(); return }
    if (!owner) { setErr('Choose who owns it.'); ownerRef.current?.focus(); return }
    setSaving(true)
    const task = {
      title, owner, priority, due, project, description,
      done_means: doneMeans.split('\n').filter(x => x.trim()), depends_on: pre.depends_on ?? [],
    }
    try {
      const t = planMode
        ? await api.post<{ id: string; owner: string }>('/api/project/plan/accept', { id: project, plan_id: pre.plan_id, draft_id: pre.draft_id, reviewed: true, task })
        : await api.post<{ id: string; owner: string }>('/api/tasks', task)
      ui.toast(`${t?.id ?? 'Task'} assigned to ${name(t?.owner ?? owner)}`)
      await qc.invalidateQueries()
      onClose()
    } catch (e) {
      setErr((e as Error).message)
      setSaving(false)
    }
  }

  const opt = (m: { id: string; name: string }) => (
    <option key={m.id} value={m.id}>{m.name}{p && m.id === p.lead ? ' · lead' : ''}</option>
  )

  return (
    <Dialog open onClose={onClose} wide title={planMode ? 'Create task from draft' : 'New task'}
      footer={<>
        {err && <span role="alert" className="mr-auto self-center text-[12.5px] text-bad">{err}</span>}
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={<Check className="size-4" />} loading={saving} onClick={submit}>
          {planMode ? 'Create reviewed task' : 'Create and assign'}
        </Button>
      </>}>
      <div className="space-y-4">
        <Field label="Title *">
          <Input ref={titleRef} value={title} onChange={e => setTitle(e.target.value)} placeholder="What needs to be done"
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submit() } }} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Project" hint={planMode ? 'Fixed by the plan this draft belongs to.' : undefined}>
            <Select value={project} disabled={planMode} onChange={e => changeProject(e.target.value)}>
              <option value="">No project</option>
              {projects.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
          </Field>
          <Field label="Owner *" hint={joins || undefined}>
            <select ref={ownerRef} value={owner} onChange={e => setOwner(e.target.value)} aria-required
              className="h-9 w-full rounded-lg border border-line bg-surface px-3 pr-8 text-sm text-ink transition hover:border-line-strong focus:border-accent focus:ring-3 focus:ring-accent-soft focus:outline-none">
              <option value="" disabled>Choose who owns it…</option>
              {p ? <>
                <optgroup label="On this project">{on.map(opt)}</optgroup>
                {others.length > 0 && <optgroup label="Others — will join the project">{others.map(opt)}</optgroup>}
              </> : on.map(opt)}
            </select>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Priority">
            <Select value={priority} onChange={e => setPriority(e.target.value)}>
              {priorities.map(x => <option key={x} value={x}>{x}</option>)}
            </Select>
          </Field>
          <Field label="Due">
            <Input type="date" value={due} onChange={e => setDue(e.target.value)} />
          </Field>
        </div>
        <Field label="Description">
          <Textarea rows={3} value={description} onChange={e => setDescription(e.target.value)} placeholder="Context, links, constraints" />
        </Field>
        <Field label="Done means" hint="One check per line — how you'll know it's done. The owner fills this in if blank.">
          <Textarea rows={3} value={doneMeans} onChange={e => setDoneMeans(e.target.value)} placeholder={'Page loads in under 1s\nTests pass'} />
        </Field>
        {!!pre.depends_on?.length && (
          <p className="text-[12.5px] text-muted">Prerequisite drafts: <span className="font-mono">{pre.depends_on.join(', ')}</span></p>
        )}
        {planMode && (
          <label className="flex items-start gap-2.5 rounded-lg border border-line bg-sunken/60 px-3 py-2.5 text-[13px]">
            <input type="checkbox" className="mt-0.5 size-4 accent-accent" checked={reviewed} onChange={e => { setErr(''); setReviewed(e.target.checked) }} />
            <span>I reviewed this draft — the scope, owner and acceptance checks. <span className="text-faint">(required)</span></span>
          </label>
        )}
        <p className="text-[12px] text-faint">
          {planMode ? 'Creates a normal board task, without an immediate agent message. Scheduled work may pick it up.'
            : 'The owner gets it in their chat and replies with a plan.'}
        </p>
      </div>
    </Dialog>
  )
}
