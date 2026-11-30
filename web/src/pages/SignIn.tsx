import { ArrowRight, KeyRound, ShieldCheck, Sparkles, Users } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { keyFromInput } from '@/lib/api'
import { signIn } from '@/lib/session'
import { Button, Input } from '@/components/ui'
import { Logo } from '@/components/Logo'
import { ThemeButton } from '@/components/ThemeButton'

export default function SignIn({ onSignedIn }: { onSignedIn: (key: string) => void }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const key = keyFromInput(value)
    if (!key) { setError('Paste the console link or the key from it.'); return }
    setBusy(true); setError('')
    try {
      await signIn(key)
      onSignedIn(key)
    } catch (err) {
      const msg = (err as Error).message
      setError(msg === 'forbidden' ? "That key doesn't open this company. Check the link, or ask the owner for a new one."
        : `Couldn't reach the console (${msg}). Is \`jm run\` still running?`)
    } finally { setBusy(false) }
  }

  return (
    <div className="grid min-h-full lg:grid-cols-[1.05fr_1fr]">
      {/* Story panel — classic grid canvas */}
      <aside className="bg-grid relative hidden border-r border-line bg-sunken lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="flex items-center gap-2.5">
          <Logo className="size-7" />
          <div>
            <div className="text-[13px] leading-tight font-semibold">james-monitoring</div>
            <div className="text-[10px] text-muted">Team console</div>
          </div>
        </div>
        <div className="max-w-md">
          <p className="mb-3 text-[10px] font-semibold tracking-[.08em] text-accent uppercase">Your AI company</p>
          <h1 className="text-[30px] leading-[1.15] font-semibold tracking-[-.015em]">Tell it the outcome.<br />Your team does the work.</h1>
          <p className="mt-4 text-[14px] leading-relaxed text-muted">
            AI teammates with real roles, a plan and a board — working inside the rules and approvals you set,
            and reporting only what actually happened.
          </p>
          <ul className="mt-8 divide-y divide-line border border-line bg-surface text-[13px]">
            <li className="flex gap-3 px-4 py-3"><Users className="mt-0.5 size-4 shrink-0 text-accent" />Hire, assign and review a whole team from one place</li>
            <li className="flex gap-3 px-4 py-3"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-accent" />Risky actions wait for your approval — and run exactly once</li>
            <li className="flex gap-3 px-4 py-3"><Sparkles className="mt-0.5 size-4 shrink-0 text-accent" />Any model: Claude, Codex, local Ollama, API providers</li>
          </ul>
        </div>
        <p className="text-[11.5px] text-muted">Self-hosted. Your data stays in your files and git.</p>
      </aside>

      {/* Form */}
      <main className="relative flex flex-col bg-canvas px-4 py-6 sm:px-10">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 lg:invisible">
            <Logo className="size-6" />
            <span className="text-[13px] font-semibold">james-monitoring</span>
          </div>
          <ThemeButton />
        </div>
        <div className="mx-auto flex w-full max-w-[380px] flex-1 flex-col justify-center py-10">
          <div className="mb-5 flex size-10 items-center justify-center border border-accent/40 bg-accent-soft text-accent"><KeyRound className="size-4.5" /></div>
          <h2 className="text-[22px] font-semibold tracking-[-.01em]">Sign in to your console</h2>
          <p className="mt-1 text-[13px] text-muted">Paste the link <code className="bg-sunken px-1 font-mono text-[12px]">jm run</code> printed, or a sign-in link the owner sent you.</p>
          <form onSubmit={submit} className="mt-7 space-y-3">
            <label className="block space-y-1.5">
              <span className="text-[13px] font-medium">Console link or key</span>
              <Input autoFocus value={value} onChange={e => { setValue(e.target.value); setError('') }}
                placeholder="http://localhost:8765/?k=…" className="h-10 font-mono text-[12.5px]" autoComplete="off" spellCheck={false}
                aria-invalid={!!error} />
            </label>
            {error && <p className="border border-bad/35 bg-bad-soft px-3 py-2 text-[12.5px] text-bad">{error}</p>}
            <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
              Continue {!busy && <ArrowRight className="size-4" />}
            </Button>
          </form>
          <div className="mt-8 border border-dashed border-line p-4 text-[12.5px] text-muted">
            <p className="font-medium text-ink">Lost your link?</p>
            <p className="mt-1">The owner's link is printed each time <code className="font-mono text-[12px]">jm run</code> starts. Teammates and clients get theirs from the owner in <span className="text-ink">Settings → Access</span>.</p>
          </div>
        </div>
        <p className="text-center text-[11.5px] text-muted">Your key is kept only in this browser.</p>
      </main>
    </div>
  )
}
