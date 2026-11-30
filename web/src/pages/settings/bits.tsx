// Small helpers shared by the Settings tabs.
import { Check, Copy } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { Badge, Button, cx, Input, type Tone } from '@/components/ui'

import { errText } from './text'

/** A one-line result under an action: success, warning, error or "working…". */
export type Result = { tone: Tone; text: ReactNode } | null
export function ResultLine({ result, className }: { result: Result; className?: string }) {
  if (!result) return null
  const color = result.tone === 'bad' ? 'text-bad' : result.tone === 'warn' ? 'text-warn' : result.tone === 'ok' ? 'text-ok' : 'text-muted'
  return <div role="status" aria-live="polite" className={cx('text-[13px]', color, className)}>{result.text}</div>
}

/** A traffic-light dot: true = good, false = broken, null = optional / unknown. */
export function Dot({ ok }: { ok: boolean | null }) {
  return <span aria-hidden className={cx('mt-1.5 size-2 shrink-0 rounded-full', ok === true ? 'bg-ok' : ok === false ? 'bg-bad' : 'bg-line-strong')} />
}

export function Checkbox({ checked, onChange, children, className }:
  { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; className?: string }) {
  return (
    <label className={cx('flex cursor-pointer items-start gap-2.5 text-[13px]', className)}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]" />
      <span className="min-w-0">{children}</span>
    </label>
  )
}

/** Toggle chip for multi-select lists. */
export function Chip({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} title={title}
      className={cx('inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12.5px] transition',
        on ? 'border-accent bg-accent-soft font-medium text-accent' : 'border-line bg-surface text-muted hover:border-line-strong hover:text-ink')}>
      {on && <Check className="size-3.5" />}
      {children}
    </button>
  )
}

/** Copy button with inline feedback (no toast, so it also works on the first-run setup screen). */
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'' | 'ok' | 'bad'>('')
  const copy = () => {
    const done = (s: 'ok' | 'bad') => { setState(s); setTimeout(() => setState(''), 1600) }
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => done('ok'), () => done('bad'))
    else done('bad')
  }
  return (
    <Button size="sm" variant="ghost" onClick={copy} aria-live="polite"
      icon={state === 'ok' ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}>
      {state === 'ok' ? 'Copied' : state === 'bad' ? 'Select and copy by hand' : label}
    </Button>
  )
}

/** Paste an API key once; it is saved to the credential store and never shown again. */
export function KeyBox({ env, onSaved }: { env: string; onSaved?: () => void }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result>(null)
  const save = async () => {
    if (!value.trim()) return
    setBusy(true); setResult(null)
    try {
      await api.post('/api/model_key', { env, key: value.trim() })
      setValue(''); setResult({ tone: 'ok', text: 'Key saved' })
      setTimeout(() => onSaved?.(), 400)
    } catch (e) { setResult({ tone: 'bad', text: errText(e) }) }
    setBusy(false)
  }
  return (
    <div className="space-y-1.5">
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); save() }}>
        <Input type="password" autoComplete="off" spellCheck={false} value={value} onChange={e => setValue(e.target.value)}
          placeholder={`Paste ${env}`} aria-label={`API key ${env}`} className="max-w-sm font-mono" />
        <Button type="submit" variant="primary" loading={busy} disabled={!value.trim()}>Save key</Button>
      </form>
      <ResultLine result={result} />
    </div>
  )
}

export function StatusBadge({ ok, children, tone }: { ok?: boolean; tone?: Tone; children: ReactNode }) {
  return <Badge dot tone={tone ?? (ok ? 'ok' : 'neutral')}>{children}</Badge>
}
