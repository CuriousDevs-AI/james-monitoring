import { useQuery } from '@tanstack/react-query'
import { Bot, Building2, UserPlus, Users } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Badge, Button, Card, Empty, ErrorNote, PageHeader, Select, Spinner } from '@/components/ui'
import { AddPeopleDrawer } from './AddPeopleDrawer'
import { DepartmentsDrawer, type Department } from './DepartmentsDrawer'
import { MemberCard, type TeamMember } from './MemberCard'
import { MemberDrawer } from './MemberDrawer'

export default function PeoplePage() {
  const { state, can, name } = useSession()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const q = useQuery({ queryKey: ['team'], queryFn: () => api.get<{ members: TeamMember[] }>('/api/team') })
  const admin = can('admin')

  const memberId = params.get('id')
  const addOpen = admin && params.get('add') === '1'
  const deptsOpen = admin && params.get('departments') === '1'
  const want = params.get('dept') ?? ''
  const setParam = (k: string, v: string | null) => setParams(p => {
    const n = new URLSearchParams(p)
    if (v) n.set(k, v); else n.delete(k)
    return n
  }, { replace: k === 'dept' })

  const deps = (state.departments as Department[] | undefined) ?? []
  const depOf = (id: string) => (state.members?.find(m => m.id === id)?.department as string | undefined) ?? ''

  const header = (
    <PageHeader title="People"
      sub={q.data ? `${q.data.members.length} on the team · Telegram bots are optional — everyone can be reached in Chat.` : 'Your team'}
      actions={admin && <>
        <Button icon={<Building2 className="size-4" />} onClick={() => setParam('departments', '1')}>Departments</Button>
        <Button icon={<Bot className="size-4" />} onClick={() => nav('/studio')}>Hire from a template</Button>
        <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setParam('add', '1')}>Add people</Button>
      </>} />
  )

  let body
  if (q.isPending) body = <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
  else if (q.isError) body = <ErrorNote error={q.error} />
  else if (!q.data.members.length) {
    body = <Card><Empty icon={<Users />} title="No one on the team yet"
      action={admin && <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setParam('add', '1')}>Add people</Button>}>
      Add people from persona files, or hire someone from a template in the Agent Studio.</Empty></Card>
  } else {
    const members = q.data.members
    const card = (m: TeamMember) => <MemberCard key={m.id} m={m} onProfile={() => setParam('id', m.id)} />
    const grid = 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3'
    if (!deps.length) body = <div className={grid}>{members.map(card)}</div>
    else {
      const groups = [
        ...deps.map(d => [d, members.filter(m => depOf(m.id) === d.id)] as const),
        [{ id: '', name: 'No department' } as Department, members.filter(m => !depOf(m.id))] as const,
      ].filter(([d, l]) => l.length && (!want || d.id === want))
      body = <>
        <div className="mb-5 flex flex-wrap items-center gap-2">
          <div className="w-56"><Select aria-label="Department" value={want} onChange={e => setParam('dept', e.target.value || null)}>
            <option value="">Everyone</option>
            {deps.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select></div>
          {want && <Button size="sm" variant="ghost" onClick={() => setParam('dept', null)}>Show everyone</Button>}
        </div>
        {groups.length ? (
          <div className="space-y-8">
            {groups.map(([d, l]) => (
              <section key={d.id || '_none'}>
                <div className="mb-3 flex items-baseline gap-2">
                  <h2 className="text-[13px] font-semibold tracking-wide text-muted uppercase">{d.name}</h2>
                  <Badge>{l.length}</Badge>
                  {d.head && <span className="text-[12.5px] text-faint">head · {name(d.head)}</span>}
                </div>
                <div className={grid}>{l.map(card)}</div>
              </section>
            ))}
          </div>
        ) : <Card><Empty title="No one in this department yet" action={<Button size="sm" onClick={() => setParam('dept', null)}>Show everyone</Button>} /></Card>}
      </>
    }
  }

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      {header}
      {body}
      <MemberDrawer id={memberId} onClose={() => setParam('id', null)} />
      {admin && <>
        <AddPeopleDrawer open={addOpen} onClose={() => setParam('add', null)} />
        <DepartmentsDrawer open={deptsOpen} onClose={() => setParam('departments', null)} />
      </>}
    </div>
  )
}
