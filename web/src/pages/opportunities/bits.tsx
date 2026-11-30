// Small shared pieces for the Opportunities screens: data hooks, platform chip, fit bar, chip input, timers.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useState, type KeyboardEvent } from 'react'
import { api } from '@/lib/api'
import { useUI } from '@/layout/ui-state'
import { Badge, cx } from '@/components/ui'
import { MODE_LABEL, MODE_TONE, type Mode, type OppData } from './types'

export const useOpps = (enabled = true) =>
  useQuery({ queryKey: ['opportunities'], queryFn: () => api.get<OppData>('/api/opportunities'), enabled })

/** POST /api/opportunities {action, …}. Refreshes everything (drafts create Inbox asks) and toasts errors. */
export function useOppAction<T = unknown>(onDone?: (r: T) => void) {
  const qc = useQueryClient()
  const ui = useUI()
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<T>('/api/opportunities', body),
    onSuccess: r => { qc.invalidateQueries(); onDone?.(r) },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
}

export function PlatformChip({ label, mode, className }: { label: string; mode: Mode; className?: string }) {
  return (
    <span className={cx('inline-flex max-w-full items-center gap-1 text-[11.5px]', className)}>
      <span className="truncate font-medium text-ink">{label}</span>
      <Badge tone={MODE_TONE[mode]} className="px-1 text-[10px]">{MODE_LABEL[mode]}</Badge>
    </span>
  )
}

export function scoreTone(s: number, min: number) { return s >= min ? 'ok' : s >= min - 15 ? 'warn' : 'bad' }

export function ScoreBar({ score, min, compact }: { score?: number; min: number; compact?: boolean }) {
  if (score === undefined || score === null) return <span className="text-[11.5px] text-faint">Not scored</span>
  const tone = scoreTone(score, min)
  return (
    <div className="flex items-center gap-2" title={`Fit ${score} of 100 (qualify at ${min})`}>
      <div className={cx('relative h-1.5 flex-1 bg-sunken', compact ? 'max-w-24' : '')} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score} aria-label="Fit score">
        <div className={cx('absolute inset-y-0 left-0', tone === 'ok' ? 'bg-ok' : tone === 'warn' ? 'bg-warn' : 'bg-bad')} style={{ width: `${Math.max(2, score)}%` }} />
        <div className="absolute inset-y-[-2px] w-px bg-line-strong" style={{ left: `${min}%` }} aria-hidden />
      </div>
      <span className={cx('font-mono text-[11.5px] font-semibold tabular-nums', tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : 'text-bad')}>{score}</span>
    </div>
  )
}

/** Tag-style input: Enter or comma adds, Backspace on empty removes the last one. */
export function ChipInput({ value, onChange, placeholder, id }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; id?: string }) {
  const [draft, setDraft] = useState('')
  const add = (raw: string) => {
    const parts = raw.split(',').map(s => s.trim()).filter(Boolean).filter(s => !value.some(v => v.toLowerCase() === s.toLowerCase()))
    if (parts.length) onChange([...value, ...parts].slice(0, 40))
    setDraft('')
  }
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(draft) }
    else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1))
  }
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-1 border border-line bg-canvas px-1.5 py-1 transition focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/40 hover:border-line-strong">
      {value.map(v => (
        <span key={v} className="inline-flex items-center gap-0.5 border border-line bg-sunken py-px pr-0.5 pl-1.5 text-[12px]">
          {v}
          <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter(x => x !== v))}
            className="inline-flex size-4 items-center justify-center text-muted hover:text-ink"><X className="size-3" /></button>
        </span>
      ))}
      <input id={id} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={key} onBlur={() => draft.trim() && add(draft)}
        placeholder={value.length ? '' : placeholder}
        className="h-6 min-w-24 flex-1 bg-transparent px-1 text-[13px] text-ink placeholder:text-faint focus:outline-none" />
    </div>
  )
}

/** Seconds since `active` became true (0 when inactive). */
export function useElapsed(active: boolean) {
  const [start, setStart] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) { setStart(null); return }
    const s = Date.now()
    setStart(s); setNow(s)
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [active])
  return start === null ? 0 : Math.max(0, Math.round((now - start) / 1000))
}
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { /* fall through */ }
  try {
    const t = document.createElement('textarea')
    t.value = text; t.style.position = 'fixed'; t.style.opacity = '0'
    document.body.appendChild(t); t.select()
    const ok = document.execCommand('copy')
    t.remove()
    return ok
  } catch { return false }
}

export function when(ts?: number) {
  if (!ts) return ''
  return new Date(ts * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
