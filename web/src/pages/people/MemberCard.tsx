import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Hash, MessageSquare, Plus, UserMinus } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, Card, Dialog } from '@/components/ui'
import { DangerGhost, errText, modelLabel } from './common'

export interface TeamMember {
  id: string; name: string; role: string; manager: boolean; persona_lines: number; skill_files: number
  projects: string[]; has_token: boolean
}
interface MemberStatus { ok: boolean; username?: string; in_group?: boolean; manager?: boolean; reads_groups?: boolean; error?: string }

function TelegramStatus({ id }: { id: string }) {
  const q = useQuery({
    queryKey: ['member_status', id], staleTime: 60_000, retry: false,
    queryFn: () => api.post<MemberStatus>('/api/member_status', { id }),
  })
  if (q.isPending) return <Badge>Checking Telegram…</Badge>
  if (q.isError) return null
  const s = q.data
  if (!s.ok) return <Badge tone="bad">Bot token not working</Badge>
  return <>
    <Badge tone="accent">@{s.username}</Badge>
    <Badge tone={s.in_group ? 'ok' : 'bad'} dot>{s.in_group ? 'In the group' : 'Not in the group'}</Badge>
    {s.manager && <Badge tone={s.reads_groups ? 'ok' : 'warn'}>{s.reads_groups ? 'Reads the group' : 'Privacy on — send /setprivacy → Disable to @BotFather'}</Badge>}
  </>
}

export function MemberCard({ m, onProfile }: { m: TeamMember; onProfile: () => void }) {
  const { state, can, name } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const sm = state.members?.find(x => x.id === m.id)
  const paused = !!sm?.paused || (state.paused ?? []).includes(m.id)
  const manager = name(state.manager ?? '') || 'the manager'
  const remove = useMutation({
    mutationFn: () => api.post<{ tasks_moved?: string[] }>('/api/remove', { id: m.id }),
    onSuccess: r => {
      setConfirm(false)
      ui.toast(`Removed ${m.name}` + (r.tasks_moved?.length ? ` — ${r.tasks_moved.length} open task${r.tasks_moved.length > 1 ? 's' : ''} went to ${manager}` : ''))
      qc.invalidateQueries()
    },
    onError: e => ui.toast(errText(e), 'bad'),
  })

  return (
    <Card className="flex flex-col">
      <button type="button" onClick={onProfile} className="flex items-start gap-3 rounded-t-[var(--radius-card)] px-4 pt-4 pb-3 text-left transition hover:bg-raised/60 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
        <Avatar name={m.name} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[14.5px] font-semibold">{m.name}</span>
            {m.manager && <Badge tone="info">Manager</Badge>}
            {sm?.assistant && <Badge tone="info">Personal assistant</Badge>}
            {paused && <Badge tone="warn">Paused</Badge>}
          </div>
          <p className="mt-0.5 line-clamp-2 text-[13px] text-muted">{m.role}</p>
        </div>
      </button>
      <div className="flex flex-1 flex-col gap-2 px-4 pb-3">
        <div className="flex flex-wrap gap-1.5">
          {sm?.model && <Badge tone={sm.own_model ? 'info' : 'neutral'}>{modelLabel(sm.model)}</Badge>}
          <Badge>{m.persona_lines ? `Persona · ${m.persona_lines} lines` : 'No persona'}</Badge>
          {!!m.skill_files && <Badge>{m.skill_files} skill files</Badge>}
        </div>
        {m.projects.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {m.projects.map(pid => (
              <button key={pid} type="button" onClick={() => nav(`/projects/${pid}`)}
                className="inline-flex items-center gap-0.5 rounded-full border border-line px-2 py-0.5 text-[11.5px] text-muted transition hover:border-line-strong hover:text-ink">
                <Hash className="size-3" />{state.projects?.find(p => p.id === pid)?.name ?? pid}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          {m.has_token ? (can('admin') ? <TelegramStatus id={m.id} /> : <Badge tone="accent">Telegram</Badge>) : <Badge>Console only</Badge>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-line px-3 py-2.5">
        {can('admin') && <Button size="sm" icon={<MessageSquare className="size-3.5" />} onClick={() => nav(`/chat/${m.id}`)}>Chat</Button>}
        <Button size="sm" onClick={onProfile}>Profile</Button>
        {can('task') && <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => ui.newTask({ owner: m.id })}>Task</Button>}
        <span className="flex-1" />
        {can('admin') && !m.manager && (
          <DangerGhost icon={<UserMinus className="size-3.5" />} onClick={() => setConfirm(true)}>Remove</DangerGhost>
        )}
      </div>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title={`Remove ${m.name}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirm(false)}>Keep {m.name}</Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove</Button>
        </>}>
        <p className="text-[14px]">
          {m.name} leaves the team. Their open tasks go to <b>{manager}</b> to hand out again.
        </p>
        <p className="mt-2 text-[13px] text-muted">Their persona, memory and work stay in the team repo history.</p>
      </Dialog>
    </Card>
  )
}
