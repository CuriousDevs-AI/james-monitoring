// A reply thread: the root message and every answer to it, with a reply box.
import { useMutation, useQuery } from '@tanstack/react-query'
import { Send } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Button, cx, Drawer, ErrorNote, Spinner, Textarea } from '@/components/ui'
import { Markdown } from './Markdown'
import { type ChatMsg, humanIdsFn, isMeFn } from './chat-lib'

export function ThreadDrawer({ room, roomName, root, writable, onClose }:
  { room: string; roomName: string; root: number | null; writable: boolean; onClose: () => void }) {
  const { state, name } = useSession()
  const ui = useUI()
  const isMe = isMeFn(state)
  const human = humanIdsFn(state, name)
  const [text, setText] = useState('')
  const q = useQuery({
    queryKey: ['chat-thread', room, root],
    queryFn: () => api.get<{ messages: ChatMsg[] }>('/api/thread', { room, root: root ?? -1 }),
    enabled: root !== null,
    refetchInterval: 1500,
  })
  const send = useMutation({
    mutationFn: (t: string) => api.post('/api/chat', { room, text: t, reply_to: root }),
    onSuccess: () => { ui.toast('Sent in the thread'); q.refetch() },
    onError: (e, t) => { setText(t); ui.toast((e as Error).message, 'bad') },
  })
  const submit = () => { const t = text.trim(); if (!t) return; setText(''); send.mutate(t) }
  const who = (m: ChatMsg) => isMe(m.who) ? 'You' : name(m.who)

  return (
    <Drawer open={root !== null} onClose={onClose} title="Thread" sub={roomName}
      footer={writable ? (
        <div className="w-full space-y-2">
          <Textarea rows={2} value={text} placeholder="Reply in this thread…" aria-label="Reply in thread"
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() } }} />
          <div className="flex items-center gap-3">
            <span className="flex-1 text-[12px] text-muted">Everyone in the room sees it; the people answering stay in this thread.</span>
            <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} loading={send.isPending} onClick={submit}>Reply</Button>
          </div>
        </div>
      ) : undefined}>
      {q.isPending ? <div className="flex justify-center py-10"><Spinner /></div>
        : q.isError ? <ErrorNote error={q.error} />
        : (
          <ul className="space-y-1">
            {q.data.messages.map((m, n) => (
              <li key={m.i} className={cx('flex gap-3 rounded-xl px-3 py-2.5', n === 0 && 'mb-2 bg-sunken')}>
                <Avatar name={isMe(m.who) ? (state.me?.name ?? 'You') : name(m.who)} size={28} />
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] text-muted">
                    <span className="font-medium text-ink">{who(m)}</span> · {new Date(m.ts * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  </div>
                  <Markdown text={m.text} human={human} onTask={ui.openTask} className="mt-0.5 text-[13.5px] leading-relaxed" />
                </div>
              </li>
            ))}
            {q.data.messages.length <= 1 && <li className="px-3 py-4 text-[13px] text-muted">No replies yet.</li>}
          </ul>
        )}
    </Drawer>
  )
}
