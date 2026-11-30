import { Copy, ExternalLink, FileText, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useUI } from '@/layout/ui-state'
import {
  Badge, Button, Card, CardHeader, Dialog, Drawer, Empty, Field, IconButton, Input, Select, Textarea,
} from '@/components/ui'
import {
  calcTotals, fmtMoney, openPrintable, STATUS_TONE, useMoneyAction, type BillTo, type Invoice, type LineItem,
  type MoneyData,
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
      {open && <InvoiceDrawer key={`${open.id}:${open.updated}`} d={d} inv={open} onClose={() => setOpenId(null)} />}
    </>
  )
}

/* ---------- New invoice ---------- */
function NewInvoiceDialog({ d, open, onClose, onCreated }: { d: MoneyData; open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [project, setProject] = useState('')
  const [currency, setCurrency] = useState(d.invoices[0]?.currency || 'USD')
  const [fill, setFill] = useState({ time: true, rate: '', agents: false, agent_rate: '', done_tasks: false, opportunity_amount: true })
  const create = useMoneyAction<Invoice>(r => onCreated(r.id), 'Draft invoice created')
  const opp = d.opportunities.find(o => o.project === project && o.status === 'won')
  const agentSec = d.agent_time[project]?.seconds ?? 0
  return (
    <Dialog open={open} onClose={onClose} title="New invoice"
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={create.isPending} onClick={() => create.mutate({
          action: 'invoice_create', invoice: { project, currency },
          prefill: project ? { ...fill, opportunity_amount: !!opp && fill.opportunity_amount } : undefined,
        })}>Create draft</Button>
      </>}>
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Project" hint="Leave empty for a blank invoice">
            <Select value={project} onChange={e => setProject(e.target.value)}>
              <option value="">Blank invoice</option>
              {d.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Currency"><Input maxLength={3} value={currency} onChange={e => setCurrency(e.target.value.toUpperCase())} /></Field>
        </div>
        {project && (
          <div className="space-y-2 border border-line bg-sunken/50 p-3 text-[13px]">
            <div className="text-[12px] font-medium">Prefill line items</div>
            {opp && <Check label={`Agreed price from ${opp.title}${opp.amount ? ` (${opp.amount})` : ''}`} value={fill.opportunity_amount} onChange={v => setFill({ ...fill, opportunity_amount: v })} />}
            <Check label="My billable time not yet invoiced" value={fill.time} onChange={v => setFill({ ...fill, time: v })} />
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
function InvoiceDrawer({ d, inv, onClose }: { d: MoneyData; inv: Invoice; onClose: () => void }) {
  const ui = useUI()
  const [billTo, setBillTo] = useState<BillTo>(inv.bill_to)
  const [items, setItems] = useState<LineItem[]>(inv.items)
  const [f, setF] = useState({ currency: inv.currency, tax_pct: inv.tax_pct, issued: inv.issued, due: inv.due, notes: inv.notes, payment_link: inv.payment_link })
  const [paying, setPaying] = useState(false)
  const draft = inv.status === 'draft'
  const save = useMoneyAction(undefined, 'Invoice saved')
  const status = useMoneyAction<Invoice>(r => ui.toast(`${r.id} is ${r.status}`))
  const t = calcTotals(items, f.tax_pct)
  const dirty = JSON.stringify({ billTo, items, f }) !== JSON.stringify({ billTo: inv.bill_to, items: inv.items, f: { currency: inv.currency, tax_pct: inv.tax_pct, issued: inv.issued, due: inv.due, notes: inv.notes, payment_link: inv.payment_link } })
  const saveBody = draft ? { bill_to: billTo, items, ...f } : { notes: f.notes, payment_link: f.payment_link, ...(inv.status === 'sent' ? { due: f.due } : {}) }
  const setItem = (i: number, patch: Partial<LineItem>) => setItems(items.map((x, j) => j === i ? { ...x, ...patch } : x))
  const go = (s: string, extra: Record<string, unknown> = {}) => status.mutate({ action: 'invoice_status', id: inv.id, status: s, ...extra })

  return (
    <Drawer open onClose={onClose} width={680} title={<span className="font-mono">{inv.id}</span>}
      sub={<span className="flex items-center gap-2"><Badge tone={inv.overdue ? 'bad' : STATUS_TONE[inv.status]}>{inv.overdue ? 'overdue' : inv.status}</Badge>
        {inv.paid_on && <span>paid {inv.paid_on}</span>}{inv.project && <span>· {d.projects.find(p => p.id === inv.project)?.name || inv.project}</span>}</span>}
      footer={<>
        <Button icon={<ExternalLink className="size-4" />} onClick={() => openPrintable(inv.id).catch(e => ui.toast((e as Error).message, 'bad'))}>Open printable</Button>
        <Button onClick={() => openPrintable(inv.id, 'md').catch(e => ui.toast((e as Error).message, 'bad'))}>Markdown</Button>
        <div className="flex-1" />
        {inv.status !== 'paid' && inv.status !== 'void' && (
          <Button variant="primary" loading={save.isPending} disabled={!dirty} onClick={() => save.mutate({ action: 'invoice_update', id: inv.id, invoice: saveBody })}>Save</Button>
        )}
      </>}>
      <div className="space-y-5">
        {!draft && inv.status !== 'void' && inv.status !== 'paid' && (
          <p className="border border-line bg-sunken/50 px-3 py-2 text-[12.5px] text-muted">
            Sent invoices keep the numbers the client saw. Move it back to draft to change line items.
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
                <Input disabled={!draft} className="h-8 text-right" inputMode="decimal" value={it.qty} onChange={e => setItem(i, { qty: e.target.value })} />
                <Input disabled={!draft} className="h-8 text-right" inputMode="decimal" value={it.unit_price} onChange={e => setItem(i, { unit_price: e.target.value })} />
                <span className="text-right font-mono text-[12.5px] tabular-nums">{((Number(it.qty) || 0) * (Number(it.unit_price) || 0)).toFixed(2)}</span>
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
          {inv.status === 'sent' && <Button onClick={() => go('draft')} loading={status.isPending}>Back to draft</Button>}
          {(inv.status === 'draft' || inv.status === 'sent') && <>
            <Button variant="ok" disabled={dirty} onClick={() => setPaying(true)}>Mark paid</Button>
            <Button variant="danger" loading={status.isPending} onClick={() => { if (window.confirm(`Void ${inv.id}? It can't be reopened.`)) go('void') }}>Void</Button>
          </>}
          {inv.status === 'paid' && <p className="text-[12.5px] text-muted">Paid on {inv.paid_on}. The payout is in Earnings.</p>}
          {inv.status === 'void' && <p className="text-[12.5px] text-muted">Void. Its logged time can be invoiced again.</p>}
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
      <p className="mb-3 text-[13px] text-muted">Records the payment you received and adds one payout of {fmtMoney(inv.totals.total, inv.currency)} to Earnings. Paid is final.</p>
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
