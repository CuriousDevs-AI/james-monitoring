import { Copy, Download, ExternalLink, FileText, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useUI } from '@/layout/ui-state'
import {
  Badge, Button, Card, CardHeader, Dialog, Drawer, Empty, Field, IconButton, Input, Select, Textarea,
} from '@/components/ui'
import {
  calcTotals, downloadPrintable, fmtMoney, fmtQty, lineAmount, openPrintable, STATUS_TONE, useMoneyAction, type BillTo,
  type Invoice, type LineItem, type MoneyData,
} from './lib'

export function InvoicesTab({ data: d }: { data: MoneyData }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const open = d.invoices.find(i => i.id === openId) ?? null
  const projectName = (id: string) => d.projects.find(p => p.id === id)?.name || id
  return (
    <>
      <Card>
        <CardHeader title="Invoices" sub="Foundry never emails clients — open the printable invoice, save it as PDF and send it yourself."
          action={<Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>New invoice</Button>} />
        {d.invoices.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead><tr className="border-b border-line text-left text-[11px] text-muted uppercase">
                <th className="px-3.5 py-2 font-medium">Number</th><th className="px-3.5 py-2 font-medium">Bill to</th>
                <th className="px-3.5 py-2 font-medium">Project</th><th className="px-3.5 py-2 font-medium">Issued</th>
                <th className="px-3.5 py-2 font-medium">Due</th><th className="px-3.5 py-2 font-medium">Status</th>
                <th className="px-3.5 py-2 text-right font-medium">Total</th>
              </tr></thead>
              <tbody>
                {d.invoices.map(i => (
                  <tr key={i.id} className="cursor-pointer border-b border-line last:border-0 hover:bg-sunken" onClick={() => setOpenId(i.id)}>
                    <td className="px-3.5 py-2 font-mono text-[12px]">{i.id}</td>
                    <td className="max-w-[220px] truncate px-3.5 py-2">{i.bill_to.name || <span className="text-faint">—</span>}</td>
                    <td className="px-3.5 py-2 text-muted">{i.project ? projectName(i.project) : '—'}</td>
                    <td className="px-3.5 py-2 font-mono text-[12px]">{i.issued}</td>
                    <td className="px-3.5 py-2 font-mono text-[12px]">{i.due}</td>
                    <td className="px-3.5 py-2">
                      <Badge tone={i.overdue ? 'bad' : STATUS_TONE[i.status]}>{i.overdue ? 'overdue' : i.status}</Badge>
                    </td>
                    <td className="px-3.5 py-2 text-right font-mono tabular-nums">{fmtMoney(i.totals.total, i.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty icon={<FileText />} title="No invoices yet" action={<Button variant="primary" onClick={() => setCreating(true)}>Create an invoice</Button>}>
            Create one from a project (billable time, agent time, delivered tasks) or start blank.
          </Empty>}
      </Card>
      <NewInvoiceDialog d={d} open={creating} onClose={() => setCreating(false)} onCreated={id => { setCreating(false); setOpenId(id) }} />
      {open && <InvoiceDrawer key={`${open.id}:${open.updated}`} d={d} inv={open} onClose={() => setOpenId(null)} onSwitch={setOpenId} />}
    </>
  )
}

/* ---------- New invoice ---------- */
function NewInvoiceDialog({ d, open, onClose, onCreated }: { d: MoneyData; open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const ui = useUI()
  const lastCurrency = d.invoices[0]?.currency || 'USD'
  const [project, setProject] = useState('')
  const [currency, setCurrency] = useState(lastCurrency)
  const [fill, setFill] = useState({ time: true, rate: '', agents: false, agent_rate: '', done_tasks: false, opportunity_amount: true })
  const [allowBoth, setAllowBoth] = useState(false)
  const create = useMoneyAction<Invoice & { prefill_left_out?: number }>(r => {
    if (r.prefill_left_out) ui.toast(`${r.prefill_left_out} time entries didn't fit on this invoice — they stay uninvoiced.`, 'bad')
    onCreated(r.id)
  }, 'Draft invoice created')
  const wonLead = (pid: string) => d.opportunities.find(o => o.project === pid && o.status === 'won' && !!o.amount)
  const opp = wonLead(project)
  const usePrice = !!opp && fill.opportunity_amount
  const both = usePrice && fill.time
  const askCurrency = usePrice && !opp.currency            // the lead doesn't say: the founder picks it
  const agentSec = d.agent_time[project]?.seconds ?? 0
  const pickProject = (pid: string) => {
    const o = wonLead(pid)
    setProject(pid)
    setAllowBoth(false)
    setFill(f => ({ ...f, opportunity_amount: true, time: !o }))   // an agreed price: logged time starts OFF
    setCurrency(o ? o.currency : lastCurrency)
  }
  const currencyOk = /^[A-Z]{3}$/.test(currency)
  const mismatch = usePrice && !!opp.currency && currency !== opp.currency
  return (
    <Dialog open={open} onClose={onClose} title="New invoice"
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={create.isPending} disabled={!currencyOk || mismatch || (both && !allowBoth)} onClick={() => create.mutate({
          action: 'invoice_create', invoice: { project, currency },
          prefill: project ? {
            ...fill, opportunity_amount: usePrice, allow_both: both && allowBoth,
            ...(askCurrency ? { opportunity_currency: currency } : {}),
          } : undefined,
        })}>Create draft</Button>
      </>}>
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Project" hint="Leave empty for a blank invoice">
            <Select value={project} onChange={e => pickProject(e.target.value)}>
              <option value="">Blank invoice</option>
              {d.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label={askCurrency ? 'Currency of the agreed price' : 'Currency'}
            hint={askCurrency ? `The lead doesn't say which currency ${opp.amount} is in — pick it (e.g. USD). It's remembered on the lead.`
              : usePrice ? `The agreed price is in ${opp.currency}; one invoice has one currency.` : undefined}>
            <Input maxLength={3} placeholder="USD" value={currency} onChange={e => setCurrency(e.target.value.toUpperCase())} />
          </Field>
        </div>
        {mismatch && <p className="text-[12.5px] text-bad">The agreed price is in {opp.currency}. Use {opp.currency}, or untick the agreed price.</p>}
        {project && (
          <div className="space-y-2 border border-line bg-sunken/50 p-3 text-[13px]">
            <div className="text-[12px] font-medium">Prefill line items</div>
            {opp && <Check label={`Agreed price from ${opp.title} (${opp.amount}${opp.currency ? ` ${opp.currency}` : ''})`} value={fill.opportunity_amount} onChange={v => { setFill({ ...fill, opportunity_amount: v }); setAllowBoth(false) }} />}
            <Check label="My billable time not yet invoiced (one line per day)" value={fill.time} onChange={v => { setFill({ ...fill, time: v }); setAllowBoth(false) }} />
            {both && (
              <div className="ml-6 space-y-1.5 border border-bad/40 bg-bad/5 p-2 text-[12.5px]">
                <p>The agreed price usually covers this work — ticking both bills the client twice.</p>
                <Check label="Yes, bill the agreed price and my logged time" value={allowBoth} onChange={setAllowBoth} />
              </div>
            )}
            {fill.time && <div className="ml-6 max-w-[220px]"><Input placeholder="Default rate / hour" inputMode="decimal" value={fill.rate} onChange={e => setFill({ ...fill, rate: e.target.value })} /></div>}
            <Check label={`Agent run time (${(agentSec / 3600).toFixed(1)}h measured)`} value={fill.agents} onChange={v => setFill({ ...fill, agents: v })} />
            {fill.agents && <div className="ml-6 max-w-[220px]"><Input placeholder="Rate / agent hour" inputMode="decimal" value={fill.agent_rate} onChange={e => setFill({ ...fill, agent_rate: e.target.value })} /></div>}
            <Check label="One line per delivered task (price filled in by you)" value={fill.done_tasks} onChange={v => setFill({ ...fill, done_tasks: v })} />
          </div>
        )}
      </div>
    </Dialog>
  )
}

function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2"><input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)} />{label}</label>
  )
}

/* ---------- Editor drawer ---------- */
function InvoiceDrawer({ d, inv, onClose, onSwitch }: { d: MoneyData; inv: Invoice; onClose: () => void; onSwitch: (id: string) => void }) {
  const ui = useUI()
  const [billTo, setBillTo] = useState<BillTo>(inv.bill_to)
  const [items, setItems] = useState<LineItem[]>(inv.items)
  const [f, setF] = useState({ currency: inv.currency, tax_pct: inv.tax_pct, issued: inv.issued, due: inv.due, notes: inv.notes, payment_link: inv.payment_link })
  const [paying, setPaying] = useState(false)
  const [blocked, setBlocked] = useState<null | 'html' | 'md'>(null)
  const draft = inv.status === 'draft'
  const save = useMoneyAction(undefined, 'Invoice saved')
  const status = useMoneyAction<Invoice>(r => ui.toast(`${r.id} is ${r.status}`))
  const reissue = useMoneyAction<Invoice>(r => { ui.toast(`${inv.id} voided — ${r.id} is a new draft with the same lines`); onSwitch(r.id) })
  const printable = (format: 'html' | 'md') => openPrintable(inv.id, format).then(r => {
    if (r === 'blocked') { setBlocked(format); ui.toast('Your browser blocked the popup — use "Download" below instead.', 'bad') }
  }).catch(e => ui.toast((e as Error).message, 'bad'))
  const download = (format: 'html' | 'md') => downloadPrintable(inv.id, format).then(() => setBlocked(null)).catch(e => ui.toast((e as Error).message, 'bad'))
  const t = calcTotals(items, f.tax_pct)
  const dirty = JSON.stringify({ billTo, items, f }) !== JSON.stringify({ billTo: inv.bill_to, items: inv.items, f: { currency: inv.currency, tax_pct: inv.tax_pct, issued: inv.issued, due: inv.due, notes: inv.notes, payment_link: inv.payment_link } })
  const saveBody = draft ? { bill_to: billTo, items, ...f } : { notes: f.notes, payment_link: f.payment_link, ...(inv.status === 'sent' ? { due: f.due } : {}) }
  const setItem = (i: number, patch: Partial<LineItem>) => setItems(items.map((x, j) => j === i ? { ...x, ...patch } : x))
  // editing a time line's quantity makes it a plain line (qty × unit price)
  const setQty = (i: number, q: string) => setItems(items.map((x, j) => {
    if (j !== i) return x
    const { minutes: _m, ...rest } = x
    void _m
    return { ...rest, qty: q }
  }))
  const go = (s: string, extra: Record<string, unknown> = {}) => status.mutate({ action: 'invoice_status', id: inv.id, status: s, ...extra })

  return (
    <Drawer open onClose={onClose} width={680} title={<span className="font-mono">{inv.id}</span>}
      sub={<span className="flex items-center gap-2"><Badge tone={inv.overdue ? 'bad' : STATUS_TONE[inv.status]}>{inv.overdue ? 'overdue' : inv.status}</Badge>
        {inv.paid_on && <span>paid {inv.paid_on}</span>}{inv.project && <span>· {d.projects.find(p => p.id === inv.project)?.name || inv.project}</span>}</span>}
      footer={<>
        <Button icon={<ExternalLink className="size-4" />} onClick={() => printable('html')}>Open printable</Button>
        <Button onClick={() => printable('md')}>Markdown</Button>
        <div className="flex-1" />
        {inv.status !== 'paid' && inv.status !== 'void' && (
          <Button variant="primary" loading={save.isPending} disabled={!dirty} onClick={() => save.mutate({ action: 'invoice_update', id: inv.id, invoice: saveBody })}>Save</Button>
        )}
      </>}>
      <div className="space-y-5">
        {blocked && (
          <div className="flex flex-wrap items-center gap-2 border border-line bg-sunken/50 px-3 py-2 text-[12.5px]">
            <span className="flex-1">The popup was blocked. Download the invoice instead and open it from your downloads.</span>
            <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => download(blocked)}>Download {blocked === 'md' ? 'Markdown' : 'HTML'}</Button>
          </div>
        )}
        {!draft && inv.status !== 'void' && inv.status !== 'paid' && (
          <p className="border border-line bg-sunken/50 px-3 py-2 text-[12.5px] text-muted">
            Sent invoices keep the numbers the client saw. To change line items, void it and reissue — a new draft with a new number.
          </p>
        )}
        <section className="grid gap-3 sm:grid-cols-2">
          <Field label="Bill to — name"><Input disabled={!draft} value={billTo.name} onChange={e => setBillTo({ ...billTo, name: e.target.value })} /></Field>
          <Field label="Email"><Input disabled={!draft} type="email" value={billTo.email} onChange={e => setBillTo({ ...billTo, email: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Address"><Textarea disabled={!draft} rows={2} value={billTo.address} onChange={e => setBillTo({ ...billTo, address: e.target.value })} /></Field></div>
          <Field label="Issued"><Input disabled={!draft} type="date" value={f.issued} onChange={e => setF({ ...f, issued: e.target.value })} /></Field>
          <Field label="Due"><Input disabled={!(draft || inv.status === 'sent')} type="date" value={f.due} onChange={e => setF({ ...f, due: e.target.value })} /></Field>
          <Field label="Currency"><Input disabled={!draft} maxLength={3} value={f.currency} onChange={e => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field>
          <Field label="Tax %"><Input disabled={!draft} inputMode="decimal" value={f.tax_pct} onChange={e => setF({ ...f, tax_pct: e.target.value })} /></Field>
        </section>

        <section>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[12px] font-medium">Line items</span>
            {draft && <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setItems([...items, { description: '', qty: '1', unit_price: '0' }])}>Add line</Button>}
          </div>
          <div className="border border-line">
            <div className="grid grid-cols-[1fr_70px_100px_100px_32px] gap-2 border-b border-line bg-sunken px-2 py-1.5 text-[11px] text-muted uppercase">
              <span>Description</span><span className="text-right">Qty</span><span className="text-right">Unit price</span><span className="text-right">Amount</span><span />
            </div>
            {items.length ? items.map((it, i) => (
              <div key={i} className="grid grid-cols-[1fr_70px_100px_100px_32px] items-center gap-2 border-b border-line px-2 py-1.5 last:border-0">
                <Input disabled={!draft} className="h-8" value={it.description} onChange={e => setItem(i, { description: e.target.value })} />
                <Input disabled={!draft} className="h-8 text-right" inputMode="decimal" title={it.minutes ? `${it.minutes} minutes` : undefined} value={draft ? it.qty : fmtQty(it.qty)} onChange={e => setQty(i, e.target.value)} />
                <Input disabled={!draft} className="h-8 text-right" inputMode="decimal" value={it.unit_price} onChange={e => setItem(i, { unit_price: e.target.value })} />
                <span className="text-right font-mono text-[12.5px] tabular-nums">{lineAmount(it).toFixed(2)}</span>
                {draft ? <IconButton label="Remove line" onClick={() => setItems(items.filter((_, j) => j !== i))}><Trash2 className="size-3.5" /></IconButton> : <span />}
              </div>
            )) : <div className="px-3 py-4 text-center text-[12.5px] text-faint">No line items yet.</div>}
          </div>
          <div className="mt-3 ml-auto w-64 space-y-1 text-[13px]">
            <Row label="Subtotal" value={fmtMoney(t.subtotal, f.currency)} />
            <Row label={`Tax (${Number(f.tax_pct) || 0}%)`} value={fmtMoney(t.tax, f.currency)} />
            <div className="border-t border-line pt-1.5 font-semibold"><Row label="Total" value={fmtMoney(t.total, f.currency)} /></div>
          </div>
        </section>

        <section className="space-y-3">
          <Field label="Payment link" hint="Optional: a Stripe, Contra or PayPal link (https only). Shown on the invoice.">
            <div className="flex gap-2">
              <Input disabled={inv.status === 'paid' || inv.status === 'void'} placeholder="https://" value={f.payment_link} onChange={e => setF({ ...f, payment_link: e.target.value })} />
              <IconButton label="Copy payment link" disabled={!inv.payment_link} onClick={() => {
                navigator.clipboard?.writeText(inv.payment_link).then(() => ui.toast('Payment link copied'), () => ui.toast('Copy failed', 'bad'))
              }}><Copy className="size-4" /></IconButton>
            </div>
          </Field>
          <Field label="Notes" hint="Payment terms, bank reference, thank-you note — printed on the invoice.">
            <Textarea disabled={inv.status === 'paid' || inv.status === 'void'} rows={3} value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} />
          </Field>
        </section>

        <section className="flex flex-wrap gap-2 border-t border-line pt-4">
          {inv.status === 'draft' && <Button disabled={dirty} title={dirty ? 'Save first' : undefined} loading={status.isPending} onClick={() => go('sent')}>I sent it</Button>}
          {inv.status === 'sent' && <Button loading={reissue.isPending} onClick={() => {
            if (window.confirm(`Void ${inv.id} and start a new draft with the same lines? ${inv.id} stays void (tell the client it's replaced).`)) reissue.mutate({ action: 'invoice_reissue', id: inv.id })
          }}>Void and reissue</Button>}
          {(inv.status === 'draft' || inv.status === 'sent') && <>
            <Button variant="ok" disabled={dirty} onClick={() => setPaying(true)}>Mark paid</Button>
            <Button variant="danger" loading={status.isPending} onClick={() => { if (window.confirm(`Void ${inv.id}? It can't be reopened.`)) go('void') }}>Void</Button>
          </>}
          {inv.status === 'paid' && <>
            <p className="flex-1 self-center text-[12.5px] text-muted">Paid on {inv.paid_on}. The payout is in Earnings.</p>
            <Button loading={status.isPending} onClick={() => {
              if (window.confirm(`Undo paid on ${inv.id}? It goes back to sent and its payout of ${fmtMoney(inv.totals.total, inv.currency)} is removed from Earnings.`)) go('sent')
            }}>Undo paid</Button>
          </>}
          {inv.status === 'void' && <p className="text-[12.5px] text-muted">
            Void.{inv.replaced_by ? <> Replaced by <button className="font-mono underline" onClick={() => onSwitch(inv.replaced_by!)}>{inv.replaced_by}</button>.</> : ' Its logged time can be invoiced again.'}
          </p>}
          {inv.replaces && <p className="text-[12.5px] text-muted">Reissue of {inv.replaces}.</p>}
        </section>
      </div>
      <PaidDialog d={d} open={paying} inv={inv} onClose={() => setPaying(false)} onConfirm={(paid_on, platform) => { setPaying(false); go('paid', { paid_on, platform }) }} />
    </Drawer>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-3"><span className="text-muted">{label}</span><span className="font-mono tabular-nums">{value}</span></div>
}

function PaidDialog({ d, open, inv, onClose, onConfirm }: {
  d: MoneyData; open: boolean; inv: Invoice; onClose: () => void; onConfirm: (paidOn: string, platform: string) => void
}) {
  const [paidOn, setPaidOn] = useState(d.today)
  const opp = d.opportunities.find(o => o.id === inv.opportunity)
  const [platform, setPlatform] = useState(opp?.platform && d.platforms[opp.platform] && opp.platform !== 'manual' ? opp.platform : 'direct')
  return (
    <Dialog open={open} onClose={onClose} title={`Mark ${inv.id} paid`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="ok" onClick={() => onConfirm(paidOn, platform)}>Mark paid</Button></>}>
      <p className="mb-3 text-[13px] text-muted">Records the payment you received and adds one payout of {fmtMoney(inv.totals.total, inv.currency)} to Earnings. "Undo paid" removes it again.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Paid on"><Input type="date" value={paidOn} onChange={e => setPaidOn(e.target.value)} /></Field>
        <Field label="Paid through">
          <Select value={platform} onChange={e => setPlatform(e.target.value)}>
            {Object.entries(d.platforms).filter(([k, p]) => k !== 'manual' && p.mode !== 'feed').map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
          </Select>
        </Field>
      </div>
    </Dialog>
  )
}
