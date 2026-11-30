import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { Loader2, X } from 'lucide-react'
import {
  forwardRef, useEffect, useRef,
  type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode,
  type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from 'react'

/** clsx + tailwind-merge: a caller's className wins over a primitive's built-in classes. */
export const cx = (...v: ClassValue[]) => twMerge(clsx(v))

/* ---------- Button ---------- */
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'ok'
type Size = 'sm' | 'md' | 'lg'
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-ink border border-accent hover:brightness-[.92]',
  secondary: 'bg-sunken text-ink border border-line hover:border-line-strong',
  ghost: 'text-ink border border-transparent hover:bg-sunken',
  danger: 'bg-bad-soft text-bad border border-bad/35 hover:border-bad/60',
  ok: 'bg-ok-soft text-ok border border-ok/35 hover:border-ok/60',
}
const sizes: Record<Size, string> = {
  sm: 'h-7 px-2.5 text-[12px] gap-1.5',
  md: 'h-8 px-3 text-[13px] gap-1.5',
  lg: 'h-10 px-4 text-[14px] gap-2',
}
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant; size?: Size; loading?: boolean; icon?: ReactNode
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading, icon, className, children, disabled, ...rest }, ref) {
  return (
    <button ref={ref} disabled={disabled || loading}
      className={cx('inline-flex items-center justify-center font-medium whitespace-nowrap transition',
        'disabled:opacity-50 disabled:pointer-events-none select-none', variants[variant], sizes[size], className)}
      {...rest}>
      {loading ? <Loader2 className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  )
})

export function IconButton({ label, className, children, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button aria-label={label} title={label}
      className={cx('inline-flex size-8 items-center justify-center text-muted transition',
        'hover:bg-sunken hover:text-ink', className)} {...rest}>
      {children}
    </button>
  )
}

/* ---------- Card ---------- */
export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('rounded-[var(--radius-card)] border border-line bg-surface shadow-card', className)} {...rest} />
}
export function CardHeader({ title, icon, action, sub }: { title: ReactNode; icon?: ReactNode; action?: ReactNode; sub?: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-2 border-b border-line px-3.5 py-2.5">
      {icon && <span className="text-muted [&>svg]:size-3.5">{icon}</span>}
      <div className="min-w-0 flex-1">
        <h3 className="text-[13px] font-semibold">{title}</h3>
        {sub && <p className="text-[11.5px] text-muted">{sub}</p>}
      </div>
      {action}
    </div>
  )
}

/* ---------- Badge / status ---------- */
export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'bad' | 'info'
const tones: Record<Tone, string> = {
  neutral: 'bg-sunken text-muted border-line',
  accent: 'bg-accent-soft text-accent border-accent/40',
  ok: 'bg-ok-soft text-ok border-ok/35',
  warn: 'bg-warn-soft text-warn border-warn/35',
  bad: 'bg-bad-soft text-bad border-bad/35',
  info: 'bg-info-soft text-info border-info/35',
}
export function Badge({ tone = 'neutral', dot, className, children }:
  { tone?: Tone; dot?: boolean; className?: string; children: ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1 border px-1.5 py-px text-[11px] leading-[1.35] font-medium whitespace-nowrap', tones[tone], className)}>
      {dot && <span className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  )
}

/* ---------- Form ---------- */
const field = 'w-full border border-line bg-canvas px-2.5 text-[13px] text-ink placeholder:text-faint transition ' +
  'hover:border-line-strong focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/40 disabled:opacity-60'
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx(field, 'h-9', className)} {...rest} />
})
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cx(field, 'py-2 leading-relaxed', className)} {...rest} />
})
export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cx(field, 'h-9 pr-8', className)} {...rest} />
}
export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-[12px] font-medium">{label}</span>
      {children}
      {error ? <span className="block text-xs text-bad">{error}</span> : hint && <span className="block text-xs text-muted">{hint}</span>}
    </label>
  )
}

/* ---------- Avatar ---------- */
const avatarHues = ['#0f766e', '#7c3aed', '#c2410c', '#2563eb', '#be185d', '#4d7c0f', '#0e7490', '#a16207']
export function Avatar({ name, size = 28, className }: { name: string; size?: number; className?: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase()).join('') || '?'
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return (
    <span className={cx('inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white', className)}
      style={{ width: size, height: size, fontSize: size * 0.4, background: avatarHues[h % avatarHues.length] }}
      aria-hidden>
      {initials}
    </span>
  )
}

/* ---------- States ---------- */
export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('size-4 animate-spin text-muted', className)} />
}
export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="m-3 flex flex-col items-center border border-dashed border-line px-4 py-8 text-center">
      {icon && <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-sunken text-muted [&>svg]:size-4.5">{icon}</div>}
      <p className="text-[13px] font-medium">{title}</p>
      {children && <p className="mt-1 max-w-sm text-[12px] text-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null
  return <div className="border border-bad/35 bg-bad-soft px-3 py-2 text-[13px] text-bad">{String((error as Error)?.message ?? error)}</div>
}
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="border border-line px-1 font-mono text-[10px] text-muted">{children}</kbd>
}

/* ---------- Page header ---------- */
export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-[18px] flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold tracking-[-.01em]">{title}</h1>
        {sub && <p className="mt-0.5 text-[13px] text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

/* ---------- Dialog ---------- */
export function Dialog({ open, onClose, title, children, footer, wide }:
  { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const openRef = useRef(open)   // closing from the parent fires the native close event — don't report it back
  useEffect(() => {
    openRef.current = open
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} onClose={() => { if (openRef.current) onClose() }} onClick={e => { if (e.target === ref.current) onClose() }}
      className={cx('m-auto w-[calc(100%-32px)] border border-line bg-surface p-0 text-ink shadow-pop backdrop:bg-black/40',
        wide ? 'max-w-2xl' : 'max-w-lg')}>
      {open && (
        <div className="flex max-h-[85vh] flex-col">
          <div className="flex items-center gap-3 border-b border-line px-5 py-3.5">
            <h2 className="flex-1 text-[15px] font-semibold">{title}</h2>
            <IconButton label="Close" onClick={onClose}><X className="size-4" /></IconButton>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  )
}

/* ---------- Drawer (right-hand sheet: details, profiles, editors) ---------- */
export function Drawer({ open, onClose, title, sub, children, footer, width = 560 }:
  { open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children: ReactNode; footer?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDialogElement>(null)
  const openRef = useRef(open)   // closing from the parent fires the native close event — don't report it back
  useEffect(() => {
    openRef.current = open
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} onClose={() => { if (openRef.current) onClose() }} onClick={e => { if (e.target === ref.current) onClose() }}
      style={{ width: `min(${width}px, 100vw)` }}
      className="m-0 ml-auto h-dvh max-h-none border-0 border-l border-line bg-surface p-0 text-ink backdrop:bg-black/30 open:animate-[jm-sheet_.18s_cubic-bezier(.16,1,.3,1)]">
      {open && (
        <div className="flex h-full flex-col">
          <div className="flex min-h-14 items-center gap-3 border-b border-line px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <h2 className="text-[15px] font-semibold">{title}</h2>
              {sub && <div className="mt-0.5 text-[12.5px] text-muted">{sub}</div>}
            </div>
            <IconButton label="Close" onClick={onClose}><X className="size-4" /></IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  )
}

/* ---------- Tabs ---------- */
export function Tabs<T extends string>({ value, onChange, items }:
  { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode; count?: number }[] }) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line">
      {items.map(i => (
        <button key={i.value} role="tab" aria-selected={value === i.value} onClick={() => onChange(i.value)}
          className={cx('-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3.5 text-[13px] whitespace-nowrap transition',
            value === i.value ? 'border-accent font-medium text-ink' : 'border-transparent text-muted hover:text-ink')}>
          {i.label}
          {!!i.count && <span className="bg-sunken px-1.5 text-[10.5px] tabular-nums text-muted">{i.count}</span>}
        </button>
      ))}
    </div>
  )
}

/* ---------- Stat ---------- */
export function Stat({ label, value, tone, hint, onClick }: { label: string; value: ReactNode; tone?: Tone; hint?: string; onClick?: () => void }) {
  const color = tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : tone === 'ok' ? 'text-ok' : 'text-ink'
  return (
    <button type="button" onClick={onClick} disabled={!onClick}
      className="group flex flex-col gap-1.5 border border-line bg-surface px-3.5 py-3 text-left transition enabled:hover:border-line-strong">
      <div className="text-[11px] font-medium tracking-[.04em] text-muted uppercase">{label}</div>
      <div className={cx('font-mono text-[22px] leading-none font-semibold tabular-nums', color)}>{value}</div>
      {hint && <div className="text-[11.5px] text-faint">{hint}</div>}
    </button>
  )
}
