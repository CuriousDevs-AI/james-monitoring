import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowDown, ArrowLeft, Bot, CornerUpLeft, FolderKanban, Hash, Lock, MessageSquare, MessagesSquare, Plus, RotateCw, User, Users, Wrench,
} from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, cx, Empty, ErrorNote, IconButton, Spinner } from '@/components/ui'
import { AskFooter } from './AskFooter'
import { Composer, type ComposerHandle } from './Composer'
import { Markdown, plainLine } from './Markdown'
import { ThreadDrawer } from './ThreadDrawer'
import {
  type Ask, type ChatData, type ChatMsg, type RoomInfo, dayLabel, humanIdsFn, isMeFn, isModelError, markSeen, roomInfo, timeOf,
} from './chat-lib'

/** One room's messages + composer. Used by the Chat page and the project page's Chat tab. */
export function ChatPanel({ room, className, onBack }: { room: string; className?: string; onBack?: () => void }) {
  return <Conversation key={room} room={room} className={className} onBack={onBack} />
}

export function RoomAvatar({ info, size = 36 }: { info: RoomInfo; size?: number }) {
  const box = 'flex shrink-0 items-center justify-center'
  const style = { width: size, height: size }
  if (info.kind === 'team') return <span className={cx(box, 'rounded-full bg-ink text-surface')} style={style}><Users className="size-[45%]" /></span>
  if (info.kind === 'back') return <span className={cx(box, 'rounded-full bg-sunken text-muted ring-1 ring-line')} style={style}><Bot className="size-[45%]" /></span>
  if (info.kind === 'project') return (
    <span className={cx(box, 'rounded-lg bg-accent-soft font-bold text-accent uppercase')} style={{ ...style, fontSize: size * 0.4 }}>
      {info.name?.[0] ?? <Hash className="size-[45%]" />}
    </span>
  )
  return <Avatar name={info.name} size={size} />
}

function Conversation({ room, className, onBack }: { room: string; className?: string; onBack?: () => void }) {
  const { state, can, name } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const nav = useNavigate()
  const loc = useLocation()
  const [params, setParams] = useSearchParams()
  const info = useMemo(() => roomInfo(room, state, name), [room, state, name])
  const isMe = useMemo(() => isMeFn(state), [state])
  const human = useMemo(() => humanIdsFn(state, name), [state, name])
  const writable = info.kind !== 'back' && can('chat') && (can('admin') || info.kind !== 'dm')

  const [replyTo, setReplyTo] = useState<ChatMsg | null>(null)
  const [thread, setThread] = useState<number | null>(null)
  const [lastSent, setLastSent] = useState('')
  const [hl, setHl] = useState<number | null>(null)
  const [pill, setPill] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const nearBottom = useRef(true)
  const forceBottom = useRef(false)
  const seenCount = useRef(-1)

  // Messages: fetch only what's new every 1.5s and append to what we already have.
  const q = useQuery({
    queryKey: ['chat', room],
    queryFn: async (): Promise<ChatData> => {
      const prev = qc.getQueryData<ChatData>(['chat', room])
      const after = prev?.last ?? -1
      const r = await api.get<{ messages: ChatMsg[]; thinking: number }>('/api/chat', { room, after })
      const fresh = (r.messages ?? []).filter(m => m.i > after)
      return {
        messages: fresh.length ? [...(prev?.messages ?? []), ...fresh] : (prev?.messages ?? []),
        thinking: r.thinking ?? 0,
        last: fresh.reduce((n, m) => Math.max(n, m.i), after),
      }
    },
    refetchInterval: 1500,
  })
  const messages = useMemo(() => q.data?.messages ?? [], [q.data])
  const hasAsks = messages.some(m => m.kind === 'ask' && m.ask_id)
  const asksQ = useQuery({ queryKey: ['asks'], queryFn: () => api.get<Ask[]>('/api/asks'), enabled: hasAsks })
  const asks = useMemo(() => new Map((asksQ.data ?? []).map(a => [a.id, a])), [asksQ.data])
  const askCount = messages.filter(m => m.kind === 'ask' || m.kind === 'system').length
  useEffect(() => { if (askCount) qc.invalidateQueries({ queryKey: ['asks'] }) }, [askCount, qc])

  const replies = useMemo(() => {
    const r = new Map<number, number>()
    for (const m of messages) if (m.thread != null) r.set(m.thread, (r.get(m.thread) ?? 0) + 1)
    return r
  }, [messages])

  // Seen: whatever is loaded while this panel is on screen counts as read.
  useEffect(() => {
    const last = q.data?.last ?? -1
    if (last >= 0 && !document.hidden) markSeen(room, last)
  }, [q.data?.last, room])

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    nearBottom.current = true
    setPill(false)
  }, [])

  const jump = useCallback((i: number) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-i="${i}"]`)
    if (!el) return false
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setHl(i)
    window.setTimeout(() => setHl(h => (h === i ? null : h)), 2500)
    return true
  }, [])

  // Follow new messages when you're at the bottom; otherwise offer a pill.
  const highlight = params.get('highlight')
  useLayoutEffect(() => {
    if (!q.data) return
    const n = messages.length
    if (seenCount.current < 0) {
      seenCount.current = n
      if (highlight == null) toBottom()
      return
    }
    if (n === seenCount.current && !q.data.thinking) return
    const added = messages.slice(seenCount.current)
    seenCount.current = n
    if (forceBottom.current || nearBottom.current || added.some(m => isMe(m.who))) { forceBottom.current = false; toBottom() }
    else if (added.length) setPill(true)
  }, [messages, q.data, highlight, isMe, toBottom])

  // ?highlight=<i> (search, notifications): jump once the messages are in.
  useEffect(() => {
    if (highlight == null || !q.data) return
    const i = Number(highlight)
    requestAnimationFrame(() => {
      if (!jump(i)) { ui.toast('That message is further back than this room keeps on screen', 'bad'); toBottom() }
    })
    setParams(p => { p.delete('highlight'); return p }, { replace: true })
  }, [highlight, q.data, jump, setParams, toBottom, ui])

  // Focus the box on desktop when the room opens.
  useEffect(() => {
    if (writable && highlight == null && window.matchMedia?.('(pointer: fine)').matches) composer.current?.focus()
  }, [])

  const send = useCallback(async (text: string, rt: ChatMsg | null) => {
    setLastSent(text)
    setReplyTo(null)
    try {
      await api.post('/api/chat', { room, text, reply_to: rt ? rt.i : null })
      forceBottom.current = true
      q.refetch()
      return true
    } catch (e) {
      ui.toast((e as Error).message, 'bad')
      return false
    }
  }, [room, q, ui])

  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    if (nearBottom.current && pill) setPill(false)
  }

  const inProject = loc.pathname.startsWith('/projects/')
  const p = info.project
  const typingWho = info.kind === 'dm' ? `${info.name} is typing` : 'The team is replying'

  return (
    <div className={cx('flex min-h-0 flex-col bg-canvas', className ?? 'h-full')}>
      {/* Header */}
      <div className="flex min-h-14 items-center gap-3 border-b border-line bg-surface px-3 py-2 sm:px-4">
        {onBack && <IconButton label="All rooms" className="md:hidden" onClick={onBack}><ArrowLeft className="size-4" /></IconButton>}
        <RoomAvatar info={info} size={34} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14.5px] font-semibold tracking-tight">{info.kind === 'project' ? `# ${info.name}` : info.name}</div>
          {info.sub && <div className="truncate text-[12px] text-muted">{info.sub}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {info.kind === 'project' && !!p?.members?.length && (
            <div className="mr-1 hidden -space-x-1.5 lg:flex" title={p.members.map(name).join(', ')}>
              {p.members.slice(0, 4).map(m => <Avatar key={m} name={name(m)} size={24} className="ring-2 ring-surface" />)}
              {p.members.length > 4 && <span className="flex size-6 items-center justify-center rounded-full bg-sunken text-[10.5px] font-semibold text-muted ring-2 ring-surface">+{p.members.length - 4}</span>}
            </div>
          )}
          {info.kind === 'project' && p && !inProject && (
            <HeaderBtn icon={<FolderKanban className="size-3.5" />} label="Project" onClick={() => nav(`/projects/${p.id}`)} />
          )}
          {info.kind === 'project' && p && can('task') && (
            <HeaderBtn icon={<Plus className="size-3.5" />} label="Task" onClick={() => ui.newTask({ project: p.id })} />
          )}
          {info.kind === 'dm' && can('task') && (
            <HeaderBtn icon={<Plus className="size-3.5" />} label="Task" onClick={() => ui.newTask({ owner: room })} />
          )}
          {info.kind === 'dm' && (
            <HeaderBtn icon={<User className="size-3.5" />} label="Profile" onClick={() => nav(`/people?id=${encodeURIComponent(room)}`)} />
          )}
        </div>
      </div>

      {/* Messages */}
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-label={`Messages in ${info.name}`}
          className="h-full overflow-y-auto overscroll-contain px-3 py-4 sm:px-5">
          {q.isPending ? <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
            : q.isError && !q.data ? <div className="mx-auto max-w-md py-8"><ErrorNote error={q.error} /></div>
            : !messages.length ? (
              <Empty icon={info.kind === 'project' ? <Hash /> : <MessagesSquare />} title="No messages yet">
                {info.kind === 'back' ? 'When teammates hand work to each other outside a project, it shows up here.'
                  : info.kind === 'team' ? 'Announcements for everyone. Try “@all give status”.'
                  : info.kind === 'project' ? `Only people on ${p?.name ?? 'this project'} get these messages. Try “@all give status”.`
                  : `Say hi to ${info.name} — give an instruction or ask a question.`}
              </Empty>
            ) : (
              <div className="mx-auto max-w-[860px]">
                {messages.map((m, n) => {
                  const prev = messages[n - 1]
                  const newDay = !prev || new Date(prev.ts * 1000).toDateString() !== new Date(m.ts * 1000).toDateString()
                  const grouped = !newDay && !!prev && prev.who === m.who && prev.kind !== 'system' && m.kind !== 'system'
                    && m.ts - prev.ts < 300 && !m.reply_quote
                  return (
                    <Fragment key={m.i}>
                      {newDay && (
                        <div className="my-4 flex items-center gap-3 text-[11.5px] font-medium text-faint" role="separator">
                          <span className="h-px flex-1 bg-line" />{dayLabel(m.ts)}<span className="h-px flex-1 bg-line" />
                        </div>
                      )}
                      <MessageRow m={m} grouped={grouped} mine={isMe(m.who)} hl={hl === m.i}
                        who={isMe(m.who) ? 'You' : name(m.who)}
                        avatarName={isMe(m.who) ? (state.me?.name ?? 'You') : name(m.who)}
                        human={human} onTask={ui.openTask}
                        replies={replies.get(m.i) ?? 0} onThread={() => setThread(m.i)}
                        onReply={writable && m.kind !== 'system' ? () => setReplyTo(m) : undefined}
                        onQuote={() => { if (m.reply_to != null && !jump(m.reply_to)) ui.toast('That message is further back', 'bad') }}
                        footer={<>
                          {m.kind === 'ask' && m.ask_id && <AskFooter id={m.ask_id} ask={asks.get(m.ask_id)} human={human} />}
                          {isModelError(m) && ((lastSent && writable) || (/model/.test(m.text) && can('admin'))) && (
                            <div className="mt-2 flex flex-wrap gap-2">
                              {lastSent && writable && <Button size="sm" icon={<RotateCw className="size-3.5" />} onClick={() => send(lastSent, null)}>Try again</Button>}
                              {/model/.test(m.text) && can('admin') && <Button size="sm" icon={<Wrench className="size-3.5" />} onClick={() => nav('/settings/models')}>Fix the model</Button>}
                            </div>
                          )}
                        </>} />
                    </Fragment>
                  )
                })}
                {!!q.data?.thinking && (
                  <div className="mt-3 flex items-center gap-2 pl-10 text-[12.5px] text-muted" aria-live="polite">
                    <span className="flex gap-0.5">
                      {[0, 1, 2].map(d => <span key={d} className="size-1.5 animate-bounce rounded-full bg-faint" style={{ animationDelay: `${d * 150}ms` }} />)}
                    </span>
                    {typingWho}
                  </div>
                )}
                {q.isError && q.data && <p className="mt-3 text-center text-[12px] text-bad">Can't refresh messages: {(q.error as Error).message}</p>}
              </div>
            )}
        </div>
        {pill && (
          <button type="button" onClick={() => toBottom(true)}
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-[12.5px] font-medium text-accent-ink shadow-pop">
            <ArrowDown className="size-3.5" /> New messages
          </button>
        )}
      </div>

      {/* Composer */}
      {writable ? (
        <Composer ref={composer} room={room} info={info} replyTo={replyTo} onCancelReply={() => setReplyTo(null)}
          onSend={send} human={human} isMe={isMe} />
      ) : (
        <div className="flex items-center gap-2 border-t border-line bg-surface px-4 py-3.5 text-[13px] text-muted">
          <Lock className="size-4 shrink-0" />
          {info.kind === 'back' ? 'Read-only — message a person or a project room to join in.' : "You can read this room; writing here isn't part of your role."}
        </div>
      )}

      <ThreadDrawer room={room} roomName={info.kind === 'project' ? `# ${info.name}` : info.name} root={thread} writable={writable} onClose={() => setThread(null)} />
    </div>
  )
}

function HeaderBtn({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <Button size="sm" variant="secondary" icon={icon} onClick={onClick} aria-label={label} title={label}>
      <span className="hidden sm:inline">{label}</span>
    </Button>
  )
}

function MessageRow({ m, grouped, mine, hl, who, avatarName, human, onTask, replies, onThread, onReply, onQuote, footer }: {
  m: ChatMsg; grouped: boolean; mine: boolean; hl: boolean; who: string; avatarName: string
  human: (s: string) => string; onTask: (id: string) => void
  replies: number; onThread: () => void; onReply?: () => void; onQuote: () => void; footer: ReactNode
}) {
  const sys = m.kind === 'system'
  const via = m.via && m.via !== 'console' ? <Badge className="!py-0 text-[10.5px]">via {m.via}</Badge> : null
  const thread = replies > 0 && (
    <button type="button" onClick={onThread} className="mt-1 inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline">
      <MessageSquare className="size-3.5" /> {replies} {replies === 1 ? 'reply' : 'replies'} — open thread
    </button>
  )

  if (sys) {
    return (
      <div data-i={m.i} className="my-3 flex justify-center">
        <div className={cx('max-w-[92%] rounded-xl border border-line bg-surface px-3.5 py-2 text-[13px] text-muted shadow-card transition sm:max-w-[80%]',
          hl && 'ring-3 ring-warn')}>
          <Markdown text={m.text} human={human} onTask={onTask} />
          <div className="mt-1 flex items-center justify-center gap-1.5 text-[11px] text-faint">{timeOf(m.ts)}{via}</div>
          {footer}
        </div>
      </div>
    )
  }

  const err = isModelError(m)
  const bubble = cx('relative rounded-2xl px-3.5 py-2 text-[14px] leading-relaxed transition',
    mine ? 'rounded-tr-md bg-accent-soft text-ink' : 'rounded-tl-md border bg-surface shadow-card',
    !mine && (m.kind === 'ask' ? 'border-warn/50' : err ? 'border-bad/40 bg-bad-soft' : m.kind === 'internal' ? 'border-dashed border-line-strong' : 'border-line'),
    hl && 'ring-3 ring-warn')

  return (
    <div data-i={m.i} className={cx('group flex gap-2.5', mine && 'flex-row-reverse', grouped ? 'mt-1' : 'mt-4')}>
      <div className="w-8 shrink-0">{!grouped && <Avatar name={avatarName} size={32} />}</div>
      <div className={cx('flex min-w-0 max-w-[min(640px,calc(100%-42px))] flex-col', mine ? 'items-end' : 'items-start')}>
        {!grouped && (
          <div className={cx('mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted', mine && 'flex-row-reverse')}>
            <span className="font-medium text-ink">{who}</span>
            {m.kind === 'internal' && <span className="text-faint">to the team</span>}
            {m.kind === 'ask' && <Badge tone="warn" className="!py-0 text-[10.5px]">Needs approval</Badge>}
            <span className="text-faint">{timeOf(m.ts)}</span>
            {via}
          </div>
        )}
        <div className={cx('flex items-start gap-1', mine && 'flex-row-reverse')}>
          <div className={bubble} title={grouped ? timeOf(m.ts) : undefined}>
            {m.reply_quote && (
              <button type="button" onClick={onQuote} title="Show the message it answers"
                className="mb-1.5 flex w-full items-start gap-1.5 rounded-lg border-l-2 border-accent bg-sunken/70 px-2 py-1 text-left text-[12.5px] text-muted hover:text-ink">
                <CornerUpLeft className="mt-0.5 size-3 shrink-0" />
                <span className="line-clamp-2">{human(m.reply_quote)}</span>
              </button>
            )}
            {mine
              ? <div className="break-words whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</div>
              : <Markdown text={m.text} human={human} onTask={onTask} />}
            {grouped && via && <div className="mt-1">{via}</div>}
            {footer}
          </div>
          {onReply && (
            <IconButton label="Reply" onClick={onReply}
              className="size-7 shrink-0 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100">
              <CornerUpLeft className="size-3.5" />
            </IconButton>
          )}
        </div>
        {thread}
      </div>
    </div>
  )
}

/** Preview text for a room's last message (room list). */
export function previewOf(last: ChatMsg | null | undefined, info: RoomInfo, isMe: (w: string) => boolean,
  name: (id: string) => string, human: (s: string) => string): string {
  if (!last) return info.sub
  const who = isMe(last.who) ? 'You: ' : info.kind === 'dm' ? '' : `${name(last.who)}: `
  return who + human(plainLine(last.text))
}
