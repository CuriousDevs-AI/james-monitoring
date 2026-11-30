import { useMutation, useQueries, useQuery } from '@tanstack/react-query'
import {
  ArrowLeft, ArrowRight, Bot, Building2, Check, CheckCircle2, ClipboardCheck, Cloud, FolderGit2, KeyRound, LogIn, Monitor,
  Plus, Server, Sparkles, UserRound, X, XCircle,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Logo } from '@/components/Logo'
import { ThemeButton } from '@/components/ThemeButton'
import { Badge, Button, Card, cx, Dialog, ErrorNote, Field, Input, Spinner, Textarea } from '@/components/ui'
import { ModelLoginDialog } from '@/pages/settings/ModelLogin'
import { CLOUD, LOCAL, MODEL_PLACEHOLDER, NEEDS_BASE_URL, NEEDS_KEY, PRIVATE, PROVIDERS } from './providers'

interface Check { ok: boolean; detail?: string; fix?: string; can_login?: boolean; login_target?: string; label?: string; key_env?: string; installed?: boolean }
interface TestResult { ok: boolean; tokens?: number; reply?: string; error?: string }
interface CatalogItem { id: string; ok?: boolean; installed?: boolean; detail?: string; models?: string[] }

interface Form {
  company: string; owner: string; timezone: string; goals: string
  work_sessions: string[]; daily_report: string
  provider: string; model: string; base_url: string; api_key: string; allow_free: boolean
  workspace: string; clone_url: string; push: boolean
  manager_name: string; manager_role: string; git_name: string; git_email: string
}
type SetF = <K extends keyof Form>(k: K, v: Form[K]) => void

const STEPS: { title: string; sub: string; icon: ReactNode }[] = [
  { title: 'Company', sub: 'The basics and your work rhythm. Only the first two are required.', icon: <Building2 /> },
  { title: 'AI model', sub: 'What powers the team. You can switch any time — per project and per person later.', icon: <Bot /> },
  { title: 'Workspace & GitHub', sub: 'A git repo the team writes to. A new one is created if you leave the URL blank.', icon: <FolderGit2 /> },
  { title: 'Manager', sub: 'Your manager watches everyone and reports to you.', icon: <UserRound /> },
  { title: 'Review', sub: 'Check everything, then create the company.', icon: <ClipboardCheck /> },
]
const LAST = STEPS.length - 1
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

export default function SetupPage() {
  const { state } = useSession()
  const s = state as typeof state & { folder?: string; git_name?: string; git_email?: string }
  const [step, setStep] = useState(0)
  const [choice, setChoice] = useState('claude-code')       // provider id, or PRIVATE (= openai + your base URL)
  const [f, setF] = useState<Form>({
    company: '', owner: '', timezone: s.timezone ?? '', goals: '',
    work_sessions: ['10:00', '15:00'], daily_report: '18:30',      // the backend's defaults
    provider: 'claude-code', model: '', base_url: '', api_key: '', allow_free: false,
    workspace: './team-workspace', clone_url: '', push: false,
    manager_name: 'James', manager_role: 'Delivery manager and chief of staff',
    git_name: s.git_name ?? '', git_email: s.git_email ?? '',
  })
  const set: SetF = (k, v) => setF(x => ({ ...x, [k]: v }))
  const [err, setErr] = useState('')
  const [confirmWeak, setConfirmWeak] = useState(false)
  const companyRef = useRef<HTMLInputElement>(null)
  const ownerRef = useRef<HTMLInputElement>(null)

  useEffect(() => { document.title = 'Set up Foundry' }, [])
  useEffect(() => { if (step === 0) companyRef.current?.focus() }, [step])

  const pick = (id: string) => {
    setChoice(id)
    setF(x => ({
      ...x, provider: id === PRIVATE ? 'openai' : id, model: '',
      base_url: id === PRIVATE || NEEDS_BASE_URL.includes(id) ? (id === choice ? x.base_url : '') : '',
      allow_free: id === 'opencode' ? x.allow_free : false,
    }))
  }

  // Live readiness check of the chosen model (no model call), re-run shortly after anything changes.
  const checkKey = { provider: f.provider, model: f.model.trim(), base_url: f.base_url.trim(), allow_free: f.allow_free }
  const [debouncedCheck, setDebouncedCheck] = useState(checkKey)
  const ck = JSON.stringify(checkKey)
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedCheck(JSON.parse(ck)), 450)
    return () => window.clearTimeout(t)
  }, [ck])
  const check = useQuery({
    queryKey: ['model_check', debouncedCheck], staleTime: 0, retry: false,
    queryFn: () => api.post<Check>('/api/model_check', debouncedCheck).catch(e => ({ ok: false, detail: (e as Error).message }) as Check),
  })
  const modelOk = !!check.data?.ok && JSON.stringify(debouncedCheck) === ck

  const submit = useMutation({
    mutationFn: () => api.post('/api/setup', {
      ...f, work_sessions: [...f.work_sessions].sort(), daily_report: f.daily_report.trim(),
    }),
    onSuccess: () => { window.location.hash = '#/home'; window.location.reload() },
    onError: e => setErr((e as Error).message),
  })

  const next = () => {
    setErr('')
    if (step === 0 && (!f.company.trim() || !f.owner.trim())) {
      setErr('Company and your name are required.')
      ;(f.company.trim() ? ownerRef : companyRef).current?.focus()
      return
    }
    if (step === 0 && f.daily_report && !HHMM.test(f.daily_report)) { setErr('Daily report time must look like 18:30.'); return }
    if (step === 1 && choice === PRIVATE && !f.base_url.trim()) { setErr('Give the address of your server (base URL).'); return }
    if (step < LAST) { setStep(step + 1); return }
    if (!f.company.trim() || !f.owner.trim()) { setStep(0); setErr('Company and your name are required.'); return }
    if (!modelOk) { setConfirmWeak(true); return }
    submit.mutate()
  }

  const pct = Math.round(((step + 1) / STEPS.length) * 100)

  return (
    <div className="bg-grid min-h-dvh bg-canvas">
      <div className="mx-auto flex max-w-[760px] flex-col px-4 pt-6 pb-16 sm:px-8 sm:pt-10">
        <header className="mb-8 flex items-center gap-2.5">
          <Logo className="size-7" />
          <span className="text-[14px] font-semibold tracking-tight">Foundry</span>
          <span className="flex-1" />
          <ThemeButton />
        </header>

        <div className="mb-6">
          <p className="text-[12px] font-medium tracking-wide text-accent uppercase">Welcome</p>
          <h1 className="mt-1 text-[24px] font-semibold tracking-tight">Set up your company in Foundry</h1>
          <p className="mt-1.5 text-[13px] text-muted">
            Five short steps. Everything can be changed later in Settings.
            {s.folder && <> Folder <code className="bg-sunken px-1 font-mono text-[12px]">{s.folder}</code></>}
          </p>
        </div>

        <Progress step={step} pct={pct} onPick={i => { if (i < step) { setErr(''); setStep(i) } }} />

        <Card className="mt-5 overflow-hidden">
          <div className="flex items-center gap-3 border-b border-line px-5 py-4 sm:px-6">
            <span className="flex size-9 items-center justify-center bg-accent-soft text-accent [&>svg]:size-[18px]">{STEPS[step].icon}</span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-tight">{STEPS[step].title}</h2>
              <p className="text-[12.5px] text-muted">{STEPS[step].sub}</p>
            </div>
          </div>
          <form className="space-y-4 px-5 py-5 sm:px-6" onSubmit={e => { e.preventDefault(); next() }}>
            {step === 0 && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Company name *">
                    <Input ref={companyRef} value={f.company} onChange={e => set('company', e.target.value)} placeholder="e.g. Acme Robotics" required />
                  </Field>
                  <Field label="Your name *">
                    <Input ref={ownerRef} value={f.owner} onChange={e => set('owner', e.target.value)} placeholder="Your name" required />
                  </Field>
                </div>
                <Field label="Timezone" hint="Work sessions and the daily report follow this clock.">
                  <Input value={f.timezone} onChange={e => set('timezone', e.target.value)} placeholder="e.g. Europe/London" />
                </Field>
                <Field label="Goals" hint="One per line. Optional — the manager plans around them.">
                  <Textarea rows={3} value={f.goals} onChange={e => set('goals', e.target.value)} placeholder={'Ship the beta by March\nFirst 10 paying customers'} />
                </Field>
                <WorkRhythm f={f} set={set} />
              </>
            )}

            {step === 1 && (
              <ModelStep f={f} set={set} choice={choice} pick={pick} check={check.data}
                checking={check.isFetching || JSON.stringify(debouncedCheck) !== ck} recheck={() => check.refetch()} />
            )}

            {step === 2 && (
              <>
                <Field label="Team folder" hint="Tasks, personas, memory and reports are kept here as files in git.">
                  <Input value={f.workspace} onChange={e => set('workspace', e.target.value)} className="font-mono text-[13px]" />
                </Field>
                <Field label="Clone from a git URL" hint={<>Optional. Use a <b className="font-semibold text-ink">private</b> repo — it holds personas, memory, tasks and your decisions.</>}>
                  <Input value={f.clone_url} onChange={e => set('clone_url', e.target.value)} placeholder="https://github.com/you/team.git" />
                </Field>
                <Toggle checked={f.push} onChange={v => set('push', v)} label="Push to the remote after every change" />
                <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
                  <Field label="Your git name">
                    <Input value={f.git_name} onChange={e => set('git_name', e.target.value)} placeholder="your GitHub username" autoComplete="name" />
                  </Field>
                  <Field label="Your git email">
                    <Input type="email" value={f.git_email} onChange={e => set('git_email', e.target.value)} placeholder="the email on your GitHub account" autoComplete="email" />
                  </Field>
                </div>
                <p className="text-[12px] text-muted">Every commit and pull request the team makes is yours — filled in from your git config.</p>
              </>
            )}

            {step === 3 && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name">
                  <Input value={f.manager_name} onChange={e => set('manager_name', e.target.value)} />
                </Field>
                <Field label="Role">
                  <Input value={f.manager_role} onChange={e => set('manager_role', e.target.value)} />
                </Field>
              </div>
            )}

            {step === 4 && <Summary f={f} choice={choice} modelOk={modelOk} onEdit={i => { setErr(''); setStep(i) }} />}

            {err && <ErrorNote error={err} />}

            <div className="flex items-center gap-2 border-t border-line pt-4">
              {step > 0 && (
                <Button type="button" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => { setErr(''); setStep(step - 1) }}>Back</Button>
              )}
              <span className="flex-1" />
              <span className="hidden text-[12px] text-faint sm:inline">Step {step + 1} of {STEPS.length}</span>
              {step < LAST
                ? <Button type="submit" variant="primary">Continue <ArrowRight className="size-4" /></Button>
                : <Button type="submit" variant="primary" loading={submit.isPending} icon={<Sparkles className="size-4" />}>
                    {submit.isPending ? 'Creating…' : 'Create the company'}
                  </Button>}
            </div>
          </form>
        </Card>
      </div>

      <Dialog open={confirmWeak} onClose={() => setConfirmWeak(false)} title="The AI model isn't ready yet"
        footer={<>
          <Button variant="ghost" onClick={() => { setConfirmWeak(false); setStep(1) }}>Fix the model</Button>
          <Button variant="primary" loading={submit.isPending} onClick={() => { setConfirmWeak(false); submit.mutate() }}>Create anyway</Button>
        </>}>
        <p className="text-[13.5px] text-muted">
          The team won't be able to answer until the model works. You can fix it later on the Models page.
        </p>
        {check.data?.detail && <p className="mt-3 text-[13px]"><span className="text-muted">Status:</span> {check.data.detail}</p>}
      </Dialog>
    </div>
  )
}

function Progress({ step, pct, onPick }: { step: number; pct: number; onPick: (i: number) => void }) {
  return (
    <div>
      <div className="h-1.5 w-full bg-line" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
        aria-label={`Setup progress, step ${step + 1} of ${STEPS.length}`}>
        <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
      <ol className="mt-2.5 grid grid-cols-5 gap-1.5" aria-label="Setup steps">
        {STEPS.map((st, i) => {
          const done = i < step, cur = i === step
          return (
            <li key={st.title} className="min-w-0">
              <button type="button" onClick={() => onPick(i)} disabled={!done} aria-current={cur ? 'step' : undefined}
                className="group flex w-full items-center gap-1.5 text-left disabled:cursor-default">
                <span className={cx('flex size-5 shrink-0 items-center justify-center font-mono text-[11px] font-semibold',
                  done ? 'bg-accent text-accent-ink' : cur ? 'border border-accent text-accent' : 'border border-line text-faint')}>
                  {done ? <Check className="size-3" /> : i + 1}
                </span>
                <span className={cx('hidden truncate text-[12px] sm:inline', cur ? 'font-semibold text-ink' : done ? 'text-ink group-hover:underline' : 'text-faint')}>
                  {st.title}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
      <p className="mt-1 text-[12px] font-semibold sm:hidden">{STEPS[step].title}</p>
    </div>
  )
}

function WorkRhythm({ f, set }: { f: Form; set: SetF }) {
  const [t, setT] = useState('')
  const add = () => {
    const v = t.trim()
    if (!HHMM.test(v) || f.work_sessions.includes(v)) return
    set('work_sessions', [...f.work_sessions, v].sort())
    setT('')
  }
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div>
        <p className="text-[12px] font-semibold tracking-wide text-faint uppercase">Work rhythm</p>
        <p className="mt-0.5 text-[12.5px] text-muted">When the team sits down to work on its own, and when you get the day's report.</p>
      </div>
      <div className="space-y-1.5">
        <span className="text-[12px] font-medium">Work sessions</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {f.work_sessions.map(x => (
            <span key={x} className="inline-flex h-7 items-center gap-1 border border-accent bg-accent-soft pr-1 pl-2.5 font-mono text-[12.5px] text-accent">
              {x}
              <button type="button" aria-label={`Remove ${x}`} onClick={() => set('work_sessions', f.work_sessions.filter(y => y !== x))}
                className="p-0.5 text-accent hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
                <X className="size-3" />
              </button>
            </span>
          ))}
          {!f.work_sessions.length && <span className="text-[12.5px] text-faint">None — the team only works when asked.</span>}
          <span className="inline-flex items-center gap-1">
            <Input type="time" aria-label="Add a work session time" value={t} onChange={e => setT(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }} className="h-7 w-28 font-mono" />
            <Button type="button" size="sm" variant="secondary" icon={<Plus className="size-3.5" />} disabled={!HHMM.test(t)} onClick={add}>Add</Button>
          </span>
        </div>
      </div>
      <div className="sm:w-56">
        <Field label="Daily report at" hint="Your manager sends a summary of the day.">
          <Input type="time" value={f.daily_report} onChange={e => set('daily_report', e.target.value)} className="font-mono" />
        </Field>
      </div>
    </div>
  )
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]" />
      <span>
        <span className="block text-[13px]">{label}</span>
        {hint && <span className="block text-[12px] text-muted">{hint}</span>}
      </span>
    </label>
  )
}

/** What's on this machine. Uses the model catalog when the server can serve it; before setup it can't, so each
 *  local tool gets the same no-model-call readiness check the wizard already uses. */
function useDetect() {
  const catalog = useQuery({
    queryKey: ['models', 'catalog', 'setup'], retry: false, staleTime: 60_000,
    queryFn: () => api.get<CatalogItem[]>('/api/models/catalog'),
  })
  const checks = useQueries({
    queries: LOCAL.map(pid => ({
      queryKey: ['model_check', 'detect', pid], retry: false, staleTime: 60_000, enabled: catalog.isError,
      queryFn: () => api.post<Check>('/api/model_check', { provider: pid }).catch(e => ({ ok: false, detail: (e as Error).message }) as Check),
    })),
  })
  const byId: Record<string, { ok: boolean; installed?: boolean; detail?: string; models?: string[]; loading: boolean }> = {}
  LOCAL.forEach((pid, i) => {
    const c = catalog.data?.find(x => x.id === pid)
    if (c) byId[pid] = { ok: !!c.ok, installed: c.installed, detail: c.detail, models: c.models, loading: false }
    else {
      const q = checks[i]
      byId[pid] = { ok: !!q.data?.ok, installed: q.data?.installed, detail: q.data?.detail, loading: catalog.isPending || q.isPending }
    }
  })
  return byId
}

function ModelStep({ f, set, choice, pick, check, checking, recheck }: {
  f: Form; set: SetF; choice: string; pick: (id: string) => void; check?: Check; checking: boolean; recheck: () => void
}) {
  const [login, setLogin] = useState<{ provider: string; target?: string } | null>(null)
  const sig = JSON.stringify([f.provider, f.model, f.base_url, f.allow_free])
  const [testRaw, setTest] = useState<(TestResult & { sig: string }) | null>(null)
  const [keyRaw, setKeyMsg] = useState<{ ok: boolean; text: string; sig: string } | null>(null)
  const test = testRaw?.sig === sig ? testRaw : null       // results only describe the settings they were made with
  const keyMsg = keyRaw?.sig === sig ? keyRaw : null
  const needsKey = NEEDS_KEY.includes(f.provider)
  const showBase = choice === PRIVATE || NEEDS_BASE_URL.includes(choice)
  const detect = useDetect()

  const testM = useMutation({
    mutationFn: () => api.post<TestResult>('/api/test_model',
      { provider: f.provider, model: f.model.trim(), base_url: f.base_url.trim(), api_key: f.api_key, allow_free: f.allow_free }),
    onSuccess: r => setTest({ ...r, sig }), onError: e => setTest({ ok: false, error: (e as Error).message, sig }),
  })
  const saveKey = useMutation({
    mutationFn: () => api.post('/api/model_key', { env: check?.key_env, key: f.api_key.trim() }),
    onSuccess: () => { setKeyMsg({ ok: true, text: 'Key saved', sig }); recheck() },
    onError: e => setKeyMsg({ ok: false, text: (e as Error).message, sig }),
  })
  const label = (id: string) => PROVIDERS.find(p => p.id === id)
  const ollamaModels = detect.ollama?.models ?? []

  return (
    <>
      <p className="text-[12.5px] text-muted">
        This is the company's default model. More roles — planner, reviewer, researcher — can each get their own model later on the Models page.
      </p>

      <ProviderGroup icon={<Monitor />} title="On this machine" sub="Free to try, nothing leaves your computer except what the tool itself sends.">
        {LOCAL.map(id => {
          const d = detect[id]
          return (
            <ProviderTile key={id} on={choice === id} onClick={() => pick(id)} title={label(id)?.label ?? id} note={label(id)?.note}
              status={d?.loading ? <Badge>Checking…</Badge>
                : d?.ok ? <Badge tone="ok" dot>Ready</Badge>
                : d?.installed ? <Badge tone="warn" dot>Found · needs sign-in</Badge>
                : <Badge dot>Not found</Badge>} />
          )
        })}
      </ProviderGroup>

      <ProviderGroup icon={<Server />} title="Private endpoint" sub="Your own OpenAI-compatible server — LM Studio, vLLM, a company gateway.">
        <ProviderTile on={choice === PRIVATE} onClick={() => pick(PRIVATE)} title="OpenAI-compatible URL" note="base URL + optional key" />
      </ProviderGroup>

      <ProviderGroup icon={<Cloud />} title="Cloud APIs" sub="Pay per use or a free tier. Keys are stored in the secret store, never in the config file.">
        {CLOUD.map(id => (
          <ProviderTile key={id} on={choice === id} onClick={() => pick(id)} title={label(id)?.label ?? id} note={label(id)?.note} />
        ))}
      </ProviderGroup>

      <div className="space-y-4 border-t border-line pt-4">
        <div className={cx('grid gap-4', showBase && 'sm:grid-cols-2')}>
          <Field label="Model" hint={choice === 'ollama' && !ollamaModels.length ? 'A model you have pulled — see `ollama list`.' : undefined}>
            <Input value={f.model} onChange={e => set('model', e.target.value)} list={choice === 'ollama' && ollamaModels.length ? 'setup-ollama-models' : undefined}
              placeholder={MODEL_PLACEHOLDER[choice] ?? "blank = the provider's default"} />
          </Field>
          {showBase && (
            <Field label={choice === PRIVATE ? 'Server base URL *' : 'API base URL'} hint={choice === PRIVATE ? 'Usually ends in /v1.' : 'Optional for the default server.'}>
              <Input value={f.base_url} onChange={e => set('base_url', e.target.value)}
                placeholder={choice === 'ollama' ? 'http://localhost:11434' : choice === PRIVATE ? 'http://localhost:1234/v1' : 'https://…'} />
            </Field>
          )}
        </div>
        {choice === 'ollama' && ollamaModels.length > 0 && (
          <>
            <datalist id="setup-ollama-models">{ollamaModels.map(m => <option key={m} value={m} />)}</datalist>
            <div className="flex flex-wrap gap-1.5">
              {ollamaModels.map(m => (
                <button key={m} type="button" aria-pressed={f.model === m} onClick={() => set('model', m)}
                  className={cx('h-7 border px-2.5 font-mono text-[12px] transition', f.model === m ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted hover:border-line-strong hover:text-ink')}>
                  {m}
                </button>
              ))}
            </div>
          </>
        )}
        {needsKey && (
          <Field label={choice === PRIVATE ? 'API key (if your server needs one)' : 'API key'} hint="Stored in the team's secret store, never in the config file.">
            <Input type="password" autoComplete="off" value={f.api_key} onChange={e => set('api_key', e.target.value)}
              placeholder={check?.key_env ? `Paste ${check.key_env}` : 'Paste your API key'} />
          </Field>
        )}
        {f.provider === 'opencode' && (
          <Toggle checked={f.allow_free} onChange={v => set('allow_free', v)} label="Allow OpenCode's free models"
            hint="They run OpenCode's own agent, isolated (own folder and home, no secrets)." />
        )}

        {/* Readiness */}
        <div className={cx('border px-4 py-3',
          checking ? 'border-line bg-sunken' : check?.ok ? 'border-ok/30 bg-ok-soft' : 'border-bad/25 bg-bad-soft')} aria-live="polite">
          <div className="flex items-start gap-2.5">
            {checking ? <Spinner className="mt-0.5" />
              : check?.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" />
              : <XCircle className="mt-0.5 size-4 shrink-0 text-bad" />}
            <div className="min-w-0 flex-1 text-[13px]">
              <p className={cx('font-medium', checking ? 'text-muted' : check?.ok ? 'text-ok' : 'text-bad')}>
                {checking ? 'Checking this model…' : check?.ok ? (check.detail || 'Ready') : (check?.detail || 'Not ready')}
              </p>
              {!checking && !check?.ok && check?.fix && <p className="mt-0.5 text-muted">{check.fix}</p>}
              {!checking && !check?.ok && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {check?.can_login && (
                    <Button type="button" size="sm" variant="primary" icon={<LogIn className="size-3.5" />}
                      onClick={() => setLogin({ provider: f.provider, target: check.login_target })}>
                      Sign in{check.label ? ` to ${check.label}` : ''}
                    </Button>
                  )}
                  {!check?.can_login && check?.key_env && needsKey && (
                    <Button type="button" size="sm" variant="secondary" icon={<KeyRound className="size-3.5" />}
                      loading={saveKey.isPending} disabled={!f.api_key.trim()} onClick={() => saveKey.mutate()}>
                      Save key and check again
                    </Button>
                  )}
                  {keyMsg && <Badge tone={keyMsg.ok ? 'ok' : 'bad'}>{keyMsg.text}</Badge>}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Real round-trip */}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" size="sm" variant="secondary" loading={testM.isPending} onClick={() => testM.mutate()}>
            Test model
          </Button>
          <span className="text-[12px] text-muted">{testM.isPending ? 'Asking the model…' : 'Sends one tiny message and shows the real reply.'}</span>
        </div>
        {test && !testM.isPending && (
          <div className={cx('border px-4 py-3 text-[13px]', test.ok ? 'border-ok/30 bg-ok-soft' : 'border-bad/25 bg-bad-soft')}>
            <p className={cx('font-medium', test.ok ? 'text-ok' : 'text-bad')}>
              {test.ok ? `Works · ${test.tokens ?? 0} tokens` : test.error ? 'It didn’t answer' : 'Odd reply'}
            </p>
            {test.error && <p className="mt-0.5 break-words text-muted">{test.error}</p>}
            {test.reply !== undefined && (
              <pre className="mt-2 overflow-x-auto bg-surface px-2.5 py-1.5 font-mono text-[12px] whitespace-pre-wrap text-ink">{test.reply || '(empty reply)'}</pre>
            )}
          </div>
        )}
      </div>

      {login && (
        <ModelLoginDialog provider={login.provider} target={login.target}
          onClose={() => { setLogin(null); recheck() }} />
      )}
    </>
  )
}

function ProviderGroup({ icon, title, sub, children }: { icon: ReactNode; title: string; sub: string; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-1.5">
        <span className="text-muted [&>svg]:size-3.5">{icon}</span>
        <h3 className="text-[12px] font-semibold tracking-wide text-faint uppercase">{title}</h3>
      </div>
      <p className="mb-2 text-[12px] text-muted">{sub}</p>
      <div className="grid gap-2 sm:grid-cols-2">{children}</div>
    </section>
  )
}

function ProviderTile({ on, onClick, title, note, status }: { on: boolean; onClick: () => void; title: string; note?: string; status?: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cx('flex items-start gap-2.5 border px-3 py-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
        on ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-line-strong')}>
      <span className={cx('mt-0.5 flex size-4 shrink-0 items-center justify-center border', on ? 'border-accent bg-accent text-accent-ink' : 'border-line-strong')}>
        {on && <Check className="size-3" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="text-[13px] font-medium">{title}</span>
          {status}
        </span>
        {note && <span className="block truncate text-[12px] text-muted">{note}</span>}
      </span>
    </button>
  )
}

function Summary({ f, choice, modelOk, onEdit }: { f: Form; choice: string; modelOk: boolean; onEdit: (step: number) => void }) {
  const provider = choice === PRIVATE ? 'Private endpoint' : PROVIDERS.find(p => p.id === f.provider)?.label
  const rows: [number, string, ReactNode][] = [
    [0, 'Company', f.company || '—'],
    [0, 'You', f.owner || '—'],
    [0, 'Timezone', f.timezone || 'detected automatically'],
    [0, 'Goals', f.goals.trim() ? `${f.goals.split('\n').filter(g => g.trim()).length} goal(s)` : 'none yet'],
    [0, 'Work sessions', f.work_sessions.length ? <span className="font-mono">{f.work_sessions.join(' · ')}</span> : 'none'],
    [0, 'Daily report', <span key="r" className="font-mono">{f.daily_report || '—'}</span>],
    [1, 'Model', <span key="m" className="flex flex-wrap items-center gap-2">{provider}{f.model && ` · ${f.model}`}
      <Badge tone={modelOk ? 'ok' : 'warn'} dot>{modelOk ? 'ready' : 'not ready'}</Badge></span>],
    [2, 'Folder', <code key="f" className="font-mono text-[12px]">{f.workspace}</code>],
    [2, 'Git', f.clone_url ? <span className="break-all">{f.clone_url}{f.push ? ' · push on' : ''}</span> : `new repo${f.push ? ' · push on' : ''}`],
    [2, 'Commits as', f.git_name || f.git_email ? `${f.git_name}${f.git_email ? ` <${f.git_email}>` : ''}` : 'your git config'],
    [3, 'Manager', `${f.manager_name || 'James'} — ${f.manager_role}`],
  ]
  return (
    <div className="border border-line bg-sunken">
      <dl className="divide-y divide-line px-4">
        {rows.map(([st, k, v]) => (
          <div key={k} className="flex items-baseline gap-3 py-2 text-[13px]">
            <dt className="w-28 shrink-0 text-muted">{k}</dt>
            <dd className="min-w-0 flex-1 break-words">{v}</dd>
            <button type="button" onClick={() => onEdit(st)} className="shrink-0 text-[12px] text-accent hover:underline">Edit</button>
          </div>
        ))}
      </dl>
    </div>
  )
}
