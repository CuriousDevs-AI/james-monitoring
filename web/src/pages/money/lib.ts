// Money: data types, hooks and formatting for invoices, time and the earnings ledger (owner only).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getKey } from '@/lib/api'
import { useUI } from '@/layout/ui-state'

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'void'
/** `minutes` marks a time line (amount = minutes × rate / 60, exact); `currency` marks a line that knows its currency. */
export interface LineItem { description: string; qty: string; unit_price: string; minutes?: number; currency?: string }
export interface BillTo { name: string; email: string; address: string }
export interface Invoice {
  id: string; project: string; opportunity: string; bill_to: BillTo; currency: string; items: LineItem[]
  tax_pct: string; notes: string; status: InvoiceStatus; issued: string; due: string; paid_on: string
  payment_link: string; ledger_id: string; updated: number; replaces?: string; replaced_by?: string; time_ids?: string[]
  totals: { subtotal: string; tax: string; total: string }; overdue: boolean
}
export interface TimeEntry {
  id: string; project: string; source: 'human'; minutes: number; date: string; note: string; billable: boolean
  rate: string; invoice: string
}
export type LedgerKind = 'payout' | 'fee' | 'refund'
export interface LedgerEntry {
  id: string; platform: string; project: string; opportunity: string; amount: string; currency: string; date: string
  kind: LedgerKind; note: string; invoice: string
}
export type PerCurrency = Record<string, string>
export interface MoneyData {
  summary: {
    earned: Record<string, { month: string; last30: string; all: string }>
    unpaid: PerCurrency; overdue: PerCurrency; unpaid_count: number; overdue_count: number
    by_platform: Record<string, PerCurrency>
    hours: Record<string, { human_min: number; billable_min: number; agent_sec: number }>
    hours_this_month_min: number
  }
  invoices: Invoice[]; time: TimeEntry[]; ledger: LedgerEntry[]
  agent_time: Record<string, { seconds: number; tasks: number; done: number; estimate_min: number }>
  projects: { id: string; name: string; status: string }[]
  opportunities: { id: string; title: string; platform: string; status: string; project: string; amount?: number; currency: string }[]
  /** time and ledger show the latest `shown_limit` rows (0 = all); totals always count every row */
  counts: { time: number; ledger: number; shown_limit: number }
  platforms: Record<string, { label: string; mode: string }>
  company: string; today: string
}

export const useMoney = (enabled = true, all = false) =>
  useQuery({ queryKey: ['money', all], queryFn: () => api.get<MoneyData>(all ? '/api/money?all=1' : '/api/money'), enabled })

/** POST /api/money {action, …}; refreshes the page data and toasts errors. */
export function useMoneyAction<T = unknown>(onDone?: (r: T) => void, okText?: string) {
  const qc = useQueryClient()
  const ui = useUI()
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<T>('/api/money', body),
    onSuccess: r => { qc.invalidateQueries({ queryKey: ['money'] }); if (okText) ui.toast(okText); onDone?.(r) },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
}

export function fmtMoney(amount: string | number, currency: string): string {
  const n = typeof amount === 'number' ? amount : Number(amount || 0)
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n)
  } catch {
    return `${n.toFixed(2)} ${currency}`
  }
}
/** "€1,200.00 · $300.00" — one figure per currency, never summed across currencies. */
export function perCurrency(m: PerCurrency | undefined, empty = '—'): string {
  const rows = Object.entries(m ?? {}).filter(([, v]) => Number(v) !== 0)
  return rows.length ? rows.map(([c, v]) => fmtMoney(v, c)).join(' · ') : empty
}
export function hours(min: number): string {
  const h = min / 60
  return h >= 10 ? `${Math.round(h)}h` : `${(Math.round(h * 10) / 10).toString()}h`
}

/** Line total (2 decimals, half-up) and invoice totals, mirroring money.py for the editor preview. */
const cents = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100
/** Time lines bill minutes × rate / 60 exactly; other lines qty × unit price; each rounded to cents. */
export function lineAmount(i: LineItem): number {
  const raw = i.minutes ? i.minutes * (Number(i.unit_price) || 0) / 60 : (Number(i.qty) || 0) * (Number(i.unit_price) || 0)
  return cents(raw)
}
/** 2.5000 → "2.50", 0.8333 → "0.8333" */
export function fmtQty(q: string): string {
  const n = Number(q)
  if (!Number.isFinite(n) || !/^\d+\.\d{3,}$/.test(q)) return q
  return Math.abs(n * 100 - Math.round(n * 100)) < 1e-9 ? n.toFixed(2) : String(n)
}
export function calcTotals(items: LineItem[], taxPct: string) {
  const sub = cents(items.reduce((s, i) => s + lineAmount(i), 0))
  const tax = cents(sub * (Number(taxPct) || 0) / 100)
  return { subtotal: sub, tax, total: cents(sub + tax) }
}

export const STATUS_TONE: Record<InvoiceStatus, 'neutral' | 'info' | 'ok' | 'bad'> = {
  draft: 'neutral', sent: 'info', paid: 'ok', void: 'bad',
}

async function fetchInvoice(id: string, format: 'html' | 'md'): Promise<Blob> {
  const res = await fetch(`/api/money/invoice?id=${encodeURIComponent(id)}&format=${format}`, { headers: { 'X-JM-Key': getKey() } })
  if (!res.ok) throw new Error(`Couldn't open ${id} (${res.status})`)
  return new Blob([await res.text()], { type: format === 'md' ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8' })
}

/** The printable invoice needs the console key, so it's fetched here and shown from a local copy. The page itself
 * carries a CSP that blocks every script. If the browser blocks the popup this returns 'blocked' and leaves the
 * console where it is — offer `downloadPrintable` instead. */
export async function openPrintable(id: string, format: 'html' | 'md' = 'html'): Promise<'opened' | 'blocked'> {
  const w = window.open('', '_blank')
  if (!w) return 'blocked'
  w.opener = null
  let blob: Blob
  try { blob = await fetchInvoice(id, format) } catch (e) { w.close(); throw e }
  const url = URL.createObjectURL(blob)
  w.location.href = url
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return 'opened'
}

/** Save the invoice as a file (the fallback when popups are blocked). */
export async function downloadPrintable(id: string, format: 'html' | 'md' = 'html') {
  const url = URL.createObjectURL(await fetchInvoice(id, format))
  const a = document.createElement('a')
  a.href = url
  a.download = `${id}.${format === 'md' ? 'md' : 'html'}`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
