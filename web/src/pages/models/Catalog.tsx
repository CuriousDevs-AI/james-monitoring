// Available models, grouped: on this machine (CLI tools, Ollama), a private / self-hosted endpoint, and cloud APIs.
// Each option shows its real status; picking one opens its setup: sign in, key, install hint, Test, and who uses it.
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Check, Cloud, FlaskConical, HardDrive, LogIn, RefreshCw, Server, Workflow } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, CardHeader, cx, Empty, ErrorNote, Field, Input, Spinner } from '@/components/ui'
import { Checkbox, Chip, CopyButton, KeyBox, ResultLine, type Result } from '@/pages/settings/bits'
import { errText } from '@/pages/settings/text'
import { catStatus, isLocal, roleLabel, ROLES, type CatalogItem, type Route, type Routes } from './lib'
import { TestResult, useModelTest } from './TestResult'

type OnLogin = (provider: string, target?: string) => void
type UseFor = (primary: Route) => void

export function AvailableModels({ q, routes, onLogin, onUseFor }:
  { q: UseQueryResult<CatalogItem[]>; routes: Routes; onLogin: OnLogin; onUseFor: UseFor }) {
  const qc = useQueryClient()
  const [checking, setChecking] = useState(false)
  const recheck = async () => {
    setChecking(true)
    try { qc.setQueryData(['models', 'catalog'], await api.get<CatalogItem[]>('/api/models/catalog', { refresh: 1 })) } catch { /* shown by query */ }
    setChecking(false)
    qc.invalidateQueries({ queryKey: ['models', 'team'] })
  }
  const cat = q.data ?? []
  const machine = cat.filter(x => x.kind === 'cli' || x.kind === 'local' || x.kind === 'opencode')
  const cloud = cat.filter(x => x.kind === 'api')
  const other = cat.filter(x => !machine.includes(x) && !cloud.includes(x))
  return (
    <Card>
      <CardHeader icon={<HardDrive />} title="Available models" sub="Everything Foundry can use, and whether it’s ready. Pick one to set it up."
        action={<Button size="sm" variant="ghost" icon={<RefreshCw className={cx('size-3.5', checking && 'animate-spin')} />} disabled={checking} onClick={recheck}>Check again</Button>} />
      {q.isPending ? <div className="flex items-center justify-center gap-2 py-8 text-[13px] text-muted"><Spinner /> Checking every option…</div>
        : q.isError ? <div className="p-4"><ErrorNote error={q.error} /></div>
        : <div className="divide-y divide-line">
          <Group icon={<HardDrive />} title="On this machine" sub="Subscription CLIs and local models. No API key; local models stay private.">
            {machine.length ? <Tiles items={[...machine, ...other]} onLogin={onLogin} onUseFor={onUseFor} onChanged={recheck} />
              : <Empty icon={<HardDrive />} title="No local options reported" />}
          </Group>
          <Group icon={<Server />} title="Private / self-hosted endpoint" sub="Any OpenAI-compatible server: LM Studio, vLLM, a company gateway.">
            <PrivateEndpoint routes={routes} onUseFor={onUseFor} />
          </Group>
          <Group icon={<Cloud />} title="Cloud APIs" sub="Pay per use or a provider’s free tier. Needs an API key, kept in the Vault.">
            {cloud.length ? <Tiles items={cloud} onLogin={onLogin} onUseFor={onUseFor} onChanged={recheck} />
              : <Empty icon={<Cloud />} title="No cloud options reported" />}
          </Group>
        </div>}
    </Card>
  )
}

function Group({ icon, title, sub, children }: { icon: ReactNode; title: string; sub: string; children: ReactNode }) {
  return (
    <section className="px-4 py-4">
      <div className="mb-3 flex items-start gap-2">
        <span className="mt-0.5 text-faint [&>svg]:size-3.5">{icon}</span>
        <div>
          <h4 className="text-[13px] font-semibold">{title}</h4>
          <p className="text-[12px] text-muted">{sub}</p>
        </div>
      </div>
      {children}
    </section>
  )
}

function Tiles({ items, onLogin, onUseFor, onChanged }: { items: CatalogItem[]; onLogin: OnLogin; onUseFor: UseFor; onChanged: () => void }) {
  const [pick, setPick] = useState<string | null>(null)
  const detailRef = useRef<HTMLDivElement>(null)
  const o = items.find(x => x.id === pick)
  useEffect(() => { if (pick) detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) }, [pick])
  return <>
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {items.map(x => {
        const s = catStatus(x)
        return (
          <button key={x.id} type="button" aria-pressed={pick === x.id} aria-expanded={pick === x.id} onClick={() => setPick(pick === x.id ? null : x.id)}
            className={cx('flex min-w-0 flex-col gap-1.5 border px-3.5 py-3 text-left transition',
              pick === x.id ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-line-strong hover:bg-raised')}>
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1 text-[13.5px] leading-snug font-medium">{x.label}</span>
              <Badge dot tone={s.tone}>{s.text}</Badge>
            </div>
            {x.detail && <span className="line-clamp-2 text-xs text-muted">{x.detail}</span>}
            {x.kind === 'local' && !!x.models?.length && (
              <span className="text-xs text-muted">Pulled: <span className="font-mono text-ink">{x.models.slice(0, 4).join(', ')}{x.models.length > 4 ? ` +${x.models.length - 4}` : ''}</span></span>
            )}
          </button>
        )
      })}
    </div>
    <div ref={detailRef}>
      {o && <div className="mt-3 border border-line bg-surface"><ModelDetail key={o.id} o={o} onLogin={onLogin} onUseFor={onUseFor} onChanged={onChanged} /></div>}
    </div>
  </>
}

function ModelDetail({ o, onLogin, onUseFor, onChanged }: { o: CatalogItem; onLogin: OnLogin; onUseFor: UseFor; onChanged: () => void }) {
  const { state, refresh, name } = useSession()
  const qc = useQueryClient()
  const { toast } = useUI()
  const [model, setModel] = useState(o.kind === 'local' ? o.models?.[0] ?? '' : '')
  const [allowFree, setAllowFree] = useState(false)
  const [who, setWho] = useState<Set<string>>(new Set(['company']))
  const [result, setResult] = useState<Result>(null)
  const [replaceKey, setReplaceKey] = useState(false)
  const test = useModelTest()
  const ocModels = useQuery({ queryKey: ['models', 'opencode'], queryFn: () => api.get<string[]>('/api/opencode/models'), enabled: o.id === 'opencode' })

  const suggestions = useMemo(() => {
    if (o.id !== 'opencode') return (o.models ?? []).map(m => [m, ''] as const)
    const fromProviders = (o.providers ?? []).flatMap(g => g.models.map(m => [m, g.free ? 'free' : g.signed_in ? 'signed in' : 'needs sign-in'] as const))
    const seen = new Set(fromProviders.map(([m]) => m))
    return [...fromProviders, ...(ocModels.data ?? []).filter(m => !seen.has(m)).map(m => [m, ''] as const)]
  }, [o, ocModels.data])

  const toggle = (id: string) => setWho(prev => {
    if (id === 'company') return new Set(['company'])
    const n = new Set(prev); n.delete('company')
    if (n.has(id)) n.delete(id); else n.add(id)
    return n.size ? n : new Set(['company'])
  })

  const route: Route = {
    provider: o.id, model: model.trim(), allow_free: allowFree,
    ...(o.base_url ? { base_url: o.base_url } : {}), ...(o.key_env ? { api_key_env: o.key_env } : {}),
  }
  const assign = useMutation({
    mutationFn: () => api.post('/api/models/assign', { ...route, who: who.has('company') ? 'company' : [...who] }),
    onSuccess: () => {
      const whom = who.has('company') ? 'The company default' : [...who].map(name).join(', ')
      setResult({ tone: 'ok', text: `Saved — ${whom} now ${who.has('company') || who.size === 1 ? 'uses' : 'use'} it` })
      toast('Model assigned'); qc.invalidateQueries(); refresh()
    },
    onError: e => { setResult({ tone: 'bad', text: errText(e) }); toast(errText(e), 'bad') },
  })

  const s = catStatus(o)
  const placeholder = o.id === 'opencode' ? 'provider/model — e.g. zai/glm-4.6 or opencode/big-pickle (free)' : o.kind === 'local' ? 'e.g. llama3.1' : 'Blank = the tool’s default'
  return (
    <div className="space-y-5 px-4 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-[14px] font-semibold">{o.label}</h4>
        <Badge dot tone={s.tone}>{s.text}</Badge>
        {o.sessions && <Badge tone="accent">Keeps sessions across restarts</Badge>}
        {isLocal(route) && <Badge tone="info">Local — Test before Worker / Researcher</Badge>}
      </div>

      <section className="space-y-3">
        <h5 className="text-xs font-medium tracking-wide text-muted uppercase">Get it ready</h5>
        {!o.installed && o.install && (
          <div className="border border-line bg-sunken px-3.5 py-3 text-[13px]">
            <div className="mb-1.5">Install on this machine, then press <b>Check again</b>:</div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 bg-surface px-2 py-1 font-mono text-[12px] break-all">{o.install}</code>
              <CopyButton text={o.install} />
            </div>
          </div>
        )}
        {o.kind === 'cli' && o.installed && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge dot tone={o.ok ? 'ok' : 'bad'}>{o.detail}</Badge>
            <Button size="sm" variant={o.ok ? 'secondary' : 'primary'} icon={<LogIn className="size-3.5" />} onClick={() => onLogin(o.id)}>
              {o.ok ? 'Sign in again' : 'Sign in'}
            </Button>
          </div>
        )}
        {o.kind === 'api' && o.key_env && (
          o.ok && !replaceKey
            ? <div className="flex flex-wrap items-center gap-2"><Badge dot tone="ok">{o.detail}</Badge>
              <Button size="sm" variant="ghost" onClick={() => setReplaceKey(true)}>Replace key</Button></div>
            : <KeyBox env={o.key_env} onSaved={() => { setReplaceKey(false); onChanged() }} />
        )}
        {o.id === 'opencode' && o.installed && (
          <div className="space-y-2.5">
            <p className="text-[13px] text-muted">Providers inside OpenCode — sign in to the ones you want (paste the key or code it asks for). A signed-in provider fills in its first model.</p>
            <div className="flex flex-wrap gap-1.5">
              {(o.providers ?? []).map(g => (
                <Chip key={g.provider} on={!!g.signed_in} title={g.signed_in ? 'Ready — click to use its first model' : 'Click to sign in'}
                  onClick={() => g.signed_in ? setModel(g.models[0] || '') : onLogin('opencode', g.provider)}>
                  {g.provider}{g.free ? ' (free)' : ''}{g.signed_in ? '' : ' — sign in'}
                </Chip>
              ))}
            </div>
            <Button size="sm" variant="ghost" icon={<LogIn className="size-3.5" />} onClick={() => onLogin('opencode')}>Sign in to another provider…</Button>
            <Checkbox checked={allowFree} onChange={setAllowFree}>
              Allow free OpenCode models <span className="text-muted">(they run OpenCode’s own agent — isolated: own folder and home, no secrets)</span>
            </Checkbox>
          </div>
        )}
        {o.kind === 'local' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <Badge dot tone={o.ok ? 'ok' : 'bad'}>{o.detail}</Badge>
              {o.fix && <span className="text-muted">{o.fix}</span>}
            </div>
            {!!o.models?.length && (
              <div className="flex flex-wrap gap-1.5" aria-label="Pulled models">
                {o.models.map(m => <Chip key={m} on={model === m} onClick={() => setModel(m)}>{m}</Chip>)}
              </div>
            )}
          </div>
        )}
        {!o.ok && o.fix && o.kind !== 'local' && <p className="text-xs text-warn">{o.fix}</p>}
      </section>

      <section className="space-y-3">
        <Field label="Model">
          <Input list={`dl-${o.id}`} value={model} onChange={e => { setModel(e.target.value); test.reset() }} placeholder={placeholder} className="font-mono sm:max-w-md" />
        </Field>
        <datalist id={`dl-${o.id}`}>{suggestions.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</datalist>
        <div className="flex flex-wrap gap-2">
          <Button icon={<FlaskConical className="size-4" />} loading={test.isPending} onClick={() => test.mutate(route)}>
            {test.isPending ? 'Asking the model…' : 'Test'}
          </Button>
          <Button icon={<Workflow className="size-4" />} onClick={() => onUseFor(route)}>Use for a role…</Button>
        </div>
        <TestResult reply={test.data} error={test.error} />
      </section>

      <section className="space-y-3 border-t border-line pt-4">
        <div>
          <div className="mb-1.5 text-[13px] font-medium">Give it to people</div>
          <div className="flex flex-wrap gap-1.5">
            <Chip on={who.has('company')} onClick={() => toggle('company')}>Everyone (company default)</Chip>
            {(state.members ?? []).map(m => <Chip key={m.id} on={who.has(m.id)} onClick={() => toggle(m.id)}>{m.name}</Chip>)}
          </div>
        </div>
        <Button variant="primary" icon={<Check className="size-4" />} loading={assign.isPending} onClick={() => assign.mutate()}>Use this model</Button>
        <ResultLine result={result} />
      </section>
    </div>
  )
}

/* ---------------- Private / self-hosted OpenAI-compatible endpoint ---------------- */
const PRESETS: [string, string][] = [['LM Studio', 'http://localhost:1234/v1'], ['vLLM', 'http://localhost:8000/v1'], ['llama.cpp server', 'http://localhost:8080/v1']]

function PrivateEndpoint({ routes, onUseFor }: { routes: Routes; onUseFor: UseFor }) {
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const test = useModelTest()
  const route: Route = { provider: 'openai', base_url: baseUrl.trim(), model: model.trim() }
  const ready = !!route.base_url && !!route.model
  const inUse = ROLES.filter(r => {
    const x = routes[r.id]
    return x?.provider === 'openai' && !!x.base_url && !/api\.openai\.com/i.test(x.base_url)
  })
  return (
    <div className="space-y-3">
      {inUse.length > 0 && (
        <p className="text-[13px]">In use by {inUse.map(r => <span key={r.id}><b>{roleLabel(r.id)}</b> <span className="font-mono text-muted">({routes[r.id]?.base_url})</span> </span>)}</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Base URL" hint={<span className="flex flex-wrap gap-1.5 pt-0.5">
          {PRESETS.map(([n, u]) => <button key={n} type="button" className="text-accent hover:underline" onClick={() => { setBaseUrl(u); test.reset() }}>{n}</button>)}
        </span>}>
          <Input value={baseUrl} onChange={e => { setBaseUrl(e.target.value); test.reset() }} placeholder="http://localhost:1234/v1" className="font-mono" spellCheck={false} />
        </Field>
        <Field label="Model ID" hint="Exactly as the server lists it.">
          <Input value={model} onChange={e => { setModel(e.target.value); test.reset() }} placeholder="e.g. qwen2.5-7b-instruct" className="font-mono" spellCheck={false} />
        </Field>
      </div>
      <p className="text-xs text-muted">
        A server on this machine needs no key. A remote gateway uses the <span className="font-mono">OPENAI_API_KEY</span> credential
        (the same one as the OpenAI API card) — set it under Cloud APIs → OpenAI.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button icon={<FlaskConical className="size-4" />} disabled={!ready} loading={test.isPending} onClick={() => test.mutate(route)}>
          {test.isPending ? 'Asking the model…' : 'Test'}
        </Button>
        <Button icon={<Workflow className="size-4" />} disabled={!ready} onClick={() => onUseFor(route)}>Use for a role…</Button>
      </div>
      <TestResult reply={test.data} error={test.error} />
    </div>
  )
}
