import { useQuery } from '@tanstack/react-query'
import { Bot, Building2, UserPlus, Users } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Button, Card, Empty, ErrorNote, PageHeader, Select, Spinner, Tabs } from '@/components/ui'
import { AddPeopleDrawer } from './AddPeopleDrawer'
import { DepartmentsDrawer, type Department } from './DepartmentsDrawer'
import { MemberCard, type PersonRow, type TeamMember } from './MemberCard'
import { MemberDrawer } from './MemberDrawer'

interface SignInUser { id: string; name: string; role: string; role_text?: string; has_link?: boolean }
type Kind = 'all' | 'ai' | 'human'
const ROLE_NAME: Record<string, string> = { owner: 'Founder', admin: 'Admin', member: 'Member', viewer: 'Viewer' }

export default function PeoplePage() {
  const { state, can } = useSession()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const q = useQuery({ queryKey: ['team'], queryFn: () => api.get<{ members: TeamMember[] }>('/api/team') })
  const isOwner = state.me?.role === 'owner'
  const users = useQuery({
    queryKey: ['users'], enabled: isOwner,
    queryFn: () => api.get<SignInUser[]>('/api/users'),
  })
  const admin = can('admin')

  const memberId = params.get('id')
  const addOpen = admin && params.get('add') === '1'
  const deptsOpen = admin && params.get('departments') === '1'
  const kind = (['ai', 'human'].includes(params.get('kind') ?? '') ? params.get('kind') : 'all') as Kind
  const project = params.get('project') ?? ''
  const dept = params.get('dept') ?? ''
  const setParam = (k: string, v: string | null) => setParams(p => {
    const n = new URLSearchParams(p)
    if (v) n.set(k, v); else n.delete(k)
    return n
  }, { replace: ['dept', 'kind', 'project'].includes(k) })

  const deps = (state.departments as Department[] | undefined) ?? []
  const depOf = (id: string) => (state.members?.find(m => m.id === id)?.department as string | undefined) ?? ''
  const projects = state.projects ?? []

  const header = (
    <PageHeader title="People"
      sub="Humans and AI teammates. Open an AI teammate for persona, rules, model, permissions, memory and tasks."
      actions={admin && <>
        <Button icon={<Building2 className="size-4" />} onClick={() => setParam('departments', '1')}>Departments</Button>
        <Button icon={<Bot className="size-4" />} onClick={() => nav('/studio')}>Hire from a template</Button>
        <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setParam('add', '1')}>Add people</Button>
      </>} />
  )

  // Humans: the founder, then (for the founder) everyone with a sign-in link.
  const humans: PersonRow[] = []
  if (state.owner) humans.push({ key: 'h:owner', kind: 'human', name: state.owner, role: 'Founder', projects: [], tag: isOwner ? 'You' : undefined })
  for (const u of users.data ?? []) {
    if (u.role === 'owner' && u.name === state.owner) continue
    humans.push({ key: `h:${u.id}`, kind: 'human', name: u.name, role: ROLE_NAME[u.role] ?? u.role, projects: [],
      tag: state.me?.id === u.id ? 'You' : undefined })
  }
  const ais: PersonRow[] = (q.data?.members ?? []).map(m => ({
    key: `a:${m.id}`, kind: 'ai', name: m.name, role: m.role, projects: m.projects ?? [], live: m.live,
    tag: m.manager ? 'Manager' : undefined, onOpen: () => setParam('id', m.id),
  }))
  const aiDept = new Map((q.data?.members ?? []).map(m => [`a:${m.id}`, depOf(m.id)]))

  const rows = [...(kind === 'ai' ? [] : humans), ...(kind === 'human' ? [] : ais)]
    .filter(r => !project || r.projects.includes(project))
    .filter(r => !dept || (r.kind === 'ai' && aiDept.get(r.key) === dept))
  const filtered = kind !== 'all' || !!project || !!dept

  let body
  if (q.isPending) body = <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
  else if (q.isError) body = <ErrorNote error={q.error} />
  else if (!q.data.members.length && !humans.length) {
    body = <Card><Empty icon={<Users />} title="No one on the team yet"
      action={admin && <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setParam('add', '1')}>Add people</Button>}>
      Add people from persona files, or hire someone from a template in the Agent Studio.</Empty></Card>
  } else {
    body = (
      <>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <Tabs<Kind> value={kind} onChange={v => setParam('kind', v === 'all' ? null : v)} items={[
              { value: 'all', label: 'All', count: humans.length + ais.length },
              { value: 'ai', label: 'AI', count: ais.length },
              { value: 'human', label: 'Humans', count: humans.length },
            ]} />
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="w-full sm:w-48">
              <Select aria-label="Project" value={project} onChange={e => setParam('project', e.target.value || null)}>
                <option value="">All projects</option>
                {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </div>
            {deps.length > 0 && (
              <div className="w-full sm:w-44">
                <Select aria-label="Department" value={dept} onChange={e => setParam('dept', e.target.value || null)}>
                  <option value="">All departments</option>
                  {deps.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </div>
            )}
          </div>
        </div>
        {users.isError && <div className="mb-3"><ErrorNote error={users.error} /></div>}
        {rows.length ? (
          <Card className="overflow-hidden">
            <div className="hidden gap-3 border-b border-line px-4 py-2 text-[11px] font-semibold tracking-wide text-faint uppercase sm:flex">
              <span className="w-[34px] shrink-0" />
              <div className="grid flex-1 grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)] gap-4">
                <span>Name · role</span><span>Status</span><span>Projects</span>
              </div>
            </div>
            <ul className="divide-y divide-line">
              {rows.map(r => <li key={r.key}><MemberCard p={r} /></li>)}
            </ul>
          </Card>
        ) : (
          <Card><Empty title="No one matches these filters"
            action={filtered && <Button size="sm" onClick={() => setParams(new URLSearchParams(), { replace: true })}>Show everyone</Button>} /></Card>
        )}
      </>
    )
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
