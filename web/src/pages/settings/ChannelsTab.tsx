// Channels: live connection checks, where conversations live, Telegram and Slack setup.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, FlaskConical, LogIn, MessagesSquare, RefreshCw, Send, Hash, Zap } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Badge, Button, Card, CardHeader, cx, ErrorNote, Field, Input, Select, Spinner } from '@/components/ui'
import { Checkbox, Dot, KeyBox, ResultLine, type Result } from './bits'
import { errText, roomName } from './text'
import type { Draft, SetDraft } from './draft'
import { ModelLoginDialog } from './ModelLogin'

interface Conn {
  models: {
    raw_provider: string; provider: string; model: string; label: string; people: string[]; failing?: Record<string, string>
    ok: boolean; detail: string; fix?: string; default?: boolean; can_login?: boolean; login_target?: string; key_env?: string
  }[]
  git: { ok: boolean; name: string; email: string; fix?: string }
  github: { enabled: boolean; error?: string; last_sync?: string }
  telegram: { on: boolean; configured: boolean; error?: string; health: Record<string, string> }
  slack: { on: boolean; configured: boolean; error?: string }
}
interface TgState { connected?: boolean; error?: string; health?: Record<string, string>; owner_id?: number; group_id?: number; manager_token?: boolean }
interface SlackState { connected?: boolean; workspace?: string; tokens?: boolean; owner_ids?: string[]; channels?: Record<string, string>; error?: string }

const time = (s?: string) => s ? new Date(s).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''

export default function ChannelsTab({ draft, set }: { draft: Draft; set: SetDraft }) {
  return (
    <div className="space-y-4">
      <ConnectionsCard />
      <WhereCard draft={draft} set={set} />
      <TelegramCard draft={draft} set={set} />
      <SlackCard draft={draft} set={set} />
    </div>
  )
}

function Row({ ok, title, children, actions }: { ok: boolean | null; title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <li className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-start">
      <div className="flex min-w-0 flex-1 gap-3">
        <Dot ok={ok} />
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium break-words">{title}</div>
          <div className="text-xs text-muted">{children}</div>
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2 pl-5 sm:pl-0">{actions}</div>}
    </li>
  )
}

/* ---------------- Connections ---------------- */
function ConnectionsCard() {
  const { name } = useSession()
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['connections'], queryFn: () => api.get<Conn>('/api/connections') })
  const [results, setResults] = useState<Record<string, Result>>({})
  const [testing, setTesting] = useState<string | null>(null)
  const [login, setLogin] = useState<{ provider: string; target?: string } | null>(null)
  const test = async (m: Conn['models'][number]) => {
    const key = m.raw_provider + '|' + m.model
    setTesting(key); setResults(r => ({ ...r, [key]: { tone: 'neutral', text: 'Asking the model…' } }))
    try {
      const r = await api.post<{ ok: boolean; seconds?: number; error?: string }>('/api/connections/test', { member: m.people[0] || '', provider: m.people.length ? '' : m.raw_provider })
      setResults(x => ({ ...x, [key]: r.ok ? { tone: 'ok', text: `Works · answered in ${r.seconds}s` } : { tone: 'bad', text: r.error || 'Failed' } }))
      if (r.ok) setTimeout(() => q.refetch(), 800)
    } catch (e) { setResults(x => ({ ...x, [key]: { tone: 'bad', text: errText(e) } })) }
    setTesting(null)
  }
  const c = q.data
  return (
    <Card>
      <CardHeader icon={<Zap />} title="Connections" sub="Every model the team uses, plus git, GitHub, Telegram and Slack."
        action={<Button size="sm" variant="ghost" icon={<RefreshCw className={cx('size-3.5', q.isFetching && 'animate-spin')} />} onClick={() => q.refetch()}>Check again</Button>} />
      <div className="border-t border-line">
        {q.isPending ? <div className="flex items-center justify-center gap-2 py-8 text-[13px] text-muted"><Spinner /> Checking connections…</div>
          : q.isError ? <div className="p-4"><ErrorNote error={q.error} /></div>
          : c && <ul className="divide-y divide-line">
            {c.models.map(m => {
              const key = m.raw_provider + '|' + m.model
              const failing = Object.entries(m.failing ?? {})
              const needsKey = !m.ok && !!m.key_env && !m.can_login && /not set|API key|missing/i.test(m.detail + (m.fix ?? ''))
              return (
                <Row key={key} ok={m.ok && !failing.length ? true : m.ok ? null : false} title={`${m.label} · ${m.model}`}
                  actions={<>
                    {m.can_login && !m.ok && <Button size="sm" variant="primary" icon={<LogIn className="size-3.5" />} onClick={() => setLogin({ provider: m.provider, target: m.login_target })}>Sign in</Button>}
                    <Button size="sm" icon={<FlaskConical className="size-3.5" />} loading={testing === key} onClick={() => test(m)}>Test</Button>
                  </>}>
                  {m.default ? 'Company default · ' : ''}used by {m.people.map(name).join(', ') || 'nobody yet'} · {m.detail}
                  {m.fix && <div className="mt-0.5 text-warn">{m.fix}</div>}
                  {failing.map(([mid, e]) => <div key={mid} className="mt-0.5 break-words text-bad">{name(mid)}’s last call failed: {e}</div>)}
                  {needsKey && <div className="mt-2"><KeyBox env={m.key_env!} onSaved={() => q.refetch()} /></div>}
                  <ResultLine result={results[key] ?? null} className="mt-1 text-xs" />
                </Row>
              )
            })}
            <Row ok={null} title="Sign in to another provider (OpenCode)"
              actions={<Button size="sm" icon={<LogIn className="size-3.5" />} onClick={() => setLogin({ provider: 'opencode' })}>Sign in</Button>}>
              GLM / Z.AI, Anthropic, OpenAI, Google, OpenRouter… — pick it, then paste your key or code.
            </Row>
            <Row ok={c.git.ok} title="Git identity" actions={<Button size="sm" variant="ghost" onClick={() => nav('/settings/company')}>Set up</Button>}>
              {c.git.name} &lt;{c.git.email}&gt; — every team commit and PR is yours
              {c.git.fix && <div className="mt-0.5 text-warn">{c.git.fix}</div>}
            </Row>
            <Row ok={c.github.enabled ? !c.github.error : null} title="GitHub" actions={<Button size="sm" variant="ghost" onClick={() => nav('/settings/github')}>Set up</Button>}>
              {c.github.enabled ? (c.github.error || `Board mirror on${c.github.last_sync ? ` · synced ${time(c.github.last_sync)}` : ''}`) : 'Optional — not connected'}
            </Row>
            <Row ok={c.telegram.on ? !Object.keys(c.telegram.health ?? {}).length : c.telegram.configured ? false : null} title="Telegram"
              actions={<Button size="sm" variant="ghost" onClick={() => document.getElementById('set-telegram')?.scrollIntoView({ behavior: 'smooth' })}>Set up</Button>}>
              {c.telegram.on ? 'Running' : c.telegram.configured ? (c.telegram.error || 'Not running') : 'Optional — not connected'}
              {Object.entries(c.telegram.health ?? {}).map(([mid, e]) => <div key={mid} className="text-bad">{name(mid)}’s bot: {e}</div>)}
            </Row>
            <Row ok={c.slack.on ? !c.slack.error : c.slack.configured ? false : null} title="Slack"
              actions={<Button size="sm" variant="ghost" onClick={() => document.getElementById('set-slack')?.scrollIntoView({ behavior: 'smooth' })}>Set up</Button>}>
              {c.slack.on ? (c.slack.error || 'Running') : c.slack.configured ? (c.slack.error || 'Not running') : 'Optional — not connected'}
            </Row>
          </ul>}
      </div>
      <ModelLoginDialog provider={login?.provider ?? null} target={login?.target} onClose={() => { setLogin(null); q.refetch() }} />
    </Card>
  )
}

/* ---------------- Where conversations live ---------------- */
function WhereCard({ draft, set }: { draft: Draft; set: SetDraft }) {
  const { state } = useSession()
  const home = (state.delivery as { home?: string } | undefined)?.home
  return (
    <Card>
      <CardHeader icon={<MessagesSquare />} title="Where conversations live" />
      <div className="space-y-3 border-t border-line px-5 py-4">
        <Field label="All hands and 1:1s live on" hint="Each room lives on one channel — Telegram or Slack, never both — so a conversation is never split. Projects can pick their own. The console always shows everything.">
          <Select value={draft.channel} onChange={e => set({ channel: e.target.value })} className="sm:max-w-md">
            <option value="">Automatic — whatever is connected (now: {home || 'console only'})</option>
            <option value="telegram">Telegram</option>
            <option value="slack">Slack</option>
            <option value="console">Console only</option>
          </Select>
        </Field>
        <Checkbox checked={draft.mirror_owner} onChange={v => set({ mirror_owner: v })}>
          Show my messages in every channel, so each one has the full conversation.
        </Checkbox>
      </div>
    </Card>
  )
}

/* ---------------- Telegram ---------------- */
function TelegramCard({ draft, set }: { draft: Draft; set: SetDraft }) {
  const { state, name, refresh } = useSession()
  const tg = (state.telegram ?? {}) as TgState
  const [token, setToken] = useState('')
  const [out, setOut] = useState<Result>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const connect = async () => {
    setBusy('token'); setOut({ tone: 'neutral', text: 'Checking…' })
    try {
      const r = await api.post<{ ok: boolean; username?: string; reads_groups?: boolean; error?: string }>('/api/telegram/manager', { token })
      setOut(r.ok ? { tone: r.reads_groups ? 'ok' : 'warn', text: `Connected as @${r.username}${r.reads_groups ? '' : ' — turn privacy off: @BotFather → /setprivacy → Disable'}` }
        : { tone: 'bad', text: r.error || 'Failed' })
      if (r.ok) setToken('')
      refresh()
    } catch (e) { setOut({ tone: 'bad', text: errText(e) }) }
    setBusy(null)
  }
  const detect = async (what: 'owner' | 'group') => {
    setBusy(what)
    try {
      if (what === 'owner') {
        const c = await api.post<{ code: string }>('/api/telegram/code')
        setOut({ tone: 'neutral', text: <>Send <b className="font-mono text-ink">{c.code}</b> to the manager’s bot in Telegram — waiting up to 90s…</> })
      } else setOut({ tone: 'neutral', text: 'Waiting up to 90s for a message in the group…' })
      const r = await api.post<{ found: boolean; id?: string | number; name?: string }>('/api/telegram/detect', { what })
      if (r.found && r.id != null) set(what === 'owner' ? { owner_telegram_id: String(r.id) } : { group_chat_id: String(r.id) })
      setOut(r.found ? { tone: 'ok', text: `${what === 'owner' ? 'You' : 'Group'}: ${r.name} (${r.id}) — press Save to keep it` } : { tone: 'warn', text: 'Not detected — try again' })
    } catch (e) { setOut({ tone: 'bad', text: errText(e) }) }
    setBusy(null)
  }
  return (
    <Card id="set-telegram" className="scroll-mt-20">
      <CardHeader icon={<Send />} title="Telegram" sub="Optional — phone access: a group plus 1:1 bots. Bots for teammates are added on each person’s profile." />
      <div className="space-y-5 border-t border-line px-5 py-4">
        <div className="flex flex-wrap gap-1.5">
          <Badge dot tone={tg.connected ? 'ok' : 'neutral'}>{tg.connected ? 'Running' : 'Not running'}</Badge>
          <Badge dot tone={tg.manager_token ? 'ok' : 'neutral'}>{tg.manager_token ? 'Manager bot set' : 'No manager bot'}</Badge>
          <Badge dot tone={tg.owner_id ? 'ok' : 'warn'}>{tg.owner_id ? 'Owner id set' : 'Owner id missing'}</Badge>
          <Badge dot tone={tg.group_id ? 'ok' : 'warn'}>{tg.group_id ? 'Group set' : 'No group'}</Badge>
        </div>
        {tg.error && <ErrorNote error={tg.error} />}
        {Object.entries(tg.health ?? {}).map(([mid, e]) => <div key={mid} className="text-xs text-bad">{name(mid)}’s bot: {e}</div>)}

        <Step n={1} title="Manager bot token" hint="From @BotFather. Saved to your credential store, never shown again.">
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (token.trim()) connect() }}>
            <Input type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} placeholder="Manager bot token" aria-label="Manager bot token" className="sm:max-w-sm" />
            <Button type="submit" loading={busy === 'token'} disabled={!token.trim()}>Connect</Button>
          </form>
        </Step>
        <Step n={2} title="Find you" hint="Press Start on the manager bot, then click Detect me and send it the code shown.">
          <Button size="sm" loading={busy === 'owner'} disabled={!!busy} onClick={() => detect('owner')}>Detect me</Button>
        </Step>
        <Step n={3} title="Find the group" hint="Add the manager bot to a group and send a message there, then:">
          <Button size="sm" loading={busy === 'group'} disabled={!!busy} onClick={() => detect('group')}>Detect group</Button>
        </Step>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your Telegram id"><Input className="font-mono" inputMode="numeric" value={draft.owner_telegram_id} onChange={e => set({ owner_telegram_id: e.target.value })} /></Field>
          <Field label="Group id"><Input className="font-mono" value={draft.group_chat_id} onChange={e => set({ group_chat_id: e.target.value })} /></Field>
        </div>
        <ResultLine result={out} />
      </div>
    </Card>
  )
}

function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-sunken text-xs font-semibold text-muted">{n}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <div>
          <div className="text-[13px] font-medium">{title}</div>
          {hint && <div className="text-xs text-muted">{hint}</div>}
        </div>
        {children}
      </div>
    </div>
  )
}

/* ---------------- Slack ---------------- */
function SlackCard({ draft, set }: { draft: Draft; set: SetDraft }) {
  const { state, name, refresh } = useSession()
  const qc = useQueryClient()
  const sl = (state.slack ?? {}) as SlackState
  const [bot, setBot] = useState('')
  const [app, setApp] = useState('')
  const [email, setEmail] = useState('')
  const [out, setOut] = useState<Result>(null)
  const rooms = Object.entries(sl.channels ?? {})
  const projects = (state.projects ?? []) as { id: string; name: string }[]
  const addId = (id: string) => set(d => ({ slack_owner_ids: [...new Set([...d.slack_owner_ids.split(/[\s,]+/).filter(Boolean), id])].join(', ') }))
  const done = () => { refresh(); qc.invalidateQueries({ queryKey: ['connections'] }) }

  const connect = useMutation({
    mutationFn: () => api.post<{ ok?: boolean; team?: string; bot?: string; error?: string }>('/api/slack/connect', { bot_token: bot, app_token: app }),
    onMutate: () => setOut({ tone: 'neutral', text: 'Checking…' }),
    onSuccess: r => { if (r.ok === false) return setOut({ tone: 'bad', text: r.error || 'Failed' }); setOut({ tone: 'ok', text: `Connected to ${r.team} as ${r.bot}` }); setBot(''); setApp(''); done() },
    onError: e => setOut({ tone: 'bad', text: errText(e) }),
  })
  const find = useMutation({
    mutationFn: () => api.post<{ id: string }>('/api/slack/email', { email }),
    onSuccess: r => { addId(r.id); setOut({ tone: 'ok', text: `You: ${r.id} — press Save to keep it` }); done() },
    onError: e => setOut({ tone: 'bad', text: errText(e) }),
  })
  const detect = useMutation({
    mutationFn: async () => {
      const c = await api.post<{ code: string }>('/api/slack/code')
      setOut({ tone: 'neutral', text: <>Send <b className="font-mono text-ink">{c.code}</b> to the app in Slack (DM or any of its channels) — waiting up to 90s…</> })
      return api.post<{ found: boolean; id?: string }>('/api/slack/detect')
    },
    onSuccess: r => { if (r.found && r.id) { addId(r.id); done() } setOut(r.found ? { tone: 'ok', text: `Found you: ${r.id} — press Save to keep it` } : { tone: 'warn', text: 'Nothing arrived — try again' }) },
    onError: e => setOut({ tone: 'bad', text: errText(e) }),
  })
  const provision = useMutation({
    mutationFn: () => api.post<{ ok?: boolean; channels?: Record<string, string>; error?: string }>('/api/slack/provision', { bot_token: bot, app_token: app }),
    onMutate: () => setOut({ tone: 'neutral', text: 'Creating channels…' }),
    onSuccess: r => { if (r.ok === false) return setOut({ tone: 'bad', text: r.error || 'Failed' }); setOut({ tone: 'ok', text: `${Object.keys(r.channels ?? {}).length} channels ready — you’re invited` }); done() },
    onError: e => setOut({ tone: 'bad', text: errText(e) }),
  })
  return (
    <Card id="set-slack" className="scroll-mt-20">
      <CardHeader icon={<Hash />} title="Slack" sub="Optional. One Slack app for the whole team — everyone posts under their own name." />
      <div className="space-y-5 border-t border-line px-5 py-4">
        <p className="text-[13px] text-muted">
          Setup takes about 3 minutes:{' '}
          <a className="inline-flex items-center gap-1 text-accent hover:underline" href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noopener noreferrer">
            create the app from our manifest <ExternalLink className="size-3" />
          </a>{' '}(see docs/SLACK.md).
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Badge dot tone={sl.connected ? 'ok' : 'neutral'}>{sl.connected ? `Running${sl.workspace ? ` · ${sl.workspace}` : ''}` : sl.tokens ? 'Not running' : 'Not connected'}</Badge>
          <Badge dot tone={sl.owner_ids?.length ? 'ok' : 'warn'}>{sl.owner_ids?.length ? 'You’re set' : 'Your member id is missing'}</Badge>
          <Badge dot tone={rooms.length ? 'ok' : 'warn'}>{rooms.length ? `${rooms.length} channels` : 'No channels yet'}</Badge>
        </div>
        {sl.error && <ErrorNote error={sl.error} />}

        <Step n={1} title="Tokens">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input type="password" autoComplete="off" value={bot} onChange={e => setBot(e.target.value)} placeholder="Bot token · xoxb-…" aria-label="Slack bot token" />
            <Input type="password" autoComplete="off" value={app} onChange={e => setApp(e.target.value)} placeholder="App-level token · xapp-…" aria-label="Slack app-level token" />
          </div>
          <Button size="sm" loading={connect.isPending} onClick={() => connect.mutate()}>Connect</Button>
        </Step>
        <Step n={2} title="You" hint="Only these Slack members can command the team.">
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (email.trim()) find.mutate() }}>
            <Input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="Your Slack email" aria-label="Your Slack email" className="sm:max-w-xs" />
            <Button type="submit" size="md" loading={find.isPending} disabled={!email.trim()}>Find me</Button>
          </form>
          <Field label="Your Slack member ids" hint="Like U012AB3CD — Slack: your profile → ⋮ → Copy member ID. Saved with the Save button.">
            <Input className="font-mono" value={draft.slack_owner_ids} onChange={e => set({ slack_owner_ids: e.target.value })} placeholder="U012AB3CD" />
          </Field>
          <Button size="sm" loading={detect.isPending} onClick={() => detect.mutate()}>Detect me</Button>
        </Step>
        <Step n={3} title="Channels">
          <Button size="sm" loading={provision.isPending} onClick={() => provision.mutate()}>Create / connect channels</Button>
          {rooms.length > 0 && (
            <ul className="space-y-0.5 font-mono text-xs text-muted">
              {rooms.map(([r, ch]) => <li key={r}>{roomName(r, name, projects)} → {ch}</li>)}
            </ul>
          )}
        </Step>
        <ResultLine result={out} />
        <p className="text-xs text-muted">
          In Slack: <code className="font-mono">/jm status</code> · <code className="font-mono">/jm approve ASK-3</code> (or <code className="font-mono">!status</code>).
          @name addresses someone, @here everyone in the channel, and a thread reply goes to whoever wrote the message. In the app’s DM,
          “@riya …” reaches Riya; anything else goes to {name(String(state.manager ?? '')) || 'the manager'}.
        </p>
      </div>
    </Card>
  )
}
