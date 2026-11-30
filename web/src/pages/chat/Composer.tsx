// Message box: drafts per room, @mention picker, reply bar, suggestion chips (they only fill the box).
import { CornerUpLeft, Send, X } from 'lucide-react'
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { useSession } from '@/lib/session'
import { Avatar, cx, IconButton } from '@/components/ui'
import { plainLine } from './Markdown'
import { type ChatMsg, type RoomInfo, readLS, writeLS } from './chat-lib'

interface Pick { id: string; name: string; role?: string }
export interface ComposerHandle { focus: () => void }

export const Composer = forwardRef<ComposerHandle, {
  room: string; info: RoomInfo; replyTo: ChatMsg | null; onCancelReply: () => void
  onSend: (text: string, replyTo: ChatMsg | null) => Promise<boolean>
  human: (s: string) => string; isMe: (w: string) => boolean
}>(function Composer({ room, info, replyTo, onCancelReply, onSend, human, isMe }, ref) {
  const { state, name } = useSession()
  const draftKey = 'jm:draft:' + room
  const [text, setTextState] = useState(() => readLS(draftKey) ?? '')
  const box = useRef<HTMLTextAreaElement>(null)
  const [pick, setPick] = useState<{ list: Pick[]; sel: number; at: number } | null>(null)
  const [sending, setSending] = useState(false)

  useImperativeHandle(ref, () => ({ focus: () => box.current?.focus() }), [])
  // Switching rooms loads that room's draft.
  useEffect(() => { setTextState(readLS(draftKey) ?? ''); setPick(null) }, [draftKey])
  const setText = (v: string) => { setTextState(v); writeLS(draftKey, v) }

  // Grow with the text, up to a limit.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 180) + 'px'
  }, [text])

  useEffect(() => { if (replyTo) box.current?.focus() }, [replyTo])

  const candidates = (): Pick[] => {
    const members = state.members ?? []
    const people = info.kind === 'project'
      ? members.filter(m => info.project?.members?.includes(m.id))
      : members.filter(m => !m.assistant)
    const depts = info.kind === 'team'
      ? ((state.departments as { id: string; name: string }[] | undefined) ?? []).map(d => ({ id: d.id, name: d.name, role: 'department' }))
      : []
    return [{ id: 'all', name: info.kind === 'project' ? 'Everyone on this project' : 'Everyone' },
      ...people.map(m => ({ id: m.id, name: m.name, role: m.title || m.role })), ...depts]
  }

  const updatePicker = (value: string, caret: number, keepSel = false) => {
    const upto = value.slice(0, caret)
    const m = /(^|\s)@([\w-]*)$/.exec(upto)
    if (!m) return setPick(null)
    const q = m[2].toLowerCase()
    const list = candidates().filter(x => !q || x.id.startsWith(q) || x.name.toLowerCase().split(/\s+/).some(w => w.startsWith(q))).slice(0, 8)
    if (!list.length) return setPick(null)
    setPick(p => ({ list, at: upto.length - m[2].length - 1, sel: keepSel && p ? Math.min(p.sel, list.length - 1) : 0 }))
  }

  const choose = (x: Pick) => {
    const el = box.current
    if (!el || !pick) return
    const before = text.slice(0, pick.at) + '@' + x.id + ' '
    const next = before + text.slice(el.selectionStart)
    setText(next)
    setPick(null)
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(before.length, before.length) })
  }

  const send = async () => {
    const t = text.trim()
    if (!t || sending) return
    setSending(true)
    setText('')
    setPick(null)
    const ok = await onSend(t, replyTo)
    if (!ok) setText(t)
    setSending(false)
    box.current?.focus()
  }

  const chips = info.kind === 'team' ? ['@all give status', '/status', '/board', '/report']
    : info.kind === 'project' ? ['@all give status', "@all what's the plan for this week?", "What's blocking this project?"]
    : ['What are you working on?', "What's blocking you?", '/log ' + room]

  const placeholder = info.kind === 'team' ? 'Message the whole company — @all give status · @name … · /help'
    : info.kind === 'project' ? `Message ${info.name} — no @ goes to the lead · @all = everyone on this project`
    : `Message ${info.name} — instructions, corrections, questions…`

  return (
    <div className="relative border-t border-line bg-surface px-3 pt-2 pb-3 sm:px-4">
      {pick && (
        <div role="listbox" aria-label="Mention someone"
          className="absolute bottom-full left-3 z-20 mb-1 max-h-64 w-72 max-w-[calc(100%-24px)] overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-pop sm:left-4">
          {pick.list.map((x, i) => (
            <div key={x.id} role="option" aria-selected={i === pick.sel}
              onMouseDown={e => { e.preventDefault(); choose(x) }}
              className={cx('flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px]', i === pick.sel ? 'bg-accent-soft' : 'hover:bg-sunken')}>
              {x.id === 'all'
                ? <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink text-[11px] font-bold text-surface">@</span>
                : <Avatar name={x.name} size={24} />}
              <span className="truncate font-medium">{x.name}</span>
              <span className="ml-auto shrink-0 truncate text-[11.5px] text-faint">@{x.id}{x.role ? ` · ${x.role}` : ''}</span>
            </div>
          ))}
        </div>
      )}

      {replyTo && (
        <div className="mb-2 flex items-center gap-2 rounded-lg bg-sunken px-2.5 py-1.5 text-[12.5px]">
          <CornerUpLeft className="size-3.5 shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate text-muted">
            Replying to <b className="font-medium text-ink">{isMe(replyTo.who) ? 'yourself' : name(replyTo.who)}</b>: {human(plainLine(replyTo.text)).slice(0, 90)}
          </span>
          <IconButton label="Cancel reply" className="size-6" onClick={onCancelReply}><X className="size-3.5" /></IconButton>
        </div>
      )}

      <div className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
        {chips.map(c => (
          <button key={c} type="button" title="Put in the message box"
            onClick={() => { setText(c); box.current?.focus() }}
            className="h-6 shrink-0 rounded-full border border-line bg-surface px-2.5 text-[12px] text-muted transition hover:border-line-strong hover:text-ink">
            {c}
          </button>
        ))}
      </div>

      <div className="flex items-end gap-2 rounded-xl border border-line bg-surface p-1.5 transition focus-within:border-accent focus-within:ring-3 focus-within:ring-accent-soft">
        <textarea ref={box} rows={1} value={text} aria-label="Message" placeholder={placeholder}
          className="max-h-[180px] min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-[14px] leading-relaxed text-ink placeholder:text-faint focus:outline-none"
          onChange={e => { setText(e.target.value); updatePicker(e.target.value, e.target.selectionStart) }}
          onClick={e => updatePicker(text, e.currentTarget.selectionStart, true)}
          onBlur={() => window.setTimeout(() => setPick(null), 150)}
          onKeyDown={e => {
            if (pick) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setPick({ ...pick, sel: (pick.sel + 1) % pick.list.length }); return }
              if (e.key === 'ArrowUp') { e.preventDefault(); setPick({ ...pick, sel: (pick.sel - 1 + pick.list.length) % pick.list.length }); return }
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(pick.list[pick.sel]); return }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPick(null); return }
            }
            if (e.key === 'Escape' && replyTo) { e.preventDefault(); e.stopPropagation(); onCancelReply(); return }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
          }} />
        <button type="button" onClick={send} disabled={!text.trim() || sending} aria-label="Send" title="Send (Enter)"
          className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-ink transition hover:brightness-110 disabled:opacity-40">
          <Send className="size-4" />
        </button>
      </div>
      <p className="mt-1.5 hidden text-[11.5px] text-faint sm:block">Enter to send · Shift+Enter for a new line · @ to mention</p>
    </div>
  )
})
