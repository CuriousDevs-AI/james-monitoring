// Extra rendering for the special approval kinds: a project start (team + repo plan) and a Vault credential use
// (who wants which platform, where, why, read/act and the entry's rule).
import { FolderPlus, KeyRound, MessageSquareReply, PackageCheck, Send, Trophy } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from '@/lib/session'
import { Badge, type Tone } from '@/components/ui'
import type { Ask } from '@/pages/home/live'
import { useOpps } from '@/pages/opportunities/bits'
import { MODE_LABEL, MODE_TONE } from '@/pages/opportunities/types'

interface Hire { key?: string; name?: string; role?: string }
interface StartPayload {
  project?: string; lead?: string; members?: string[]; hires?: Hire[]
  repo?: { mode?: string; name?: string; url?: string }
}
export type InboxAsk = Ask & { payload?: StartPayload & Record<string, unknown> }

export const ASK_CHIP: Record<string, { label: string; tone: Tone; icon: ReactNode }> = {
  start_project: { label: 'Project start', tone: 'accent', icon: <FolderPlus /> },
  vault_use: { label: 'Credential use', tone: 'warn', icon: <KeyRound /> },
  proposal: { label: 'Proposal', tone: 'accent', icon: <Send /> },
  client_reply: { label: 'Client reply', tone: 'info', icon: <MessageSquareReply /> },
  project_delivery: { label: 'Project delivery', tone: 'ok', icon: <PackageCheck /> },
  award: { label: 'Award', tone: 'ok', icon: <Trophy /> },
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
  if (a.kind === 'project_delivery') return 'Accepting marks the project done — the team stops planning new work for it.'
  if (a.kind === 'proposal') {
    const edited = ' If you edited it in Opportunities, the edited text is what’s used.'
    return summaryPlatform(a.summary) === 'Freelancer.com'
      ? 'Approving sends this bid on Freelancer.com through the official API, once (when a Freelancer.com token is set up in Opportunities — otherwise you copy and send it yourself).' + edited
      : 'Approving sends nothing: copy the proposal from Opportunities, send it on the platform yourself, then mark it sent.' + edited
  }
  if (a.kind === 'award') return 'Approving drafts a project brief and team from the job and the conversation, and files the project start request — nothing starts until you approve that too. Nothing is sent to the client.'
  if (a.kind === 'client_reply') return 'Approving a reply on a synced Freelancer.com conversation posts it there through the official API, once. On other platforms it sends nothing: copy the reply from Opportunities, send it yourself, then mark it sent. If you edited it there, the edited text is what’s used.'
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
  if (ask.kind === 'proposal' || ask.kind === 'client_reply') return <OppAskExtra ask={ask} />
  if (ask.kind === 'project_delivery') return <DeliveryExtra ask={ask} />
  if (ask.kind === 'award') return <AwardExtra ask={ask} />
  return <BaseAskExtra ask={ask} />
}

function BaseAskExtra({ ask }: { ask: InboxAsk }) {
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

/** "Send a proposal: <title> (<Platform label>)" → "<Platform label>" */
function summaryPlatform(summary: string): string {
  return /\(([^()]+)\)\s*$/.exec(summary)?.[1] ?? ''
}

/** Fallback when the lead can't be loaded: the text and terms straight from the ask's details. */
function parseOppDetails(kind: string, details = '') {
  if (kind === 'client_reply') {
    const m = /^Client wrote:\n([\s\S]*?)\n\nDraft reply:\n([\s\S]*?)(?:\n\nRisks: ([\s\S]*))?$/.exec(details)
    return { client: m?.[1] ?? '', text: m?.[2] ?? details, risks: m?.[3] ?? '', terms: '' }
  }
  const i = details.lastIndexOf('\n\nPrice: ')
  const text = i >= 0 ? details.slice(0, i) : details
  const d = detailLines(i >= 0 ? details.slice(i) : '')
  return { client: '', text, risks: d.Risks ?? '', terms: d.Price ? `Price: ${d.Price}` : '' }
}

/** Proposal / client reply: platform, price and timeline, the text that will be sent, and how it gets sent. */
function OppAskExtra({ ask }: { ask: InboxAsk }) {
  const { can } = useSession()
  const nav = useNavigate()
  const q = useOpps(can('admin'))
  const [all, setAll] = useState(false)
  const oppId = String((ask.payload as { opp?: string } | undefined)?.opp ?? '')
  const o = q.data?.items.find(x => x.id === oppId)
  const plat = o ? q.data?.platforms[o.platform] : undefined
  const fb = parseOppDetails(ask.kind ?? '', ask.details)
  const isReply = ask.kind === 'client_reply'
  const text = (isReply ? o?.reply_draft : o?.proposal) || fb.text
  const label = plat?.label || summaryPlatform(ask.summary)
  const terms = o && !isReply
    ? [o.price || (o.amount ? `Amount ${o.amount}` : ''), o.days ? `${o.days} days` : ''].filter(Boolean).join(' · ')
    : fb.terms.replace(/\s+·\s+/, ' · ')
  const clientMsg = isReply ? (o?.thread?.filter(t => t.from === 'client').at(-1)?.text || fb.client) : ''
  const viaApi = o?.platform === 'freelancer' && !!q.data?.profile.freelancer_entry && (!isReply || !!o?.fl_thread)
  const how = viaApi ? (isReply ? 'Approve posts this reply in the Freelancer.com project thread through the official API.'
    : 'Approve sends this bid on Freelancer.com through the official API.')
    : `Approve sends nothing — you copy it and send it on ${label || 'the platform'}, then mark it sent.`
  return (
    <div className="mt-1.5 space-y-1.5 text-[12px]">
      <dl className="grid gap-x-3 gap-y-0.5 sm:grid-cols-[auto_1fr]">
        {label && <Row k="Platform" v={<span className="inline-flex items-center gap-1.5"><b className="font-medium text-ink">{label}</b>
          {plat && <Badge tone={MODE_TONE[plat.mode]} className="px-1 text-[10px]">{MODE_LABEL[plat.mode]}</Badge>}</span>} />}
        {terms && <Row k="Price / time" v={<span className="font-mono">{terms}</span>} />}
        {clientMsg && <Row k="Client wrote" v={<span className="line-clamp-3 whitespace-pre-wrap">{clientMsg}</span>} />}
        <Row k="Sending" v={how} />
      </dl>
      {text && (
        <div className="border border-line bg-sunken px-2.5 py-1.5">
          <p className="mb-0.5 text-[11px] text-faint">{isReply ? 'Reply' : 'Proposal'}{o ? ' (current text)' : ''}</p>
          <p className={all ? 'text-[12.5px] whitespace-pre-wrap text-ink' : 'line-clamp-4 text-[12.5px] whitespace-pre-wrap text-ink'}>{text}</p>
          <div className="mt-1 flex gap-3">
            <button type="button" className="text-accent hover:underline" onClick={() => setAll(v => !v)}>{all ? 'Show less' : 'Show all'}</button>
            {oppId && can('admin') && <button type="button" className="text-accent hover:underline" onClick={() => nav(`/opportunities?lead=${encodeURIComponent(oppId)}`)}>Edit in Opportunities</button>}
          </div>
        </div>
      )}
    </div>
  )
}

/** Award: which lead was won, and the way to it in Opportunities. */
function AwardExtra({ ask }: { ask: InboxAsk }) {
  const { can } = useSession()
  const nav = useNavigate()
  const q = useOpps(can('admin'))
  const oppId = String((ask.payload as { opp?: string } | undefined)?.opp ?? '')
  const o = q.data?.items.find(x => x.id === oppId)
  return (
    <div className="mt-1.5 space-y-1 text-[12px]">
      <dl className="grid gap-x-3 gap-y-0.5 sm:grid-cols-[auto_1fr]">
        {o && <Row k="Lead" v={<><b className="font-medium text-ink">{o.title}</b>{o.budget ? <> · <span className="font-mono">{o.budget}</span></> : null}</>} />}
        {o?.awarded && <Row k="Freelancer.com" v={o.awarded} />}
        <Row k="Approve" v="Drafts the project (brief, team, repo) and files its start request for you to approve." />
      </dl>
      {oppId && can('admin') && <button type="button" className="text-accent hover:underline" onClick={() => nav(`/opportunities?lead=${encodeURIComponent(oppId)}`)}>Open the lead</button>}
    </div>
  )
}

/** "<summary>\n\nDone tasks:\n- T-1 Title\n…\n\nApprove to …" → summary + done task lines. */
export function parseDelivery(details = ''): { summary: string; done: string[] } {
  const i = details.indexOf('Done tasks:')
  const summary = (i >= 0 ? details.slice(0, i) : details).trim()
  const rest = i >= 0 ? details.slice(i + 'Done tasks:'.length) : ''
  const done = rest.split('\n').map(l => /^\s*-\s+(.*)$/.exec(l)?.[1]?.trim() ?? '').filter(Boolean)
  return { summary: i >= 0 ? summary : summary.replace(/\n*Approve to mark[\s\S]*$/, '').trim(), done }
}

/** Project delivery: the planner's summary and the done tasks it is based on. */
function DeliveryExtra({ ask }: { ask: InboxAsk }) {
  const [all, setAll] = useState(false)
  const { summary, done } = parseDelivery(ask.details)
  const shown = all ? done : done.slice(0, 5)
  if (!summary && !done.length) return null
  return (
    <div className="mt-1.5 space-y-1.5 text-[12px]">
      {summary && <p className="whitespace-pre-wrap text-muted">{summary}</p>}
      {done.length > 0 && (
        <div className="border border-line bg-sunken px-2.5 py-1.5">
          <p className="mb-0.5 text-[11px] text-faint">Done tasks ({done.length})</p>
          <ul className="space-y-0.5 text-[12.5px] text-ink">
            {shown.map((d, n) => {
              const m = /^(\S+-\d+)\s+(.*)$/.exec(d)
              return <li key={n} className="break-words">{m ? <><span className="font-mono text-[11.5px] text-faint">{m[1]}</span> {m[2]}</> : d}</li>
            })}
          </ul>
          {done.length > 5 && (
            <button type="button" className="mt-1 text-accent hover:underline" onClick={() => setAll(v => !v)}>
              {all ? 'Show less' : `Show all ${done.length}`}
            </button>
          )}
        </div>
      )}
      <p className="text-faint">Accept marks the project done. Send back with what's still missing and the planner adds the next tasks.</p>
    </div>
  )
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return <>
    <dt className="text-faint">{k}</dt>
    <dd className="min-w-0 break-words text-muted">{v}</dd>
  </>
}
