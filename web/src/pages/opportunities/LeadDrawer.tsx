import {
  ArrowRight, Ban, Check, Copy, ExternalLink, Flag, FolderKanban, Inbox, MessageSquareReply, PenLine, RotateCcw, Send,
  ShieldAlert, Sparkles, Trophy, Undo2, X,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ago } from '@/lib/format'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, cx, Drawer, Empty, Field, Input, Select, Textarea } from '@/components/ui'
import { clock, copyText, PlatformChip, ScoreBar, useElapsed, useOppAction, when } from './bits'
import { StatusNoteDialog, WonDialog } from './dialogs'
import { labelOf, modeOf, replyState, STATUS_LABEL, STATUS_TONE, type Opp, type OppData } from './types'

type NoteAsk = { opp: Opp; status: string; title: string; label: string; prompt: string; required?: boolean }

/** Everything about one lead, with the next step for its status. */
export function LeadDrawer({ data, id, onClose }: { data: OppData; id: string | null; onClose: () => void }) {
  const o = id ? data.items.find(x => x.id === id) : undefined
  const [won, setWon] = useState<Opp | null>(null)
  const [noteAsk, setNoteAsk] = useState<NoteAsk | null>(null)
  const status = useOppAction()
  const ui = useUI()

  if (!id) return <><WonDialog opp={won} onClose={() => setWon(null)} /><StatusNoteDialog value={noteAsk} onClose={() => setNoteAsk(null)} /></>
  if (!o) {
    return (
      <Drawer open onClose={onClose} title="Lead not found">
        <Empty title="This lead isn’t in the list any more">It may have been archived and cleaned up.</Empty>
      </Drawer>
    )
  }

  const mode = modeOf(data, o.platform)
  const tracker = mode === 'tracker'
  const label = labelOf(data, o.platform)
  const setStatus = (st: string, note = '', msg?: string) =>
    status.mutate({ action: 'status', id: o.id, status: st, note }, { onSuccess: () => msg && ui.toast(msg) })
  const canClose = ['approved', 'sent', 'conversation'].includes(o.status)

  const footer = tracker ? undefined : (
    <div className="flex w-full flex-wrap items-center justify-end gap-2">
      {['lost', 'skipped'].includes(o.status) && (
        <Button variant="ghost" loading={status.isPending} onClick={() => setStatus('archived', '', 'Archived')}>Archive</Button>
      )}
      {canClose && <>
        <Button variant="danger" icon={<Ban className="size-4" />}
          onClick={() => setNoteAsk({ opp: o, status: 'lost', title: 'Mark this lead lost?', label: 'Mark lost', prompt: 'What happened? (for your own learning)', required: true })}>
          Mark lost
        </Button>
        <Button variant="ok" icon={<Trophy className="size-4" />} onClick={() => setWon(o)}>Mark won</Button>
      </>}
    </div>
  )

  return (
    <>
      <Drawer open onClose={onClose} width={620} title={o.title} footer={footer}
        sub={<span className="flex flex-wrap items-center gap-1.5">
          <PlatformChip label={label} mode={mode} />
          <Badge tone={STATUS_TONE[o.status]}>{STATUS_LABEL[o.status]}</Badge>
          {o.client && <span className="truncate">· {o.client}</span>}
        </span>}>
        <div className="space-y-5">
          {tracker && (
            <div className="flex gap-2.5 border border-warn/35 bg-warn-soft px-3 py-2.5 text-[13px]">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" />
              <p><b>{label} forbids outside AI on the work — Foundry only tracks it.</b> No drafting, no AI replies. Keep its status and notes here; do the work yourself on the platform.</p>
            </div>
          )}

          {tracker ? <TrackerStatus o={o} /> : <NextStep o={o} data={data} onWon={() => setWon(o)} />}

          <Section title="About this lead">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
              {o.client && <Fact k="Client" v={o.client} />}
              {o.budget && <Fact k="Budget" v={<span className="font-mono">{o.budget}</span>} />}
              {o.posted && <Fact k="Posted" v={postedText(o.posted)} />}
              {o.found_at && <Fact k="Found" v={`${ago(o.found_at)} · ${when(o.found_at)}`} />}
              <Fact k="Source" v={o.url
                ? <a href={o.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                  Open the original <ExternalLink className="size-3" /></a>
                : <span className="text-faint">No link</span>} />
            </dl>
            {o.url && mode !== 'assisted' && <p className="mt-1 text-[11.5px] text-faint">via {label}</p>}
            {!!o.tags?.length && <div className="mt-2 flex flex-wrap gap-1">{o.tags.slice(0, 12).map(t => <Badge key={t}>{t}</Badge>)}</div>}
          </Section>

          {!tracker && (
            <Section title="Fit">
              <ScoreBar score={o.score} min={data.profile.min_score} />
              {o.why && <p className="mt-1.5 text-[13px] text-muted">{o.why}</p>}
              {!!o.red_flags?.length && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {o.red_flags.map(f => <Badge key={f} tone="bad"><Flag className="size-2.5" />{f}</Badge>)}
                </div>
              )}
              {o.score === undefined && <p className="mt-1 text-[12px] text-faint">Scored on the next hunt, or qualify it yourself.</p>}
            </Section>
          )}

          {o.description && (
            <Section title="Description">
              <p className="max-h-72 overflow-y-auto border border-line bg-sunken px-3 py-2 text-[13px] leading-relaxed break-words whitespace-pre-wrap">{o.description}</p>
            </Section>
          )}

          {(o.awarded || o.lost_reason) && o.platform === 'freelancer' && (
            <p className={cx('border px-3 py-2 text-[12.5px]', o.awarded ? 'border-ok/40 bg-ok/5' : 'border-line bg-sunken')}>
              {o.awarded ? <>Freelancer.com: <b className="font-medium">{o.awarded}</b>{o.award_ask && o.status !== 'won' ? ` — approve “start the project?” (${o.award_ask}) in the Inbox.` : '.'}</>
                : <>Freelancer.com: {o.lost_reason}.</>}
            </p>
          )}

          {!!o.thread?.length && (
            <Section title={`Messages${o.thread.length > 1 ? ` (${o.thread.length})` : ''}`}>
              {o.platform === 'freelancer' && o.fl_synced_at && (
                <p className="mb-1.5 text-[11.5px] text-faint">From the Freelancer.com project thread · synced {ago(o.fl_synced_at)}</p>
              )}
              <ul className="space-y-2">
                {o.thread.map((m, i) => (
                  <li key={m.id ?? i} className={cx('border px-3 py-2', m.from === 'client' ? 'border-line bg-surface' : 'ml-6 border-line bg-sunken')}>
                    <p className="text-[11.5px] text-faint">{m.from === 'client' ? (o.client || 'Client') : 'You'}{m.at ? ` · ${when(m.at)}` : ''}</p>
                    <p className="mt-0.5 text-[13px] break-words whitespace-pre-wrap">{m.text}</p>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Notes key={`${o.id}:${o.notes ?? ''}`} o={o} />

          {!!o.history?.length && (
            <Section title="History">
              <ol className="relative space-y-2.5 border-l border-line pl-4">
                {[...o.history].reverse().map((h, i) => (
                  <li key={i} className="relative">
                    <span className="absolute top-1.5 -left-[20.5px] size-2 rounded-full border border-line-strong bg-surface" aria-hidden />
                    <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                      <Badge tone={STATUS_TONE[h.status as Opp['status']] ?? 'neutral'}>{STATUS_LABEL[h.status as Opp['status']] ?? h.status}</Badge>
                      <span className="text-faint">{when(h.at)}</span>
                    </div>
                    {h.note && <p className="mt-0.5 text-[12.5px] text-muted break-words">{h.note}</p>}
                  </li>
                ))}
              </ol>
            </Section>
          )}
        </div>
      </Drawer>
      <WonDialog opp={won} onClose={() => setWon(null)} />
      <StatusNoteDialog value={noteAsk} onClose={() => setNoteAsk(null)} />
    </>
  )
}

/** The "what now" box — changes with the lead's status. */
function NextStep({ o, data, onWon }: { o: Opp; data: OppData; onWon: () => void }) {
  const ui = useUI()
  const nav = useNavigate()
  const act = useOppAction<Opp>()
  const draft = useOppAction<Opp>(() => ui.toast('Proposal drafted — approve it in the Inbox'))
  const secs = useElapsed(draft.isPending)
  const label = labelOf(data, o.platform)
  const cap = data.profile.daily_proposals
  const capHit = data.drafted_today >= cap
  const setStatus = (st: string, note: string, msg: string) =>
    act.mutate({ action: 'status', id: o.id, status: st, note }, { onSuccess: () => ui.toast(msg) })

  if (['found', 'qualified', 'skipped'].includes(o.status)) {
    return (
      <Panel icon={<Sparkles />} title={o.status === 'skipped' ? 'Skipped — change your mind?' : 'Next: a proposal'}
        tone={o.status === 'qualified' ? 'accent' : undefined}>
        <p className="text-[13px] text-muted">
          {data.hunter ? `${data.hunter.name} drafts it` : 'A teammate drafts it'} from your profile and portfolio. It lands in your
          Inbox — nothing is sent until you approve it.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={<PenLine className="size-4" />} loading={draft.isPending} disabled={capHit}
            onClick={() => draft.mutate({ action: 'draft', id: o.id })}>
            {draft.isPending ? `Drafting… ${clock(secs)}` : 'Draft proposal'}
          </Button>
          {o.status !== 'qualified' && <Button icon={<Check className="size-4" />} loading={act.isPending} onClick={() => setStatus('qualified', 'qualified by the founder', 'Marked qualified')}>Qualify</Button>}
          {o.status !== 'skipped' && <Button variant="ghost" loading={act.isPending} onClick={() => setStatus('skipped', 'skipped by the founder', 'Skipped')}>Skip</Button>}
        </div>
        {capHit && <p className="mt-2 text-[12px] text-warn">Today’s limit of {cap} proposals is reached — this stops proposal spam. Raise it in Setup if you really need more.</p>}
      </Panel>
    )
  }

  const withdrawBtn = (
    <Button variant="ghost" icon={<Undo2 className="size-4" />} loading={act.isPending}
      onClick={() => act.mutate({ action: 'withdraw', id: o.id }, { onSuccess: () => ui.toast('Withdrawn — back to qualified') })}>
      Withdraw (back to qualified)
    </Button>
  )

  if (['proposal_pending', 'approved'].includes(o.status) && ['uncertain', 'started'].includes(o.ask_execution ?? '')) {
    return <UncertainSend o={o} label={label} />
  }

  if (o.status === 'drafting') {
    return (
      <Panel icon={<PenLine />} title="A proposal is being drafted">
        <p className="text-[13px] text-muted">It appears here and in your Inbox when it’s ready. Stuck? Withdraw it — a draft that finishes later is discarded.</p>
        <div className="mt-3">{withdrawBtn}</div>
      </Panel>
    )
  }

  if (o.status === 'proposal_pending') {
    return (
      <Panel icon={<Inbox />} title="Proposal waiting for your approval" tone="warn"
        action={<Button size="sm" icon={<ArrowRight className="size-3.5" />} onClick={() => nav('/inbox')}>Open in Inbox</Button>}>
        <p className="mb-3 text-[13px] text-muted">
          Nothing is sent until you approve it in the Inbox{o.ask ? <> (<span className="font-mono">{o.ask}</span>)</> : null}.
          {o.platform === 'freelancer' && data.profile.freelancer_entry
            ? ' Approving sends this bid on Freelancer.com through the official API — your edits below are what gets sent.'
            : ` After approval you copy it and send it on ${label} yourself — your edits below are what you’ll copy.`}
        </p>
        <ProposalEditor key={`${o.id}:${o.proposal ?? ''}:${o.amount ?? ''}:${o.days ?? ''}`} o={o} />
        <div className="mt-3 flex justify-end border-t border-line pt-3">{withdrawBtn}</div>
      </Panel>
    )
  }

  if (o.status === 'approved') {
    return (
      <Panel icon={<Send />} title={`Approved — send it on ${label}`} tone="accent">
        <p className="mb-2 text-[13px] text-muted">Copy the proposal, open the job on {label}, paste and send it there. Then tell Foundry you sent it.</p>
        <TextBlock text={o.proposal ?? ''} />
        <Terms o={o} />
        <SendRow o={o} data={data} text={o.proposal ?? ''} what="proposal" onSent={() => setStatus('sent', 'sent by the founder', 'Marked sent')} sending={act.isPending} />
        <div className="mt-3 flex justify-end border-t border-line pt-3">{withdrawBtn}</div>
      </Panel>
    )
  }

  if (['approved', 'sent', 'conversation'].includes(o.status) && ['uncertain', 'started'].includes(o.reply_execution ?? '')) {
    return <UncertainSend o={o} label={label} reply />
  }

  if (o.status === 'sent' || o.status === 'conversation') {
    return <Conversation o={o} data={data} onWon={onWon} />
  }

  if (o.status === 'won') {
    return (
      <Panel icon={<Trophy />} title="Won" tone="ok">
        <p className="text-[13px] text-muted">{o.project ? <>This lead became project <b className="font-mono text-ink">{o.project}</b>. Its start request waits in the Inbox until you approve it.</> : 'This lead was won.'}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {o.project && <Button icon={<FolderKanban className="size-4" />} onClick={() => nav(`/projects/${encodeURIComponent(o.project!)}`)}>Open project</Button>}
          <Button variant="ghost" icon={<Inbox className="size-4" />} onClick={() => nav('/inbox')}>Inbox</Button>
        </div>
      </Panel>
    )
  }

  // lost / archived
  return (
    <Panel icon={<RotateCcw />} title={o.status === 'lost' ? 'Lost' : 'Archived'}>
      <p className="text-[13px] text-muted">Reopen it if the client comes back.</p>
      <Button className="mt-3" icon={<RotateCcw className="size-4" />} loading={act.isPending} onClick={() => setStatus('qualified', 'reopened by the founder', 'Reopened')}>Reopen as qualified</Button>
    </Panel>
  )
}

/** A send attempt (an API bid or client reply) that may or may not have gone out: the founder checks and says. */
function UncertainSend({ o, label, reply = false }: { o: Opp; label: string; reply?: boolean }) {
  const ui = useUI()
  const { can } = useSession()
  const act = useOppAction()
  const ask = reply ? o.reply_ask : o.ask
  const settle = (sent: boolean) => act.mutate({ action: 'outcome', id: o.id, sent, ...(reply ? { what: 'reply' } : {}) },
    { onSuccess: () => ui.toast(sent ? 'Recorded as sent' : reply ? 'Recorded as not sent' : 'Recorded as not sent — back to qualified') })
  const href = o.url
  return (
    <Panel icon={<ShieldAlert />} title={reply ? 'Did the reply go out?' : 'Did the proposal go out?'} tone="warn">
      <p className="text-[13px] text-muted">
        Sending it{ask ? <> (<span className="font-mono">{ask}</span>)</> : null} failed part-way, so Foundry can’t tell whether {label} received it.
        Nothing will be retried. Check the {reply ? 'conversation' : 'job'} on {label}, then record what you found.
      </p>
      {reply && o.reply_draft && <TextBlock text={o.reply_draft} />}
      {href && (
        <a href={href} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-[13px] text-accent hover:underline">
          Open the job on {label} <ExternalLink className="size-3" />
        </a>
      )}
      {can('owner') ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="ok" icon={<Check className="size-4" />} loading={act.isPending} onClick={() => settle(true)}>I sent it manually</Button>
          <Button icon={<X className="size-4" />} loading={act.isPending} onClick={() => settle(false)}>It wasn’t sent</Button>
        </div>
      ) : <p className="mt-2 text-[12px] text-faint">Only the owner can record the outcome.</p>}
    </Panel>
  )
}

function ProposalEditor({ o }: { o: Opp }) {
  const ui = useUI()
  const [text, setText] = useState(o.proposal ?? '')
  const [amount, setAmount] = useState(o.amount ? String(o.amount) : '')
  const [days, setDays] = useState(o.days ? String(o.days) : '')
  const save = useOppAction(() => ui.toast('Proposal saved'))
  const daysN = Number(days || 0)
  const daysOk = Number.isInteger(daysN) && daysN >= 0 && daysN <= 365
  const dirty = text !== (o.proposal ?? '') || Number(amount || 0) !== Number(o.amount || 0) || daysN !== Number(o.days || 0)
  return (
    <div className="space-y-3">
      <Field label="Proposal" hint={`${text.trim().split(/\s+/).filter(Boolean).length} words`}>
        <Textarea rows={10} value={text} onChange={e => setText(e.target.value)} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Amount" hint={o.price ? `Drafted as “${o.price}”` : undefined}>
          <Input type="number" min={0} step="any" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} className="font-mono" />
        </Field>
        <Field label="Timeline (days)" hint={daysOk ? '1–365 days' : <span className="text-bad">1–365 days</span>}>
          <Input type="number" min={1} max={365} step={1} inputMode="numeric" value={days} onChange={e => setDays(e.target.value)} className="font-mono" />
        </Field>
        <div className="flex items-end">
          <Button variant="primary" className="w-full" disabled={!dirty || !text.trim() || !daysOk} loading={save.isPending}
            onClick={() => save.mutate({ action: 'edit', id: o.id, proposal: text, amount: Number(amount || 0), days: daysN })}>Save edits</Button>
        </div>
      </div>
      <QuestionsRisks o={o} />
    </div>
  )
}

function Conversation({ o, data, onWon }: { o: Opp; data: OppData; onWon: () => void }) {
  const ui = useUI()
  const nav = useNavigate()
  const label = labelOf(data, o.platform)
  const rs = replyState(o)
  const [pasting, setPasting] = useState(false)
  const [msg, setMsg] = useState('')
  const reply = useOppAction<Opp>(() => { ui.toast('Reply drafted — approve it in the Inbox'); setMsg(''); setPasting(false) })
  const secs = useElapsed(reply.isPending)
  const act = useOppAction()
  const canPaste = rs !== 'pending'

  return (
    <div className="space-y-3">
      {rs === 'pending' && (
        <Panel icon={<Inbox />} title="Reply waiting for your approval" tone="warn"
          action={<Button size="sm" icon={<ArrowRight className="size-3.5" />} onClick={() => nav('/inbox')}>Open in Inbox</Button>}>
          <p className="mb-3 text-[13px] text-muted">Nothing is sent. After you approve it, you copy it and send it on {label}. Your edits below are what you’ll copy.</p>
          <ReplyEditor key={`${o.id}:${o.reply_draft ?? ''}`} o={o} />
        </Panel>
      )}
      {rs === 'approved' && (
        <Panel icon={<Send />} title={`Reply approved — send it on ${label}`} tone="accent">
          <TextBlock text={o.reply_approved || o.reply_draft || ''} />
          <SendRow o={o} data={data} text={o.reply_approved || o.reply_draft || ''} what="reply" sending={act.isPending}
            onSent={() => act.mutate({ action: 'status', id: o.id, status: 'conversation', note: 'reply sent by the founder' }, { onSuccess: () => ui.toast('Marked sent') })} />
        </Panel>
      )}
      {rs === 'rejected' && <p className="border border-line bg-sunken px-3 py-2 text-[12.5px] text-muted">The last reply draft was rejected — nothing was sent. Paste the client’s message again to get a new draft.</p>}

      <Panel icon={<MessageSquareReply />} title={o.status === 'sent' ? 'Proposal sent — waiting for the client' : 'In conversation'}
        action={canPaste && !pasting ? <Button size="sm" variant="primary" onClick={() => setPasting(true)}>Client replied</Button> : undefined}>
        {pasting ? (
          <div className="space-y-2">
            <Field label={`Paste the client’s message from ${label}`} hint="It is treated as untrusted text. A teammate drafts a reply for you to approve.">
              <Textarea autoFocus rows={5} value={msg} onChange={e => setMsg(e.target.value)} />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => { setPasting(false); setMsg('') }} disabled={reply.isPending}>Cancel</Button>
              <Button variant="primary" icon={<PenLine className="size-4" />} disabled={!msg.trim()} loading={reply.isPending}
                onClick={() => reply.mutate({ action: 'reply', id: o.id, message: msg.trim() })}>
                {reply.isPending ? `Drafting… ${clock(secs)}` : 'Draft reply'}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-[13px] text-muted">
            {canPaste ? 'When the client answers, paste their message here and get a reply drafted.' : 'Approve or reject the reply above first.'}
            {' '}If they hire you, use <button type="button" className="text-accent hover:underline" onClick={onWon}>Mark won</button>.
          </p>
        )}
      </Panel>

      {o.proposal && (
        <details className="border border-line bg-surface">
          <summary className="cursor-pointer px-3 py-2 text-[12.5px] font-medium text-muted hover:text-ink">The proposal you sent</summary>
          <div className="border-t border-line p-3"><TextBlock text={o.proposal} /><Terms o={o} /></div>
        </details>
      )}
    </div>
  )
}

function ReplyEditor({ o }: { o: Opp }) {
  const ui = useUI()
  const [text, setText] = useState(o.reply_draft ?? '')
  const save = useOppAction(() => ui.toast('Reply saved'))
  return (
    <div className="space-y-2">
      <Textarea rows={7} aria-label="Draft reply" value={text} onChange={e => setText(e.target.value)} />
      <div className="flex justify-end">
        <Button variant="primary" disabled={text === (o.reply_draft ?? '') || !text.trim()} loading={save.isPending}
          onClick={() => save.mutate({ action: 'edit', id: o.id, reply_draft: text })}>Save edits</Button>
      </div>
    </div>
  )
}

/** Copy · Open on the platform · I sent it. */
function SendRow({ o, data, text, what, onSent, sending }:
  { o: Opp; data: OppData; text: string; what: string; onSent: () => void; sending: boolean }) {
  const ui = useUI()
  const label = labelOf(data, o.platform)
  const href = o.url || data.platforms[o.platform]?.url
  return (
    <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      <Button variant="primary" size="lg" icon={<Copy className="size-4" />}
        onClick={async () => {
          const ok = await copyText(text)
          ui.toast(ok ? `Copied — paste the ${what} on ${label}` : 'Copy failed — select the text and copy it', ok ? 'ok' : 'bad')
        }}>
        Copy {what}
      </Button>
      {href && (
        <a href={href} target="_blank" rel="noopener noreferrer"
          className="inline-flex h-10 items-center justify-center gap-2 border border-line bg-sunken px-4 text-[14px] font-medium text-ink hover:border-line-strong">
          <ExternalLink className="size-4" /> Open on {label}
        </a>
      )}
      <Button size="lg" variant="ok" icon={<Check className="size-4" />} loading={sending} onClick={onSent}>I sent it</Button>
    </div>
  )
}

const TRACKER_STATUSES: { value: string; label: string }[] = [
  { value: 'qualified', label: 'Interested / applying' }, { value: 'sent', label: 'Applied' },
  { value: 'conversation', label: 'In progress (assessment, tasks)' }, { value: 'lost', label: 'Rejected / ended' },
  { value: 'skipped', label: 'Not pursuing' }, { value: 'archived', label: 'Archived' },
]
function TrackerStatus({ o }: { o: Opp }) {
  const ui = useUI()
  const [st, setSt] = useState<string>(TRACKER_STATUSES.some(s => s.value === o.status) ? o.status : 'qualified')
  const [note, setNote] = useState('')
  const m = useOppAction(() => { ui.toast('Status updated'); setNote('') })
  return (
    <Panel icon={<PenLine />} title="Track it">
      <div className="grid gap-2 sm:grid-cols-[200px_1fr_auto] sm:items-end">
        <Field label="Status"><Select value={st} onChange={e => setSt(e.target.value)}>{TRACKER_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</Select></Field>
        <Field label="Note (optional)"><Input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. assessment passed, 12h logged" /></Field>
        <Button variant="primary" loading={m.isPending} onClick={() => m.mutate({ action: 'status', id: o.id, status: st, note: note.trim() })}>Update</Button>
      </div>
    </Panel>
  )
}

function Notes({ o }: { o: Opp }) {
  const ui = useUI()
  const [text, setText] = useState(o.notes ?? '')
  const save = useOppAction(() => ui.toast('Notes saved'))
  return (
    <Section title="Your notes">
      <Textarea rows={3} aria-label="Your notes" value={text} onChange={e => setText(e.target.value)} placeholder="Private notes — only you see them." />
      {text !== (o.notes ?? '') && (
        <div className="mt-2 flex justify-end">
          <Button size="sm" variant="primary" loading={save.isPending} onClick={() => save.mutate({ action: 'edit', id: o.id, notes: text })}>Save notes</Button>
        </div>
      )}
    </Section>
  )
}

function QuestionsRisks({ o }: { o: Opp }) {
  if (!o.questions?.length && !o.risks?.length) return null
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {!!o.questions?.length && <div><p className="text-[12px] font-medium">Questions it asks</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[12.5px] text-muted">{o.questions.map(q => <li key={q}>{q}</li>)}</ul></div>}
      {!!o.risks?.length && <div><p className="text-[12px] font-medium text-warn">Risks to check</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[12.5px] text-muted">{o.risks.map(q => <li key={q}>{q}</li>)}</ul></div>}
    </div>
  )
}

function Terms({ o }: { o: Opp }) {
  if (!o.price && !o.amount && !o.days) return null
  return (
    <p className="mt-2 text-[12.5px] text-muted">
      {o.price || (o.amount ? `Amount ${o.amount}` : '')}{(o.price || o.amount) && o.days ? ' · ' : ''}{o.days ? `${o.days} days` : ''}
    </p>
  )
}

function TextBlock({ text }: { text: string }) {
  return <p className="max-h-64 overflow-y-auto border border-line bg-sunken px-3 py-2 text-[13px] leading-relaxed break-words whitespace-pre-wrap">{text || '—'}</p>
}

function Panel({ icon, title, tone, action, children }:
  { icon: ReactNode; title: string; tone?: 'accent' | 'warn' | 'ok'; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={cx('border bg-surface p-3.5',
      tone === 'accent' ? 'border-accent/40' : tone === 'warn' ? 'border-warn/40' : tone === 'ok' ? 'border-ok/40' : 'border-line')}>
      <div className="mb-2 flex items-center gap-2">
        <span className={cx('[&>svg]:size-4', tone === 'accent' ? 'text-accent' : tone === 'warn' ? 'text-warn' : tone === 'ok' ? 'text-ok' : 'text-muted')}>{icon}</span>
        <h3 className="flex-1 text-[13.5px] font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 text-[11px] font-medium tracking-[.04em] text-muted uppercase">{title}</h3>
      {children}
    </section>
  )
}

function Fact({ k, v }: { k: string; v: ReactNode }) {
  return <><dt className="text-faint">{k}</dt><dd className="min-w-0 break-words">{v}</dd></>
}

function postedText(p: string) {
  const n = Number(p)
  if (Number.isFinite(n) && n > 1e8) return `${ago(n)} · ${when(n > 1e12 ? n / 1000 : n)}`
  const t = Date.parse(p)
  return Number.isFinite(t) ? `${ago(p)} · ${new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : p
}
