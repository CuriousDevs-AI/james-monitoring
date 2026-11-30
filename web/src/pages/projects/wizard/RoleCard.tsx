// One role in the proposed team: an existing teammate (with live state and a Swap menu) or an editable new hire.
import { Crown, Plus, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { Avatar, Badge, cx, IconButton, Input, Select } from '@/components/ui'
import { SKILLS, splitLines, type HireDraft, type RoleDraft } from '../newProject'

export const NEW_HIRE = '__hire__'

/** Live state (PRODUCT.md §11.1), as /api/team returns it. */
export interface LiveInfo { state: string; detail?: string }
export interface Person { id: string; name: string; role: string; projects: string[]; live?: LiveInfo | null }

const LIVE_LABEL: Record<string, string> = {
  working: 'Working now', idle: 'Idle', waiting_for_you: 'Waiting on you', waiting_for_approval: 'Needs approval',
  blocked: 'Blocked', error: 'Model error', paused: 'Paused',
}
const LIVE_TONE: Record<string, 'accent' | 'neutral' | 'warn' | 'bad'> = {
  working: 'accent', idle: 'neutral', waiting_for_you: 'warn', waiting_for_approval: 'warn', blocked: 'bad', error: 'bad', paused: 'neutral',
}
function LiveBadge({ live }: { live?: LiveInfo | null }) {
  if (!live?.state) return null
  return (
    <span title={live.detail || undefined}>
      <Badge tone={LIVE_TONE[live.state] ?? 'neutral'}>
        <span className={cx('size-1.5 rounded-full bg-current', live.state === 'working' && 'animate-pulse')} aria-hidden />
        {LIVE_LABEL[live.state] ?? live.state}
      </Badge>
    </span>
  )
}

export const roleKey = (r: RoleDraft) => (r.hire ? r.hire.key : r.member)

export function RoleCard({ r, lead, people, onTeam, projectId, autoFocus, onRole, onHire, onSwap, onLead, onRemove }: {
  r: RoleDraft; lead: boolean; people: Person[]; onTeam: Set<string>; projectId?: string; autoFocus?: boolean
  onRole: (role: string) => void; onHire: (p: Partial<HireDraft>) => void; onSwap: (value: string) => void
  onLead: () => void; onRemove: () => void
}) {
  const [whyOpen, setWhyOpen] = useState(false)
  const label = r.role || r.hire?.role || 'this role'
  return (
    <article className={cx('border bg-surface', lead ? 'border-accent' : 'border-line', r.hire && !lead && 'border-dashed border-line-strong')}
      aria-label={`${label}${lead ? ' (lead)' : ''}`}>
      <header className="flex items-start gap-2 border-b border-line px-3.5 pt-2.5 pb-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {lead && <Badge tone="accent"><Crown className="size-3" aria-hidden /> Lead</Badge>}
            {r.hire ? <Badge tone="info">New hire</Badge> : <Badge>Teammate</Badge>}
          </div>
          <input value={r.role} onChange={e => onRole(e.target.value)} maxLength={80}
            aria-label="Role on this project" placeholder={r.hire?.role || 'Role on this project'}
            className="mt-1 w-full border-b border-transparent bg-transparent py-0.5 text-[14px] font-semibold text-ink placeholder:font-normal placeholder:text-faint hover:border-line focus:border-accent focus:outline-none" />
          {r.why && (
            <button type="button" onClick={() => setWhyOpen(o => !o)} aria-expanded={whyOpen}
              className={cx('mt-0.5 block w-full text-left text-[12.5px] leading-snug text-muted hover:text-ink', !whyOpen && 'line-clamp-1')}>
              <span className="font-medium text-ink">Why: </span>{r.why}
            </button>
          )}
        </div>
        <IconButton label={lead ? 'Remove as lead' : 'Make lead'} onClick={onLead} disabled={!roleKey(r)}
          className={cx(lead && 'text-accent hover:text-accent', !roleKey(r) && 'opacity-40')}>
          <Crown className="size-4" />
        </IconButton>
        <IconButton label="Remove role" onClick={onRemove} className="hover:text-bad"><Trash2 className="size-4" /></IconButton>
      </header>
      {r.hire
        ? <HireBody h={r.hire} autoFocus={autoFocus} onChange={onHire} onSwap={onSwap} people={people} onTeam={onTeam} />
        : <MemberBody r={r} people={people} onTeam={onTeam} projectId={projectId} onSwap={onSwap} />}
    </article>
  )
}

function SwapSelect({ value, people, onTeam, onSwap, hire }: {
  value: string; people: Person[]; onTeam: Set<string>; onSwap: (v: string) => void; hire?: boolean
}) {
  return (
    <Select aria-label="Swap person" className="w-full sm:w-[210px]" value={hire ? NEW_HIRE : value} onChange={e => onSwap(e.target.value)}>
      {!hire && !value && <option value="">Pick someone…</option>}
      <optgroup label="Existing teammates">
        {people.map(m => (
          <option key={m.id} value={m.id} disabled={m.id !== value && onTeam.has(m.id)}>
            {m.name} — {m.role}{m.id !== value && onTeam.has(m.id) ? ' (on the team)' : ''}
          </option>
        ))}
      </optgroup>
      <option value={NEW_HIRE}>{hire ? 'New hire' : 'A new hire instead…'}</option>
    </Select>
  )
}

function MemberBody({ r, people, onTeam, projectId, onSwap }: {
  r: RoleDraft; people: Person[]; onTeam: Set<string>; projectId?: string; onSwap: (v: string) => void
}) {
  const p = people.find(x => x.id === r.member)
  const others = (p?.projects ?? []).filter(x => x !== projectId)
  return (
    <div className="flex flex-wrap items-center gap-3 px-3.5 py-3">
      {r.member ? (
        <>
          <Avatar name={p?.name ?? r.member} size={32} />
          <div className="min-w-[140px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13.5px] font-medium">{p?.name ?? r.member}</span>
              <LiveBadge live={p?.live} />
            </div>
            <div className="text-[12px] text-muted">
              {p ? p.role : 'No longer on the team — swap them out'}
              {p && <> · {others.length ? `also on ${others.length} ${others.length === 1 ? 'project' : 'projects'}` : 'on no other projects'}</>}
            </div>
          </div>
        </>
      ) : (
        <p className="min-w-[140px] flex-1 text-[13px] text-warn">No one picked for this role yet.</p>
      )}
      <SwapSelect value={r.member} people={people} onTeam={onTeam} onSwap={onSwap} />
    </div>
  )
}

function HireBody({ h, autoFocus, onChange, onSwap, people, onTeam }: {
  h: HireDraft; autoFocus?: boolean; onChange: (p: Partial<HireDraft>) => void; onSwap: (v: string) => void
  people: Person[]; onTeam: Set<string>
}) {
  const [adding, setAdding] = useState('')
  const resp = splitLines(h.responsibilities)
  const setResp = (xs: string[]) => onChange({ responsibilities: xs.join('\n') })
  const add = () => { const t = adding.trim(); if (t) { setResp([...resp, t]); setAdding('') } }
  const unknown = h.skills.filter(s => !(s in SKILLS))
  const toggle = (s: string) => onChange({ skills: h.skills.includes(s) ? h.skills.filter(x => x !== s) : [...h.skills, s] })
  return (
    <div className="space-y-3 px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <Avatar name={h.name || '?'} size={32} />
        <div className="grid min-w-[180px] flex-1 gap-2 sm:grid-cols-2">
          <Input autoFocus={autoFocus} value={h.name} onChange={e => onChange({ name: e.target.value })} maxLength={40}
            aria-label="New hire's name" placeholder="Name them, e.g. Maya" className={cx(!h.name.trim() && 'border-warn/60')} />
          <Input value={h.role} onChange={e => onChange({ role: e.target.value })} maxLength={80}
            aria-label="Job title" placeholder="Job title, e.g. Frontend engineer" className={cx(!h.role.trim() && 'border-warn/60')} />
        </div>
        <SwapSelect value="" hire people={people} onTeam={onTeam} onSwap={onSwap} />
      </div>

      <div className="space-y-1">
        <span className="text-[12px] font-medium">Mission</span>
        <Input value={h.mission} onChange={e => onChange({ mission: e.target.value })} maxLength={400}
          aria-label="Mission" placeholder="One sentence: why this person exists" />
      </div>

      <div className="space-y-1.5">
        <span className="text-[12px] font-medium">Responsibilities</span>
        {resp.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {resp.map((x, i) => (
              <li key={`${i}-${x}`} className="inline-flex max-w-full items-center gap-1 border border-line bg-sunken/60 py-0.5 pr-0.5 pl-2 text-[12px]">
                <span className="min-w-0 break-words">{x}</span>
                <button type="button" aria-label={`Remove “${x}”`} onClick={() => setResp(resp.filter((_, j) => j !== i))}
                  className="inline-flex size-5 shrink-0 items-center justify-center text-muted hover:bg-sunken hover:text-bad">
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-1.5">
          <Input value={adding} onChange={e => setAdding(e.target.value)} maxLength={200} aria-label="Add a responsibility"
            placeholder="Add a responsibility and press Enter"
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
          <IconButton label="Add responsibility" onClick={add} className="h-9 w-9 shrink-0 border border-line"><Plus className="size-4" /></IconButton>
        </div>
      </div>

      <div className="space-y-1.5">
        <span className="text-[12px] font-medium">Skills</span>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(SKILLS).map(([k, text]) => {
            const on = h.skills.includes(k)
            return (
              <button type="button" key={k} aria-pressed={on} onClick={() => toggle(k)}
                className={cx('border px-2 py-0.5 text-[12px] transition',
                  on ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-surface text-muted hover:border-line-strong hover:text-ink')}>
                {text}
              </button>
            )
          })}
        </div>
        {unknown.length > 0 && (
          <p className="text-[12px] text-muted">
            Suggested but not a Studio skill (dropped when hired): {unknown.join(', ')}{' '}
            <button type="button" className="underline hover:text-ink" onClick={() => onChange({ skills: h.skills.filter(s => s in SKILLS) })}>Remove</button>
          </p>
        )}
      </div>
      <p className="text-[12px] text-faint">Hired only when you approve the start.</p>
    </div>
  )
}
