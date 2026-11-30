import { AlertTriangle, CheckCircle2, Lock, Plus, Radar, Search, Settings2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useSession } from '@/lib/session'
import { Button, Card, Empty, ErrorNote, PageHeader, Spinner, Tabs } from '@/components/ui'
import { clock, useElapsed, useOppAction, useOpps } from './bits'
import { AddLeadDialog } from './dialogs'
import { LeadDrawer } from './LeadDrawer'
import { Pipeline } from './Pipeline'
import { PlatformsTab } from './PlatformsTab'
import { SetupTab } from './SetupTab'
import { labelOf, type HuntResult, type OppData } from './types'

type Tab = 'pipeline' | 'setup' | 'platforms'

/** Opportunities: find paid work, qualify it, draft proposals you approve, and turn wins into projects. */
export default function OpportunitiesPage() {
  const { can } = useSession()
  const nav = useNavigate()
  const { tab } = useParams()
  const [sp, setSp] = useSearchParams()
  const current: Tab = tab === 'setup' || tab === 'platforms' ? tab : 'pipeline'
  const admin = can('admin')
  const q = useOpps(admin)
  const [adding, setAdding] = useState(false)
  const [huntResult, setHuntResult] = useState<HuntResult | null>(null)
  const hunt = useOppAction<HuntResult>(r => setHuntResult(r))
  const huntSecs = useElapsed(hunt.isPending)

  const leadId = sp.get('lead')
  const openLead = (id: string | null) => {
    const next = new URLSearchParams(sp)
    if (id) next.set('lead', id); else next.delete('lead')
    setSp(next, { replace: !id })
  }
  const go = (t: Tab) => nav(t === 'pipeline' ? '/opportunities' : `/opportunities/${t}`)

  const d = q.data
  const huntable = useMemo(() => huntSources(d), [d])

  if (!admin) {
    return (
      <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
        <PageHeader title="Opportunities" />
        <Card><Empty icon={<Lock />} title="Only admins can see opportunities">Leads, proposals and client conversations are private business data.</Empty></Card>
      </div>
    )
  }

  const huntBtn = (
    <Button variant="primary" icon={<Radar className="size-4" />} loading={hunt.isPending}
      disabled={!huntable.length}
      title={huntable.length ? `Search ${huntable.map(s => labelOf(d, s)).join(', ')} now` : 'Turn on a feed (or Freelancer.com with a Vault token) in Setup first'}
      onClick={() => { setHuntResult(null); hunt.mutate({ action: 'hunt' }) }}>
      {hunt.isPending ? `Hunting… ${clock(huntSecs)}` : 'Hunt now'}
    </Button>
  )

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Opportunities"
        sub={d ? subLine(d) : 'Find paid work, qualify it, and send proposals you approved.'}
        actions={current === 'pipeline' && d ? <>
          <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add a lead</Button>
          {huntBtn}
        </> : undefined} />

      <div className="mb-5">
        <Tabs<Tab> value={current} onChange={go} items={[
          { value: 'pipeline', label: 'Pipeline', count: d ? d.items.filter(o => !['lost', 'skipped', 'archived', 'won'].includes(o.status)).length : undefined },
          { value: 'setup', label: 'Setup' },
          { value: 'platforms', label: 'Platforms' },
        ]} />
      </div>

      {q.isPending ? <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
        : q.isError ? <ErrorNote error={q.error} />
          : current === 'setup' ? <SetupTab data={q.data} />
            : current === 'platforms' ? <PlatformsTab data={q.data} />
              : <>
                {hunt.isPending && (
                  <div className="mb-4 flex items-center gap-3 border border-info/35 bg-info-soft px-3.5 py-2.5 text-[13px]" role="status">
                    <Spinner className="text-info" />
                    <span className="flex-1">Hunting on {huntable.map(s => labelOf(d, s)).join(', ')} and scoring new leads — this can take a few minutes.</span>
                    <span className="font-mono text-[12px] text-muted tabular-nums">{clock(huntSecs)}</span>
                  </div>
                )}
                {huntResult && !hunt.isPending && <HuntSummary r={huntResult} data={q.data} onClose={() => setHuntResult(null)} />}
                {!q.data.profile.enabled && q.data.items.length > 0 && (
                  <div className="mb-4 flex flex-wrap items-center gap-3 border border-warn/35 bg-warn-soft px-3.5 py-2.5 text-[13px]">
                    <AlertTriangle className="size-4 text-warn" />
                    <span className="flex-1">Hunting is off — no scheduled hunts run. Your pipeline still works.</span>
                    <Button size="sm" onClick={() => go('setup')}>Open setup</Button>
                  </div>
                )}
                {q.data.items.length === 0 ? (
                  <Card>
                    {!q.data.profile.enabled ? (
                      <Empty icon={<Settings2 />} title="Set up what you sell first"
                        action={<div className="flex flex-wrap justify-center gap-2">
                          <Button variant="primary" onClick={() => go('setup')}>Set up hunting</Button>
                          <Button onClick={() => setAdding(true)} icon={<Plus className="size-4" />}>Add a lead by hand</Button>
                        </div>}>
                        Tell Foundry your skills, rate and where to look. A teammate then finds and scores leads, and drafts
                        proposals you approve — nothing is ever sent without you.
                      </Empty>
                    ) : (
                      <Empty icon={<Search />} title="No leads yet"
                        action={<div className="flex flex-wrap justify-center gap-2">
                          {huntBtn}
                          <Button onClick={() => setAdding(true)} icon={<Plus className="size-4" />}>Add a lead</Button>
                        </div>}>
                        {huntable.length ? 'Run a hunt now, or wait for the next scheduled one.' : 'No source that Foundry can search is turned on — pick a feed in Setup, or paste leads by hand.'}
                      </Empty>
                    )}
                  </Card>
                ) : <Pipeline data={q.data} onOpen={openLead} />}
              </>}

      {d && <AddLeadDialog open={adding} data={d} onClose={() => setAdding(false)} onAdded={id => { setAdding(false); openLead(id) }} />}
      {d && <LeadDrawer data={d} id={leadId} onClose={() => openLead(null)} />}
    </div>
  )
}

function huntSources(d?: OppData): string[] {
  if (!d) return []
  return d.profile.sources.filter(s => d.platforms[s]?.mode === 'feed' || (s === 'freelancer' && !!d.profile.freelancer_entry))
}

function subLine(d: OppData) {
  const open = d.items.filter(o => ['found', 'qualified', 'drafting', 'proposal_pending', 'approved', 'sent', 'conversation'].includes(o.status)).length
  const waiting = d.counts.proposal_pending ?? 0
  return <>
    <b className="text-ink">{open}</b> open {open === 1 ? 'lead' : 'leads'}
    {waiting > 0 && <> · <b className="text-warn">{waiting}</b> {waiting === 1 ? 'proposal waits' : 'proposals wait'} for your approval</>}
    {d.hunter && <> · hunter: {d.hunter.name}</>}
  </>
}

function HuntSummary({ r, data, onClose }: { r: HuntResult; data: OppData; onClose: () => void }) {
  const errs = Object.entries(r.errors ?? {})
  return (
    <div className="mb-4 border border-line bg-surface px-3.5 py-2.5 text-[13px]" role="status">
      <div className="flex items-start gap-3">
        {errs.length ? <AlertTriangle className="mt-0.5 size-4 text-warn" /> : <CheckCircle2 className="mt-0.5 size-4 text-ok" />}
        <div className="min-w-0 flex-1">
          <p><b>Hunt finished:</b> {r.new} new {r.new === 1 ? 'lead' : 'leads'}, {r.scored} scored
            {errs.length > 0 && <>, {errs.length} {errs.length === 1 ? 'source' : 'sources'} failed</>}.
            {r.new > 0 && r.scored < r.new && <span className="text-muted"> Unscored leads stay in Found — the model didn’t answer for them.</span>}</p>
          {errs.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-[12px] text-muted">
              {errs.map(([s, e]) => <li key={s}><b className="font-medium text-bad">{labelOf(data, s)}:</b> {e}</li>)}
            </ul>
          )}
        </div>
        <button type="button" aria-label="Dismiss" onClick={onClose} className="text-muted hover:text-ink"><X className="size-4" /></button>
      </div>
    </div>
  )
}
