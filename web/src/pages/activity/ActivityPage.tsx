import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Activity, AlertTriangle, BellRing, CheckCircle2, Clock, Download, HeartPulse, RefreshCw, Search, ShieldOff, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, getKey } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { AlertsPanel } from './AlertsPanel'
import { Avatar, Badge, Button, Card, CardHeader, cx, Empty, ErrorNote, Input, PageHeader, Select, Spinner, Tabs, type Tone } from '@/components/ui'

interface AuditRow { ts: number; at: string; kind: string; who: string; action: string; target?: string; via?: string; detail?: string }
interface Health {
  ok: boolean; version: string
  checks: { name: string; ok: boolean; detail: string; fix?: string }[]
  turns: { name: string; room?: string; seconds: number }[]
  stuck: { at?: string; member: string; room?: string }[]
}

const KINDS: [string, string][] = [
  ['', 'Everything'], ['console', 'People in the console'], ['decision', 'Approvals & rejections'],
  ['agent', "Agents' actions"], ['model', 'Model failures'], ['system', 'System'], ['login', 'Sign-ins'],
]
const KIND: Record<string, [Tone, string]> = {
  console: ['accent', 'person'], decision: ['ok', 'decision'], agent: ['neutral', 'agent'],
  model: ['bad', 'model'], system: ['warn', 'system'], login: ['info', 'sign-in'],
}
const PAGE = 150
type Tab = 'audit' | 'health' | 'alerts'
const TAB_IDS: Tab[] = ['audit', 'alerts', 'health']

export default function ActivityPage() {
  const { can } = useSession()
  const params = useParams()
  const nav = useNavigate()
  const tab: Tab = TAB_IDS.includes(params.tab as Tab) ? params.tab as Tab : 'audit'
  const setTab = (t: Tab) => nav(t === 'audit' ? '/activity' : `/activity/${t}`, { replace: true })
  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Activity & health"
        sub="Who did what and when — people, approvals from every channel, what agents did on their own — and whether every part of the system is working." />
      {!can('admin') ? (
        <Card><Empty icon={<ShieldOff />} title="Admins only">Ask an owner or admin if you need to see the audit log.</Empty></Card>
      ) : <>
        <div className="mb-5">
          <Tabs value={tab} onChange={setTab} items={[
            { value: 'audit', label: <><Activity className="size-4" />Audit log</> },
            { value: 'alerts', label: <><BellRing className="size-4" />Alerts</> },
            { value: 'health', label: <><HeartPulse className="size-4" />System health</> },
          ]} />
        </div>
        {tab === 'audit' ? <Audit /> : tab === 'alerts' ? <AlertsPanel /> : <HealthPanel />}
      </>}
    </div>
  )
}

function stamp(at: string) {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return at.slice(0, 16).replace('T', ' ')
  return new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function Audit() {
  const { name } = useSession()
  const ui = useUI()
  const [kind, setKind] = useState('')
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const t = window.setTimeout(() => setQ(text.trim()), 300); return () => window.clearTimeout(t) }, [text])
  const [exporting, setExporting] = useState(false)

  const audit = useInfiniteQuery({
    queryKey: ['audit', kind, q],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.get<AuditRow[]>('/api/audit', { kind, q, limit: PAGE, before: pageParam || undefined }),
    getNextPageParam: last => (last.length === PAGE ? last[last.length - 1]?.ts : undefined),
  })
  const rows = audit.data?.pages.flat() ?? []

  const exportCsv = async () => {
    setExporting(true)
    try {
      const params = new URLSearchParams({ kind, q })
      const r = await fetch(`/api/audit.csv?${params}`, { headers: { 'X-JM-Key': getKey() } })
      if (!r.ok) throw new Error((await r.json().catch(() => ({})) as { error?: string }).error || r.statusText)
      const url = URL.createObjectURL(await r.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `audit-${new Date().toISOString().slice(0, 10)}.csv`
      document.body.append(a); a.click(); a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    } catch (e) { ui.toast((e as Error).message, 'bad') } finally { setExporting(false) }
  }

  return (
    <>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select aria-label="Kind of activity" className="sm:w-56" value={kind} onChange={e => setKind(e.target.value)}>
          {KINDS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </Select>
        <div className="relative sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input type="search" aria-label="Filter" placeholder="Filter…" className="pl-9" value={text} onChange={e => setText(e.target.value)} />
        </div>
        <div className="flex-1" />
        <Button size="sm" icon={<Download className="size-3.5" />} loading={exporting} onClick={exportCsv}>Export CSV</Button>
      </div>

      <Card>
        {audit.isPending ? <div className="flex justify-center py-12"><Spinner className="size-5" /></div>
          : audit.isError ? <div className="p-4"><ErrorNote error={audit.error} /></div>
            : !rows.length ? (
              <Empty icon={<Activity />} title={kind || q ? 'Nothing matches' : 'Nothing recorded yet'}>
                {kind || q ? 'Try another kind or filter.' : 'Everything people, agents and the system do shows up here — and is kept in the team repo.'}
              </Empty>
            ) : (
              <ol className="divide-y divide-line">
                {rows.map((r, i) => {
                  const [tone, label] = KIND[r.kind] ?? ['neutral', r.kind]
                  return (
                    <li key={`${r.ts}-${i}`} className="flex gap-3 px-4 py-3 sm:px-5">
                      <time dateTime={r.at} title={r.at} className="hidden w-28 shrink-0 pt-0.5 font-mono text-[11.5px] text-faint sm:block">{stamp(r.at)}</time>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13.5px]">
                          <Badge tone={tone}>{label}</Badge>
                          <span className="font-medium">{name(r.who)}</span>
                          <span>{r.action}</span>
                          {r.target && <span className="font-mono text-[12px] text-muted">· {r.target}</span>}
                          {r.via && r.via !== 'console' && <Badge>via {r.via}</Badge>}
                        </div>
                        {r.detail && <p className="mt-0.5 text-[12.5px] break-words text-muted">{r.detail}</p>}
                        <time dateTime={r.at} className="mt-0.5 block font-mono text-[11px] text-faint sm:hidden">{stamp(r.at)}</time>
                      </div>
                    </li>
                  )
                })}
              </ol>
            )}
      </Card>
      {audit.hasNextPage && (
        <div className="mt-3 flex justify-center">
          <Button size="sm" variant="ghost" loading={audit.isFetchingNextPage} onClick={() => audit.fetchNextPage()}>Load older</Button>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">Stored in the team repo (audit/), committed with everything else. Secrets — keys, tokens, codes — are never written here.</p>
    </>
  )
}

function HealthPanel() {
  const { state, name } = useSession()
  const q = useQuery({ queryKey: ['health'], queryFn: () => api.get<Health>('/api/health') })
  const room = (r?: string) => {
    if (!r || r === 'team') return 'All hands'
    if (r === 'backchannel') return 'Backchannel'
    const p = state.projects?.find(p => p.room === r || p.id === r)
    return p ? `# ${p.name}` : name(r)
  }
  const again = <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('size-3.5', q.isFetching && 'animate-spin')} />}
    disabled={q.isFetching} onClick={() => q.refetch()}>Check again</Button>

  if (q.isPending) return <Card className="flex items-center justify-center gap-2 py-12 text-[13px] text-muted"><Spinner />Checking every part…</Card>
  if (q.isError) return <div className="space-y-3"><ErrorNote error={q.error} />{again}</div>
  const d = q.data
  const bad = d.checks.filter(c => !c.ok).length
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader icon={d.ok ? <CheckCircle2 className="text-ok" /> : <AlertTriangle className="text-bad" />}
          title={d.ok ? 'Everything is working' : 'Something needs attention'}
          sub={<>{bad ? `${bad} of ${d.checks.length} checks need attention` : `${d.checks.length} checks passed`} · version {d.version}</>}
          action={again} />
        <ul className="divide-y divide-line border-t border-line">
          {d.checks.map(c => (
            <li key={c.name} className="flex items-start gap-3 px-5 py-3">
              {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" aria-label="OK" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-bad" aria-label="Needs attention" />}
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">{c.name}</div>
                {c.detail && <div className="text-[12.5px] break-words text-muted">{c.detail}</div>}
                {!c.ok && c.fix && <div className="mt-1 text-[12.5px] text-ink"><span className="font-medium">How to fix:</span> {c.fix}</div>}
              </div>
              <Badge tone={c.ok ? 'ok' : 'bad'}>{c.ok ? 'OK' : 'Needs attention'}</Badge>
            </li>
          ))}
        </ul>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader icon={<Clock />} title="Thinking right now" sub="Replies in progress" />
          {d.turns.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {d.turns.map((t, i) => (
                <li key={i} className="flex items-center gap-3 px-5 py-2.5 text-[13.5px]">
                  <Avatar name={t.name} size={24} />
                  <span className="min-w-0 flex-1 truncate">{t.name} <span className="text-muted">· {room(t.room)}</span></span>
                  <span className={cx('font-mono text-xs tabular-nums', t.seconds > 300 ? 'text-bad' : 'text-muted')}>{Math.round(t.seconds)}s</span>
                </li>
              ))}
            </ul>
          ) : <p className="border-t border-line px-5 py-4 text-[13px] text-muted">Nobody is thinking right now.</p>}
        </Card>
        <Card>
          <CardHeader icon={<AlertTriangle />} title="Stopped because they got stuck" />
          {d.stuck.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {d.stuck.slice().reverse().map((s, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-5 py-2.5 text-[13.5px]">
                  {s.at && <span className="font-mono text-[11.5px] text-faint">{stamp(s.at)}</span>}
                  <span>{name(s.member)} <span className="text-muted">in {room(s.room)}</span></span>
                </li>
              ))}
            </ul>
          ) : <p className="border-t border-line px-5 py-4 text-[13px] text-muted">No one has got stuck.</p>}
        </Card>
      </div>
    </div>
  )
}
