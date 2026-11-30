import { useEffect, useState, type ReactNode } from 'react'
import { cx } from '@/components/ui'

/** A top-row card: one big number plus a small breakdown line of labelled numbers. */
export function Tile({ label, value, tone, parts, hint, onClick }: {
  label: string; value: ReactNode; tone?: 'ok' | 'warn' | 'bad' | 'accent'
  parts?: { label: string; n: number; tone?: 'ok' | 'warn' | 'bad' | 'accent' }[]; hint?: ReactNode; onClick?: () => void
}) {
  const color = (t?: string) => t === 'bad' ? 'text-bad' : t === 'warn' ? 'text-warn' : t === 'ok' ? 'text-ok' : t === 'accent' ? 'text-accent' : 'text-ink'
  return (
    <button type="button" onClick={onClick} disabled={!onClick}
      className="flex min-w-0 flex-col gap-1.5 border border-line bg-surface px-3.5 py-3 text-left transition enabled:hover:border-line-strong">
      <div className="text-[11px] font-medium tracking-[.04em] text-muted uppercase">{label}</div>
      <div className={cx('font-mono text-[22px] leading-none font-semibold tabular-nums', color(tone))}>{value}</div>
      {parts && (
        <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11.5px] text-muted">
          {parts.map(p => (
            <span key={p.label}><span className={cx('font-mono tabular-nums', p.n > 0 ? color(p.tone) : 'text-faint')}>{p.n}</span> {p.label}</span>
          ))}
        </div>
      )}
      {hint && <div className="truncate text-[11.5px] text-faint">{hint}</div>}
    </button>
  )
}

export function Banner({ tone, icon, children, action }: { tone: 'bad' | 'warn'; icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div role={tone === 'bad' ? 'alert' : undefined}
      className={cx('mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 border px-4 py-2.5 text-[13px] [&>svg]:size-4 [&>svg]:shrink-0',
        tone === 'bad' ? 'border-bad/30 bg-bad-soft text-bad' : 'border-warn/30 bg-warn-soft text-warn')}>
      {icon}<span className="min-w-0 flex-1">{children}</span>{action}
    </div>
  )
}

/** Re-render every `ms` (for running timers). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), ms); return () => window.clearInterval(t) }, [ms])
  return now
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`
  return String(n)
}
