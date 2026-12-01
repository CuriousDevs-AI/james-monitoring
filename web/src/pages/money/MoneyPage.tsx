import { Lock, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useSession } from '@/lib/session'
import {
  Badge, Button, Card, CardHeader, Dialog, Empty, ErrorNote, Field, IconButton, Input, PageHeader, Select, Spinner, Stat,
  Tabs, Textarea,
} from '@/components/ui'
import { InvoicesTab } from './InvoicesTab'
import {
  fmtMoney, hours, perCurrency, useMoney, useMoneyAction, type LedgerEntry, type LedgerKind, type MoneyData,
} from './lib'

type Tab = 'overview' | 'invoices' | 'time' | 'earnings'
const TABS: Tab[] = ['overview', 'invoices', 'time', 'earnings']

/** Money: what you need to get paid — invoices, time, and earnings across platforms. Founder only. */
export default function MoneyPage() {
  const { can } = useSession()
  const nav = useNavigate()
  const { tab } = useParams()
  const current: Tab = TABS.includes(tab as Tab) ? tab as Tab : 'overview'
  const owner = can('owner')
  const [all, setAll] = useState(false)
  const q = useMoney(owner, all)
  const go = (t: Tab) => nav(t === 'overview' ? '/money' : `/money/${t}`)

  if (!owner) {
    return (
      <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
        <PageHeader title="Money" />
        <Card><Empty icon={<Lock />} title="Only the founder can see money">Invoices, rates and earnings are private.</Empty></Card>
      </div>
    )
  }
  const d = q.data
  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Money" sub="Invoices, time and earnings. Foundry keeps the records — you send invoices and collect payment yourself." />
      <div className="mb-5">
        <Tabs<Tab> value={current} onChange={go} items={[
          { value: 'overview', label: 'Overview' },
          { value: 'invoices', label: 'Invoices', count: d ? d.invoices.filter(i => i.status === 'draft' || i.status === 'sent').length : undefined },
          { value: 'time', label: 'Time' },
          { value: 'earnings', label: 'Earnings' },
        ]} />
      </div>
      {q.isPending ? <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
        : q.isError ? <ErrorNote error={q.error} />
          : current === 'invoices' ? <InvoicesTab data={q.data} />
            : current === 'time' ? <TimeTab data={q.data} showAll={() => setAll(true)} />
              : current === 'earnings' ? <EarningsTab data={q.data} showAll={() => setAll(true)} />
                : <OverviewTab data={q.data} go={go} />}
    </div>
  )
}

/** "Latest 200 of 250 — show all". Totals above always count every row; nothing is ever trimmed from the file. */
function MoreRows({ d, kind, showAll }: { d: MoneyData; kind: 'time' | 'ledger'; showAll: () => void }) {
  const total = d.counts?.[kind] ?? 0
  const shown = kind === 'time' ? d.time.length : d.ledger.length
  if (total <= shown) return null
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line px-3.5 py-2 text-[12px] text-muted">
      <span>Showing the latest {shown} of {total}. Totals include all of them.</span>
      <Button size="sm" onClick={showAll}>Show all</Button>
    </div>
  )
}

const projectName = (d: MoneyData, id: string) => d.projects.find(p => p.id === id)?.name || id || '—'
const platformName = (d: MoneyData, id: string) => d.platforms[id]?.label || id

/* ---------- Overview ---------- */
function OverviewTab({ data: d, go }: { data: MoneyData; go: (t: Tab) => void }) {
  const s = d.summary
  const month = Object.fromEntries(Object.entries(s.earned).map(([c, v]) => [c, v.month]))
  const agentMonthHint = Object.values(d.agent_time).reduce((a, r) => a + r.seconds, 0)
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Earned this month" value={perCurrency(month, '0')} tone="ok" hint="Net of fees and refunds" onClick={() => go('earnings')} />
        <Stat label="Unpaid" value={perCurrency(s.unpaid, '0')} hint={`${s.unpaid_count} sent invoice${s.unpaid_count === 1 ? '' : 's'}`} onClick={() => go('invoices')} />
        <Stat label="Overdue" value={perCurrency(s.overdue, '0')} tone={s.overdue_count ? 'bad' : undefined}
          hint={s.overdue_count ? `${s.overdue_count} past due` : 'Nothing late'} onClick={() => go('invoices')} />
        <Stat label="Hours this month" value={hours(s.hours_this_month_min)} hint={`You · agents ran ${hours(agentMonthHint / 60)} in total`} onClick={() => go('time')} />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Earnings by platform" sub="All time, net" />
          {Object.keys(s.by_platform).length ? (
            <table className="w-full text-[13px]">
              <tbody>
                {Object.entries(s.by_platform).map(([p, m]) => (
                  <tr key={p} className="border-b border-line last:border-0">
                    <td className="px-3.5 py-2">{platformName(d, p)}{d.platforms[p]?.mode === 'tracker' && <Badge className="ml-2">tracker</Badge>}</td>
                    <td className="px-3.5 py-2 text-right font-mono tabular-nums">{perCurrency(m)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <Empty title="No earnings yet">Log a payout in Earnings, or mark an invoice paid.</Empty>}
        </Card>
        <Card>
          <CardHeader title="Earned" sub="Per currency" />
          {Object.keys(s.earned).length ? (
            <table className="w-full text-[13px]">
              <thead><tr className="border-b border-line text-left text-[11px] text-muted uppercase">
                <th className="px-3.5 py-2 font-medium">Currency</th><th className="px-3.5 py-2 text-right font-medium">This month</th>
                <th className="px-3.5 py-2 text-right font-medium">Last 30 days</th><th className="px-3.5 py-2 text-right font-medium">All time</th>
              </tr></thead>
              <tbody>
                {Object.entries(s.earned).map(([c, v]) => (
                  <tr key={c} className="border-b border-line last:border-0 font-mono tabular-nums">
                    <td className="px-3.5 py-2">{c}</td><td className="px-3.5 py-2 text-right">{fmtMoney(v.month, c)}</td>
                    <td className="px-3.5 py-2 text-right">{fmtMoney(v.last30, c)}</td><td className="px-3.5 py-2 text-right">{fmtMoney(v.all, c)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <Empty title="Nothing earned yet" />}
        </Card>
      </div>
      <Card>
        <CardHeader title="Recent ledger" action={<Button size="sm" onClick={() => go('earnings')}>All entries</Button>} />
        <LedgerTable d={d} rows={d.ledger.slice(0, 8)} />
      </Card>
    </div>
  )
}

function LedgerTable({ d, rows, onEdit, onDelete }: {
  d: MoneyData; rows: LedgerEntry[]; onEdit?: (e: LedgerEntry) => void; onDelete?: (e: LedgerEntry) => void
}) {
  if (!rows.length) return <Empty title="No entries yet" />
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead><tr className="border-b border-line text-left text-[11px] text-muted uppercase">
          <th className="px-3.5 py-2 font-medium">Date</th><th className="px-3.5 py-2 font-medium">Platform</th>
          <th className="px-3.5 py-2 font-medium">Kind</th><th className="px-3.5 py-2 font-medium">Note</th>
          <th className="px-3.5 py-2 text-right font-medium">Amount</th>{(onEdit || onDelete) && <th />}
        </tr></thead>
        <tbody>
          {rows.map(e => (
            <tr key={e.id} className="border-b border-line last:border-0">
              <td className="px-3.5 py-2 font-mono text-[12px] whitespace-nowrap">{e.date}</td>
              <td className="px-3.5 py-2">{platformName(d, e.platform)}</td>
              <td className="px-3.5 py-2"><Badge tone={e.kind === 'payout' ? 'ok' : 'warn'}>{e.kind}</Badge></td>
              <td className="max-w-[320px] truncate px-3.5 py-2 text-muted">{e.note || (e.project ? projectName(d, e.project) : '')}</td>
              <td className="px-3.5 py-2 text-right font-mono whitespace-nowrap tabular-nums">{e.kind === 'payout' ? '' : '−'}{fmtMoney(e.amount, e.currency)}</td>
              {(onEdit || onDelete) && (
                <td className="px-2 py-1 text-right whitespace-nowrap">
                  {onEdit && <Button size="sm" variant="ghost" onClick={() => onEdit(e)}>Edit</Button>}
                  {onDelete && !e.invoice && <IconButton label="Delete entry" onClick={() => onDelete(e)}><Trash2 className="size-3.5" /></IconButton>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ---------- Time ---------- */
function TimeTab({ data: d, showAll }: { data: MoneyData; showAll: () => void }) {
  const [form, setForm] = useState({ project: d.projects[0]?.id ?? '', hours: '1', date: d.today, note: '', billable: true, rate: '' })
  const add = useMoneyAction(() => setForm(f => ({ ...f, hours: '1', note: '' })), 'Time logged')
  const act = useMoneyAction()
  const minutes = Math.round((Number(form.hours) || 0) * 60)
  const projects = useMemo(() => {
    const ids = new Set([...Object.keys(d.agent_time), ...Object.keys(d.summary.hours).filter(p => p !== '-')])
    return [...ids]
  }, [d])
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Log your time" sub="Your hours, per project. Agent run time is measured automatically." />
        <form className="grid gap-3 p-3.5 sm:grid-cols-6" onSubmit={e => {
          e.preventDefault()
          add.mutate({ action: 'time_add', project: form.project, minutes, date: form.date, note: form.note, billable: form.billable, rate: form.rate })
        }}>
          <div className="sm:col-span-2"><Field label="Project">
            <Select value={form.project} onChange={e => setForm({ ...form, project: e.target.value })}>
              <option value="">No project</option>
              {d.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field></div>
          <Field label="Hours"><Input type="number" min="0.05" max="24" step="0.25" value={form.hours} onChange={e => setForm({ ...form, hours: e.target.value })} /></Field>
          <Field label="Date"><Input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></Field>
          <Field label="Rate / hour" hint="Optional"><Input inputMode="decimal" placeholder="e.g. 60" value={form.rate} onChange={e => setForm({ ...form, rate: e.target.value })} /></Field>
          <Field label="Billable">
            <Select value={form.billable ? 'yes' : 'no'} onChange={e => setForm({ ...form, billable: e.target.value === 'yes' })}>
              <option value="yes">Billable</option><option value="no">Not billable</option>
            </Select>
          </Field>
          <div className="sm:col-span-5"><Input placeholder="What did you do?" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} /></div>
          <Button type="submit" variant="primary" icon={<Plus className="size-4" />} loading={add.isPending} disabled={minutes < 1}>Log</Button>
        </form>
      </Card>

      <Card>
        <CardHeader title="Hours by project" sub="Agent time is read from tasks' measured run time — it's billed only if you include it in an invoice." />
        {projects.length ? (
          <table className="w-full text-[13px]">
            <thead><tr className="border-b border-line text-left text-[11px] text-muted uppercase">
              <th className="px-3.5 py-2 font-medium">Project</th><th className="px-3.5 py-2 text-right font-medium">You</th>
              <th className="px-3.5 py-2 text-right font-medium">Billable</th><th className="px-3.5 py-2 text-right font-medium">Agents</th>
              <th className="px-3.5 py-2 text-right font-medium">Tasks done</th>
            </tr></thead>
            <tbody>
              {projects.map(p => {
                const h = d.summary.hours[p] ?? { human_min: 0, billable_min: 0, agent_sec: 0 }
                const a = d.agent_time[p]
                return (
                  <tr key={p} className="border-b border-line last:border-0">
                    <td className="px-3.5 py-2">{projectName(d, p)}</td>
                    <td className="px-3.5 py-2 text-right font-mono tabular-nums">{hours(h.human_min)}</td>
                    <td className="px-3.5 py-2 text-right font-mono tabular-nums">{hours(h.billable_min)}</td>
                    <td className="px-3.5 py-2 text-right font-mono tabular-nums">{hours(h.agent_sec / 60)}</td>
                    <td className="px-3.5 py-2 text-right font-mono tabular-nums">{a ? `${a.done}/${a.tasks}` : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : <Empty title="No time yet" />}
      </Card>

      <Card>
        <CardHeader title="Your time entries" />
        {d.time.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead><tr className="border-b border-line text-left text-[11px] text-muted uppercase">
                <th className="px-3.5 py-2 font-medium">Date</th><th className="px-3.5 py-2 font-medium">Project</th>
                <th className="px-3.5 py-2 font-medium">Note</th><th className="px-3.5 py-2 text-right font-medium">Hours</th>
                <th className="px-3.5 py-2 font-medium">Billable</th><th />
              </tr></thead>
              <tbody>
                {d.time.map(e => (
                  <tr key={e.id} className="border-b border-line last:border-0">
                    <td className="px-3.5 py-2 font-mono text-[12px] whitespace-nowrap">{e.date}</td>
                    <td className="px-3.5 py-2">{projectName(d, e.project)}</td>
                    <td className="max-w-[300px] truncate px-3.5 py-2 text-muted">{e.note}</td>
                    <td className="px-3.5 py-2 text-right font-mono tabular-nums">{hours(e.minutes)}{e.rate && <span className="text-faint"> @ {e.rate}</span>}</td>
                    <td className="px-3.5 py-2">
                      {e.invoice ? <Badge tone="info">on {e.invoice}</Badge> : (
                        <label className="inline-flex items-center gap-1.5 text-[12px]">
                          <input type="checkbox" checked={e.billable} onChange={ev => act.mutate({ action: 'time_update', id: e.id, billable: ev.target.checked })} />
                          {e.billable ? 'Billable' : 'Not billable'}
                        </label>
                      )}
                    </td>
                    <td className="px-2 py-1 text-right">
                      {!e.invoice && <IconButton label="Delete entry" onClick={() => act.mutate({ action: 'time_delete', id: e.id })}><Trash2 className="size-3.5" /></IconButton>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty title="Nothing logged yet">Log calls, reviews and client work you do yourself.</Empty>}
        <MoreRows d={d} kind="time" showAll={showAll} />
      </Card>
    </div>
  )
}

/* ---------- Earnings ---------- */
interface LedgerForm { id?: string; platform: string; project: string; amount: string; currency: string; date: string; kind: LedgerKind; note: string }

function EarningsTab({ data: d, showAll }: { data: MoneyData; showAll: () => void }) {
  const [edit, setEdit] = useState<LedgerForm | null>(null)
  const lastCurrency = d.ledger[0]?.currency || d.invoices[0]?.currency || 'USD'
  const blank = (): LedgerForm => ({ platform: 'direct', project: '', amount: '', currency: lastCurrency, date: d.today, kind: 'payout', note: '' })
  const save = useMoneyAction(() => setEdit(null), 'Saved')
  const del = useMoneyAction(undefined, 'Entry deleted')
  const trackers = Object.entries(d.platforms).filter(([, p]) => p.mode === 'tracker')
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Earnings ledger" sub="Payouts, platform fees and refunds — including tracker-only platforms you log by hand."
          action={<Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setEdit(blank())}>Add entry</Button>} />
        <LedgerTable d={d} rows={d.ledger}
          onEdit={e => setEdit({ id: e.id, platform: e.platform, project: e.project, amount: e.amount, currency: e.currency, date: e.date, kind: e.kind, note: e.note })}
          onDelete={e => { if (window.confirm(`Delete this ${e.kind} of ${fmtMoney(e.amount, e.currency)}?`)) del.mutate({ action: 'ledger_delete', id: e.id }) }} />
        <MoreRows d={d} kind="ledger" showAll={showAll} />
      </Card>
      <p className="text-[12px] text-muted">
        Tracker-only platforms ({trackers.map(([, p]) => p.label).join(', ')}) forbid outside AI on the work — log your own hours in Time and payouts here.
      </p>

      <Dialog open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit entry' : 'Add an entry'}
        footer={<>
          <Button onClick={() => setEdit(null)}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => {
            if (!edit) return
            const { id, ...entry } = edit
            save.mutate(id ? { action: 'ledger_update', id, entry } : { action: 'ledger_add', entry })
          }}>Save</Button>
        </>}>
        {edit && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Platform">
              <Select value={edit.platform} onChange={e => setEdit({ ...edit, platform: e.target.value })}>
                {Object.entries(d.platforms).filter(([k]) => k !== 'manual').map(([k, p]) => <option key={k} value={k}>{p.label}{p.mode === 'tracker' ? ' (tracker)' : ''}</option>)}
              </Select>
            </Field>
            <Field label="Kind">
              <Select value={edit.kind} onChange={e => setEdit({ ...edit, kind: e.target.value as LedgerKind })}>
                <option value="payout">Payout</option><option value="fee">Fee</option><option value="refund">Refund</option>
              </Select>
            </Field>
            <Field label="Amount"><Input inputMode="decimal" value={edit.amount} onChange={e => setEdit({ ...edit, amount: e.target.value })} placeholder="0.00" /></Field>
            <Field label="Currency" hint="3 letters, e.g. USD"><Input maxLength={3} value={edit.currency} onChange={e => setEdit({ ...edit, currency: e.target.value.toUpperCase() })} /></Field>
            <Field label="Date"><Input type="date" value={edit.date} onChange={e => setEdit({ ...edit, date: e.target.value })} /></Field>
            <Field label="Project">
              <Select value={edit.project} onChange={e => setEdit({ ...edit, project: e.target.value })}>
                <option value="">None</option>
                {d.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <div className="sm:col-span-2"><Field label="Note"><Textarea rows={2} value={edit.note} onChange={e => setEdit({ ...edit, note: e.target.value })} /></Field></div>
          </div>
        )}
      </Dialog>
    </div>
  )
}
