import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ArrowLeft, ArrowRight, Bot, Building2, Check, CheckCircle2, FolderGit2, KeyRound, LogIn, Sparkles, UserRound, XCircle,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Logo } from '@/components/Logo'
import { ThemeButton } from '@/components/ThemeButton'
import { Badge, Button, Card, cx, Dialog, ErrorNote, Field, Input, Select, Spinner, Textarea } from '@/components/ui'
import { ModelLoginDialog } from '@/pages/settings/ModelLogin'
import { MODEL_PLACEHOLDER, NEEDS_BASE_URL, NEEDS_KEY, PROVIDERS } from './providers'

interface Check { ok: boolean; detail?: string; fix?: string; can_login?: boolean; login_target?: string; label?: string; key_env?: string }
interface TestResult { ok: boolean; tokens?: number; reply?: string; error?: string }

interface Form {
  company: string; owner: string; timezone: string; goals: string
  provider: string; model: string; base_url: string; api_key: string; allow_free: boolean
  workspace: string; clone_url: string; push: boolean
  manager_name: string; manager_role: string; git_name: string; git_email: string
}

const STEPS: { title: string; sub: string; icon: ReactNode }[] = [
  { title: 'Company', sub: 'Who and why', icon: <Building2 /> },
  { title: 'AI model', sub: 'What powers the team', icon: <Bot /> },
  { title: 'Workspace', sub: 'Where the work lives', icon: <FolderGit2 /> },
  { title: 'Manager', sub: 'Who reports to you', icon: <UserRound /> },
]

export default function SetupPage() {
  const { state } = useSession()
  const s = state as typeof state & { folder?: string; git_name?: string; git_email?: string }
  const [step, setStep] = useState(0)
  const [f, setF] = useState<Form>({
    company: '', owner: '', timezone: s.timezone ?? '', goals: '',
    provider: 'claude-code', model: '', base_url: '', api_key: '', allow_free: false,
    workspace: './team-workspace', clone_url: '', push: false,
    manager_name: 'James', manager_role: 'Delivery manager and chief of staff',
    git_name: s.git_name ?? '', git_email: s.git_email ?? '',
  })
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF(x => ({ ...x, [k]: v }))
  const [err, setErr] = useState('')
  const [confirmWeak, setConfirmWeak] = useState(false)
  const companyRef = useRef<HTMLInputElement>(null)
  const ownerRef = useRef<HTMLInputElement>(null)

  useEffect(() => { document.title = 'Set up your company' }, [])
  useEffect(() => { if (step === 0) companyRef.current?.focus() }, [step])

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
    mutationFn: () => api.post('/api/setup', { ...f }),
    onSuccess: () => { window.location.hash = '#/people'; window.location.reload() },
    onError: e => setErr((e as Error).message),
  })

  const next = () => {
    setErr('')
    if (step === 0) {
      if (!f.company.trim() || !f.owner.trim()) {
        setErr('Company and your name are required.')
        ;(f.company.trim() ? ownerRef : companyRef).current?.focus()
        return
      }
    }
    if (step < STEPS.length - 1) { setStep(step + 1); return }
    if (!f.company.trim() || !f.owner.trim()) { setStep(0); setErr('Company and your name are required.'); return }
    if (!modelOk) { setConfirmWeak(true); return }
    submit.mutate()
  }

  return (
    <div className="min-h-dvh bg-canvas">
      <div className="mx-auto flex max-w-[720px] flex-col px-4 pt-6 pb-16 sm:px-8 sm:pt-10">
        <header className="mb-8 flex items-center gap-2.5">
          <Logo className="size-7" />
          <span className="text-[14px] font-semibold tracking-tight">james-monitoring</span>
          <span className="flex-1" />
          <ThemeButton />
        </header>

        <div className="mb-7">
          <p className="text-[12.5px] font-medium text-accent">Welcome</p>
          <h1 className="mt-1 text-[26px] font-semibold tracking-tight">Set up your company</h1>
          <p className="mt-1.5 text-[13.5px] text-muted">
            Four short steps. Everything can be changed later in Settings.
            {s.folder && <> Folder <code className="rounded bg-sunken px-1 font-mono text-[12px]">{s.folder}</code></>}
          </p>
        </div>

        <Stepper step={step} onPick={i => { if (i < step) { setErr(''); setStep(i) } }} />

        <Card className="mt-5 overflow-hidden">
          <div className="flex items-center gap-3 border-b border-line px-5 py-4 sm:px-6">
            <span className="flex size-9 items-center justify-center rounded-xl bg-accent-soft text-accent [&>svg]:size-[18px]">{STEPS[step].icon}</span>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">{STEPS[step].title}</h2>
              <p className="text-[12.5px] text-muted">{stepSub(step)}</p>
            </div>
          </div>
          <form className="space-y-4 px-5 py-5 sm:px-6" onSubmit={e => { e.preventDefault(); next() }}>
            {step === 0 && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Company or project *">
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
              </>
            )}

            {step === 1 && (
              <ModelStep f={f} set={set} check={check.data} checking={check.isFetching || JSON.stringify(debouncedCheck) !== ck}
                recheck={() => check.refetch()} />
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
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Name">
                    <Input value={f.manager_name} onChange={e => set('manager_name', e.target.value)} />
                  </Field>
                  <Field label="Role">
                    <Input value={f.manager_role} onChange={e => set('manager_role', e.target.value)} />
                  </Field>
                </div>
                <Summary f={f} modelOk={modelOk} />
              </>
            )}

            {err && <ErrorNote error={err} />}

            <div className="flex items-center gap-2 border-t border-line pt-4">
              {step > 0 && (
                <Button type="button" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => { setErr(''); setStep(step - 1) }}>Back</Button>
              )}
              <span className="flex-1" />
              <span className="hidden text-[12px] text-faint sm:inline">Step {step + 1} of {STEPS.length}</span>
              {step < STEPS.length - 1
                ? <Button type="submit" variant="primary">Continue <ArrowRight className="size-4" /></Button>
                : <Button type="submit" variant="primary" loading={submit.isPending} icon={<Sparkles className="size-4" />}>
                    {submit.isPending ? 'Setting up…' : 'Create the team'}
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
          The team won't be able to answer until the model works. You can fix it later in Settings → AI models.
        </p>
        {check.data?.detail && <p className="mt-3 text-[13px]"><span className="text-muted">Status:</span> {check.data.detail}</p>}
      </Dialog>
    </div>
  )
}

function stepSub(step: number) {
  return [
    'The basics. Only the first two are required.',
    'Any provider. You can switch any time — per project and per person later.',
    'A git repo the team writes to. A new one is created if you leave the URL blank.',
    'Your manager watches everyone and reports to you.',
  ][step]
}

function Stepper({ step, onPick }: { step: number; onPick: (i: number) => void }) {
  return (
    <ol className="grid grid-cols-4 gap-2" aria-label="Setup progress">
      {STEPS.map((st, i) => {
        const done = i < step, cur = i === step
        return (
          <li key={st.title}>
            <button type="button" onClick={() => onPick(i)} disabled={!done} aria-current={cur ? 'step' : undefined}
              className="group w-full text-left disabled:cursor-default">
              <span className={cx('block h-1 rounded-full transition-colors', done || cur ? 'bg-accent' : 'bg-line')} />
              <span className="mt-2 flex items-center gap-1.5">
                <span className={cx('flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                  done ? 'bg-accent text-accent-ink' : cur ? 'bg-accent-soft text-accent' : 'bg-sunken text-faint')}>
                  {done ? <Check className="size-3" /> : i + 1}
                </span>
                <span className={cx('truncate text-[12.5px]', cur ? 'font-semibold text-ink' : done ? 'text-ink group-hover:underline' : 'text-faint')}>
                  {st.title}
                </span>
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]" />
      <span>
        <span className="block text-[13.5px]">{label}</span>
        {hint && <span className="block text-[12px] text-muted">{hint}</span>}
      </span>
    </label>
  )
}

function ModelStep({ f, set, check, checking, recheck }: {
  f: Form; set: <K extends keyof Form>(k: K, v: Form[K]) => void; check?: Check; checking: boolean; recheck: () => void
}) {
  const [login, setLogin] = useState<{ provider: string; target?: string } | null>(null)
  const sig = JSON.stringify([f.provider, f.model, f.base_url, f.allow_free])
  const [testRaw, setTest] = useState<(TestResult & { sig: string }) | null>(null)
  const [keyRaw, setKeyMsg] = useState<{ ok: boolean; text: string; sig: string } | null>(null)
  const test = testRaw?.sig === sig ? testRaw : null       // results only describe the settings they were made with
  const keyMsg = keyRaw?.sig === sig ? keyRaw : null
  const needsKey = NEEDS_KEY.includes(f.provider)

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

  const provider = PROVIDERS.find(p => p.id === f.provider)

  return (
    <>
      <Field label="Provider *" hint={provider?.note}>
        <Select value={f.provider} onChange={e => set('provider', e.target.value)}>
          {PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.label} — {p.note}</option>)}
        </Select>
      </Field>
      <div className={cx('grid gap-4', NEEDS_BASE_URL.includes(f.provider) && 'sm:grid-cols-2')}>
        <Field label="Model">
          <Input value={f.model} onChange={e => set('model', e.target.value)}
            placeholder={MODEL_PLACEHOLDER[f.provider] ?? "blank = the provider's default"} />
        </Field>
        {NEEDS_BASE_URL.includes(f.provider) && (
          <Field label="API base URL" hint="Optional for the default server.">
            <Input value={f.base_url} onChange={e => set('base_url', e.target.value)}
              placeholder={f.provider === 'ollama' ? 'http://localhost:11434' : 'https://…'} />
          </Field>
        )}
      </div>
      {needsKey && (
        <Field label="API key" hint="Stored in the team's secret store, never in the config file.">
          <Input type="password" autoComplete="off" value={f.api_key} onChange={e => set('api_key', e.target.value)}
            placeholder={check?.key_env ? `Paste ${check.key_env}` : 'Paste your API key'} />
        </Field>
      )}
      {f.provider === 'opencode' && (
        <Toggle checked={f.allow_free} onChange={v => set('allow_free', v)} label="Allow OpenCode's free models"
          hint="They run OpenCode's own agent, isolated (own folder and home, no secrets)." />
      )}

      {/* Readiness */}
      <div className={cx('rounded-xl border px-4 py-3',
        checking ? 'border-line bg-sunken/50' : check?.ok ? 'border-ok/30 bg-ok-soft' : 'border-bad/25 bg-bad-soft')} aria-live="polite">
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
        <div className={cx('rounded-xl border px-4 py-3 text-[13px]', test.ok ? 'border-ok/30 bg-ok-soft' : 'border-bad/25 bg-bad-soft')}>
          <p className={cx('font-medium', test.ok ? 'text-ok' : 'text-bad')}>
            {test.ok ? `Works · ${test.tokens ?? 0} tokens` : test.error ? 'It didn’t answer' : 'Odd reply'}
          </p>
          {test.error && <p className="mt-0.5 break-words text-muted">{test.error}</p>}
          {test.reply !== undefined && (
            <pre className="mt-2 overflow-x-auto rounded-lg bg-surface/70 px-2.5 py-1.5 font-mono text-[12px] whitespace-pre-wrap text-ink">{test.reply || '(empty reply)'}</pre>
          )}
        </div>
      )}

      {login && (
        <ModelLoginDialog provider={login.provider} target={login.target}
          onClose={() => { setLogin(null); recheck() }} />
      )}
    </>
  )
}

function Summary({ f, modelOk }: { f: Form; modelOk: boolean }) {
  const provider = PROVIDERS.find(p => p.id === f.provider)
  const rows: [string, ReactNode][] = [
    ['Company', f.company || '—'],
    ['You', f.owner || '—'],
    ['Model', <span key="m" className="flex flex-wrap items-center gap-2">{provider?.label}{f.model && ` · ${f.model}`}
      <Badge key="b" tone={modelOk ? 'ok' : 'warn'} dot>{modelOk ? 'ready' : 'not ready'}</Badge></span>],
    ['Folder', <code key="f" className="font-mono text-[12px]">{f.workspace}</code>],
  ]
  return (
    <div className="rounded-xl border border-line bg-sunken/40">
      <p className="px-4 pt-3 text-[12px] font-semibold tracking-wide text-faint uppercase">Ready to create</p>
      <dl className="divide-y divide-line px-4">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-3 py-2 text-[13px]">
            <dt className="w-20 shrink-0 text-muted">{k}</dt>
            <dd className="min-w-0 flex-1 break-words">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
