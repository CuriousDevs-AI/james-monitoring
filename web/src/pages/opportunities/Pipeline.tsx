import { ChevronLeft, ChevronRight, Flag, RefreshCw, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { ago } from '@/lib/format'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Input, Select } from '@/components/ui'
import { PlatformChip, ScoreBar, useOppAction } from './bits'
import { labelOf, modeOf, STAGES, STATUS_LABEL, STATUS_TONE, type Opp, type OppData, type StageId } from './types'

/** The kanban: one column per stage, filters on top. Lost / skipped is collapsed by default. */
export function Pipeline({ data, onOpen }: { data: OppData; onOpen: (id: string) => void }) {
  const [platform, setPlatform] = useState('')
  const [minScore, setMinScore] = useState(0)
  const [text, setText] = useState('')
  const [showClosed, setShowClosed] = useState(false)

  const shown = useMemo(() => {
    const t = text.trim().toLowerCase()
    return data.items.filter(o =>
      (!platform || o.platform === platform)
      && (minScore === 0 || (o.score ?? -1) >= minScore)
      && (!t || `${o.title} ${o.client ?? ''} ${o.description ?? ''} ${(o.tags ?? []).join(' ')}`.toLowerCase().includes(t)))
  }, [data.items, platform, minScore, text])

  const byStage = useMemo(() => {
    const m = Object.fromEntries(STAGES.map(s => [s.id, [] as Opp[]])) as Record<StageId, Opp[]>
    for (const o of shown) {
      const s = STAGES.find(s => s.statuses.includes(o.status))
      if (s) m[s.id].push(o)
    }
    return m
  }, [shown])

  const present = useMemo(() => [...new Set(data.items.map(o => o.platform))].sort((a, b) => labelOf(data, a).localeCompare(labelOf(data, b))), [data])
  const cap = data.profile.daily_proposals
  const capHit = data.drafted_today >= cap
  const filtered = !!(platform || minScore || text.trim())
  const ui = useUI()
  const sync = useOppAction<SyncResult>(r => ui.toast(syncText(r), Object.keys(r.errors ?? {}).length ? 'bad' : undefined))
  const flOut = data.items.filter(o => o.platform === 'freelancer' && (o.status === 'sent' || o.status === 'conversation')).length

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative sm:w-64">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-faint" />
          <Input aria-label="Search leads" placeholder="Search title, client, text…" value={text} onChange={e => setText(e.target.value)} className="pl-8" />
        </div>
        <Select aria-label="Platform" value={platform} onChange={e => setPlatform(e.target.value)} className="sm:w-48">
          <option value="">All platforms</option>
          {present.map(p => <option key={p} value={p}>{labelOf(data, p)}</option>)}
        </Select>
        <label className="flex h-9 items-center gap-2 border border-line bg-canvas px-2.5 text-[12.5px] sm:w-56">
          <span className="whitespace-nowrap text-muted">Min score</span>
          <input type="range" min={0} max={100} step={5} value={minScore} onChange={e => setMinScore(Number(e.target.value))}
            className="min-w-0 flex-1 accent-[var(--c-accent)]" aria-label="Minimum fit score" />
          <span className="w-6 text-right font-mono tabular-nums">{minScore}</span>
        </label>
        {filtered && <button type="button" className="text-[12.5px] text-accent hover:underline" onClick={() => { setPlatform(''); setMinScore(0); setText('') }}>Clear filters</button>}
        <div className="flex items-center gap-2 sm:ml-auto">
          {!!data.profile.freelancer_entry && (
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} loading={sync.isPending}
              title={`Read bids, awards and client messages for ${flOut} Freelancer.com lead${flOut === 1 ? '' : 's'} that are out (read-only; leads synced in the last 15 minutes are skipped)`}
              onClick={() => sync.mutate({ action: 'sync' })}>Sync now</Button>
          )}
          <Badge tone={capHit ? 'warn' : 'neutral'} className="px-2 py-0.5 text-[12px]">
            <span className="font-mono tabular-nums">{data.drafted_today}</span> of <span className="font-mono tabular-nums">{cap}</span> proposals drafted today
          </Badge>
        </div>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:overflow-x-auto lg:pb-2">
        {STAGES.map(s => {
          const items = byStage[s.id]
          if (s.id === 'closed' && !showClosed) {
            return (
              <button key={s.id} type="button" onClick={() => setShowClosed(true)} aria-label={`Show ${s.label} (${items.length})`}
                className="flex items-center justify-between gap-2 border border-dashed border-line bg-surface px-3 py-2.5 text-[12.5px] text-muted hover:border-line-strong hover:text-ink lg:w-11 lg:shrink-0 lg:flex-col lg:justify-start lg:self-stretch lg:px-0 lg:py-3">
                <ChevronLeft className="hidden size-4 lg:block" />
                <span className="font-medium lg:[writing-mode:vertical-rl]">{s.label}</span>
                <span className="font-mono tabular-nums">{items.length}</span>
              </button>
            )
          }
          return (
            <section key={s.id} aria-label={s.label} className="flex flex-col border border-line bg-sunken/60 lg:w-[248px] lg:shrink-0">
              <header className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2" title={s.hint}>
                <h3 className="flex-1 text-[12.5px] font-semibold">{s.label}</h3>
                <span className="font-mono text-[11.5px] text-muted tabular-nums">{items.length}</span>
                {s.id === 'closed' && (
                  <button type="button" aria-label="Collapse" onClick={() => setShowClosed(false)} className="text-muted hover:text-ink"><ChevronRight className="size-4" /></button>
                )}
              </header>
              <div className="flex flex-col gap-2 p-2 lg:max-h-[calc(100dvh-300px)] lg:min-h-24 lg:overflow-y-auto">
                {items.length === 0
                  ? <p className="px-1 py-3 text-center text-[12px] text-faint">{filtered ? 'Nothing matches' : 'Empty'}</p>
                  : items.map(o => <LeadCard key={o.id} o={o} data={data} onOpen={() => onOpen(o.id)} />)}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

interface SyncResult {
  checked: number; awards: number; lost: number; messages: number; drafts: number; skipped?: string
  errors?: Record<string, string>
}

function syncText(r: SyncResult): string {
  if (r.skipped) return `Freelancer.com sync skipped: ${r.skipped}`
  const parts = [`${r.checked} lead${r.checked === 1 ? '' : 's'} checked`]
  if (r.awards) parts.push(`${r.awards} award${r.awards === 1 ? '' : 's'} (see the Inbox)`)
  if (r.lost) parts.push(`${r.lost} closed as lost`)
  if (r.messages) parts.push(`${r.messages} new message${r.messages === 1 ? '' : 's'}`)
  if (r.drafts) parts.push(`${r.drafts} reply draft${r.drafts === 1 ? '' : 's'} in the Inbox`)
  const errs = Object.values(r.errors ?? {})
  return `Freelancer.com: ${parts.join(' · ')}${errs.length ? ` — ${errs.slice(0, 2).join('; ')}` : ''}`
}

function LeadCard({ o, data, onOpen }: { o: Opp; data: OppData; onOpen: () => void }) {
  const mode = modeOf(data, o.platform)
  const flags = o.red_flags ?? []
  const multi = ['drafting', 'proposal_pending', 'approved', 'lost', 'skipped', 'archived'].includes(o.status)
  return (
    <button type="button" onClick={onOpen}
      className="block w-full border border-line bg-surface p-2.5 text-left transition hover:border-line-strong focus-visible:border-accent">
      <div className="flex items-center justify-between gap-2">
        <PlatformChip label={labelOf(data, o.platform)} mode={mode} className="min-w-0" />
        <span className="shrink-0 text-[11px] text-faint">{ago(o.found_at)}</span>
      </div>
      <p className="mt-1.5 line-clamp-2 text-[13px] leading-snug font-medium">{o.title}</p>
      {(o.client || o.budget) && (
        <p className="mt-0.5 truncate text-[12px] text-muted">
          {o.client}{o.client && o.budget && ' · '}{o.budget && <span className="font-mono">{o.budget}</span>}
        </p>
      )}
      {mode !== 'tracker' && <div className="mt-2"><ScoreBar score={o.score} min={data.profile.min_score} /></div>}
      {o.why && <p className="mt-1 line-clamp-2 text-[11.5px] text-muted">{o.why}</p>}
      {(flags.length > 0 || multi) && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {multi && <Badge tone={STATUS_TONE[o.status]}>{STATUS_LABEL[o.status]}</Badge>}
          {flags.slice(0, 3).map(f => <Badge key={f} tone="bad" className="max-w-full overflow-hidden"><Flag className="size-2.5" />{f}</Badge>)}
          {flags.length > 3 && <Badge tone="bad">+{flags.length - 3}</Badge>}
        </div>
      )}
    </button>
  )
}
