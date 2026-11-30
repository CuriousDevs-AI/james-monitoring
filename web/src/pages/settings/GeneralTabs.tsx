// Company and Permissions tabs — both edit the shared draft, saved by the page's Save bar.
import { Bot, Building2, Clock, FolderGit2, Plus, ShieldCheck, X } from 'lucide-react'
import { useState } from 'react'
import { useSession } from '@/lib/session'
import { Button, Card, CardHeader, cx, Field, Input, Select } from '@/components/ui'
import { ACTION_DESC, ACTION_TXT, LEVEL_TXT } from './text'
import type { Draft, SetDraft } from './draft'

export function CompanyTab({ draft, set, customCommand }: { draft: Draft; set: SetDraft; customCommand: string[] }) {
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

const LEVELS = [
  { v: 'green', on: 'bg-ok-soft text-ok border-ok/40' },
  { v: 'yellow', on: 'bg-warn-soft text-warn border-warn/40' },
  { v: 'red', on: 'bg-bad-soft text-bad border-bad/40' },
] as const

export function PermissionsTab({ draft, set }: { draft: Draft; set: SetDraft }) {
  const { state } = useSession()
  const actions = (state.action_types as string[] | undefined) ?? []
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader icon={<ShieldCheck />} title="What people may do on their own"
          sub="“Ask me first” turns the action into an Approve / Reject card — it runs only after you approve." />
        <ul className="divide-y divide-line border-t border-line">
          {actions.map(a => (
            <li key={a} className="flex flex-col gap-2.5 px-5 py-3.5 lg:flex-row lg:items-center lg:gap-6">
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">{ACTION_TXT[a] ?? a}</div>
                {ACTION_DESC[a] && <div className="text-xs text-muted">{ACTION_DESC[a]}</div>}
              </div>
              <div role="radiogroup" aria-label={ACTION_TXT[a] ?? a} className="grid shrink-0 grid-cols-3 gap-1 rounded-lg bg-sunken p-1">
                {LEVELS.map(l => {
                  const on = (draft.permissions[a] ?? 'green') === l.v
                  return (
                    <button key={l.v} type="button" role="radio" aria-checked={on}
                      onClick={() => set(d => ({ permissions: { ...d.permissions, [a]: l.v } }))}
                      className={cx('flex h-8 items-center justify-center gap-1.5 rounded-md border px-2.5 text-[12.5px] whitespace-nowrap transition',
                        on ? cx(l.on, 'font-medium shadow-card') : 'border-transparent text-muted hover:text-ink')}>
                      <span aria-hidden className={cx('size-2 rounded-full', l.v === 'green' ? 'bg-ok' : l.v === 'yellow' ? 'bg-warn' : 'bg-bad')} />
                      {LEVEL_TXT[l.v]}
                    </button>
                  )
                })}
              </div>
            </li>
          ))}
        </ul>
        {!actions.length && <p className="px-5 pb-5 text-[13px] text-muted">No action types reported by the server.</p>}
      </Card>
      <div className="rounded-[var(--radius-card)] border border-line bg-sunken px-5 py-3.5 text-[13px] text-muted">
        <b className="text-ink">Which rule applies:</b> the person on a project → the project → the person (their profile) → these
        company defaults. The most specific wins. Money, anything public, production, deleting and legal always ask.
      </div>
    </div>
  )
}
