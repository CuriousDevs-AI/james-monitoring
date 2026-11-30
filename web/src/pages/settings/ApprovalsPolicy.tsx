// Approvals policy, shown as flows: what triggers it → what happens (just do it / tell me / ask me) → what happens if
// nobody answers. The per-action levels edit the shared Settings draft (saved by the page's Save bar); the fixed gates
// below them are read-only — they always ask, whatever is set here.
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Clock, Lock, ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Badge, Card, CardHeader, cx } from '@/components/ui'
import { ACTION_DESC, ACTION_TXT, LEVEL_TXT } from './text'
import type { Draft, SetDraft, SettingsData } from './draft'

const LEVELS = [
  { v: 'green', on: 'bg-ok-soft text-ok border-ok/40', dot: 'bg-ok' },
  { v: 'yellow', on: 'bg-warn-soft text-warn border-warn/40', dot: 'bg-warn' },
  { v: 'red', on: 'bg-bad-soft text-bad border-bad/40', dot: 'bg-bad' },
] as const

/** "When an agent wants to …" */
const WANTS: Record<string, string> = {
  create_task: 'create a task', update_task: 'update a task (status, dates)', write_file: 'save a document in docs/',
  message_agent: 'message a teammate', post_group: 'post in All hands', post_room: 'post in a project room',
  run_code: 'run the coding tool on a branch',
}

export function PermissionsTab({ draft, set }: { draft: Draft; set: SetDraft }) {
  const { state } = useSession()
  const actions = (state.action_types as string[] | undefined) ?? []
  // Same query key as the settings draft, so this reads the cached copy.
  const s = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/api/settings') })
  const hours = Number(s.data?.monitor?.ask_default_hours) || 0
  const runCode = draft.permissions.run_code ?? 'red'

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader icon={<ShieldCheck />} title="Everyday work"
          sub="Company defaults. “Ask me first” turns the action into an Approve / Reject card in your Inbox — it runs only after you approve." />
        <ul className="divide-y divide-line">
          {actions.map(a => (
            <li key={a} className="flex flex-col gap-2.5 px-4 py-3.5 lg:flex-row lg:items-center lg:gap-6">
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px]">
                  <span className="text-muted">When an agent wants to </span>
                  <span className="font-medium">{WANTS[a] ?? (ACTION_TXT[a] ?? a).toLowerCase()}</span>
                </div>
                {ACTION_DESC[a] && <div className="text-xs text-muted">{ACTION_DESC[a]}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <ArrowRight aria-hidden className="hidden size-3.5 text-faint lg:block" />
                <div role="radiogroup" aria-label={WANTS[a] ?? ACTION_TXT[a] ?? a} className="grid flex-1 grid-cols-3 gap-1 bg-sunken p-1 lg:flex-none">
                  {LEVELS.map(l => {
                    const on = (draft.permissions[a] ?? 'green') === l.v
                    return (
                      <button key={l.v} type="button" role="radio" aria-checked={on}
                        onClick={() => set(d => ({ permissions: { ...d.permissions, [a]: l.v } }))}
                        className={cx('flex h-8 items-center justify-center gap-1.5 border px-2 text-[12px] whitespace-nowrap transition sm:px-2.5 sm:text-[12.5px]',
                          on ? cx(l.on, 'font-medium shadow-card') : 'border-transparent text-muted hover:text-ink')}>
                        <span aria-hidden className={cx('size-2 shrink-0 rounded-full', l.dot)} />
                        {LEVEL_TXT[l.v]}
                      </button>
                    )
                  })}
                </div>
              </div>
            </li>
          ))}
        </ul>
        {!actions.length && <p className="px-4 py-4 text-[13px] text-muted">No action types reported by the server.</p>}
        <p className="border-t border-line bg-sunken px-4 py-3 text-[12.5px] text-muted">
          <b className="text-ink">Which rule applies:</b> the person on a project → the project → the person → these company defaults.
          The most specific wins.
        </p>
      </Card>

      <Card>
        <CardHeader icon={<Lock />} title="Always asks you" sub="Fixed gates. These wait for your Approve whatever is set above." />
        <ul className="divide-y divide-line">
          <Gate title="Start a project" why="Nothing starts — no hires, no repo, no work — until you approve the team and plan." />
          <Gate title="Use a Vault credential"
            why={<>Follows each entry’s own rule: ask every time, ask the first time per project, or no approval (read-only only). <Link to="/vault" className="text-accent hover:underline">Open the Vault</Link></>}
            badge="Per entry" />
          <Gate title="Merge code to main" why="The coding tool works on a branch; only you put it into main." />
          <Gate title="Run code"
            why={runCode === 'red'
              ? 'The coding tool runs commands on this machine, so it asks first by default (set above).'
              : <>The coding tool runs commands on this machine. It asks first by default — you’ve set it to “{LEVEL_TXT[runCode] ?? runCode}” above.</>}
            badge={runCode === 'red' ? undefined : 'Changed'} />
          <Gate title="Changes coming from the GitHub board" why="Edits made on GitHub (issues, project board) are applied to the team only after you approve them." />
          <Gate title="Money, anything public, production, deleting data, legal" why="Always asks, and never approves itself." />
        </ul>
      </Card>

      <Card>
        <CardHeader icon={<Clock />} title="If nobody answers" />
        <ul className="divide-y divide-line text-[13px]">
          <li className="flex gap-3 px-4 py-3">
            <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-bad" />
            <span><b>“Ask me first” and the gates above</b> wait for you — forever. They never run on their own.</span>
          </li>
          <li className="flex gap-3 px-4 py-3">
            <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-warn" />
            <span><b>Other questions a teammate asks you</b> take the default they stated (wait, go ahead or drop it)
              {hours ? <> after <b className="font-mono">{hours}</b> {hours === 1 ? 'hour' : 'hours'}</> : ' after the default wait'}. The default is shown on the card in your Inbox.</span>
          </li>
          <li className="flex gap-3 px-4 py-3">
            <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-ok" />
            <span><b>“Just do it” and “Do it, then tell me”</b> don’t wait at all — the second one leaves you a note.</span>
          </li>
        </ul>
      </Card>
    </div>
  )
}

function Gate({ title, why, badge }: { title: string; why: ReactNode; badge?: string }) {
  return (
    <li className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
      <div className="flex shrink-0 items-center gap-2 sm:w-72">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-bad" />
        <span className="text-[13.5px] font-medium">{title}</span>
        {badge && <Badge tone="neutral">{badge}</Badge>}
      </div>
      <p className="min-w-0 flex-1 pl-4 text-[12.5px] text-muted sm:pl-0">{why}</p>
    </li>
  )
}
