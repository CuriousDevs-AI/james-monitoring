// Company and Permissions tabs — both edit the shared draft, saved by the page's Save bar.
import { Bot, Building2, Clock, FolderGit2, Plus, Workflow, X } from 'lucide-react'
import { useState } from 'react'
import { useSession } from '@/lib/session'
import { Button, Card, CardHeader, Field, Input, Select } from '@/components/ui'
import { DAYS, draftError, formatWorkingHours, parseWorkingHours, type Draft, type SetDraft, type WorkingHours } from './draft'
import { Checkbox } from './bits'
import { AlertsCard } from './AlertsCard'

export function CompanyTab({ draft, set, customCommand, alertChannels }:
  { draft: Draft; set: SetDraft; customCommand: string[]; alertChannels?: { telegram?: boolean; slack?: boolean; quiet_hours?: string[] } }) {
  const { state } = useSession()
  const [time, setTime] = useState('')
  const addSession = () => {
    if (!time) return
    set(d => ({ work_sessions: [...new Set([...d.work_sessions, time])].sort() }))
    setTime('')
  }
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader icon={<Building2 />} title="Company" />
        <div className="grid gap-4 px-5 pb-5 sm:grid-cols-3">
          <Field label="Name"><Input value={draft.company} onChange={e => set({ company: e.target.value })} /></Field>
          <Field label="Owner"><Input value={draft.owner_name} onChange={e => set({ owner_name: e.target.value })} /></Field>
          <Field label="Timezone" hint="e.g. Asia/Kolkata"><Input value={draft.timezone} onChange={e => set({ timezone: e.target.value })} /></Field>
        </div>
        <div className="grid gap-4 border-t border-line px-5 py-4 sm:grid-cols-2">
          <Field label="Your git name" hint="Team commits and pull requests are made in your name.">
            <Input value={draft.git_name} onChange={e => set({ git_name: e.target.value })} autoComplete="name" />
          </Field>
          <Field label="Your git email">
            <Input type="email" value={draft.git_email} onChange={e => set({ git_email: e.target.value })} autoComplete="email" />
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<Clock />} title="Schedule & budget" />
        <div className="grid gap-4 px-5 pb-4 sm:grid-cols-2">
          <Field label="Daily report" hint="When the day's status report is written.">
            <Input type="time" value={draft.daily_report} onChange={e => set({ daily_report: e.target.value })} />
          </Field>
          <Field label="Tokens per person per day" hint="Each teammate stops for the day after this many tokens.">
            <Input type="number" min={0} step={10000} value={draft.budget} onChange={e => set({ budget: e.target.value })} />
          </Field>
        </div>
        <div className="border-t border-line px-5 py-4">
          <div className="text-[13px] font-medium">Work sessions</div>
          <p className="mb-2.5 text-xs text-muted">Times (Mon–Sat) when the team works on its own. None = only when you ask.</p>
          <div className="flex flex-wrap items-center gap-2">
            {draft.work_sessions.length === 0 && <span className="text-[13px] text-faint">No sessions — only when asked</span>}
            {draft.work_sessions.map(t => (
              <span key={t} className="inline-flex h-7 items-center gap-1 rounded-full border border-line bg-sunken pr-1 pl-2.5 font-mono text-[12.5px]">
                {t}
                <button type="button" aria-label={`Remove ${t}`} onClick={() => set(d => ({ work_sessions: d.work_sessions.filter(x => x !== t) }))}
                  className="inline-flex size-5 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-ink">
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
          <form className="mt-3 flex gap-2" onSubmit={e => { e.preventDefault(); addSession() }}>
            <Input type="time" value={time} onChange={e => setTime(e.target.value)} aria-label="New work session time" className="w-36" />
            <Button type="submit" size="md" icon={<Plus className="size-4" />} disabled={!time}>Add time</Button>
          </form>
        </div>
      </Card>

      <AutonomyCard draft={draft} set={set} />

      <AlertsCard draft={draft} set={set} channels={alertChannels} />

      <Card>
        <CardHeader icon={<Bot />} title="Code tasks" />
        <div className="px-5 pb-5">
          <Field label="Coding tool" hint="Edits your code repos on a branch — you approve the merge.">
            <Select value={draft.coding_tool} onChange={e => set({ coding_tool: e.target.value })} className="sm:max-w-sm">
              {customCommand.length > 0 && !['none', 'claude', 'codex'].includes(customCommand[0]) &&
                <option value="custom">Your own: {customCommand.join(' ').slice(0, 40)}</option>}
              <option value="none">None</option>
              <option value="claude">Claude Code</option>
              <option value="codex">Codex CLI</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<FolderGit2 />} title="Where things live" sub="Read only" />
        <dl className="grid gap-3 px-5 pb-5 text-[13px] sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-muted">Team repo</dt>
            <dd className="mt-0.5 font-mono text-[12px] break-all">{String(state.workspace ?? '') || '—'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted">Company model</dt>
            <dd className="mt-0.5 font-mono text-[12px] break-all">{String(state.model ?? '') || '—'}</dd>
          </div>
        </dl>
      </Card>
    </div>
  )
}

const INTERVALS = [10, 15, 30, 60]
const DEFAULT_HOURS: WorkingHours = { from: 'Mon', to: 'Sat', start: '09:00', end: '21:00' }

/** "Keep work moving": the autonomy engine's tick interval and working hours (monitor.flow_minutes / working_hours). */
function AutonomyCard({ draft, set }: { draft: Draft; set: SetDraft }) {
  const on = draft.flow_minutes > 0
  const [lastInterval, setLastInterval] = useState(on ? draft.flow_minutes : 15)
  let hours: WorkingHours | null = null
  let malformed = ''
  try { hours = parseWorkingHours(draft.working_hours) } catch { malformed = draft.working_hours }
  const custom = !!hours || !!malformed
  const [lastHours, setLastHours] = useState<WorkingHours>(hours ?? DEFAULT_HOURS)
  const shown = hours ?? lastHours
  const setHours = (patch: Partial<WorkingHours>) => {
    const next = { ...shown, ...patch }
    setLastHours(next)
    set({ working_hours: formatWorkingHours(next) })
  }
  const intervals = INTERVALS.includes(draft.flow_minutes) || !on ? INTERVALS : [...INTERVALS, draft.flow_minutes].sort((a, b) => a - b)
  const problem = draftError(draft)

  return (
    <Card>
      <CardHeader icon={<Workflow />} title="Autonomy" sub={on ? `Every ${draft.flow_minutes} min` : 'Off'} />
      <div className="space-y-3 px-5 pb-4">
        <Checkbox checked={on} onChange={v => set({ flow_minutes: v ? lastInterval : 0 })}>
          <span className="font-medium">Keep work moving automatically</span>
          <span className="block text-xs text-muted">Between your check-ins the team keeps going on its own. Off = they work only in work sessions or when asked.</span>
        </Checkbox>
        {on && (
          <div className="sm:max-w-xs">
            <Field label="How often">
              <Select value={String(draft.flow_minutes)} onChange={e => { const n = Number(e.target.value); setLastInterval(n); set({ flow_minutes: n }) }}>
                {intervals.map(n => <option key={n} value={n}>Every {n} minutes</option>)}
              </Select>
            </Field>
          </div>
        )}
        <div className="border border-line bg-sunken px-3 py-2.5 text-[12.5px] text-muted">
          <p className="mb-1 font-medium text-ink">Each time it runs:</p>
          <ol className="ml-4 list-decimal space-y-0.5">
            <li><b className="font-medium text-ink">Reviews</b> — work waiting for review is checked by QA, then the manager, then reaches you. Failed checks go back to the teammate with what to fix (at most 3 rounds, then you decide).</li>
            <li><b className="font-medium text-ink">Planning</b> — an active project with nothing left to do asks its planner for the next tasks. When everything looks delivered, you get one “project delivery” approval.</li>
            <li><b className="font-medium text-ink">Work</b> — idle teammates pick up their next task.</li>
          </ol>
          <p className="mt-1.5">It only runs inside the working hours below, and each teammate stops for the day at their token budget.</p>
        </div>
      </div>
      <fieldset className="border-t border-line px-5 py-4">
        <legend className="sr-only">Working hours</legend>
        <div className="text-[13px] font-medium">Working hours</div>
        <p className="mb-2.5 text-xs text-muted">When the team may work on its own, in the company timezone{draft.timezone ? ` (${draft.timezone})` : ''}.</p>
        <div className="space-y-2">
          <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
            <input type="radio" name="working-hours" checked={!custom} onChange={() => set({ working_hours: '' })}
              className="size-4 accent-[var(--color-accent)]" />
            Always (24×7)
          </label>
          <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
            <input type="radio" name="working-hours" checked={custom} onChange={() => set({ working_hours: formatWorkingHours(shown) })}
              className="size-4 accent-[var(--color-accent)]" />
            Only on certain days and hours
          </label>
        </div>
        {custom && (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <Field label="From">
              <Select value={shown.from} onChange={e => setHours({ from: e.target.value })} className="w-24">
                {DAYS.map(d => <option key={d} value={d}>{d}</option>)}
              </Select>
            </Field>
            <Field label="To">
              <Select value={shown.to} onChange={e => setHours({ to: e.target.value })} className="w-24">
                {DAYS.map(d => <option key={d} value={d}>{d}</option>)}
              </Select>
            </Field>
            <Field label="Start">
              <Input type="time" value={shown.start} onChange={e => setHours({ start: e.target.value })} className="w-32" required />
            </Field>
            <Field label="End">
              <Input type="time" value={shown.end} onChange={e => setHours({ end: e.target.value })} className="w-32" required />
            </Field>
            {!malformed && draft.working_hours && <span className="pb-2 font-mono text-[12px] text-faint">{draft.working_hours}</span>}
          </div>
        )}
        {malformed && <p role="alert" className="mt-2 text-[12.5px] text-bad">The saved value “{malformed}” isn't valid — change any field above to replace it.</p>}
        {!malformed && problem && <p role="alert" className="mt-2 text-[12.5px] text-bad">{problem}</p>}
        {custom && !problem && parseWorkingHours(draft.working_hours) && shown.start > shown.end && (
          <p className="mt-2 text-[12px] text-muted">The end is before the start, so this runs overnight.</p>
        )}
      </fieldset>
    </Card>
  )
}

export { PermissionsTab } from './ApprovalsPolicy'
