// Web tools (admin): web search, reading pages, platform APIs through the Vault, deploys and the isolated browser.
// GET/POST /api/tools, POST /api/secrets (owner) for search keys, GET /api/browser + /api/browser/{pause,stop,login}.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Ban, ExternalLink, FileSpreadsheet, Gauge, Globe, KeyRound, LogIn, MonitorSmartphone, Pause, Play, Plug, Plus,
  Rocket, Search, Square, Unplug, X,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, CardHeader, Dialog, ErrorNote, Field, Input, Select, Spinner } from '@/components/ui'
import { Checkbox, CopyButton, ResultLine, type Result } from '@/pages/settings/bits'
import { errText } from '@/pages/settings/text'

interface ToolsState {
  search: {
    provider: string; base_url: string; providers: string[]
    keys: Record<string, { env: string; status: string }>
  }
  fetch: boolean; deploy: boolean; blocked_hosts: string[]
  deploy_clis: Record<string, boolean>
  gh?: boolean
  api_entries: { id: string; platform: string; base_url: string }[]
  caps?: Record<string, number>; cap_keys?: string[]
  usage_today?: Record<string, Record<string, number>>
  member_caps?: Record<string, Record<string, number>>
}
interface GoogleState {
  client: boolean; connected: boolean; apis: string[]; write: boolean; scopes: string[]; connected_at: number
  entries: string[]; projects: string[]
  apis_available: Record<string, { label: string; base_url: string; read: string; write: string }>
}
interface BrowserIntegration {
  name: string; domains: string[]; start_url?: string; agents: string[]; paused: boolean; profile: boolean
  session: null | { mode?: string; holder?: string; project?: string; steps?: number; url?: string; started?: number }
}

const PROVIDER_TXT: Record<string, string> = { none: 'Off — no web search', brave: 'Brave Search', tavily: 'Tavily', searxng: 'SearXNG (your own instance)' }
const DEPLOY_HINT: Record<string, { name: string; install: string }> = {
  vercel: { name: 'Vercel', install: 'npm i -g vercel' },
  netlify: { name: 'Netlify', install: 'npm i -g netlify-cli' },
  'github-pages': { name: 'GitHub Pages', install: 'git (and gh auth login, or a Vault GitHub token)' },
}
const CAP_TXT: Record<string, string> = {
  web_search: 'Web searches', fetch_url: 'Pages / files read', call_api: 'API calls', deploy: 'Deploys',
  research: 'Research runs', browser_steps: 'Browser steps',
}
const BROWSER_SNIPPET = `browser:
  headless: true
  timeout_seconds: 20
  lease_minutes: 10
  integrations:
    handshake:
      domains: ["*.joinhandshake.com"]
      start_url: https://app.joinhandshake.com/
      agents: [sofia]        # optional; empty = every agent except the personal assistant
      read_chars: 8000`

function useToolsSave() {
  const qc = useQueryClient()
  const { toast } = useUI()
  return useMutation({
    mutationFn: (b: Record<string, unknown>) => api.post<ToolsState>('/api/tools', b),
    onSuccess: r => { qc.setQueryData(['tools'], r); qc.invalidateQueries({ queryKey: ['tools'] }); toast('Saved') },
    onError: e => toast(errText(e), 'bad'),
  })
}

export default function ToolsTab() {
  const { can } = useSession()
  const q = useQuery({ queryKey: ['tools'], queryFn: () => api.get<ToolsState>('/api/tools') })
  if (q.isError) return <ErrorNote error={q.error} />
  if (!q.data) return <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
  const t = q.data
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted">
        Outside tools the AI team may use. What each one may do without asking is set in
        {' '}<Link to="/settings/permissions" className="text-accent hover:underline">Approvals policy</Link>.
        Everything they get back from the web is treated as untrusted data, never as instructions.
      </p>
      <SearchCard key={`${t.search.provider}|${t.search.base_url}`} t={t} />
      <FetchCard t={t} />
      <ApiCard t={t} />
      {can('owner') && <GoogleCard />}
      <DeployCard t={t} />
      <CapsCard key={JSON.stringify(t.caps ?? {})} t={t} />
      <BrowserCard />
    </div>
  )
}

/* ---------------- Web search ---------------- */
function SearchCard({ t }: { t: ToolsState }) {
  const { can } = useSession()
  const save = useToolsSave()
  const [provider, setProvider] = useState(t.search.provider || 'none')
  const [baseUrl, setBaseUrl] = useState(t.search.base_url || '')
  const dirty = provider !== t.search.provider || (provider === 'searxng' && baseUrl.trim() !== t.search.base_url)
  const key = t.search.keys[provider]
  const providers = t.search.providers?.length ? t.search.providers : Object.keys(PROVIDER_TXT)
  return (
    <Card>
      <CardHeader icon={<Search />} title="Web search"
        sub="Agents get the top results with links, and must cite the links they use."
        action={<Badge dot tone={t.search.provider !== 'none' ? 'ok' : 'neutral'}>{t.search.provider !== 'none' ? 'On' : 'Off'}</Badge>} />
      <form className="space-y-4 px-4 py-4" onSubmit={e => { e.preventDefault(); save.mutate({ provider, base_url: provider === 'searxng' ? baseUrl.trim() : t.search.base_url }) }}>
        <Field label="Search provider">
          <Select value={provider} onChange={e => setProvider(e.target.value)} className="sm:max-w-sm">
            {providers.map(p => <option key={p} value={p}>{PROVIDER_TXT[p] ?? p}</option>)}
          </Select>
        </Field>
        {provider === 'searxng' && (
          <Field label="SearXNG address" hint="Your instance's URL. It must answer JSON (format=json enabled).">
            <Input value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://search.example.com"
              spellCheck={false} className="font-mono sm:max-w-md" />
          </Field>
        )}
        {key && (
          <div className="space-y-2 border border-line bg-sunken px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <KeyRound className="size-3.5 text-muted" />
              <span>{PROVIDER_TXT[provider]} key</span>
              <code className="font-mono text-[12px] text-muted">{key.env}</code>
              <Badge dot tone={key.status === 'configured' ? 'ok' : key.status === 'missing' ? 'bad' : 'warn'}>
                {key.status === 'configured' ? 'Stored' : key.status === 'missing' ? 'Missing' : key.status}
              </Badge>
            </div>
            {can('owner') ? <SecretBox env={key.env} />
              : <p className="text-[12.5px] text-muted">Only the owner can store this key.</p>}
          </div>
        )}
        <Button type="submit" variant="primary" disabled={!dirty} loading={save.isPending}>Save search</Button>
      </form>
    </Card>
  )
}

/** Write-only key box for a named secret (POST /api/secrets, owner). */
function SecretBox({ env }: { env: string }) {
  const qc = useQueryClient()
  const [value, setValue] = useState('')
  const [out, setOut] = useState<Result>(null)
  const m = useMutation({
    mutationFn: () => api.post('/api/secrets', { name: env, secret: value.trim() }),
    onSuccess: () => { setOut({ tone: 'ok', text: 'Key saved. It is never shown again.' }); qc.invalidateQueries({ queryKey: ['tools'] }) },
    onError: e => setOut({ tone: 'bad', text: errText(e) }),
    onSettled: () => setValue(''),
  })
  return (
    <div className="space-y-1.5">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input type="password" autoComplete="new-password" spellCheck={false} value={value} onChange={e => setValue(e.target.value)}
          placeholder={`Paste ${env}`} aria-label={`Key ${env}`} className="font-mono sm:max-w-sm"
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (value.trim()) m.mutate() } }} />
        <Button type="button" loading={m.isPending} disabled={!value.trim()} onClick={() => m.mutate()}>Save key</Button>
      </div>
      <ResultLine result={out} />
    </div>
  )
}

/* ---------------- Read web pages ---------------- */
function FetchCard({ t }: { t: ToolsState }) {
  const save = useToolsSave()
  const [host, setHost] = useState('')
  const add = () => {
    const h = host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (!h || t.blocked_hosts.includes(h)) { setHost(''); return }
    save.mutate({ blocked_hosts: [...t.blocked_hosts, h] }, { onSuccess: () => setHost('') })
  }
  return (
    <Card>
      <CardHeader icon={<Globe />} title="Read web pages"
        sub="Agents can open a public page and read it as plain text — also PDFs (text only, up to 10 MB / 40 pages) and text, CSV, JSON or Markdown files. Other files are refused; nothing fetched is ever opened or run."
        action={<Badge dot tone={t.fetch ? 'ok' : 'neutral'}>{t.fetch ? 'On' : 'Off'}</Badge>} />
      <div className="space-y-4 px-4 py-4">
        <Checkbox checked={t.fetch} onChange={v => save.mutate({ fetch: v })}>Let agents read web pages</Checkbox>
        <p className="text-[12.5px] text-muted">Private and local addresses (this machine, your home or office network) are always blocked, including through redirects.</p>
        <div className="space-y-2 border-t border-line pt-4">
          <div className="text-[12px] font-medium">Blocked sites</div>
          <p className="text-xs text-muted">Agents can't read these sites or their subdomains, and can't call APIs on them.</p>
          {t.blocked_hosts.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {t.blocked_hosts.map(h => (
                <li key={h} className="inline-flex h-7 items-center gap-1 border border-line bg-surface pr-1 pl-2.5 font-mono text-[12px]">
                  <Ban className="size-3 text-faint" />{h}
                  <button type="button" aria-label={`Unblock ${h}`} disabled={save.isPending}
                    onClick={() => save.mutate({ blocked_hosts: t.blocked_hosts.filter(x => x !== h) })}
                    className="ml-0.5 p-0.5 text-muted hover:text-bad">
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="text-[13px] text-muted">No sites blocked.</p>}
          <form className="flex flex-col gap-2 sm:flex-row" onSubmit={e => { e.preventDefault(); add() }}>
            <Input value={host} onChange={e => setHost(e.target.value)} placeholder="example.com" spellCheck={false}
              aria-label="Site to block" className="font-mono sm:max-w-xs" />
            <Button type="submit" icon={<Plus className="size-4" />} disabled={!host.trim()} loading={save.isPending}>Block site</Button>
          </form>
        </div>
      </div>
    </Card>
  )
}

/* ---------------- Platform APIs ---------------- */
function ApiCard({ t }: { t: ToolsState }) {
  return (
    <Card>
      <CardHeader icon={<Plug />} title="Platform APIs"
        sub="Agents call a platform's API through a Vault entry that has an API base URL. They never see the key." />
      {t.api_entries.length ? (
        <ul className="divide-y divide-line">
          {t.api_entries.map(e => (
            <li key={e.id} className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
              <span className="text-[13.5px] font-medium sm:w-48">{e.platform}</span>
              <code className="min-w-0 font-mono text-[12px] break-all text-muted">{e.base_url}</code>
            </li>
          ))}
        </ul>
      ) : (
        <div className="px-4 py-4 text-[13px] text-muted">
          No Vault entry has an API base URL yet. To add one: <Link to="/vault" className="text-accent hover:underline">Vault</Link>
          {' '}→ Add → kind “API key” or “Access token” → fill in <b className="text-ink">API base URL</b>.
        </div>
      )}
      <div className="space-y-1.5 border-t border-line bg-sunken px-4 py-3 text-[12.5px] text-muted">
        <p>Reading (GET) follows the entry's Vault rule. Writes also follow your approvals policy for “call a platform's API”.</p>
        <p><b className="text-ink">Google Sheets, Docs and Drive:</b> use <b className="text-ink">Connect Google</b> below (owner) —
          it creates these entries and keeps the token fresh.</p>
        <p><Link to="/vault" className="text-accent hover:underline">Open the Vault</Link></p>
      </div>
    </Card>
  )
}

/* ---------------- Deploy ---------------- */
function DeployCard({ t }: { t: ToolsState }) {
  const save = useToolsSave()
  return (
    <Card>
      <CardHeader icon={<Rocket />} title="Deploy"
        sub="Agents can publish a project's built site folder: Vercel and Netlify through their command-line tools, GitHub Pages by pushing it to the repo's gh-pages branch."
        action={<Badge dot tone={t.deploy ? 'ok' : 'neutral'}>{t.deploy ? 'On' : 'Off'}</Badge>} />
      <div className="space-y-4 px-4 py-4">
        <Checkbox checked={t.deploy} onChange={v => save.mutate({ deploy: v })}>Let agents deploy</Checkbox>
        <ul className="divide-y divide-line border border-line">
          {Object.entries(DEPLOY_HINT).map(([k, d]) => {
            const ok = !!t.deploy_clis[k]
            return (
              <li key={k} className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:gap-4">
                <span className="text-[13.5px] font-medium sm:w-24">{d.name}</span>
                <Badge dot tone={ok ? 'ok' : 'warn'}>{ok ? 'Command-line tool installed' : 'Not installed'}</Badge>
                {!ok && (
                  <span className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
                    <code className="bg-sunken px-2 py-1 font-mono text-[12px]">{d.install}</code>
                    <CopyButton text={d.install} />
                  </span>
                )}
              </li>
            )
          })}
        </ul>
        <p className="text-[12.5px] text-muted">Every deploy waits for your approval — always, whatever the{' '}
          <Link to="/settings/permissions" className="text-accent hover:underline">Approvals policy</Link> says — and needs a
          Vault token for that platform (kind “Access token”, platform Vercel or Netlify) on the project, which follows its own Vault rule.
          GitHub Pages pushes the folder as the next commit of <code className="font-mono">gh-pages</code> on the project's repo (never a force push, no
          other branch touched), using your <code className="font-mono">gh</code> login{t.gh ? '' : ' (gh not found on this machine)'} or a Vault GitHub token.</p>
      </div>
    </Card>
  )
}

/* ---------------- Isolated browser ---------------- */
function BrowserCard() {
  const { can, name } = useSession()
  const qc = useQueryClient()
  const { toast } = useUI()
  const q = useQuery({ queryKey: ['browser'], queryFn: () => api.get<{ integrations: BrowserIntegration[] }>('/api/browser') })
  const [stop, setStop] = useState<BrowserIntegration | null>(null)
  const [login, setLogin] = useState<BrowserIntegration | null>(null)
  const pause = useMutation({
    mutationFn: (v: { integration: string; pause: boolean }) => api.post<{ message?: string }>('/api/browser/pause', v),
    onSuccess: (r, v) => { toast(r.message || (v.pause ? 'Paused' : 'Resumed')); qc.invalidateQueries({ queryKey: ['browser'] }) },
    onError: e => toast(errText(e), 'bad'),
  })
  const list = q.data?.integrations ?? []
  return (
    <Card>
      <CardHeader icon={<MonitorSmartphone />} title="Isolated browser"
        sub="A separate browser per site, with its own profile. Never your own Chrome, its cookies or your passwords." />
      {q.isError ? <div className="px-4 py-4"><ErrorNote error={q.error} /></div>
        : q.isPending ? <div className="flex justify-center py-8"><Spinner className="size-5" /></div>
        : list.length ? (
          <ul className="divide-y divide-line">
            {list.map(b => (
              <li key={b.name} className="space-y-2 px-4 py-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13.5px] font-medium">{b.name}</span>
                  {b.paused && <Badge dot tone="warn">Paused</Badge>}
                  <Badge dot tone={b.profile ? 'ok' : 'neutral'}>{b.profile ? 'Profile exists' : 'Not logged in yet'}</Badge>
                  {b.session && <Badge dot tone="info">Open{b.session.holder ? ` · ${name(b.session.holder)}` : ''}</Badge>}
                </div>
                <dl className="grid gap-x-4 gap-y-1 text-[12.5px] sm:grid-cols-[110px_1fr]">
                  <dt className="text-muted">Allowed sites</dt>
                  <dd className="min-w-0 font-mono break-all">{b.domains.join(', ') || '—'}</dd>
                  <dt className="text-muted">Agents</dt>
                  <dd>{b.agents.length ? b.agents.map(name).join(', ') : 'Every agent except the personal assistant'}</dd>
                  {b.session && <>
                    <dt className="text-muted">Current page</dt>
                    <dd className="min-w-0 font-mono break-all">{b.session.url || '—'}
                      {typeof b.session.steps === 'number' && <span className="font-sans text-muted"> · {b.session.steps} {b.session.steps === 1 ? 'step' : 'steps'}</span>}
                    </dd>
                  </>}
                </dl>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" icon={b.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                    loading={pause.isPending && pause.variables?.integration === b.name}
                    onClick={() => pause.mutate({ integration: b.name, pause: !b.paused })}>{b.paused ? 'Resume' : 'Pause'}</Button>
                  <Button size="sm" variant="ghost" icon={<Square className="size-3.5" />} disabled={!b.session}
                    title={b.session ? undefined : 'Not open right now'} onClick={() => setStop(b)}>Stop</Button>
                  {can('owner') && <Button size="sm" variant="ghost" icon={<LogIn className="size-3.5" />} onClick={() => setLogin(b)}>Log in…</Button>}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-2.5 px-4 py-4 text-[13px]">
            <p className="text-muted">No sites are set up. Add one to <code className="font-mono">config.yaml</code> (install first:
              {' '}<code className="font-mono">pip install 'james-monitoring[browser]'</code> and <code className="font-mono">playwright install chromium</code>):</p>
            <pre className="overflow-x-auto border border-line bg-sunken px-3 py-2.5 font-mono text-[12px] leading-relaxed">{BROWSER_SNIPPET}</pre>
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton text={BROWSER_SNIPPET} label="Copy snippet" />
              <span className="text-xs text-muted"><code className="font-mono">example.com</code> = that host only; <code className="font-mono">*.example.com</code> = it and its subdomains.</span>
            </div>
          </div>
        )}
      <div className="border-t border-line bg-sunken px-4 py-3 text-[12.5px] text-muted">
        <b className="text-ink">Hard rules:</b> agents only open the allowed sites, never type passwords, codes or card numbers, never solve
        CAPTCHAs and never try to get around bot detection. When a site wants a login or a human check, the agent stops and asks you.
        Every step is recorded with a screenshot.
      </div>
      <StopDialog b={stop} onClose={() => setStop(null)} />
      <LoginDialog b={login} onClose={() => setLogin(null)} />
    </Card>
  )
}

function StopDialog({ b, onClose }: { b: BrowserIntegration | null; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useUI()
  const m = useMutation({
    mutationFn: () => api.post<{ stopped?: string[] }>('/api/browser/stop', { integration: b!.name }),
    onSuccess: () => { toast(`${b!.name} browser stopped`); qc.invalidateQueries({ queryKey: ['browser'] }); onClose() },
    onError: e => toast(errText(e), 'bad'),
  })
  return (
    <Dialog open={!!b} onClose={onClose} title={`Stop the ${b?.name ?? ''} browser?`}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="danger" loading={m.isPending} onClick={() => m.mutate()}>Stop browser</Button>
      </>}>
      <p className="text-[13px]">The browser closes now. A step in progress fails and is not retried. The logged-in profile is kept,
        and an agent can open it again later (use Pause to keep them out).</p>
    </Dialog>
  )
}

function LoginDialog({ b, onClose }: { b: BrowserIntegration | null; onClose: () => void }) {
  return (
    <Dialog open={!!b} onClose={onClose} title={`Log in to ${b?.name ?? ''}`}>
      {b && <LoginForm key={b.name} b={b} onClose={onClose} />}
    </Dialog>
  )
}

function LoginForm({ b, onClose }: { b: BrowserIntegration; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useUI()
  const [url, setUrl] = useState(b.start_url || '')
  const m = useMutation({
    mutationFn: () => api.post<{ message?: string }>('/api/browser/login', { integration: b.name, url: url.trim() }),
    onSuccess: r => { toast(r.message || 'Login window opened on this machine'); qc.invalidateQueries({ queryKey: ['browser'] }); onClose() },
    onError: e => toast(errText(e), 'bad'),
  })
  return (
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); m.mutate() }}>
      <Note>
        This opens a <b className="text-ink">visible browser window on the machine running Foundry</b>, using this site's own isolated
        profile — never your normal Chrome. Sign in there by hand, then close the window. The session stays in that profile.
        Any agent session on it is closed first.
      </Note>
      <Field label="Page to open" hint={`Must be inside the allowed sites: ${b.domains.join(', ') || '—'}`}>
        <Input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://…/login" spellCheck={false} className="font-mono" />
      </Field>
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" icon={<LogIn className="size-4" />} loading={m.isPending}>Open login window</Button>
      </div>
    </form>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className="border border-line bg-sunken px-3.5 py-3 text-[13px] text-muted">{children}</p>
}

/* ---------------- Connect Google (owner) ---------------- */
function GoogleCard() {
  const qc = useQueryClient()
  const { toast } = useUI()
  const q = useQuery({ queryKey: ['oauth-google'], queryFn: () => api.get<GoogleState>('/api/oauth/google') })
  const projects = useQuery({ queryKey: ['state'], queryFn: () => api.get<{ projects?: { id: string; name: string }[] }>('/api/state') })
  const [cid, setCid] = useState('')
  const [sec, setSec] = useState('')
  const [apis, setApis] = useState<string[]>(['sheets'])
  const [write, setWrite] = useState(false)
  const [pids, setPids] = useState<string[]>([])
  const [link, setLink] = useState('')
  const refresh = () => qc.invalidateQueries({ queryKey: ['oauth-google'] })
  const client = useMutation({
    mutationFn: () => api.post<GoogleState>('/api/oauth/google', { action: 'client', client_id: cid.trim(), client_secret: sec.trim() }),
    onSuccess: () => { toast('Google client saved'); setCid(''); setSec(''); refresh() },
    onError: e => toast(errText(e), 'bad'),
  })
  const start = useMutation({
    mutationFn: () => api.post<{ url: string }>('/api/oauth/google', { action: 'start', apis, write, projects: pids }),
    onSuccess: r => setLink(r.url),
    onError: e => toast(errText(e), 'bad'),
  })
  const disconnect = useMutation({
    mutationFn: () => api.post<{ revoked: boolean; note?: string }>('/api/oauth/google', { action: 'disconnect' }),
    onSuccess: r => { toast(r.revoked ? 'Google disconnected and access revoked' : (r.note || 'Disconnected'), r.revoked ? undefined : 'bad'); refresh(); qc.invalidateQueries({ queryKey: ['tools'] }) },
    onError: e => toast(errText(e), 'bad'),
  })
  const g = q.data
  const plist = projects.data?.projects ?? []
  const toggle = (list: string[], v: string) => list.includes(v) ? list.filter(x => x !== v) : [...list, v]
  return (
    <Card>
      <CardHeader icon={<FileSpreadsheet />} title="Connect Google"
        sub="Sheets, Docs and Drive for agents through call_api, with your own Google OAuth client. Tokens stay in the Vault and refresh themselves."
        action={g ? <Badge dot tone={g.connected ? 'ok' : 'neutral'}>{g.connected ? 'Connected' : 'Not connected'}</Badge> : undefined} />
      {q.isError ? <div className="px-4 py-4"><ErrorNote error={q.error} /></div>
        : !g ? <div className="flex justify-center py-8"><Spinner className="size-5" /></div>
        : (
          <div className="space-y-4 px-4 py-4 text-[13px]">
            {g.connected && (
              <div className="space-y-2 border border-line bg-sunken px-3.5 py-3">
                <div>Connected: {g.apis.map(a => g.apis_available[a]?.label ?? a).join(', ')} · {g.write ? 'read and write' : 'read-only'} · projects {g.projects.join(', ')}</div>
                <div className="text-[12.5px] text-muted">Vault entries: <span className="font-mono">{g.entries.join(', ')}</span> (first use on each project needs your approval).</div>
                <Button size="sm" variant="danger" icon={<Unplug className="size-3.5" />} loading={disconnect.isPending} onClick={() => disconnect.mutate()}>Disconnect and revoke</Button>
              </div>
            )}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <KeyRound className="size-3.5 text-muted" /><span>Your Google OAuth client (type <b className="text-ink">Desktop app</b>)</span>
                <Badge dot tone={g.client ? 'ok' : 'warn'}>{g.client ? 'Stored' : 'Missing'}</Badge>
              </div>
              <p className="text-[12.5px] text-muted">Google Cloud Console → APIs &amp; Services → Credentials → Create OAuth client ID → Desktop app. Enable the Sheets / Docs / Drive APIs you pick below.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input value={cid} onChange={e => setCid(e.target.value)} placeholder="Client ID" spellCheck={false} aria-label="Google client ID" className="font-mono sm:max-w-xs" />
                <Input type="password" autoComplete="new-password" value={sec} onChange={e => setSec(e.target.value)} placeholder="Client secret" spellCheck={false} aria-label="Google client secret" className="font-mono sm:max-w-xs" />
                <Button type="button" disabled={!cid.trim() || !sec.trim()} loading={client.isPending} onClick={() => client.mutate()}>Save client</Button>
              </div>
            </div>
            <div className="space-y-2 border-t border-line pt-4">
              <div className="text-[12px] font-medium">APIs</div>
              <div className="flex flex-wrap gap-3">
                {Object.entries(g.apis_available).map(([k, a]) => (
                  <Checkbox key={k} checked={apis.includes(k)} onChange={() => setApis(x => toggle(x, k))}>{a.label}</Checkbox>
                ))}
              </div>
              <Checkbox checked={write} onChange={setWrite}>Allow writing (Sheets/Docs edit; Drive: only files Foundry creates or opens)</Checkbox>
              <div className="text-[12px] font-medium">Projects</div>
              <div className="flex flex-wrap gap-3">
                {plist.length ? plist.map(p => (
                  <Checkbox key={p.id} checked={pids.includes(p.id)} onChange={() => setPids(x => toggle(x, p.id))}>{p.name || p.id}</Checkbox>
                )) : <span className="text-muted">No projects yet.</span>}
              </div>
              <Button type="button" variant="primary" disabled={!g.client || !apis.length || !pids.length} loading={start.isPending}
                onClick={() => { setLink(''); start.mutate() }}>{g.connected ? 'Reconnect Google' : 'Connect Google'}</Button>
              {link && (
                <p className="border border-line bg-sunken px-3.5 py-3">
                  <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
                    Open Google's consent page in a new tab <ExternalLink className="size-3.5" />
                  </a>
                  <span className="block text-[12.5px] text-muted">Sign in and allow access there; Google sends you back to this Foundry on localhost. The link works once, for 10 minutes. Then reload this page.</span>
                </p>
              )}
            </div>
            <p className="text-[12px] text-muted">Use the console at http://127.0.0.1:&lt;port&gt; or http://localhost:&lt;port&gt; — Google's desktop-app flow only returns to this machine. Not yet verified against live Google.</p>
          </div>
        )}
    </Card>
  )
}

/* ---------------- Daily caps ---------------- */
function CapsCard({ t }: { t: ToolsState }) {
  const save = useToolsSave()
  const { name } = useSession()
  const keys = t.cap_keys ?? Object.keys(CAP_TXT)
  const [caps, setCaps] = useState<Record<string, string>>(() => Object.fromEntries(keys.map(k => [k, t.caps?.[k] ? String(t.caps[k]) : ''])))
  const dirty = keys.some(k => (caps[k] || '') !== (t.caps?.[k] ? String(t.caps[k]) : ''))
  const usage = Object.entries(t.usage_today ?? {}).filter(([, u]) => Object.keys(u).length)
  return (
    <Card>
      <CardHeader icon={<Gauge />} title="Daily caps"
        sub="How many times each agent may use a tool per day. Empty or 0 = no cap. When a cap is reached the agent is told which cap stopped it." />
      <form className="space-y-4 px-4 py-4" onSubmit={e => {
        e.preventDefault()
        save.mutate({ caps: Object.fromEntries(keys.map(k => [k, caps[k]?.trim() ? Number(caps[k]) : 0])) })
      }}>
        <div className="grid gap-3 sm:grid-cols-3">
          {keys.map(k => (
            <Field key={k} label={CAP_TXT[k] ?? k}>
              <Input type="number" min={0} inputMode="numeric" value={caps[k] ?? ''} placeholder="no cap"
                onChange={e => setCaps(c => ({ ...c, [k]: e.target.value }))} aria-label={`${k} per day`} className="sm:max-w-[140px]" />
            </Field>
          ))}
        </div>
        <Button type="submit" variant="primary" disabled={!dirty} loading={save.isPending}>Save caps</Button>
        {Object.keys(t.member_caps ?? {}).length > 0 && (
          <p className="text-[12.5px] text-muted">Per-person overrides (config <code className="font-mono">team[].tool_caps</code>): {Object.entries(t.member_caps ?? {}).map(([id, c]) => `${name(id)}: ${Object.entries(c).map(([k, v]) => `${k} ${v || 'no cap'}`).join(', ')}`).join(' · ')}</p>
        )}
        <div className="space-y-1.5 border-t border-line pt-4">
          <div className="text-[12px] font-medium">Used today</div>
          {usage.length ? (
            <ul className="space-y-1 text-[12.5px]">
              {usage.map(([id, u]) => (
                <li key={id}><span className="font-medium">{name(id)}</span>
                  <span className="text-muted"> — {Object.entries(u).map(([k, n]) => `${CAP_TXT[k] ?? k} ${n}${t.caps?.[k] ? ` / ${t.caps[k]}` : ''}`).join(' · ')}</span></li>
              ))}
            </ul>
          ) : <p className="text-[12.5px] text-muted">No tool uses yet today.</p>}
        </div>
      </form>
    </Card>
  )
}
