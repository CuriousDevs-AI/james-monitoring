// Extra rendering for the special approval kinds: a project start (team + repo plan) and a Vault credential use
// (who wants which platform, where, why, read/act and the entry's rule).
import { FolderPlus, KeyRound } from 'lucide-react'
import type { ReactNode } from 'react'
import { useSession } from '@/lib/session'
import type { Tone } from '@/components/ui'
import type { Ask } from '@/pages/home/live'

interface Hire { key?: string; name?: string; role?: string }
interface StartPayload {
  project?: string; lead?: string; members?: string[]; hires?: Hire[]
  repo?: { mode?: string; name?: string; url?: string }
}
export type InboxAsk = Ask & { payload?: StartPayload & Record<string, unknown> }

export const ASK_CHIP: Record<string, { label: string; tone: Tone; icon: ReactNode }> = {
  start_project: { label: 'Project start', tone: 'accent', icon: <FolderPlus /> },
  vault_use: { label: 'Credential use', tone: 'warn', icon: <KeyRound /> },
}

/** "Purpose: …\nAccess: act\nRule: first use" → { Purpose, Access, Rule } */
export function detailLines(details?: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of (details ?? '').split('\n')) {
    const m = /^(\w+):\s*(.*)$/.exec(line.trim())
    if (m) out[m[1]] = m[2]
  }
  return out
}

/** Platform and project from the summary "<who> wants to use <platform> on <project>". */
export function vaultTarget(summary: string): { platform: string; project: string } {
  const m = /wants to use (.+) on (\S+)\s*$/.exec(summary)
  return m ? { platform: m[1], project: m[2] } : { platform: '', project: '' }
}

const RULE_TXT: Record<string, string> = {
  'first use': 'Ask first time per project — approving allows it on this project from now on',
  'every use': 'Ask every time — approving allows this one use',
}

/** What approving a vault_use / start_project does, in one sentence (for the Approve dialog). */
export function approveEffect(a: Ask): string | null {
  if (a.kind === 'start_project') return 'Approving starts the project exactly as planned below.'
  if (a.kind === 'vault_use') {
    const rule = detailLines(a.details).Rule
    return rule === 'every use' ? 'Approving allows this one use. The next use asks you again.'
      : rule === 'first use' ? 'Approving allows this teammate to use it on this project from now on, without asking again. You can revoke it in the Vault.'
      : 'Approving allows this use.'
  }
  return null
}

/** The extra lines under an approval row. */
export function AskExtra({ ask }: { ask: InboxAsk }) {
  const { state, name } = useSession()
  const pname = (id?: string) => (id && (state.projects ?? []).find(p => p.id === id)?.name) || id || ''
  if (ask.kind === 'vault_use') {
    const d = detailLines(ask.details)
    const t = vaultTarget(ask.summary)
    return (
      <dl className="mt-1.5 grid gap-x-3 gap-y-0.5 text-[12px] sm:grid-cols-[auto_1fr]">
        {t.platform && <Row k="Platform" v={<><b className="font-medium text-ink">{t.platform}</b> · {name(ask.from)} on {pname(t.project)}</>} />}
        {d.Purpose && <Row k="Purpose" v={d.Purpose} />}
        {d.Access && <Row k="Access" v={d.Access === 'act' ? 'Act (send, post, buy or change)' : 'Read only'} />}
        {d.Rule && <Row k="Rule" v={RULE_TXT[d.Rule] ?? d.Rule} />}
      </dl>
    )
  }
  if (ask.kind === 'start_project') {
    const p = ask.payload ?? {}
    const members = p.members ?? []
    const hires = p.hires ?? []
    const team = [
      ...members.map(m => name(m) + (m === p.lead ? ' (lead)' : '')),
      ...hires.map(h => `${h.name || h.key || 'New hire'} (new${h.role ? `: ${h.role}` : ''})${h.key && h.key === p.lead ? ' (lead)' : ''}`),
    ]
    const repo = p.repo?.mode === 'create' ? `new private repo ${p.repo.name || p.project || ''}`.trim()
      : p.repo?.mode === 'existing' ? `use ${p.repo.url || 'an existing repo'}` : ''
    if (!team.length && !repo) return null
    return (
      <dl className="mt-1.5 grid gap-x-3 gap-y-0.5 text-[12px] sm:grid-cols-[auto_1fr]">
        {team.length > 0 && <Row k={`Team (${team.length})`} v={team.join(', ')} />}
        {repo && <Row k="Repository" v={repo} />}
      </dl>
    )
  }
  return null
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return <>
    <dt className="text-faint">{k}</dt>
    <dd className="min-w-0 break-words text-muted">{v}</dd>
  </>
}
