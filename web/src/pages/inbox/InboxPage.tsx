import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, AtSign, Check, CheckCircle2, Eye, FileText, History, MessageSquare, ShieldAlert, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { openLink, type Link } from '@/features/palette/links'
import { Badge, Button, Card, cx, Empty, ErrorNote, PageHeader, Spinner, type Tone } from '@/components/ui'
import { waitedFor, type Ask, type Dashboard } from '@/pages/home/live'
import { AcceptDialog, DecideDialog, RequestChangesDialog, type Decision } from './dialogs'
import { ASK_CHIP, AskExtra, type InboxAsk } from './askKinds'

interface Notif { id: string; kind: string; title: string; detail?: string; ts?: number; read: boolean; link?: Link }
interface NotifData { unread: number; items: Notif[] }

type Kind = 'approval' | 'review' | 'blocked' | 'decision' | 'mention'
const KINDS: { id: Kind; label: string; plural: string; tone: Tone; icon: ReactNode }[] = [
  { id: 'approval', label: 'Approval', plural: 'Approvals', tone: 'bad', icon: <ShieldAlert /> },
  { id: 'review', label: 'Review', plural: 'Reviews', tone: 'warn', icon: <Eye /> },
  { id: 'blocked', label: 'Blocked on you', plural: 'Blocked on you', tone: 'bad', icon: <AlertTriangle /> },
  { id: 'decision', label: 'Decision', plural: 'Decisions', tone: 'info', icon: <FileText /> },
  { id: 'mention', label: 'Mention', plural: 'Mentions & replies', tone: 'accent', icon: <AtSign /> },
]
const KIND = Object.fromEntries(KINDS.map(k => [k.id, k])) as Record<Kind, (typeof KINDS)[number]>

interface Item {
  key: string; kind: Kind; title: string; who?: string; ref?: string; since?: number | string; red?: boolean
  ask?: InboxAsk; task?: Task; notif?: Notif; detail?: string
}

/** Everything waiting on a human, in one list. */
export default function InboxPage() {
  const { can, name } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dashboard>('/api/dashboard') })
  const asks = useQuery({ queryKey: ['asks'], queryFn: () => api.get<Ask[]>('/api/asks') })
  const notifs = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<NotifData>('/api/notifications') })
  const [filter, setFilter] = useState<Kind | 'all'>('all')
  const [deciding, setDeciding] = useState<Decision | null>(null)
  const [accepting, setAccepting] = useState<Task | null>(null)
  const [changing, setChanging] = useState<Task | null>(null)

  const read = useMutation({
    mutationFn: (ids: string[]) => api.post('/api/notifications/read', { ids }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
    onError: e => ui.toast((e as Error).message, 'bad'),
  })

  const items = useMemo<Item[]>(() => {
    const d = dash.data
    const n = notifs.data?.items ?? []
    // When did a task enter review / get blocked? The notification feed carries that timestamp.
    const tsOf = (prefix: string, id: string) => n.find(x => x.id.startsWith(`${prefix}:${id}:`))?.ts
    const out: Item[] = []
    for (const a of (asks.data ?? []).filter(a => a.status === 'pending') as InboxAsk[]) {
      out.push({ key: `ask:${a.id}`, kind: 'approval', title: a.summary, who: a.from, ref: a.id, since: a.created, red: a.level === 'red', ask: a })
    }
    for (const t of d?.review ?? []) {
      out.push({ key: `review:${t.id}`, kind: 'review', title: t.title, who: t.owner, ref: t.id, since: tsOf('review', t.id) ?? (t.updated || undefined), task: t })
    }
    for (const t of d?.blocked_on_you ?? []) {
      out.push({ key: `blocked:${t.id}`, kind: 'blocked', title: t.title, who: t.owner, ref: t.id, since: tsOf('blocked', t.id) ?? (t.updated || undefined), task: t, detail: t.blocked_on })
    }
    ;(d?.decisions ?? []).forEach((x, i) => out.push({ key: `decision:${i}`, kind: 'decision', title: x }))
    for (const x of n.filter(x => !x.read && (x.kind === 'mention' || x.kind === 'reply'))) {
      out.push({ key: x.id, kind: 'mention', title: x.title, detail: x.detail, since: x.ts, notif: x })
    }
    return out
  }, [dash.data, asks.data, notifs.data])

  const counts = useMemo(() => {
    const c: Partial<Record<Kind, number>> = {}
    for (const i of items) c[i.kind] = (c[i.kind] ?? 0) + 1
    return c
  }, [items])
  const shown = filter === 'all' ? items : items.filter(i => i.kind === filter)
  const loading = dash.isPending || asks.isPending
  const error = dash.error ?? asks.error

  const action = (i: Item): ReactNode => {
    if (i.kind === 'approval' && i.ask) {
      if (i.ask.execution?.status) return <Button size="sm" onClick={() => nav('/approvals')}>Review recovery</Button>
      if (!can('approve')) return <span className="text-[12px] text-muted">Waiting for an approver</span>
      return <>
        <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => setDeciding({ ask: i.ask!, decision: 'rejected' })}>{i.ask.kind === 'project_delivery' ? 'Send back' : 'Reject'}</Button>
        <Button size="sm" variant="ok" icon={<Check className="size-3.5" />} onClick={() => setDeciding({ ask: i.ask!, decision: 'approved' })}>{i.ask.kind === 'project_delivery' ? 'Accept delivery' : 'Approve'}</Button>
      </>
    }
    if (i.kind === 'review' && i.task) {
      return <>
        <Button size="sm" variant="ghost" onClick={() => ui.openTask(i.task!.id)}>Open</Button>
        {can('approve') && <>
          <Button size="sm" variant="secondary" onClick={() => setChanging(i.task!)}>Request changes</Button>
          <Button size="sm" variant="ok" icon={<Check className="size-3.5" />} onClick={() => setAccepting(i.task!)}>Accept</Button>
        </>}
      </>
    }
    if (i.kind === 'blocked' && i.task) {
      return <>
        <Button size="sm" variant="ghost" onClick={() => ui.openTask(i.task!.id)}>Open</Button>
        <Button size="sm" variant="primary" icon={<MessageSquare className="size-3.5" />} onClick={() => nav(`/chat/${encodeURIComponent(i.task!.owner)}`)}>Reply</Button>
      </>
    }
    if (i.kind === 'decision') return <Button size="sm" onClick={() => nav('/reports')}>Open</Button>
    if (i.kind === 'mention' && i.notif) {
      return <>
        <Button size="sm" variant="ghost" loading={read.isPending && read.variables?.[0] === i.notif.id} onClick={() => read.mutate([i.notif!.id])}>Mark read</Button>
        <Button size="sm" variant="primary" onClick={() => { read.mutate([i.notif!.id]); openLink(i.notif!.link, ui.openTask) }}>Open</Button>
      </>
    }
    return null
  }

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Inbox"
        sub={loading ? 'Everything waiting on a person, in one list.'
          : items.length ? <><b className="text-ink">{items.length}</b> {items.length === 1 ? 'thing is' : 'things are'} waiting on you</> : 'Everything waiting on a person, in one list.'}
        actions={<Button variant="ghost" icon={<History className="size-4" />} onClick={() => nav('/approvals')}>Open approvals history</Button>} />

      {!loading && !error && items.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-1.5" role="group" aria-label="Filter by type">
          <Chip active={filter === 'all'} onClick={() => setFilter('all')} n={items.length}>All</Chip>
          {KINDS.filter(k => counts[k.id]).map(k => (
            <Chip key={k.id} active={filter === k.id} onClick={() => setFilter(k.id)} n={counts[k.id]!}>{k.plural}</Chip>
          ))}
        </div>
      )}

      {loading ? <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
        : error ? <ErrorNote error={error} />
          : items.length === 0 ? (
            <Card><Empty icon={<CheckCircle2 />} title="Nothing is waiting on you"
              action={<Button variant="ghost" onClick={() => nav('/home')}>Back to Mission control <ArrowRight className="size-3.5" /></Button>}>
              Approvals, work to review, blocked teammates, open decisions and mentions show up here.
            </Empty></Card>
          ) : (
            <Card>
              <ul className="divide-y divide-line">
                {shown.map(i => {
                  const k = KIND[i.kind]
                  const special = i.ask?.kind ? ASK_CHIP[i.ask.kind] : undefined
                  const age = waitedFor(i.since)
                  const openable = i.task ? () => ui.openTask(i.task!.id) : undefined
                  return (
                    <li key={i.key} className="flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <span className={cx('mt-0.5 shrink-0 [&>svg]:size-4', i.red || k.tone === 'bad' ? 'text-bad' : k.tone === 'warn' ? 'text-warn' : k.tone === 'info' ? 'text-info' : 'text-accent')}>{special?.icon ?? k.icon}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {special && <Badge tone={special.tone}>{special.label}</Badge>}
                            <Badge tone={i.kind === 'approval' ? (i.red ? 'bad' : 'warn') : k.tone}>{i.kind === 'approval' ? (i.red ? 'Ask me first' : 'Approval') : k.label}</Badge>
                            {openable
                              ? <button onClick={openable} className="min-w-0 truncate text-left text-[13.5px] font-medium hover:underline">{i.title}</button>
                              : <span className="min-w-0 text-[13.5px] font-medium break-words">{i.title}</span>}
                          </div>
                          <p className="mt-0.5 truncate text-[12px] text-muted">
                            {i.ref && <span className="font-mono">{i.ref}</span>}
                            {i.who && <>{i.ref && ' · '}{i.kind === 'blocked' ? `${name(i.who)} is blocked on you` : `from ${name(i.who)}`}</>}
                            {i.detail && <>{(i.ref || i.who) && ' — '}{i.detail}</>}
                            {age && <> · <span className="text-faint">waiting {age}</span></>}
                          </p>
                          {i.ask && <AskExtra ask={i.ask} />}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-1.5 pl-7 sm:pl-0">{action(i)}</div>
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}

      <DecideDialog value={deciding} onClose={() => setDeciding(null)} />
      <AcceptDialog task={accepting} onClose={() => setAccepting(null)} />
      <RequestChangesDialog task={changing} onClose={() => setChanging(null)} />
    </div>
  )
}

function Chip({ active, onClick, n, children }: { active: boolean; onClick: () => void; n: number; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={cx('inline-flex h-7 items-center gap-1.5 border px-2.5 text-[12px] transition',
        active ? 'border-accent/40 bg-accent-soft text-accent' : 'border-line bg-surface text-muted hover:border-line-strong hover:text-ink')}>
      {children}<span className="font-mono text-[11px] tabular-nums opacity-80">{n}</span>
    </button>
  )
}
