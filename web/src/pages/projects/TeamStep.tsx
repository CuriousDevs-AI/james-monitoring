// Team step of the New project wizard: let the planner propose a team, or build it by hand, then shape it as an org chart.
import { useQuery } from '@tanstack/react-query'
import { Crown, HelpCircle, PenLine, RefreshCw, RotateCcw, Sparkles, Users, Wrench } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, cx, Dialog, ErrorNote, Textarea } from '@/components/ui'
import { modelLabel } from './shared'
import {
  blankHire, briefPayload, hireFromTemplate, rolesFromProposal, uid, type HireDraft, type Proposal, type RoleDraft, type WizardDraft,
} from './newProject'
import { AddRoleMenu } from './wizard/AddRoleMenu'
import { ProposalProgress } from './wizard/ProposalProgress'
import { NEW_HIRE, RoleCard, roleKey, type LiveInfo, type Person } from './wizard/RoleCard'
import { useProposal } from './wizard/useProposal'

interface TeamRow { id: string; projects?: string[]; live?: LiveInfo | null }

export function TeamStep({ d, update, goBrief }: {
  d: WizardDraft; update: (fn: (d: WizardDraft) => WizardDraft) => void; goBrief: () => void
}) {
  const { state, name } = useSession()
  const ui = useUI()
  const [consent, setConsent] = useState(!!d.proposedBy)
  const [consentError, setConsentError] = useState(false)
  const [focusUid, setFocusUid] = useState('')
  const [showInstr, setShowInstr] = useState(false)
  const [confirm, setConfirm] = useState<'' | 'regenerate' | 'reset'>('')
  const path = d.teamPath ?? (d.roles.length && !d.proposedBy ? 'manual' : 'ai')
  const instructions = d.instructions ?? ''

  const team = useQuery({ queryKey: ['team'], queryFn: () => api.get<{ members?: TeamRow[] }>('/api/team') })
  const people: Person[] = useMemo(() => {
    const extra = new Map((team.data?.members ?? []).map(m => [m.id, m]))
    return (state.members ?? []).filter(m => !m.assistant).map(m => ({
      id: m.id, name: m.name, role: m.role,
      projects: extra.get(m.id)?.projects ?? (Array.isArray(m.projects) ? (m.projects as string[]) : []),
      live: extra.get(m.id)?.live ?? null,
    }))
  }, [state.members, team.data])

  const proposal = useProposal((p: Proposal) => {
    const roles = rolesFromProposal(p)
    update(x => ({ ...x, roles, lead: p.lead, questions: p.questions ?? [], proposedBy: { model: p.model, planner: p.planner }, teamPath: 'ai' }))
    ui.toast(roles.length ? `The planner proposed ${roles.length} ${roles.length === 1 ? 'role' : 'roles'} — shape them below` : 'The planner proposed no roles — add them below')
  })
  const run = () => {
    if (!consent) { setConsentError(true); return }
    setConsentError(false)
    proposal.start({ consent: true, brief: briefPayload(d.brief), instructions: instructions.trim() })
  }

  /* ---------- team edits ---------- */
  const setPath = (p: 'ai' | 'manual') => { proposal.clearError(); update(x => ({ ...x, teamPath: p })) }
  const setRoles = (fn: (r: RoleDraft[]) => RoleDraft[]) => update(x => {
    const roles = fn(x.roles)
    const valid = new Set(roles.map(roleKey).filter(Boolean))
    return { ...x, roles, lead: valid.has(x.lead) ? x.lead : '' }
  })
  const patch = (u: string, p: Partial<RoleDraft>) => setRoles(rs => rs.map(r => r.uid === u ? { ...r, ...p } : r))
  const patchHire = (u: string, p: Partial<HireDraft>) => setRoles(rs => rs.map(r => r.uid === u && r.hire ? { ...r, hire: { ...r.hire, ...p } } : r))
  const swap = (r: RoleDraft, value: string) => {
    if (value === NEW_HIRE && !r.hire) setFocusUid(r.uid)
    swapIn(r, value)
  }
  const swapIn = (r: RoleDraft, value: string) => update(x => {
    const old = roleKey(r)
    const roles = x.roles.map(y => {
      if (y.uid !== r.uid) return y
      if (value === NEW_HIRE) return y.hire ? y : { ...y, member: '', hire: blankHire(x.roles, y.role) }
      return { ...y, member: value, hire: null }
    })
    const now = roleKey(roles.find(y => y.uid === r.uid)!)
    const lead = x.lead && x.lead === old ? now : x.lead
    const valid = new Set(roles.map(roleKey).filter(Boolean))
    return { ...x, roles, lead: valid.has(lead) ? lead : '' }
  })
  const addRole = (r: RoleDraft) => { setFocusUid(r.hire ? r.uid : ''); setRoles(rs => [...rs, r]) }
  const addMember = (id: string) => {
    const m = people.find(x => x.id === id)
    addRole({ uid: uid(), role: m?.role ?? '', why: '', member: id, hire: null })
  }
  const toggleLead = (r: RoleDraft) => update(x => ({ ...x, lead: x.lead === roleKey(r) ? '' : roleKey(r) }))
  const reset = () => update(x => ({ ...x, roles: [], lead: '', questions: [], proposedBy: undefined }))

  /* ---------- derived ---------- */
  const onTeam = new Set(d.roles.filter(r => !r.hire && r.member).map(r => r.member))
  const hires = d.roles.filter(r => r.hire).length
  const headcount = onTeam.size + hires
  const leadRole = d.lead ? d.roles.find(r => roleKey(r) === d.lead) : undefined
  const leadName = leadRole ? (leadRole.hire ? leadRole.hire.name || 'unnamed new hire' : name(leadRole.member)) : ''
  const rest = d.roles.filter(r => r !== leadRole)
  const showAiPanel = path === 'ai' && (proposal.running || !!proposal.error || !d.roles.length || !d.proposedBy)

  const card = (r: RoleDraft) => (
    <RoleCard key={r.uid} r={r} lead={r === leadRole} people={people} onTeam={onTeam} projectId={d.id} autoFocus={focusUid === r.uid}
      onRole={role => patch(r.uid, { role })} onHire={p => patchHire(r.uid, p)} onSwap={v => swap(r, v)}
      onLead={() => toggleLead(r)} onRemove={() => setRoles(rs => rs.filter(x => x.uid !== r.uid))} />
  )
  const addMenu = (variant?: 'primary' | 'secondary') => (
    <AddRoleMenu people={people} onTeam={onTeam} variant={variant} onMember={addMember}
      onHire={() => addRole({ uid: uid(), role: '', why: '', member: '', hire: blankHire(d.roles) })}
      onTemplate={t => addRole({ uid: uid(), role: t.role, why: '', member: '', hire: hireFromTemplate(d.roles, t) })} />
  )
  const instrBox = (
    <div className="space-y-1">
      <label htmlFor="planner-instr" className="text-[12px] font-medium">Anything the planner should know? <span className="font-normal text-muted">(optional)</span></label>
      <Textarea id="planner-instr" rows={2} maxLength={1000} value={instructions}
        onChange={e => update(x => ({ ...x, instructions: e.target.value }))}
        placeholder="e.g. keep it to 2 people · we need a designer · Alex should lead" />
    </div>
  )

  return (
    <div className="space-y-5">
      {/* two paths */}
      <div className="grid gap-px border border-line bg-line sm:grid-cols-2" role="radiogroup" aria-label="How to build the team">
        <PathTile on={path === 'ai'} onPick={() => setPath('ai')} icon={<Sparkles />} title="Let AI build the team"
          badge={<Badge tone="accent">Recommended</Badge>}
          sub="The planner reads the brief and suggests the smallest team: your teammates first, new hires only for missing skills." />
        <PathTile on={path === 'manual'} onPick={() => setPath('manual')} icon={<Wrench />} title="Build it yourself"
          sub="Pick teammates, add new hires or start from Studio templates." />
      </div>

      {showAiPanel && (
        proposal.running ? <ProposalProgress elapsed={proposal.elapsed} onCancel={proposal.cancel} /> : (
          <div className="space-y-3 border border-line bg-surface px-3.5 py-3.5">
            {instrBox}
            <label className={cx('flex items-start gap-2.5 border px-3 py-2.5 text-[13px]', consentError ? 'border-bad/50 bg-bad-soft' : 'border-line bg-sunken/50')}>
              <input type="checkbox" className="mt-0.5 accent-accent" checked={consent}
                onChange={e => { setConsent(e.target.checked); setConsentError(false) }} />
              <span>The planner model reads this brief and the list of current teammates.
                <span className="text-muted"> The provider’s billing and data policies apply. Nothing is created or hired.</span></span>
            </label>
            {consentError && <p className="text-[12.5px] text-bad">Tick the box first: the planner model reads this brief.</p>}
            {proposal.error && (
              <div className="space-y-2">
                <ErrorNote error={`The planner couldn’t propose a team: ${proposal.error}`} />
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" icon={<RefreshCw className="size-3.5" />} onClick={run}>Try again</Button>
                  <Button size="sm" icon={<Wrench className="size-3.5" />} onClick={() => setPath('manual')}>Build it yourself</Button>
                </div>
              </div>
            )}
            {!proposal.error && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" icon={<Sparkles className="size-4" />} onClick={run}>
                  {d.roles.length ? `Build my team (replaces the ${d.roles.length} below)` : 'Build my team'}
                </Button>
                <span className="text-[12px] text-muted">Takes 30–90 seconds on local models.</span>
              </div>
            )}
          </div>
        )
      )}

      {d.questions.length > 0 && !proposal.running && (
        <div className="border border-warn/50 border-l-4 border-l-warn bg-warn-soft px-4 py-3.5 text-[13px]">
          <div className="flex flex-wrap items-start gap-2">
            <HelpCircle className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
            <div className="min-w-0 flex-1">
              <b className="block text-[14px] text-ink">The planner has {d.questions.length === 1 ? 'a question' : `${d.questions.length} questions`}</b>
              <p className="text-[12.5px] text-muted">Answer in the brief, then regenerate — or carry on if they don’t matter.</p>
            </div>
            <Button size="sm" variant="primary" icon={<PenLine className="size-3.5" />} onClick={goBrief}>Answer in the brief</Button>
          </div>
          <ol className="mt-2.5 list-decimal space-y-1 pl-12 text-ink">{d.questions.map((q, i) => <li key={i}>{q}</li>)}</ol>
        </div>
      )}

      {!proposal.running && d.roles.length > 0 && (
        <section className="space-y-3" aria-label="Team">
          <div className="border border-line bg-surface">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5 text-[13px]">
              <Users className="size-4 text-muted" aria-hidden />
              <p className="min-w-0 flex-1">
                <b className="tabular-nums">{headcount} {headcount === 1 ? 'person' : 'people'}</b>
                <span className="text-muted"> · </span><span className="tabular-nums">{onTeam.size}</span> existing
                <span className="text-muted"> · </span><span className="tabular-nums">{hires}</span> new {hires === 1 ? 'hire' : 'hires'}
                <span className="text-muted"> · lead: </span>{leadName ? <b>{leadName}</b> : <span className="text-muted">none</span>}
              </p>
              {d.proposedBy && (
                <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => setConfirm('regenerate')}>Regenerate</Button>
              )}
              <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => setConfirm('reset')}>Start over</Button>
            </div>
            {d.proposedBy && (
              <div className="border-t border-line px-3.5 py-2 text-[12px] text-muted">
                Proposed by {name(d.proposedBy.planner)} using <span className="font-medium text-ink">{modelLabel(d.proposedBy.model)}</span>.{' '}
                <button type="button" className="text-accent hover:underline" aria-expanded={showInstr} onClick={() => setShowInstr(s => !s)}>
                  {showInstr ? 'Hide planner instructions' : instructions.trim() ? 'Edit planner instructions' : 'Add planner instructions'}
                </button>
                {showInstr && <div className="mt-2">{instrBox}</div>}
              </div>
            )}
          </div>

          {/* org chart: lead on top, the rest hanging off it */}
          {leadRole ? card(leadRole) : (
            <div className="flex items-start gap-2.5 border border-dashed border-line-strong bg-sunken/40 px-3.5 py-3 text-[13px]">
              <Crown className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
              <p><b>No lead yet.</b> <span className="text-muted">The manager plans and answers for this project. Use the crown on a card to make someone lead.</span></p>
            </div>
          )}
          {rest.length > 0 && (
            <div className="ml-3 space-y-3 border-l border-line-strong pl-3 sm:ml-6 sm:pl-4">
              {rest.map(r => (
                <div key={r.uid} className="relative before:absolute before:top-7 before:-left-3 before:w-3 before:border-t before:border-line-strong sm:before:-left-4 sm:before:w-4">
                  {card(r)}
                </div>
              ))}
            </div>
          )}
          <div>{addMenu()}</div>
        </section>
      )}

      {!proposal.running && d.roles.length === 0 && path === 'manual' && (
        <div className="flex flex-col items-center gap-3 border border-dashed border-line-strong bg-surface px-4 py-10 text-center">
          <Users className="size-6 text-faint" aria-hidden />
          <div>
            <p className="text-[14px] font-medium">No one on the team yet</p>
            <p className="text-[12.5px] text-muted">Add your teammates, a new hire, or start from a Studio template. Then pick a lead.</p>
          </div>
          {addMenu('primary')}
        </div>
      )}

      <Dialog open={!!confirm} onClose={() => setConfirm('')}
        title={confirm === 'reset' ? 'Start the team over?' : 'Regenerate the team?'}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirm('')}>Keep this team</Button>
          {confirm === 'reset'
            ? <Button variant="danger" onClick={() => { setConfirm(''); reset() }}>Clear the team</Button>
            : <Button variant="primary" icon={<Sparkles className="size-4" />} onClick={() => { setConfirm(''); run() }}>Regenerate</Button>}
        </>}>
        <p className="text-[13.5px] leading-relaxed">
          {confirm === 'reset'
            ? `All ${d.roles.length} roles, the lead and the planner’s questions are removed. The brief is kept.`
            : `The planner drafts a new team${instructions.trim() ? ' using your instructions' : ''}. It replaces the ${d.roles.length} roles below, including your edits.`}
        </p>
      </Dialog>
    </div>
  )
}

function PathTile({ on, onPick, icon, title, sub, badge }: {
  on: boolean; onPick: () => void; icon: ReactNode; title: string; sub: string; badge?: ReactNode
}) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick}
      className={cx('flex items-start gap-3 px-3.5 py-3 text-left transition',
        on ? 'bg-surface shadow-[inset_0_-2px_0_var(--color-accent)]' : 'bg-sunken/60 hover:bg-surface')}>
      <span className={cx('mt-0.5 [&>svg]:size-5', on ? 'text-accent' : 'text-muted')}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">{title}{badge}</span>
        <span className="mt-0.5 block text-[12.5px] leading-snug text-muted">{sub}</span>
      </span>
    </button>
  )
}
