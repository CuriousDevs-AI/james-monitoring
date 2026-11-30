// AI models: routing (planning / task work / fallbacks), every model option with its real status, and who uses what.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, FlaskConical, Info, LogIn, RefreshCw, Route, RotateCcw, Users } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { ago } from '@/lib/format'
import {
  Avatar, Badge, Button, Card, CardHeader, cx, Dialog, Empty, ErrorNote, Field, Input, Select, Spinner, type Tone,
} from '@/components/ui'
import { Checkbox, Chip, CopyButton, KeyBox, ResultLine, type Result } from './bits'
import { errText, roomName } from './text'
import { ModelLoginDialog } from './ModelLogin'

/* ---------------- types ---------------- */
interface Route {
  provider?: string; model?: string; base_url?: string; region?: string; free_only?: boolean; allow_free?: boolean
  api_key_env?: string; fallbacks?: Route[]; [k: string]: unknown
}
type Routes = Partial<Record<'company' | 'planning' | 'work', Route>>
interface CatalogItem {
  id: string; label: string; detail?: string; ok: boolean; installed: boolean; install?: string
  kind: 'cli' | 'api' | 'local' | 'opencode' | string; key_env?: string; base_url?: string; models?: string[]
  providers?: { provider: string; models: string[]; free?: boolean; signed_in?: boolean }[]; sessions?: boolean; fix?: string
}
interface TeamRow {
  id: string; name: string; label?: string; provider: string; model?: string; ok: boolean; error?: string; own?: boolean
  fix?: string; detail?: string; sessions: { current?: boolean; room: string; calls: number; last?: number }[]
}

const PROVIDERS: [string, string][] = [
  ['claude-code', 'Claude subscription — claude CLI, no API key'], ['codex-cli', 'ChatGPT / Codex subscription — codex CLI, no API key'],
  ['opencode', 'OpenCode — any model: GLM, Claude, GPT, Gemini, free models'],
  ['ollama', 'Ollama — models on this machine (free, private)'], ['openrouter', 'OpenRouter — many models, one API key'],
  ['gemini', 'Gemini API'], ['groq', 'Groq API — limited Free plan available'], ['mistral', 'Mistral API — limited Free mode available'],
  ['bedrock', 'Amazon Bedrock API key'], ['anthropic', 'Anthropic API key'], ['openai', 'OpenAI API key (or any OpenAI-compatible server)'],
]
const BASE_URL_PROVIDERS = ['openai', 'openrouter', 'gemini', 'groq', 'mistral', 'ollama']
const SCOPES: [keyof Routes, string][] = [['company', 'Company default / chat'], ['planning', 'AI task planning'], ['work', 'Task work']]

function catStatus(o: CatalogItem): { tone: Tone; text: string } {
  if (o.ok) return { tone: 'ok', text: 'Ready' }
  if (!o.installed) return { tone: 'neutral', text: 'Not installed' }
  if (o.kind === 'api') return { tone: 'warn', text: 'Needs key' }
  if (o.kind === 'local') return { tone: 'bad', text: 'Not running' }
  return { tone: 'warn', text: 'Not signed in' }
}

export default function ModelsTab() {
  const [login, setLogin] = useState<{ provider: string; target?: string } | null>(null)
  const qc = useQueryClient()
  return (
    <div className="space-y-4">
      <div className="flex gap-3 rounded-[var(--radius-card)] border border-info/30 bg-info-soft px-4 py-3 text-[13px] text-info">
        <Info className="mt-0.5 size-4 shrink-0" />
        <p><b>A green status isn’t proof a model answers.</b> “Ready” only means the tool is installed and signed in, or a key is
          stored. Use <b>Test</b> — it makes a real call and shows the model’s actual reply or error.</p>
      </div>
      <ModelsCard onLogin={(provider, target) => setLogin({ provider, target })} />
      <RoutingCard />
      <TeamCard />
      <ModelLoginDialog provider={login?.provider ?? null} target={login?.target}
        onClose={() => { setLogin(null); qc.invalidateQueries({ queryKey: ['models'] }) }} />
    </div>
  )
}

/* ---------------- Routing ---------------- */
function RoutingCard() {
  const qc = useQueryClient()
  const { refresh } = useSession()
  const { toast } = useUI()
  const q = useQuery({ queryKey: ['models', 'routes'], queryFn: () => api.get<Routes>('/api/models/routes') })
  const [scope, setScope] = useState<keyof Routes>('company')
  const saved = q.data ?? {}
  const c: Route = saved[scope] || saved.company || {}
  const hasOwn = scope === 'company' || !!saved[scope]
  return (
    <Card>
      <CardHeader icon={<Route />} title="Planning, task work & fallback"
        sub="Keep your CLI subscription for chat or planning; use an API for task work. Person and project models still take precedence." />
      <div className="border-t border-line px-5 py-4">
        {q.isPending ? <div className="flex justify-center py-6"><Spinner /></div>
          : q.isError ? <ErrorNote error={q.error} />
          : <>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Use case">
                <Select value={scope} onChange={e => setScope(e.target.value as keyof Routes)} className="w-60">
                  {SCOPES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                </Select>
              </Field>
              <p className="pb-2 text-[13px] text-muted">
                {hasOwn ? <>Saved route: <span className="font-mono text-ink">{c.provider}/{c.model || 'default'}</span></>
                  : 'No separate route — follows the existing model assignment.'}
              </p>
            </div>
            <RoutingForm key={scope + JSON.stringify(saved[scope] ?? saved.company ?? {})} scope={scope} current={c} canReset={scope !== 'company'}
              onSaved={async msg => { toast(msg); await qc.invalidateQueries(); refresh() }} onError={e => toast(e, 'bad')} />
          </>}
      </div>
    </Card>
  )
}

interface PickerValue { provider: string; model: string; region: string; base_url: string; free_only: boolean; allow_free: boolean; api_key_env: string }
const fromRoute = (r: Route | undefined, optional: boolean): PickerValue => ({
  provider: r?.provider || (optional ? '' : 'claude-code'), model: r?.model || '', region: r?.region || 'us-east-1',
  base_url: r?.base_url || '', free_only: !!r?.free_only, allow_free: !!r?.allow_free, api_key_env: r?.api_key_env || '',
})

function RoutingForm({ scope, current, canReset, onSaved, onError }:
  { scope: string; current: Route; canReset: boolean; onSaved: (msg: string) => void; onError: (e: string) => void }) {
  const [primary, setPrimary] = useState(() => fromRoute(current, false))
  const [fb1, setFb1] = useState(() => fromRoute(current.fallbacks?.[0], true))
  const [fb2, setFb2] = useState(() => fromRoute(current.fallbacks?.[1], true))
  const [consent, setConsent] = useState(false)
  const [result, setResult] = useState<Result>(null)
  const value = (v: PickerValue, base: Route | undefined) => v.provider ? {
    ...(base ?? {}), provider: v.provider, model: v.model.trim(), base_url: v.base_url.trim(),
    api_key_env: v.api_key_env || undefined, region: v.region.trim(),
    free_only: v.provider === 'openrouter' && v.free_only, allow_free: v.provider === 'opencode' && v.allow_free, fallbacks: [],
  } : null
  const save = useMutation({
    mutationFn: () => api.post('/api/models/assign', {
      ...value(primary, current), who: scope,
      fallbacks: [value(fb1, current.fallbacks?.[0]), value(fb2, current.fallbacks?.[1])].filter(Boolean),
    }),
    onSuccess: () => { setResult({ tone: 'ok', text: 'Saved. Approvals, pauses and daily token budgets still apply.' }); onSaved('Model routing saved') },
    onError: e => { setResult({ tone: 'bad', text: errText(e) }); onError(errText(e)) },
  })
  const reset = useMutation({
    mutationFn: () => api.post('/api/models/assign', { who: scope, reset: true }),
    onSuccess: () => onSaved('Now follows the existing model assignment'),
    onError: e => { setResult({ tone: 'bad', text: errText(e) }); onError(errText(e)) },
  })
  return (
    <div className="mt-4 space-y-3">
      <Picker label="Primary" v={primary} set={setPrimary} />
      <Picker label="Fallback 1" v={fb1} set={setFb1} optional />
      <Picker label="Fallback 2" v={fb2} set={setFb2} optional />
      <p className="text-xs leading-relaxed text-muted">
        Fallback is opt-in and only kicks in on quota / rate-limit or temporary service failures. Sign-in, permission and invalid-model
        errors stop instead. With fallback on, CLI calls use fresh sessions. Gemini, Groq and Mistral free access is limited and not
        enforced: billing, model availability and data use depend on your account — keep paid billing off for free use and check each
        provider’s data policy before sharing project context. Save keys in Secrets. Bedrock uses an API key, not IAM / SSO.
      </p>
      <Checkbox checked={consent} onChange={setConsent} className="rounded-lg border border-line bg-sunken px-3 py-2.5">
        <b>I approve these model destinations</b> and understand that provider charges and data policies apply. <span className="text-bad">*</span>
      </Checkbox>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" icon={<Check className="size-4" />} loading={save.isPending}
          onClick={() => consent ? save.mutate() : setResult({ tone: 'warn', text: 'Tick the approval box first — it confirms the providers and their data / billing policies.' })}>
          Save routing
        </Button>
        {canReset && <Button icon={<RotateCcw className="size-4" />} loading={reset.isPending} onClick={() => reset.mutate()}>Use existing assignments</Button>}
      </div>
      <ResultLine result={result} />
    </div>
  )
}

function Picker({ label, v, set, optional }: { label: string; v: PickerValue; set: (v: PickerValue) => void; optional?: boolean }) {
  const known = PROVIDERS.some(([p]) => p === v.provider)
  const upd = (p: Partial<PickerValue>) => set({ ...v, ...p })
  return (
    <fieldset className="rounded-xl border border-line px-4 pt-2 pb-4">
      <legend className="px-1 text-[12.5px] font-medium text-muted">{label}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select aria-label={`${label} provider`} value={v.provider}
          onChange={e => set({ ...fromRoute(undefined, !!optional), provider: e.target.value })}>
          {optional && <option value="">Off</option>}
          {v.provider && !known && <option value={v.provider}>{v.provider} (current)</option>}
          {PROVIDERS.map(([p, t]) => <option key={p} value={p}>{t}</option>)}
        </Select>
        <Input aria-label={`${label} model`} value={v.model} disabled={!v.provider} onChange={e => upd({ model: e.target.value })}
          placeholder="Exact model ID (CLI may use its default)" />
      </div>
      {v.provider === 'bedrock' && <div className="mt-3"><Field label="AWS region"><Input value={v.region} onChange={e => upd({ region: e.target.value })} /></Field></div>}
      {BASE_URL_PROVIDERS.includes(v.provider) && (
        <div className="mt-3"><Field label="Custom API base URL (optional)">
          <Input value={v.base_url} onChange={e => upd({ base_url: e.target.value })} placeholder="Default provider endpoint" />
        </Field></div>
      )}
      {v.provider === 'openrouter' && <Checkbox className="mt-3" checked={v.free_only} onChange={x => upd({ free_only: x })}>OpenRouter free only — openrouter/free or a :free model</Checkbox>}
      {v.provider === 'opencode' && <Checkbox className="mt-3" checked={v.allow_free} onChange={x => upd({ allow_free: x })}>Allow isolated OpenCode free models</Checkbox>}
    </fieldset>
  )
}

/* ---------------- Models (catalog) ---------------- */
function ModelsCard({ onLogin }: { onLogin: (provider: string, target?: string) => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['models', 'catalog'], queryFn: () => api.get<CatalogItem[]>('/api/models/catalog') })
  const [checking, setChecking] = useState(false)
  const [pick, setPick] = useState<string | null>(null)
  const detailRef = useRef<HTMLDivElement>(null)
  const recheck = async () => {
    setChecking(true)
    try { qc.setQueryData(['models', 'catalog'], await api.get<CatalogItem[]>('/api/models/catalog', { refresh: 1 })) } catch { /* shown by query */ }
    setChecking(false)
    qc.invalidateQueries({ queryKey: ['models', 'team'] })
  }
  const cat = q.data ?? []
  const o = cat.find(x => x.id === pick)
  useEffect(() => { if (pick) detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) }, [pick])
  return (
    <Card>
      <CardHeader icon={<Bot />} title="Models" sub="How your team thinks — pick one, get it ready, give it to people."
        action={<Button size="sm" variant="ghost" icon={<RefreshCw className={cx('size-3.5', checking && 'animate-spin')} />} disabled={checking} onClick={recheck}>Check again</Button>} />
      <div className="border-t border-line p-4">
        {q.isPending ? <div className="flex items-center justify-center gap-2 py-8 text-[13px] text-muted"><Spinner /> Checking every option…</div>
          : q.isError ? <ErrorNote error={q.error} />
          : !cat.length ? <Empty icon={<Bot />} title="No model options reported" />
          : <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
            {cat.map(x => {
              const s = catStatus(x)
              return (
                <button key={x.id} type="button" aria-pressed={pick === x.id} onClick={() => setPick(pick === x.id ? null : x.id)}
                  className={cx('flex min-w-0 flex-col gap-1.5 rounded-xl border px-3.5 py-3 text-left transition',
                    pick === x.id ? 'border-accent bg-accent-soft ring-3 ring-accent-soft' : 'border-line bg-surface hover:border-line-strong hover:bg-raised')}>
                  <div className="flex items-start gap-2">
                    <span className="min-w-0 flex-1 text-[13.5px] leading-snug font-medium">{x.label}</span>
                    <Badge dot tone={s.tone}>{s.text}</Badge>
                  </div>
                  {x.detail && <span className="line-clamp-2 text-xs text-muted">{x.detail}</span>}
                </button>
              )
            })}
          </div>}
      </div>
      <div ref={detailRef}>
        {o ? <ModelDetail key={o.id} o={o} onLogin={onLogin} onChanged={recheck} />
          : cat.length > 0 && <p className="border-t border-line px-5 py-4 text-[13px] text-muted">Pick an option above to set it up and give it to people.</p>}
      </div>
    </Card>
  )
}

function ModelDetail({ o, onLogin, onChanged }: { o: CatalogItem; onLogin: (p: string, t?: string) => void; onChanged: () => void }) {
  const { state, refresh, name } = useSession()
  const qc = useQueryClient()
  const { toast } = useUI()
  const [model, setModel] = useState('')
  const [allowFree, setAllowFree] = useState(false)
  const [who, setWho] = useState<Set<string>>(new Set(['company']))
  const [result, setResult] = useState<Result>(null)
  const [reply, setReply] = useState<{ ok: boolean; reply?: string; tokens?: number; error?: string } | null>(null)
  const [replaceKey, setReplaceKey] = useState(false)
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

  const assign = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { provider: o.id, model: model.trim(), allow_free: allowFree, who: who.has('company') ? 'company' : [...who] }
      if (o.base_url) body.base_url = o.base_url
      if (o.key_env) body.api_key_env = o.key_env
      return api.post('/api/models/assign', body)
    },
    onSuccess: () => {
      const whom = who.has('company') ? 'The company default' : [...who].map(name).join(', ')
      setResult({ tone: 'ok', text: `Saved — ${whom} now ${who.has('company') || who.size === 1 ? 'uses' : 'use'} it` })
      toast('Model assigned'); qc.invalidateQueries(); refresh()
    },
    onError: e => { setResult({ tone: 'bad', text: errText(e) }); toast(errText(e), 'bad') },
  })
  const test = useMutation({
    mutationFn: () => api.post<{ ok: boolean; reply?: string; tokens?: number; error?: string }>('/api/test_model',
      { provider: o.id, model: model.trim(), base_url: o.base_url || '', allow_free: allowFree }),
    onMutate: () => setReply(null),
    onSuccess: r => setReply(r),
    onError: e => setReply({ ok: false, error: errText(e) }),
  })

  const s = catStatus(o)
  const placeholder = o.id === 'opencode' ? 'provider/model — e.g. zai/glm-4.6 or opencode/big-pickle (free)' : o.kind === 'local' ? 'e.g. llama3.1' : 'Blank = the tool’s default'
  return (
    <div className="space-y-5 border-t border-line px-5 py-5">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-[14px] font-semibold">{o.label}</h4>
        <Badge dot tone={s.tone}>{s.text}</Badge>
        {o.sessions && <Badge tone="accent">Keeps sessions across restarts</Badge>}
      </div>

      <section className="space-y-3">
        <h5 className="text-xs font-medium tracking-wide text-muted uppercase">Get it ready</h5>
        {!o.installed && o.install && (
          <div className="rounded-lg border border-line bg-sunken px-3.5 py-3 text-[13px]">
            <div className="mb-1.5">Install on this machine, then press <b>Check again</b>:</div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 rounded bg-surface px-2 py-1 font-mono text-[12px] break-all">{o.install}</code>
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
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <Badge dot tone={o.ok ? 'ok' : 'bad'}>{o.detail}</Badge>
            {o.fix && <span className="text-muted">{o.fix}</span>}
          </div>
        )}
        {!o.ok && o.fix && o.kind !== 'local' && <p className="text-xs text-warn">{o.fix}</p>}
      </section>

      <section className="space-y-3">
        <Field label="Model">
          <Input list={`dl-${o.id}`} value={model} onChange={e => setModel(e.target.value)} placeholder={placeholder} className="font-mono sm:max-w-md" />
        </Field>
        <datalist id={`dl-${o.id}`}>{suggestions.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</datalist>
        <div>
          <div className="mb-1.5 text-[13px] font-medium">Who uses it</div>
          <div className="flex flex-wrap gap-1.5">
            <Chip on={who.has('company')} onClick={() => toggle('company')}>Everyone (company default)</Chip>
            {(state.members ?? []).map(m => <Chip key={m.id} on={who.has(m.id)} onClick={() => toggle(m.id)}>{m.name}</Chip>)}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="primary" icon={<Check className="size-4" />} loading={assign.isPending} onClick={() => assign.mutate()}>Use this model</Button>
          <Button icon={<FlaskConical className="size-4" />} loading={test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? 'Asking the model…' : 'Test'}
          </Button>
        </div>
        <ResultLine result={result} />
        {reply && (
          <div role="status" className={cx('rounded-lg border px-3.5 py-3 text-[13px]', reply.ok ? 'border-ok/30 bg-ok-soft' : 'border-bad/30 bg-bad-soft')}>
            <div className={cx('font-medium', reply.ok ? 'text-ok' : 'text-bad')}>
              {reply.ok ? `It answered${reply.tokens != null ? ` · ${reply.tokens} tokens` : ''}` : reply.reply ? 'It answered, but not as expected' : 'The call failed'}
            </div>
            {reply.reply && <pre className="mt-1.5 font-mono text-[12px] whitespace-pre-wrap break-words text-ink">{reply.reply}</pre>}
            {reply.error && <div className="mt-1 break-words text-bad">{reply.error}</div>}
          </div>
        )}
      </section>
    </div>
  )
}

/* ---------------- Team ---------------- */
function TeamCard() {
  const qc = useQueryClient()
  const { toast } = useUI()
  const { name, state, refresh } = useSession()
  const q = useQuery({ queryKey: ['models', 'team'], queryFn: () => api.get<TeamRow[]>('/api/models/team') })
  const [confirmReset, setConfirmReset] = useState<TeamRow | null>(null)
  const useDefault = useMutation({
    mutationFn: (p: TeamRow) => api.post('/api/models/default', { member: p.id }),
    onSuccess: (_, p) => { toast(`${p.name} uses the company default`); qc.invalidateQueries(); refresh() },
    onError: e => toast(errText(e), 'bad'),
  })
  const reset = useMutation({
    mutationFn: (p: TeamRow) => api.post<{ reset: number }>('/api/models/sessions/reset', { member: p.id }),
    onSuccess: r => { toast(`${r.reset} session${r.reset === 1 ? '' : 's'} cleared`); setConfirmReset(null); qc.invalidateQueries({ queryKey: ['models'] }) },
    onError: e => toast(errText(e), 'bad'),
  })
  const projects = (state.projects ?? []) as { id: string; name: string }[]
  return (
    <Card>
      <CardHeader icon={<Users />} title="Who uses what" sub="Each teammate’s model and their saved sessions." />
      <div className="border-t border-line">
        {q.isPending ? <div className="flex justify-center py-6"><Spinner /></div>
          : q.isError ? <div className="p-4"><ErrorNote error={q.error} /></div>
          : !q.data.length ? <Empty icon={<Users />} title="No teammates yet" />
          : <ul className="divide-y divide-line">
            {q.data.map(p => {
              const cur = p.sessions.filter(x => x.current)
              const last = Math.max(0, ...cur.map(x => x.last || 0))
              return (
                <li key={p.id} className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-start">
                  <div className="flex min-w-0 flex-1 gap-3">
                    <Avatar name={p.name} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13.5px] font-medium">{p.name}</span>
                        <Badge dot tone={p.ok && !p.error ? 'ok' : 'bad'}>{(p.label || p.provider) + (p.model ? ` · ${p.model}` : '')}</Badge>
                        <Badge tone={p.own ? 'accent' : 'neutral'}>{p.own ? 'Own model' : 'Company default'}</Badge>
                      </div>
                      <div className="mt-0.5 text-xs text-muted">
                        {cur.length
                          ? `${cur.length} session${cur.length > 1 ? 's' : ''} (${cur.map(x => roomName(x.room, name, projects)).join(', ')}) · ${cur.reduce((a, x) => a + x.calls, 0)} calls · last ${last ? ago(last) : 'never'}`
                          : 'No saved session yet — one starts with the next message'}
                      </div>
                      {p.error ? <div className="mt-1 text-xs break-words text-bad">{p.error}</div>
                        : !p.ok && (p.fix || p.detail) ? <div className="mt-1 text-xs text-warn">{p.fix || p.detail}</div> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2 pl-[42px] sm:pl-0">
                    {p.own && <Button size="sm" variant="ghost" loading={useDefault.isPending && useDefault.variables?.id === p.id} onClick={() => useDefault.mutate(p)}>Use default</Button>}
                    {cur.length > 0 && <Button size="sm" title="Their next message starts a new session" onClick={() => setConfirmReset(p)}>New session</Button>}
                  </div>
                </li>
              )
            })}
          </ul>}
      </div>
      <Dialog open={!!confirmReset} onClose={() => setConfirmReset(null)} title={`Start a new session for ${confirmReset?.name ?? ''}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmReset(null)}>Cancel</Button>
          <Button variant="primary" loading={reset.isPending} onClick={() => confirmReset && reset.mutate(confirmReset)}>Start new session</Button>
        </>}>
        <p className="text-[13.5px]">The model’s running conversation starts over. Their memory, tasks and chats stay.</p>
      </Dialog>
    </Card>
  )
}
