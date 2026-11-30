// Company and Permissions tabs — both edit the shared draft, saved by the page's Save bar.
import { Bot, Building2, Clock, FolderGit2, Plus, X } from 'lucide-react'
import { useState } from 'react'
import { useSession } from '@/lib/session'
import { Button, Card, CardHeader, Field, Input, Select } from '@/components/ui'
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

export { PermissionsTab } from './ApprovalsPolicy'
