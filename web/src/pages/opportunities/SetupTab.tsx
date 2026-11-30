import { useQuery } from '@tanstack/react-query'
import { Bot, ExternalLink, KeyRound, Plug, Save, UserPlus } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, CardHeader, cx, Field, Input, Select, Textarea } from '@/components/ui'
import type { VaultData } from '@/pages/vault/types'
import { ChipInput, useOppAction } from './bits'
import { MODE_GROUP, MODE_LABEL, MODE_ORDER, MODE_TONE, PLATFORM_RULES, type ConnectorId, type ConnectorTest, type OppData, type Profile } from './types'

/** What you sell, where to look, and how hard the hunter may push. Saved with {action:"profile"}. */
export function SetupTab({ data }: { data: OppData }) {
  const { state, can } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const owner = can('owner')
  const [p, setP] = useState<Profile>(data.profile)
  const [saved, setSaved] = useState<Profile>(data.profile)
  const vault = useQuery({ queryKey: ['vault'], queryFn: () => api.get<VaultData>('/api/vault'), enabled: owner })
  const save = useOppAction<OppData>(r => { setP(r.profile); setSaved(r.profile); ui.toast('Opportunities setup saved') })
  const dirty = JSON.stringify(p) !== JSON.stringify(saved)
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setP(x => ({ ...x, [k]: v }))

  const teammates = (state.members ?? []).filter(m => !m.assistant)
  const manager = teammates.find(m => m.manager === true)
  const hasBizDev = teammates.some(m => /business|sales|bizdev|account/i.test(`${m.role} ${m.name}`))
  const flEntries = useMemo(() => {
    const all = vault.data?.entries ?? []
    const fl = all.filter(e => /freelancer/i.test(`${e.platform} ${e.label ?? ''}`))
    return { list: fl.length ? fl : all, matched: fl.length > 0 }
  }, [vault.data])
  const toggleSource = (id: string) => set('sources', p.sources.includes(id) ? p.sources.filter(s => s !== id) : [...p.sources, id])

  const missingFl = p.sources.includes('freelancer') && !p.freelancer_entry

  return (
    <div className="space-y-4 pb-16">
      <Card>
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-semibold">Hunting is {p.enabled ? 'on' : 'off'}</p>
            <p className="text-[12.5px] text-muted">
              {p.enabled ? `Every ${p.every_hours}h the hunter checks your sources and scores new leads. Proposals are always drafts you approve.`
                : 'No scheduled hunts. You can still hunt by hand and add leads yourself.'}
            </p>
          </div>
          <Toggle checked={p.enabled} onChange={v => set('enabled', v)} label="Hunting on" />
        </div>
      </Card>

      <Card>
        <CardHeader title="What you sell" sub="The hunter scores leads and writes proposals only from this." />
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Headline" hint="One line a client would understand.">
              <Input value={p.headline} maxLength={300} onChange={e => set('headline', e.target.value)} placeholder="e.g. I build and fix Django + React apps for small SaaS teams" />
            </Field>
          </div>
          <Field label="Skills" hint="Press Enter or comma to add.">
            <ChipInput value={p.skills} onChange={v => set('skills', v)} placeholder="python, react, postgres…" />
          </Field>
          <Field label="Rate" hint="Used for proposal prices.">
            <Input value={p.rate} maxLength={80} onChange={e => set('rate', e.target.value)} placeholder="e.g. $60/h or from $800 per project" />
          </Field>
          <Field label="Search keywords" hint="What feeds and APIs are searched for.">
            <ChipInput value={p.keywords} onChange={v => set('keywords', v)} placeholder="django, api integration…" />
          </Field>
          <Field label="Exclude" hint="Leads mentioning any of these are dropped.">
            <ChipInput value={p.exclude} onChange={v => set('exclude', v)} placeholder="wordpress, unpaid, crypto…" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Portfolio proof points" hint={<>The hunter may only cite these — it never invents clients, numbers or reviews. One per line.</>}>
              <Textarea rows={5} maxLength={3000} value={p.portfolio} onChange={e => set('portfolio', e.target.value)}
                placeholder={'e.g. Cut a Shopify store’s page load from 6s to 1.4s (2025)\nBuilt the billing API for a 40-person SaaS'} />
            </Field>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="The hunter" icon={<Bot />} sub="Which AI teammate finds, scores and drafts — and how hard it may push." />
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Field label="Hunter" hint={!owner ? 'Only the owner can change the hunter.' : !p.hunter ? `Empty uses your manager${manager ? ` (${manager.name})` : ''}.` : undefined}>
              <Select value={p.hunter} disabled={!owner} onChange={e => set('hunter', e.target.value)}>
                <option value="">Manager (default){manager ? ` — ${manager.name}` : ''}</option>
                {teammates.filter(m => m.manager !== true).map(m => <option key={m.id} value={m.id}>{m.name} — {m.role}</option>)}
              </Select>
            </Field>
            {!hasBizDev && (
              <div className="flex items-start gap-2 border border-line bg-sunken px-3 py-2 text-[12.5px]">
                <UserPlus className="mt-0.5 size-4 shrink-0 text-accent" />
                <p className="flex-1 text-muted">No business developer on the team yet. Hiring one keeps lead work away from your delivery teammates.
                  {' '}<button type="button" className="text-accent hover:underline" onClick={() => nav('/studio')}>Hire a “Business developer” in Studio</button></p>
              </div>
            )}
          </div>
          <Field label={`Minimum fit score: ${p.min_score}`} hint="Leads below this (or with red flags) are skipped automatically.">
            <input type="range" min={0} max={100} step={5} value={p.min_score} onChange={e => set('min_score', Number(e.target.value))}
              className="h-9 w-full accent-[var(--c-accent)]" />
          </Field>
          <Field label="Proposals per day (cap)" hint="A hard stop against proposal spam. 0 turns drafting off.">
            <Input type="number" min={0} max={50} value={p.daily_proposals} onChange={e => set('daily_proposals', clamp(e.target.value, 0, 50))} className="font-mono" />
          </Field>
          <Field label="Hunt every (hours)" hint="Only while hunting is on. At least every 6 hours — job feeds ask for polite polling.">
            <Input type="number" min={6} max={168} value={p.every_hours} onChange={e => set('every_hours', clamp(e.target.value, 6, 168))} className="font-mono" />
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader title="Where to look" sub="Only channels the platform allows. Assisted and tracker platforms are never visited by hunts." />
        <div className="divide-y divide-line">
          {MODE_ORDER.map(md => {
            const ids = Object.keys(data.platforms).filter(id => data.platforms[id].mode === md && id !== 'manual')
            if (!ids.length) return null
            return (
              <div key={md} className="px-4 py-3.5">
                <div className="flex items-center gap-2">
                  <Badge tone={MODE_TONE[md]}>{MODE_LABEL[md]}</Badge>
                  <h4 className="text-[13px] font-semibold">{MODE_GROUP[md].title}</h4>
                </div>
                <p className="mt-1 text-[12.5px] text-muted">{MODE_GROUP[md].note}
                  {(md === 'assisted' || md === 'tracker') && ' Ticking one lists it first when you add a lead.'}</p>
                <ul className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {ids.map(id => (
                    <li key={id}>
                      <label className={cx('flex h-full cursor-pointer gap-2.5 border px-3 py-2 transition',
                        p.sources.includes(id) ? 'border-accent/40 bg-accent-soft' : 'border-line hover:border-line-strong')}>
                        <input type="checkbox" checked={p.sources.includes(id)} onChange={() => toggleSource(id)} className="mt-0.5 size-4 shrink-0 accent-[var(--c-accent)]" />
                        <span className="min-w-0">
                          <span className="flex items-center gap-1 text-[13px] font-medium">{data.platforms[id].label}
                            {data.platforms[id].url && <a href={data.platforms[id].url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${data.platforms[id].label}`}
                              className="text-faint hover:text-accent" onClick={e => e.stopPropagation()}><ExternalLink className="size-3" /></a>}</span>
                          <span className="block text-[12px] text-muted">{PLATFORM_RULES[id]?.rule}</span>
                        </span>
                      </label>
                      {id === 'freelancer' && p.sources.includes('freelancer') && (
                        <FreelancerEntry owner={owner} value={p.freelancer_entry} onChange={v => set('freelancer_entry', v)}
                          auto={p.freelancer_auto} onAuto={v => set('freelancer_auto', v)}
                          entries={flEntries.list} matched={flEntries.matched} loading={vault.isPending && owner} onVault={() => nav('/vault')} />
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      </Card>

      <Card>
        <CardHeader title="Official connectors (MCP)" icon={<Plug />}
          sub="Upwork and Contra through their official MCP servers — never scraping or browser automation. A platform switches from Assisted to API once its URL and Vault token are set." />
        <div className="grid gap-3 p-4 lg:grid-cols-2">
          {(['upwork', 'contra'] as ConnectorId[]).map(id => (
            <ConnectorCard key={id} id={id} data={data} p={p} set={set} owner={owner} dirty={dirty}
              entries={vault.data?.entries ?? []} loading={vault.isPending && owner} onVault={() => nav('/vault')} />
          ))}
        </div>
      </Card>

      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-canvas/95 px-4 py-3 backdrop-blur sm:mx-0 sm:border sm:bg-surface">
        {missingFl && <span className="mr-auto text-[12px] text-warn">Freelancer.com is ticked but has no Vault token — hunts skip it.</span>}
        {dirty && !missingFl && <span className="mr-auto text-[12px] text-muted">Unsaved changes</span>}
        <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setP(saved)}>Discard</Button>
        <Button variant="primary" icon={<Save className="size-4" />} disabled={!dirty} loading={save.isPending}
          onClick={() => save.mutate({ action: 'profile', profile: p })}>Save setup</Button>
      </div>
    </div>
  )
}

function FreelancerEntry({ owner, value, onChange, auto, onAuto, entries, matched, loading, onVault }: {
  owner: boolean; value: string; onChange: (v: string) => void; auto: boolean; onAuto: (v: boolean) => void
  entries: VaultData['entries']; matched: boolean; loading: boolean; onVault: () => void
}) {
  return (
    <div className="mt-1.5 border border-line bg-surface px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-[12.5px] font-medium"><KeyRound className="size-3.5 text-muted" />Freelancer.com API token (from the Vault)</p>
      {!owner ? (
        <p className="mt-1 text-[12px] text-muted">{value ? <>Using Vault entry <span className="font-mono">{value}</span>. </> : 'No token chosen. '}Only the owner can choose a Vault entry.</p>
      ) : loading ? <p className="mt-1 text-[12px] text-faint">Loading the Vault…</p>
        : entries.length === 0 ? (
          <Note>No Vault entries yet. <button type="button" className="text-accent hover:underline" onClick={onVault}>Add one in the Vault</button> — platform
            “Freelancer.com”, kind token, access “Can act”, approval “Ask first time per project”.</Note>
        ) : <>
          <Select className="mt-1.5" value={value} onChange={e => onChange(e.target.value)} aria-label="Freelancer.com Vault entry">
            <option value="">Choose an entry…</option>
            {entries.map(e => <option key={e.id} value={e.id}>{e.label || e.platform} · {e.platform}{e.secret !== 'configured' ? ` (secret ${e.secret})` : ''}</option>)}
          </Select>
          {!matched && <Note>No entry has platform “Freelancer” — showing all entries. <button type="button" className="text-accent hover:underline" onClick={onVault}>Open the Vault</button></Note>}
          <Note>Search reads with it; each bid is sent only after you approve it in the Inbox. Set the entry’s approval to
            “Ask first time per project” — every bid already needs your approval, and “Ask every time” makes each bid and each search wait on a
            second request. This entry is reserved for Opportunities: teammates can’t use it through their own API calls.</Note>
          <label className="mt-2 flex cursor-pointer items-start gap-2 text-[12.5px]">
            <input type="checkbox" checked={auto} onChange={e => onAuto(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--c-accent)]" />
            <span><b className="font-medium">Search Freelancer.com on scheduled hunts too</b>
              <span className="block text-muted">Off: only “Hunt now” searches it. Freelancer.com’s terms (§33) require written permission for automated
                access, including the API — turn this on only once Freelancer has given you that permission.</span></span>
          </label>
        </>}
    </div>
  )
}

const CONNECTOR_COPY: Record<ConnectorId, { name: string; match: RegExp; urlKey: 'upwork_mcp_url' | 'contra_mcp_url'; entryKey: 'upwork_entry' | 'contra_entry' }> = {
  upwork: { name: 'Upwork', match: /upwork/i, urlKey: 'upwork_mcp_url', entryKey: 'upwork_entry' },
  contra: { name: 'Contra', match: /contra/i, urlKey: 'contra_mcp_url', entryKey: 'contra_entry' },
}

function ConnectorCard({ id, data, p, set, owner, dirty, entries, loading, onVault }: {
  id: ConnectorId; data: OppData; p: Profile; set: <K extends keyof Profile>(k: K, v: Profile[K]) => void
  owner: boolean; dirty: boolean; entries: VaultData['entries']; loading: boolean; onVault: () => void
}) {
  const c = CONNECTOR_COPY[id]
  const info = data.connectors?.[id]
  const [result, setResult] = useState<ConnectorTest | null>(null)
  const test = useOppAction<ConnectorTest>(r => setResult(r))
  const url = p[c.urlKey]
  const entry = p[c.entryKey]
  const matching = entries.filter(e => c.match.test(`${e.platform} ${e.label ?? ''}`))
  const list = matching.length ? matching : entries
  const ready = Boolean(info?.ready)
  return (
    <div className="flex flex-col gap-2.5 border border-line px-3.5 py-3">
      <div className="flex items-center gap-2">
        <h4 className="text-[13.5px] font-semibold">{c.name}</h4>
        <Badge tone={ready ? 'accent' : 'neutral'}>{ready ? 'API' : 'Assisted'}</Badge>
        <span className="ml-auto text-[11.5px] text-faint">{ready ? 'Connected (saved)' : 'Not set up'}</span>
      </div>
      <Field label="MCP server URL" hint={info?.default_url ? <>Default <span className="font-mono">{info.default_url}</span> — {c.name} may publish a different one; https only.</> : <>Paste the URL {c.name} gives you; https only.</>}>
        <Input value={url} maxLength={300} disabled={!owner} onChange={e => set(c.urlKey, e.target.value.trim())} placeholder="https://…" className="font-mono" />
        {!owner && <Note>Only the owner can change where the token is sent.</Note>}
      </Field>
      <div>
        <p className="flex items-center gap-1.5 text-[12.5px] font-medium"><KeyRound className="size-3.5 text-muted" />Access token (from the Vault)</p>
        {!owner ? (
          <Note>{entry ? <>Using Vault entry <span className="font-mono">{entry}</span>. </> : 'No token chosen. '}Only the owner can choose a Vault entry.</Note>
        ) : loading ? <Note>Loading the Vault…</Note>
          : entries.length === 0 ? (
            <Note>No Vault entries yet. <button type="button" className="text-accent hover:underline" onClick={onVault}>Add one in the Vault</button> — platform
              “{c.name}”, kind token, access “Can act”, approval “Ask first time per project”.</Note>
          ) : <>
            <Select className="mt-1.5" value={entry} onChange={e => set(c.entryKey, e.target.value)} aria-label={`${c.name} Vault entry`}>
              <option value="">None — stay assisted</option>
              {list.map(e => <option key={e.id} value={e.id}>{e.label || e.platform} · {e.platform}{e.secret !== 'configured' ? ` (secret ${e.secret})` : ''}</option>)}
            </Select>
            {!matching.length && <Note>No entry has platform “{c.name}” — showing all entries.</Note>}
            <Note>Sent only as a Bearer token to the URL above. The entry is reserved for Opportunities: teammates can’t use it through their own API calls.</Note>
          </>}
      </div>
      {id === 'upwork' && <>
        <Field label="AI label" hint="Upwork requires agent output to be labelled: this line is appended to every proposal sent through the connector.">
          <Input value={p.ai_label} maxLength={200} disabled={!owner} onChange={e => set('ai_label', e.target.value)} placeholder="Drafted with AI assistance, reviewed by me." />
        </Field>
        <label className="flex cursor-pointer items-start gap-2 text-[12.5px]">
          <input type="checkbox" checked={p.upwork_auto} disabled={!owner} onChange={e => set('upwork_auto', e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--c-accent)]" />
          <span><b className="font-medium">Search Upwork on scheduled hunts too</b>
            <span className="block text-muted">Off: only “Hunt now” searches it. Tick “Upwork” under Where to look as well.</span></span>
        </label>
      </>}
      {id === 'contra' && (
        <label className="flex cursor-pointer items-start gap-2 text-[12.5px]">
          <input type="checkbox" checked={p.contra_auto} disabled={!owner} onChange={e => set('contra_auto', e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--c-accent)]" />
          <span><b className="font-medium">Search Contra on scheduled hunts too</b>
            <span className="block text-muted">Off: only “Hunt now” searches it. Tick “Contra” under Where to look as well.</span></span>
        </label>
      )}
      <ul className="list-disc space-y-0.5 pl-4 text-[12px] text-muted">
        {(info?.notes ?? []).map(n => <li key={n}>{n}</li>)}
        <li>Each proposal is a draft you approve in the Inbox; your approval is the confirmation Foundry sends. Client replies stay copy-and-send.</li>
        <li>Built from public descriptions of the server — not yet verified against a live account. Test the connection to see its real tools.</li>
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={!ready || dirty || !owner} loading={test.isPending}
          onClick={() => { setResult(null); test.mutate({ action: 'test_connector', platform: id }) }}>Test connection</Button>
        {dirty && <span className="text-[11.5px] text-faint">Save first</span>}
      </div>
      {result && <ConnectorResult r={result} />}
    </div>
  )
}

function ConnectorResult({ r }: { r: ConnectorTest }) {
  if (!r.ok) return <p className="border border-line bg-sunken px-3 py-2 text-[12px] text-warn">{r.error ?? 'The test failed.'}</p>
  return (
    <div className="space-y-1.5 border border-line bg-sunken px-3 py-2 text-[12px]">
      <p className="text-ink">Connected{r.server?.name ? ` to ${r.server.name}${r.server.version ? ` ${r.server.version}` : ''}` : ''}: {r.tools?.length ?? 0} tools.</p>
      {r.matched && Object.keys(r.matched).length > 0 && (
        <p className="text-muted">Foundry uses: {Object.entries(r.matched).map(([op, t]) => <span key={op} className="mr-2 font-mono">{op}→{t}</span>)}</p>
      )}
      {r.missing && r.missing.length > 0 && <p className="text-warn">Not found: {r.missing.join(', ')}</p>}
      <p className="text-faint"><span className="font-mono">{(r.tools ?? []).join(', ') || '(none)'}</span></p>
    </div>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-1 text-[12px] text-muted">{children}</p>
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={cx('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition',
        checked ? 'border-accent bg-accent' : 'border-line-strong bg-sunken')}>
      <span className={cx('inline-block size-4.5 rounded-full bg-surface transition', checked ? 'translate-x-[22px]' : 'translate-x-[3px]')} />
    </button>
  )
}

function clamp(v: string, lo: number, hi: number) {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo
}
