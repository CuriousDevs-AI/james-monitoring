import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, CircleDot, ExternalLink, GitCommitHorizontal, Scissors, Send } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { dueText, STATUS_LABEL, STATUS_TONE } from '@/lib/format'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, cx, Dialog, Drawer, ErrorNote, Field, Input, Select, Spinner, Textarea } from '@/components/ui'
import { Markdown } from '@/pages/tasks/shared'
import { humanize, priTone, REVIEW_STAGE_LABEL, REVIEW_STAGES, reviewRounds, reviewStage, type ReviewStage, type TaskDetail } from '@/pages/tasks/lib'

export interface TaskDrawerPreset { status?: string }

/** Task detail drawer. `preset` pre-selects edits (the board uses it to ask for "blocked on" when a card is dropped on Blocked). */
export function TaskDrawer({ id, onClose, preset }: { id: string | null; onClose: () => void; preset?: TaskDrawerPreset }) {
  if (!id) return null
  return <TaskDrawerBody key={id} id={id} onClose={onClose} preset={preset} />
}

interface Edits { owner?: string; reviewer?: string; deps?: string; priority?: string; due?: string; status?: string; blocked_on?: string }

const SECTIONS: [keyof NonNullable<TaskDetail['sections']>, string][] = [
  ['Goal', 'Brief'], ['Done means', 'Done means'], ['Output', 'Output'], ['Feedback', 'Feedback given'], ['Log', 'Log'],
]

function TaskDrawerBody({ id, onClose, preset }: { id: string; onClose: () => void; preset?: TaskDrawerPreset }) {
  const { state, can, name } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['task', id], queryFn: () => api.get<TaskDetail>('/api/task', { id }) })
  const [edits, setEdits] = useState<Edits>(() => (preset?.status ? { status: preset.status } : {}))
  const [feedback, setFeedback] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [mount, setMount] = useState(0)
  const [dialog, setDialog] = useState<null | 'accept' | 'changes' | 'cut'>(null)
  const [note, setNote] = useState('')

  const t = q.data
  const ownerKey = String(state.owner_key ?? '')
  const v = t && {
    owner: edits.owner ?? t.owner,
    reviewer: edits.reviewer ?? (t.reviewer || ownerKey),
    deps: edits.deps ?? (t.depends_on ?? []).join(', '),
    priority: edits.priority ?? t.priority,
    due: edits.due ?? (t.due || ''),
    status: edits.status ?? t.status,
    blocked_on: edits.blocked_on ?? (t.blocked_on || ''),
  }

  // Only fields that actually changed are sent.
  const changes: Record<string, unknown> = {}
  let statusChanged = false
  if (t && v) {
    if (v.owner !== t.owner) changes.owner = v.owner
    if (v.reviewer !== (t.reviewer || ownerKey)) changes.reviewer = v.reviewer
    const depList = v.deps.split(/[\s,]+/).map(x => x.trim().toUpperCase()).filter(Boolean)
    if (depList.join(',') !== (t.depends_on ?? []).join(',')) changes.depends_on = depList
    if (v.priority !== t.priority) changes.priority = v.priority
    if (v.due !== (t.due || '')) changes.due = v.due
    statusChanged = v.status !== t.status || (v.status === 'blocked' && v.blocked_on !== (t.blocked_on || ''))
  }
  const dirty = Object.keys(changes).length > 0 || statusChanged || !!feedback.trim()

  const okToLeave = () => !dirty || window.confirm('You have unsaved changes on this task. Discard them?')
  const close = () => {
    if (okToLeave()) onClose()
    else setMount(m => m + 1) // Esc already closed the native dialog — reopen it with the edits intact.
  }
  const goTo = (other: string) => { if (okToLeave()) { onClose(); ui.openTask(other) } }

  const act = async (body: Record<string, unknown>, fallback: string, key: string) => {
    setErr(''); setBusy(key)
    try {
      const r = await api.post<{ message?: string }>('/api/task', { id, ...body })
      ui.toast(humanize(r?.message || fallback, state))
      await qc.invalidateQueries()
      return true
    } catch (e) {
      setErr((e as Error).message)
      return false
    } finally { setBusy(null) }
  }

  const save = async () => {
    if (!v) return
    if (statusChanged && v.status === 'blocked' && !v.blocked_on.trim()) { setErr("Say who it's blocked on and what's needed."); return }
    if (!Object.keys(changes).length && !statusChanged) { ui.toast('Nothing changed'); return }
    if (Object.keys(changes).length && !await act({ action: 'edit', ...changes }, 'Saved', 'save')) return
    if (statusChanged && !await act({ action: 'status', status: v.status, blocked_on: v.blocked_on }, 'Status changed', 'save')) return
    setEdits({})
  }
  const sendFeedback = async () => {
    if (!feedback.trim()) { setErr('Write the feedback first.'); return }
    if (await act({ action: 'feedback', text: feedback }, 'Feedback sent', 'feedback')) setFeedback('')
  }
  const confirmDialog = async () => {
    if (dialog === 'accept') { if (await act({ action: 'accept' }, 'Accepted', 'dialog')) setDialog(null); return }
    if (!note.trim()) { setErr(dialog === 'cut' ? 'Say why it is being cut.' : 'Say what needs to change.'); return }
    const ok = dialog === 'cut'
      ? await act({ action: 'cut', note }, 'Cut', 'dialog')
      : await act({ action: 'changes', text: note }, 'Sent back', 'dialog')
    if (ok) { setDialog(null); setNote('') }
  }

  const writable = can('task')
  const approve = can('approve')
  const closed = t ? t.status === 'done' || t.status === 'cut' : false
  const set = (p: Edits) => { setErr(''); setEdits(e => ({ ...e, ...p })) }
  const members = state.members ?? []
  const ownerOptions = t ? members.filter(m => !m.assistant || m.id === t.owner || state.me?.role === 'owner') : []
  const reviewerOptions = members.filter(m => !m.assistant && m.id !== ownerKey)
  const projectName = t?.project ? (state.projects?.find(p => p.id === t.project)?.name ?? t.project) : ''

  return (
    <>
      <Drawer key={mount} open onClose={close} width={600}
        title={t ? t.title : id}
        sub={<span className="font-mono">{id}</span>}
        footer={t && writable ? <>
          {err && <span role="alert" className="mr-auto self-center text-[12.5px] text-bad">{err}</span>}
          {approve && !closed && (
            <Button variant="ghost" className={cx(!err && 'mr-auto', 'text-bad hover:text-bad')} icon={<Scissors className="size-4" />}
              onClick={() => { setErr(''); setNote(''); setDialog('cut') }}>Cut task</Button>
          )}
          <Button variant="primary" icon={<Check className="size-4" />} loading={busy === 'save'} disabled={!Object.keys(changes).length && !statusChanged}
            onClick={save}>Save changes</Button>
        </> : undefined}>
        {q.isPending ? <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
          : q.isError ? <ErrorNote error={q.error} />
          : t && v && (
            <div className="space-y-6">
              {/* Summary */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={priTone(t.priority)}>{t.priority}</Badge>
                  <Badge tone={STATUS_TONE[t.status] ?? 'neutral'} dot>{STATUS_LABEL[t.status] ?? t.status}</Badge>
                  {t.overdue ? <Badge tone="bad">{dueText(t.due, true)}</Badge>
                    : t.due && !closed ? <Badge>{dueText(t.due)}</Badge> : null}
                  {t.project && (
                    <a href={`#/projects/${t.project}`} onClick={e => { if (okToLeave()) onClose(); else e.preventDefault() }}
                      className="rounded-full border border-line px-2 py-0.5 text-[11.5px] text-muted transition hover:border-line-strong hover:text-ink">
                      # {projectName}
                    </a>
                  )}
                  {t.meta?.rework === 'True' && <Badge tone="warn">Rework requested</Badge>}
                  {t.personal && <Badge tone="info">Personal</Badge>}
                  {t.github && (
                    <a href={t.github} target="_blank" rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11.5px] text-muted transition hover:border-line-strong hover:text-ink">
                      GitHub <ExternalLink className="size-3" />
                    </a>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted">
                  <span className="flex items-center gap-1.5"><Avatar name={name(t.owner)} size={20} /><span className="text-ink">{name(t.owner)}</span> owns it</span>
                  {t.due && <span>Due <span className="font-mono text-[12px] text-ink">{t.due}</span></span>}
                  <span>Reviewer: <span className="text-ink">{name(t.reviewer || ownerKey)}</span></span>
                </div>
              </div>

              {t.status === 'review' && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3">
                  <CircleDot className="size-4 shrink-0 text-warn" />
                  <div className="min-w-0 flex-1 basis-48 space-y-2">
                    <p className="text-[13.5px] font-medium">
                      {reviewStage(t) === 'owner' ? (approve ? 'Ready for your review' : 'Waiting for the founder')
                        : reviewStage(t) === 'manager' ? 'The manager is reviewing it' : 'QA is checking it against Done means'}
                      {reviewRounds(t) > 0 && <span className="ml-1.5 text-[12px] font-normal text-muted" title={`Sent back ${reviewRounds(t)}× by review`}>· round {reviewRounds(t) + 1}</span>}
                    </p>
                    <ReviewStepper stage={reviewStage(t) ?? 'qa'} />
                  </div>
                  {approve && <div className="flex gap-2">
                    <Button size="sm" onClick={() => { setErr(''); setNote(''); setDialog('changes') }}>Request changes</Button>
                    <Button size="sm" variant="ok" icon={<Check className="size-3.5" />} onClick={() => { setErr(''); setDialog('accept') }}>Accept</Button>
                  </div>}
                </div>
              )}
              {t.status === 'blocked' && (
                <div className="flex gap-3 rounded-xl border border-bad/30 bg-bad-soft px-4 py-3 text-[13.5px]">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-bad" />
                  <p><b className="font-semibold">Blocked on</b> {humanize(t.blocked_on, state) || '—'}</p>
                </div>
              )}

              {(!!t.deps?.length || !!t.needed_by?.length) && (
                <div className="space-y-2 text-[13px]">
                  {!!t.deps?.length && <LinkRow label="Depends on" items={t.deps} onOpen={goTo} />}
                  {!!t.needed_by?.length && <LinkRow label="Needed by" items={t.needed_by} onOpen={goTo} />}
                </div>
              )}

              {SECTIONS.map(([k, label]) => t.sections?.[k] ? (
                <Section key={k} title={label}><Markdown src={t.sections[k]!} state={state} small={k === 'Log'} /></Section>
              ) : null)}

              {!!t.history?.length && (
                <Section title="History" sub="Every change, from git">
                  <ul className="divide-y divide-line rounded-xl border border-line">
                    {t.history.map(c => (
                      <li key={c.hash} className="flex items-start gap-2.5 px-3 py-2 text-[12.5px]">
                        <GitCommitHorizontal className="mt-0.5 size-3.5 shrink-0 text-faint" />
                        <span className="min-w-0 flex-1 break-words">{humanize(c.subject, state)}</span>
                        <span className="shrink-0 font-mono text-[11px] text-faint" title={`${c.hash} · ${c.at}`}>{c.at.slice(0, 16).replace('T', ' ')}</span>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              {writable && approve && (
                <Section title="Give feedback" sub="Saved on the task and in their memory, and sent to them now">
                  <Textarea aria-label="Feedback" rows={3} value={feedback} onChange={e => { setErr(''); setFeedback(e.target.value) }}
                    placeholder="What should change or keep going?" />
                  <div className="mt-2">
                    <Button size="sm" icon={<Send className="size-3.5" />} loading={busy === 'feedback'} onClick={sendFeedback}>
                      {t.status === 'review' ? 'Send back with this feedback' : 'Send feedback'}
                    </Button>
                  </div>
                </Section>
              )}

              {writable && (
                <Section title="Details" sub="Done is set by accepting the work above">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="Owner">
                      <Select value={v.owner} onChange={e => set({ owner: e.target.value })}>
                        {!ownerOptions.some(m => m.id === t.owner) && <option value={t.owner}>{name(t.owner)}</option>}
                        {ownerOptions.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </Select>
                    </Field>
                    <Field label="Priority">
                      <Select value={v.priority} onChange={e => set({ priority: e.target.value })}>
                        {((state.priorities as string[] | undefined) ?? ['P0', 'P1', 'P2']).map(p => <option key={p} value={p}>{p}</option>)}
                      </Select>
                    </Field>
                    <Field label="Due">
                      <Input type="date" value={v.due} onChange={e => set({ due: e.target.value })} />
                    </Field>
                  </div>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <Field label="Status">
                      <Select value={v.status} onChange={e => set({ status: e.target.value })}>
                        {['todo', 'doing', 'blocked', 'review'].map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                        {closed && <option value={t.status} disabled>{STATUS_LABEL[t.status]}</option>}
                      </Select>
                    </Field>
                    <Field label="Reviewer" hint="Accepts the work">
                      <Select value={v.reviewer} onChange={e => set({ reviewer: e.target.value })}>
                        <option value={ownerKey}>{state.owner ?? ownerKey}{state.me?.id === ownerKey ? ' (you)' : ''}</option>
                        {reviewerOptions.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </Select>
                    </Field>
                  </div>
                  {v.status === 'blocked' && (
                    <div className="mt-3">
                      <Field label="Blocked on" hint="Who, and the exact thing needed">
                        <Input autoFocus={preset?.status === 'blocked'} value={v.blocked_on} onChange={e => set({ blocked_on: e.target.value })}
                          placeholder="e.g. Marcus — API schema" />
                      </Field>
                    </div>
                  )}
                  <div className="mt-3">
                    <Field label="Depends on" hint="Task ids, separated by commas">
                      <Input className="font-mono" value={v.deps} onChange={e => set({ deps: e.target.value })} placeholder="e.g. T-004, T-007" />
                    </Field>
                  </div>
                </Section>
              )}
            </div>
          )}
      </Drawer>

      <Dialog open={dialog !== null} onClose={() => setDialog(null)}
        title={dialog === 'accept' ? `Accept ${id} as done?` : dialog === 'cut' ? `Cut ${id}?` : `Request changes · ${id}`}
        footer={<>
          <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant={dialog === 'cut' ? 'danger' : dialog === 'accept' ? 'ok' : 'primary'} loading={busy === 'dialog'} onClick={confirmDialog}>
            {dialog === 'accept' ? 'Accept' : dialog === 'cut' ? 'Cut task' : 'Send back'}
          </Button>
        </>}>
        {t && (
          <div className="space-y-3 text-[13.5px]">
            <p className="font-medium">{t.title}</p>
            {dialog === 'accept' && <p className="text-muted">It moves to Done and {name(t.owner)} is told the work was accepted.</p>}
            {dialog === 'changes' && <p className="text-muted">It goes back to {name(t.owner)} as In progress. They're told now and rework it first.</p>}
            {dialog === 'cut' && <p className="text-muted">It leaves the board for good and the reason is logged on the task.</p>}
            {dialog !== 'accept' && (
              <Textarea autoFocus rows={4} aria-label={dialog === 'cut' ? 'Reason' : 'What needs to change'} value={note}
                onChange={e => { setErr(''); setNote(e.target.value) }}
                placeholder={dialog === 'cut' ? 'Why is it being cut?' : 'What needs to change? Be specific — this is saved on the task and in their memory.'} />
            )}
            {err && <p role="alert" className="text-[12.5px] text-bad">{err}</p>}
          </div>
        )}
      </Dialog>
    </>
  )
}

function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-[12px] font-semibold tracking-wide text-muted uppercase">{title}</h3>
        {sub && <span className="text-[12px] text-faint">{sub}</span>}
      </div>
      {children}
    </section>
  )
}

function LinkRow({ label, items, onOpen }: { label: string; items: { id: string; status?: string }[]; onOpen: (id: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="w-24 shrink-0 text-muted">{label}</span>
      {items.map(x => (
        <button key={x.id} type="button" onClick={() => onOpen(x.id)}
          className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-[12px] transition hover:border-line-strong">
          <span className="font-mono">{x.id}</span>
          <Badge tone={STATUS_TONE[x.status ?? ''] ?? 'neutral'} className="px-1.5 py-0">{STATUS_LABEL[x.status ?? ''] ?? x.status ?? '?'}</Badge>
        </button>
      ))}
    </div>
  )
}

const STEP_SHORT: Record<ReviewStage, string> = { qa: 'QA', manager: 'Manager', owner: 'You' }

/** QA → Manager → You, with the current step highlighted (steps before it are passed). */
function ReviewStepper({ stage }: { stage: ReviewStage }) {
  const at = REVIEW_STAGES.indexOf(stage)
  return (
    <ol className="flex flex-wrap items-center gap-1 text-[12px]" aria-label={`Review stage: ${REVIEW_STAGE_LABEL[stage]}`}>
      {REVIEW_STAGES.map((s, i) => (
        <li key={s} className="flex items-center gap-1" aria-current={i === at ? 'step' : undefined}>
          {i > 0 && <span aria-hidden className="text-faint">→</span>}
          <span className={cx('inline-flex items-center gap-1 border px-1.5 py-px',
            i < at ? 'border-ok/40 bg-ok-soft text-ok' : i === at ? 'border-warn bg-surface font-medium text-ink' : 'border-line text-faint')}>
            {i < at && <Check className="size-3" aria-hidden />}
            {STEP_SHORT[s]}
          </span>
        </li>
      ))}
    </ol>
  )
}
