import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Crown, Plus, UserMinus, Users } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Member } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, Card, CardHeader, Dialog, Empty } from '@/components/ui'
import { errMsg, type ProjectDetail } from './shared'

export function TeamTab({ p }: { p: ProjectDetail }) {
  const { can } = useSession()
  if (!can('admin')) {
    return (
      <Card>
        <CardHeader icon={<Users />} title={`On ${p.name}`} action={<Badge>{p.people.length}</Badge>} />
        {p.people.length === 0 ? <Empty icon={<Users />} title="Nobody on this project yet" /> : (
          <ul className="divide-y divide-line border-t border-line">
            {p.people.map(x => (
              <li key={x.id} className="flex items-center gap-3 px-5 py-3">
                <Avatar name={x.name} size={30} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium">{x.name}</div>
                  <div className="truncate text-[12px] text-muted">{x.role}</div>
                </div>
                {x.lead && <Badge tone="info">Lead</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    )
  }
  return <TeamEditor p={p} />
}

function TeamEditor({ p }: { p: ProjectDetail }) {
  const { state, name } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const [removing, setRemoving] = useState<Member | null>(null)
  const all = state.members ?? []
  const on = all.filter(m => p.members.includes(m.id))
  const off = all.filter(m => !p.members.includes(m.id))
  const projName = (id: string) => state.projects?.find(x => x.id === id)?.name ?? id

  const members = useMutation({
    mutationFn: (v: { members: string[]; msg: string }) => api.post('/api/project/members', { id: p.id, members: v.members }),
    onSuccess: (_, v) => { ui.toast(v.msg); setRemoving(null); qc.invalidateQueries() },
    onError: e => ui.toast(errMsg(e), 'bad'),
  })
  const lead = useMutation({
    mutationFn: (mid: string) => api.post('/api/projects', { id: p.id, lead: mid }),
    onSuccess: (_, mid) => { ui.toast(`${name(mid)} leads ${p.name}`); qc.invalidateQueries() },
    onError: e => ui.toast(errMsg(e), 'bad'),
  })
  const busy = members.isPending || lead.isPending

  const row = (m: Member, isOn: boolean) => {
    const other = ((m.projects as string[] | undefined) ?? []).filter(x => x !== p.id)
    return (
      <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
        <Avatar name={m.name} size={30} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[13.5px] font-medium">{m.name}</span>
            {m.id === p.lead && <Badge tone="info">Lead</Badge>}
            {!!m.manager && <Badge>Manager</Badge>}
          </div>
          <div className="truncate text-[12px] text-muted">{m.role}{other.length > 0 && ` · on ${other.map(projName).join(', ')}`}</div>
        </div>
        <div className="flex shrink-0 gap-1.5">
          {isOn ? <>
            {m.id !== p.lead && <Button size="sm" variant="ghost" icon={<Crown className="size-3.5" />} disabled={busy}
              loading={lead.isPending && lead.variables === m.id} onClick={() => lead.mutate(m.id)}>Make lead</Button>}
            <Button size="sm" icon={<UserMinus className="size-3.5" />} disabled={busy} onClick={() => setRemoving(m)}>Remove</Button>
          </> : (
            <Button size="sm" icon={<Plus className="size-3.5" />} disabled={busy}
              onClick={() => members.mutate({ members: [...p.members, m.id], msg: `${m.name} joined ${p.name}` })}>Add</Button>
          )}
        </div>
      </li>
    )
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card className="self-start">
        <CardHeader icon={<Users />} title={`On ${p.name}`} action={<Badge>{on.length}</Badge>} />
        {on.length === 0 ? <p className="px-5 pb-4 text-[13px] text-muted">Nobody yet — add people from the company list.</p>
          : <ul className="divide-y divide-line border-t border-line">{on.map(m => row(m, true))}</ul>}
      </Card>
      <Card className="self-start">
        <CardHeader icon={<Plus />} title="Add from the company"
          action={off.length > 1 && <Button size="sm" variant="ghost" disabled={busy}
            onClick={() => members.mutate({ members: all.map(m => m.id), msg: 'Everyone added' })}>Add all</Button>} />
        {off.length === 0 ? <p className="px-5 pb-4 text-[13px] text-muted">Everyone is on this project.</p>
          : <ul className="divide-y divide-line border-t border-line">{off.map(m => row(m, false))}</ul>}
        <p className="border-t border-line px-5 py-3 text-[12px] text-muted">
          People can be on several projects. They get this project's room, tasks and context. New people are added on the{' '}
          <Link to="/people" className="text-accent hover:underline">People</Link> page.
        </p>
      </Card>

      <Dialog open={!!removing} onClose={() => setRemoving(null)} title={`Remove ${removing?.name ?? ''} from ${p.name}?`}
        footer={<><Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="danger" loading={members.isPending}
            onClick={() => removing && members.mutate({ members: p.members.filter(x => x !== removing.id), msg: `${removing.name} left ${p.name}` })}>Remove</Button></>}>
        <p className="text-[13.5px] leading-relaxed">
          They lose this project's room and context. Their existing tasks stay on the board.
          {removing?.id === p.lead && ' They are the lead, so the project will have no lead until you pick one.'}
        </p>
      </Dialog>
    </div>
  )
}
