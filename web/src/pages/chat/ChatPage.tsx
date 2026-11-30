import { useQuery, useQueryClient } from '@tanstack/react-query'
import { MessagesSquare } from 'lucide-react'
import { useEffect, useMemo, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { cx, Empty } from '@/components/ui'
import { ChatPanel, previewOf, RoomAvatar } from './ChatPanel'
import { type RoomPreview, humanIdsFn, isMeFn, roomInfo, roomOf, unreadOf, useSeenTick } from './chat-lib'

export default function ChatPage() {
  const { state, pulse, can, name } = useSession()
  const { room: param } = useParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  useSeenTick()

  const members = state.members ?? []
  const projectRooms = (state.projects ?? []).filter(p => p.status !== 'done').map(roomOf)
  const dms = can('admin') ? members.map(m => m.id) : []   // the founder's (and admins') 1:1s
  const rooms = [...projectRooms, 'team', 'backchannel', ...dms]
  const selected = param && rooms.includes(param) ? param : null
  const current = selected ?? rooms[0] ?? 'team'

  const previewsQ = useQuery({ queryKey: ['rooms'], queryFn: () => api.get<RoomPreview[]>('/api/rooms') })
  // Keep previews fresh whenever any room gets a new message.
  const roomsKey = JSON.stringify(pulse?.rooms ?? {})
  useEffect(() => { qc.invalidateQueries({ queryKey: ['rooms'] }) }, [roomsKey, qc])
  const previews = useMemo(() => new Map((previewsQ.data ?? []).map(r => [r.room, r.last])), [previewsQ.data])

  const isMe = useMemo(() => isMeFn(state), [state])
  const human = useMemo(() => humanIdsFn(state, name), [state, name])
  const assistant = (id: string) => !!members.find(m => m.id === id)?.assistant

  const groups: [string, string[]][] = [
    ['Project rooms', projectRooms],
    ['Company', ['team', 'backchannel']],
    ['Direct messages', dms.filter(id => !assistant(id))],
    ['Private', dms.filter(assistant)],
  ]

  const open = (r: string) => nav(`/chat/${encodeURIComponent(r)}`)

  return (
    <div className="flex h-full min-h-0">
      {/* Room list — its own screen on phones */}
      <aside aria-label="Rooms"
        className={cx('min-h-0 w-full shrink-0 flex-col border-r border-line bg-surface md:flex md:w-[290px]', selected ? 'hidden' : 'flex')}>
        <div className="flex items-center gap-2 border-b border-line px-4 py-3.5">
          <h1 className="flex-1 text-[17px] font-semibold tracking-tight">Chat</h1>
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {groups.map(([title, ids]) => ids.length > 0 && (
            <Group key={title} title={title}>
              {ids.map(r => {
                const info = roomInfo(r, state, name)
                const unread = r === current ? 0 : unreadOf(r, pulse, isMe)
                const active = r === current
                return (
                  <button key={r} type="button" onClick={() => open(r)} aria-current={active ? 'page' : undefined}
                    className={cx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition',
                      active ? 'bg-accent-soft' : 'hover:bg-sunken')}>
                    <RoomAvatar info={info} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className={cx('block truncate text-[13.5px]', unread ? 'font-semibold text-ink' : 'font-medium')}>
                        {info.kind === 'project' ? `# ${info.name}` : info.name}
                      </span>
                      <span className={cx('block truncate text-[12px]', unread ? 'text-ink' : 'text-muted')}>
                        {previewOf(previews.get(r), info, isMe, name, human)}
                      </span>
                    </span>
                    {unread > 0 && (
                      <span className="min-w-5 shrink-0 rounded-full bg-accent px-1.5 text-center text-[11px] font-semibold text-accent-ink tabular-nums"
                        aria-label={`${unread} unread`}>{unread > 99 ? '99+' : unread}</span>
                    )}
                  </button>
                )
              })}
            </Group>
          ))}
          {!projectRooms.length && (
            <p className="px-3 pt-4 text-[12px] text-muted">Create a project to get a room for its team.</p>
          )}
        </nav>
      </aside>

      {/* Conversation */}
      <section className={cx('min-h-0 min-w-0 flex-1 flex-col', selected ? 'flex' : 'hidden md:flex')}>
        {rooms.length ? <ChatPanel room={current} className="h-full" onBack={() => nav('/chat')} />
          : <Empty icon={<MessagesSquare />} title="No rooms yet" />}
      </section>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-4 first:mt-3">
      <div className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">{title}</div>
      <div className="space-y-0.5">{children}</div>
    </div>
  )
}
