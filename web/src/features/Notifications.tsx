import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle, AlertTriangle, AtSign, Bell, BellRing, Bot, CheckCheck, Eye, FileText, Inbox, Moon, Reply, ShieldCheck,
} from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { ago } from '@/lib/format'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, cx, Drawer, Empty, ErrorNote, Spinner } from '@/components/ui'
import { openLink, type Link } from '@/features/palette/links'

interface Notif {
  id: string; kind: string; tone?: string; title: string; detail?: string; ts?: number; read: boolean; link?: Link
}
interface NotifData { unread: number; items: Notif[]; quiet?: boolean; quiet_hours?: string[] }

const KIND_ICON: Record<string, ReactNode> = {
  approval: <ShieldCheck />, review: <Eye />, blocked: <AlertTriangle />, mention: <AtSign />, reply: <Reply />,
  model: <Bot />, system: <AlertCircle />, report: <FileText />, alert: <BellRing />,
}
const TONE_CLASS: Record<string, string> = {
  danger: 'bg-bad-soft text-bad', bad: 'bg-bad-soft text-bad',
  warning: 'bg-warn-soft text-warn', warn: 'bg-warn-soft text-warn',
  success: 'bg-ok-soft text-ok', ok: 'bg-ok-soft text-ok',
  info: 'bg-info-soft text-info', accent: 'bg-accent-soft text-accent',
}

export function NotificationsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const ui = useUI()
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<NotifData>('/api/notifications') })
  const refetch = q.refetch
  useEffect(() => { if (open) refetch() }, [open, refetch])

  const read = useMutation({
    mutationFn: (body: { all: true } | { ids: string[] }) => api.post<NotifData>('/api/notifications/read', body),
    onSuccess: d => { if (d && Array.isArray(d.items)) qc.setQueryData(['notifications'], d); qc.invalidateQueries({ queryKey: ['notifications'] }) },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })

  const d = q.data
  const click = (n: Notif) => {
    if (!n.read) read.mutate({ ids: [n.id] })
    onClose()
    openLink(n.link, ui.openTask)
  }

  return (
    <Drawer open={open} onClose={onClose} width={440} title="Notifications"
      sub={d ? (d.unread ? `${d.unread} unread` : 'All caught up') : undefined}>
      {q.isPending ? <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
        : q.isError ? <ErrorNote error={q.error} />
        : (
          <div className="space-y-3">
            {(d!.quiet || d!.unread > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                {d!.quiet && (
                  <Badge tone="info" className="!whitespace-normal">
                    <Moon className="size-3" />
                    Quiet hours{d!.quiet_hours?.length ? ` (${d!.quiet_hours.join('–')})` : ''} — phone pings are silent
                  </Badge>
                )}
                <span className="flex-1" />
                {d!.unread > 0 && (
                  <Button size="sm" variant="secondary" icon={<CheckCheck className="size-3.5" />} loading={read.isPending && 'all' in (read.variables ?? {})}
                    onClick={() => read.mutate({ all: true })}>
                    Mark all read
                  </Button>
                )}
              </div>
            )}
            {d!.items.length === 0 ? (
              <Empty icon={<Bell />} title="Nothing new">Approvals, reviews, mentions, replies, alerts and problems show up here.</Empty>
            ) : (
              <ul className="-mx-2">
                {d!.items.map(n => (
                  <li key={n.id}>
                    <button type="button" onClick={() => click(n)}
                      className={cx('flex w-full items-start gap-3 rounded-xl px-2 py-2.5 text-left transition hover:bg-sunken focus-visible:bg-sunken focus-visible:outline-none',
                        !n.read && 'bg-accent-soft/40')}>
                      <span className={cx('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4',
                        TONE_CLASS[n.tone ?? ''] ?? 'bg-sunken text-muted')}>
                        {KIND_ICON[n.kind] ?? <Inbox />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cx('block text-[13.5px] leading-snug', n.read ? 'text-ink' : 'font-semibold text-ink')}>{n.title}</span>
                        {n.detail && <span className="mt-0.5 line-clamp-2 block text-[12.5px] text-muted">{n.detail}</span>}
                        {n.ts ? (
                          <span className="mt-0.5 block text-[11.5px] text-faint" title={new Date(n.ts * 1000).toLocaleString()}>{ago(n.ts)}</span>
                        ) : null}
                      </span>
                      {!n.read && <span className="mt-2 size-2 shrink-0 rounded-full bg-accent" aria-label="Unread" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
    </Drawer>
  )
}
