import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Check, Inbox, MessageSquareText, Send } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useBlocker } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, Card, CardHeader, cx, Dialog, ErrorNote, Field, Input, PageHeader, Spinner, Textarea } from '@/components/ui'
import { errMsg, type ProjectDetail } from './shared'
import { TeamStep } from './TeamStep'
import { BriefInterview } from './wizard/BriefInterview'
import { RepoStep, repoStepProblem, useGithubOwner, useGithubStatus } from './wizard/RepoStep'
import {
  BRIEF_FIELDS, briefPayload, briefProblems, clearStored, emptyDraft, hasContent, loadStored, parseAskDetails, parseBriefDoc,
  repoFrom, repoPayload, saveStored, slugify, teamPayload, teamProblem, uid, type RoleDraft, type WizardDraft,
} from './newProject'

const STEPS = ['Brief', 'Repository', 'Team', 'Review & send'] as const

interface StartPayload {
  project: string; lead?: string; members?: string[]
  repo?: { mode: 'create' | 'existing' | 'none'; name?: string; url?: string }   // 'none' only on old requests
  hires?: { key: string; name: string; role: string; mission?: string; responsibilities?: string[]; skills?: string[] }[]
}
interface AskRow { id: string; kind: string; status: string; details: string; summary: string; payload?: StartPayload }

/** Rebuild a proposed project's draft from the server: project, its brief.md and the pending start request. */
async function loadFromServer(pid: string): Promise<WizardDraft> {
  const p = await api.get<ProjectDetail>('/api/project', { id: pid })
  if ((p.status || 'active') !== 'proposed') throw new Error('This project has already started — change it from its own page.')
  const d = emptyDraft(pid)
  try {
    const doc = await api.get<{ text: string }>('/api/doc', { path: `projects/${pid}/brief.md` })
    Object.assign(d.brief, parseBriefDoc(doc.text))
  } catch {
    d.brief.outcome = p.description ?? ''
  }
  d.brief.name = p.name
  d.roles = (p.members ?? []).map(m => ({ uid: uid(), role: p.people?.find(x => x.id === m)?.role ?? '', why: '', member: m, hire: null }))
  d.lead = p.lead ?? ''
  try {
    const asks = await api.get<AskRow[]>('/api/asks')
    const ask = asks.find(a => a.kind === 'start_project' && a.status === 'pending'
      && (a.payload?.project === p.id || a.details.includes(`**${p.name}**`)))
    const pl = ask?.payload
    if (pl && pl.project === p.id) {
      // exact plan saved with the request
      if (pl.repo) d.repo = repoFrom(pl.repo)
      const hires: RoleDraft[] = (pl.hires ?? []).map(h => ({ uid: uid(), role: h.role, why: '', member: '', hire: {
        key: h.key, name: h.name, role: h.role, mission: h.mission ?? '',
        responsibilities: (h.responsibilities ?? []).join('\n'), skills: h.skills ?? [] } }))
      d.roles = [...d.roles, ...hires]
      if (pl.lead) d.lead = pl.lead
    } else if (ask) {
      const x = parseAskDetails(ask.details, d.roles)
      if (x.repo) d.repo = x.repo
      d.roles = [...d.roles, ...x.hires]
      if (x.lead && !d.lead && x.hires.some(r => r.hire?.key === x.lead)) d.lead = x.lead
    }
  } catch { /* the request text is a best-effort extra */ }
  return d
}

export function NewProjectWizard({ editId, onExit, onSent }: { editId?: string; onExit: () => void; onSent: (id: string) => void }) {
  const [d, setD] = useState<WizardDraft | null>(null)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    let live = true
    setD(null); setLoadError('')
    const stored = loadStored()
    if (!editId) { setD(stored && !stored.id ? stored : emptyDraft()); return }
    if (stored?.id === editId) { setD(stored); return }
    loadFromServer(editId).then(x => { if (live) setD(x) }, e => { if (live) setLoadError(errMsg(e)) })
    return () => { live = false }
  }, [editId])

  if (loadError) {
    return (
      <div className="mx-auto max-w-[920px] px-4 py-7 sm:px-8">
        <PageHeader title="Edit draft" />
        <ErrorNote error={`That draft couldn't be opened: ${loadError}`} />
        <Button className="mt-4" icon={<ArrowLeft className="size-4" />} onClick={onExit}>Back to projects</Button>
      </div>
    )
  }
  if (!d) return <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
  return <Wizard initial={d} onExit={onExit} onSent={onSent} />
}

function Wizard({ initial, onExit, onSent }: { initial: WizardDraft; onExit: () => void; onSent: (id: string) => void }) {
  const ui = useUI()
  const qc = useQueryClient()
  const [d, setD] = useState<WizardDraft>(initial)
  const [showErrors, setShowErrors] = useState(false)
  const [sendError, setSendError] = useState('')
  const [helpOpen, setHelpOpen] = useState(false)
  const gh = useGithubStatus()
  const leaving = useRef(false)
  const top = useRef<HTMLDivElement>(null)

  useEffect(() => { if (!leaving.current) saveStored(d) }, [d])

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (leaving.current || !hasContent(d)) return false
    const staying = nextLocation.pathname === currentLocation.pathname && new URLSearchParams(nextLocation.search).get('new') === '1'
    return !staying
  })

  const update = (fn: (x: WizardDraft) => WizardDraft) => setD(x => fn(x))
  const setBrief = (k: keyof WizardDraft['brief'], v: string) => update(x => ({ ...x, brief: { ...x.brief, [k]: v } }))
  const setRepo = (p: Partial<WizardDraft['repo']>) => update(x => ({ ...x, repo: { ...x.repo, ...p } }))

  const problems = [
    briefProblems(d.brief).length ? `The brief still needs: ${briefProblems(d.brief).join(', ')}.` : '',
    repoStepProblem(d.repo, gh),
    teamProblem(d.roles),
    '',
  ]
  const reachable = (i: number) => problems.slice(0, i).every(p => !p)
  const goto = (i: number) => {
    setShowErrors(false)
    setSendError('')
    update(x => ({ ...x, step: i }))
    top.current?.scrollIntoView({ block: 'start' })
  }
  const next = () => {
    if (problems[d.step]) { setShowErrors(true); return }
    if (d.step === 0 && d.repo.mode === 'create' && !d.repo.name) setRepo({ name: slugify(d.brief.name) })
    goto(d.step + 1)
  }

  const send = useMutation({
    mutationFn: () => api.post<{ id: string; ask: string }>('/api/project/draft', {
      ...(d.id ? { id: d.id } : {}), brief: briefPayload(d.brief), repo: repoPayload(d.repo, d.brief.name),
      team: teamPayload(d.roles, d.lead),
    }),
    onSuccess: r => {
      leaving.current = true
      clearStored()
      qc.invalidateQueries()
      ui.toast('Waiting for your approval in Inbox')
      onSent(r.id)
    },
    onError: e => setSendError(errMsg(e)),
  })

  const leave = (discard: boolean) => {
    leaving.current = true
    if (discard) clearStored()
    if (blocker.state === 'blocked') blocker.proceed()
    else onExit()
  }

  return (
    <div ref={top} className="mx-auto max-w-[920px] scroll-mt-4 px-4 py-7 sm:px-8">
      <button onClick={onExit} className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-ink">
        <ArrowLeft className="size-3.5" /> Projects
      </button>
      <PageHeader title={d.id ? `Edit draft — ${initial.brief.name}` : 'New project'}
        sub="Nothing is created, cloned or hired until you approve the start in Inbox. Your draft is saved on this device as you type." />

      <ol className="mb-6 grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4" aria-label="Steps">
        {STEPS.map((s, i) => {
          const done = i < d.step
          const current = i === d.step
          const can = reachable(i)
          return (
            <li key={s} className="bg-surface">
              <button type="button" disabled={!can || current} onClick={() => goto(i)} aria-current={current ? 'step' : undefined}
                className={cx('flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] transition enabled:hover:bg-sunken',
                  current ? 'font-semibold text-ink' : can ? 'text-muted' : 'text-faint', current && 'shadow-[inset_0_-2px_0_var(--color-accent)]')}>
                <span className={cx('flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] tabular-nums',
                  current ? 'border-accent bg-accent text-accent-ink' : done ? 'border-ok bg-ok-soft text-ok' : 'border-line')}>
                  {done ? <Check className="size-3" /> : i + 1}
                </span>
                <span className="truncate">{s}</span>
              </button>
            </li>
          )
        })}
      </ol>

      {d.step === 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 border border-line bg-sunken/50 px-3.5 py-2.5">
            <p className="min-w-0 flex-1 text-[13px] text-muted">Not sure what to write? James can interview you and suggest text for each field.</p>
            <Button size="sm" icon={<MessageSquareText className="size-4" />} onClick={() => setHelpOpen(true)}>Help me write it</Button>
          </div>
          <BriefInterview open={helpOpen} onClose={() => setHelpOpen(false)} brief={d.brief} setBrief={setBrief} />
          <Field label="Project name *" error={showErrors && !d.brief.name.trim() ? 'Give the project a name.' : undefined}>
            <Input autoFocus value={d.brief.name} maxLength={120} onChange={e => setBrief('name', e.target.value)} placeholder="e.g. Beta landing page" />
          </Field>
          {BRIEF_FIELDS.map(f => {
            const missing = showErrors && f.required && !d.brief[f.key].trim()
            return (
              <Field key={f.key} label={f.label + (f.required ? ' *' : '')} error={missing ? `${f.label} is required.` : undefined}
                hint={<>{f.hint && <span className="block">{f.hint}</span>}<span className="block text-faint">e.g. {f.example}</span></>}>
                <Textarea rows={f.rows} maxLength={6000} value={d.brief[f.key]} onChange={e => setBrief(f.key, e.target.value)} />
              </Field>
            )
          })}
        </div>
      )}

      {d.step === 1 && <RepoStep d={d} setRepo={setRepo} showErrors={showErrors} />}

      {d.step === 2 && (
        <>
          <TeamStep d={d} update={update} goBrief={() => goto(0)} />
          {showErrors && problems[2] && <div className="mt-4"><ErrorNote error={problems[2]} /></div>}
        </>
      )}

      {d.step === 3 && <Review d={d} goto={goto} />}

      {showErrors && problems[d.step] && d.step !== 2 && <div className="mt-4"><ErrorNote error={problems[d.step]} /></div>}
      {sendError && <div className="mt-4"><ErrorNote error={sendError} /></div>}

      <div className="sticky bottom-0 z-10 mt-6 -mx-4 flex flex-wrap items-center gap-2 border-t border-line bg-canvas px-4 py-3 sm:-mx-8 sm:px-8">
        <Button variant="ghost" onClick={onExit}>Cancel</Button>
        <span className="flex-1" />
        {d.step > 0 && <Button icon={<ArrowLeft className="size-4" />} onClick={() => goto(d.step - 1)}>Back</Button>}
        {d.step < STEPS.length - 1 ? (
          <Button variant="primary" onClick={next}>Next <ArrowRight className="size-4" /></Button>
        ) : (
          <Button variant="primary" icon={<Send className="size-4" />} loading={send.isPending}
            disabled={problems.some(Boolean)} onClick={() => { setSendError(''); send.mutate() }}>
            Send for approval
          </Button>
        )}
      </div>

      <Dialog open={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title="Leave the new project?"
        footer={<>
          <Button variant="ghost" onClick={() => blocker.reset?.()}>Stay</Button>
          <Button variant="danger" onClick={() => leave(true)}>Discard draft</Button>
          <Button variant="primary" onClick={() => leave(false)}>Keep draft and leave</Button>
        </>}>
        <p className="text-[13.5px] leading-relaxed">
          It hasn't been sent for approval. Keep the draft on this device to finish it later from <b>New project</b>
          {d.id ? ' or Edit draft' : ''}, or discard it.
        </p>
      </Dialog>
    </div>
  )
}

function Review({ d, goto }: { d: WizardDraft; goto: (i: number) => void }) {
  const { name } = useSession()
  const gh = useGithubStatus()
  const owner = useGithubOwner()
  const team = teamPayload(d.roles, d.lead)
  const repo = repoPayload(d.repo, d.brief.name)
  const leadName = !team.lead ? 'No lead (the manager answers)'
    : team.members.includes(team.lead) ? name(team.lead)
      : `${team.hires.find(h => h.key === team.lead)?.name ?? team.lead} (new hire)`
  const edit = (i: number) => <Button size="sm" variant="ghost" onClick={() => goto(i)}>Edit</Button>
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title={`Brief — ${d.brief.name}`} action={edit(0)} />
        <dl className="divide-y divide-line">
          {BRIEF_FIELDS.filter(f => d.brief[f.key].trim()).map(f => (
            <div key={f.key} className="grid gap-1 px-3.5 py-2.5 sm:grid-cols-[160px_minmax(0,1fr)] sm:gap-4">
              <dt className="text-[12px] font-medium text-muted">{f.label}</dt>
              <dd className="text-[13px] leading-relaxed break-words whitespace-pre-wrap">{d.brief[f.key].trim()}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card>
        <CardHeader title="Repository" action={edit(1)} />
        <p className="px-3.5 py-3 text-[13px]">
          {repo.mode === 'create' && <>Create a private GitHub repo{' '}
            <b className="font-mono break-all">{(owner || gh.data?.login) ? `${owner || gh.data?.login}/` : ''}{repo.name}</b></>}
          {repo.mode === 'existing' && <>Clone <b className="font-mono break-all">{repo.url}</b></>}
        </p>
        <p className="border-t border-line px-3.5 py-2 text-[12px] text-muted">
          The brief, plan and tasks are kept in <code className="font-mono">.foundry/</code> in this repo and committed as work happens.
        </p>
      </Card>
      <Card>
        <CardHeader title="Team" sub={`${team.members.length} existing · ${team.hires.length} new ${team.hires.length === 1 ? 'hire' : 'hires'}`} action={edit(2)} />
        <ul className="divide-y divide-line">
          {d.roles.map(r => (
            <li key={r.uid} className="flex items-center gap-3 px-3.5 py-2.5">
              <Avatar name={r.hire ? r.hire.name || '?' : name(r.member)} size={26} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{r.hire ? r.hire.name : name(r.member)}</div>
                <div className="truncate text-[12px] text-muted">{r.role || r.hire?.role}</div>
              </div>
              {r.hire ? <Badge tone="accent">New hire</Badge> : <Badge>Existing</Badge>}
              {((r.hire && r.hire.key === team.lead) || (!r.hire && r.member === team.lead)) && <Badge tone="info">Lead</Badge>}
            </li>
          ))}
        </ul>
        <p className="border-t border-line px-3.5 py-2.5 text-[12.5px] text-muted">Lead: <span className="text-ink">{leadName}</span></p>
      </Card>
      {d.questions.length > 0 && (
        <div className="border border-warn/35 bg-warn-soft px-4 py-3 text-[13px]">
          <b className="text-warn">The planner still had questions:</b>
          <ul className="mt-1 list-disc space-y-0.5 pl-6">{d.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </div>
      )}
      <div className="flex items-start gap-3 border border-line bg-sunken/50 px-4 py-3 text-[13px]">
        <Inbox className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
        <p>
          Sending creates a <b>Start project</b> request in your Inbox. When you approve it: new hires are hired, the team is put on the
          project, the repository is prepared, and the planner drafts the first tasks for your review. Until then nothing happens.
        </p>
      </div>
    </div>
  )
}
