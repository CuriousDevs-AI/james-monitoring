import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Check, FolderKanban, Hash, KanbanSquare, Plus, Users } from 'lucide-react'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, Card, cx, Drawer, Empty, Field, Input, PageHeader, Select, Textarea } from '@/components/ui'
import {
  EMPTY_COUNTS, Facepile, P_STATUS_LABEL, P_STATUS_TONE, pctOf, Progress, ProjectMark, errMsg, type Client, type ProjectRow,
} from './shared'

const GROUPS = ['active', 'paused', 'done'] as const

export default function ProjectsPage() {
  const { state, can } = useSession()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const creating = params.get('new') === '1' && can('admin')
  const projects = (state.projects ?? []) as ProjectRow[]
  const groups = GROUPS.map(st => [st, projects.filter(p => (p.status || 'active') === st)] as const).filter(([, l]) => l.length)

  const openNew = () => setParams(p => { p.set('new', '1'); return p })
  const closeNew = () => setParams(p => { p.delete('new'); return p }, { replace: true })

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Projects"
        sub="Each project has its own team, room, board and progress. A person can be on several projects."
        actions={can('admin') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={openNew}>New project</Button>} />

      {projects.length === 0 ? (
        <Card>
          <Empty icon={<FolderKanban />} title="No projects yet"
            action={can('admin') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={openNew}>New project</Button>}>
            Create a project, put people on it, and it gets its own room and board.
          </Empty>
        </Card>
      ) : (
        <div className="space-y-8">
          {groups.map(([st, list]) => (
            <section key={st}>
              {groups.length > 1 && (
                <h2 className="mb-3 flex items-center gap-2 text-[12px] font-semibold tracking-wide text-muted uppercase">
                  {P_STATUS_LABEL[st]} <span className="tabular-nums text-faint">{list.length}</span>
                </h2>
              )}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {list.map(p => <ProjectCard key={p.id} p={p} onOpen={tab => nav(`/projects/${p.id}${tab ? '/' + tab : ''}`)} onRoom={() => nav(`/chat/p-${p.id}`)} />)}
              </div>
            </section>
          ))}
        </div>
      )}

      <NewProjectDrawer open={creating} onClose={closeNew} onCreated={id => nav(`/projects/${id}`)} />
    </div>
  )
}

function ProjectCard({ p, onOpen, onRoom }: { p: ProjectRow; onOpen: (tab?: string) => void; onRoom: () => void }) {
  const { name } = useSession()
  const c = p.counts ?? EMPTY_COUNTS
  const pct = pctOf(c)
  const members = p.members ?? []
  const status = p.status || 'active'
  return (
    <Card className="flex flex-col transition hover:border-line-strong">
      <button onClick={() => onOpen()} className="flex-1 rounded-t-[var(--radius-card)] px-5 pt-4 pb-4 text-left">
        <div className="flex items-start gap-3">
          <ProjectMark name={p.name} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14.5px] font-semibold tracking-tight">{p.name}</div>
            <div className="font-mono text-[11px] text-faint">#{p.id}</div>
          </div>
          <Badge tone={P_STATUS_TONE[status]} dot>{P_STATUS_LABEL[status] ?? status}</Badge>
        </div>
        <p className={cx('mt-3 line-clamp-2 min-h-[38px] text-[13px] leading-snug', p.description ? 'text-muted' : 'text-faint')}>
          {p.description || 'No brief yet.'}
        </p>
        <div className="mt-3 flex items-center gap-2 text-[12px] text-muted">
          <Facepile ids={members} max={5} size={22} />
          <span>{members.length ? `${members.length} ${members.length === 1 ? 'person' : 'people'}` : 'No team yet'}</span>
          <span className="flex-1" />
          {p.lead && <span className="truncate">Lead <b className="font-medium text-ink">{name(p.lead)}</b></span>}
        </div>
        <div className="mt-3 flex items-center gap-3">
          <Progress pct={pct} />
          <span className="w-9 text-right text-[12px] tabular-nums text-muted">{pct}%</span>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
          <span className="tabular-nums">{c.open} open</span>
          {c.review > 0 && <Badge tone="warn">{c.review} review</Badge>}
          {c.blocked > 0 && <Badge tone="bad">{c.blocked} blocked</Badge>}
          {c.overdue > 0 && <Badge tone="bad">{c.overdue} overdue</Badge>}
        </div>
      </button>
      <div className="flex items-center gap-1 border-t border-line px-3 py-2">
        <Button size="sm" variant="ghost" icon={<Hash className="size-3.5" />} onClick={onRoom}>Room</Button>
        <Button size="sm" variant="ghost" icon={<KanbanSquare className="size-3.5" />} onClick={() => onOpen('board')}>Board</Button>
        <Button size="sm" variant="ghost" icon={<Users className="size-3.5" />} onClick={() => onOpen('team')}>Team</Button>
        <span className="flex-1" />
        <ArrowRight className="mr-1 size-4 text-faint" aria-hidden />
      </div>
    </Card>
  )
}

function NewProjectDrawer({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const { state } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [brief, setBrief] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [lead, setLead] = useState('')
  const [client, setClient] = useState('')
  const [error, setError] = useState('')
  const people = (state.members ?? []).filter(m => !m.assistant)
  const clients = (state.clients ?? []) as Client[]

  const reset = () => { setName(''); setBrief(''); setPicked([]); setLead(''); setClient(''); setError('') }
  const close = () => { reset(); onClose() }
  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id]
    setPicked(next)
    if (lead && !next.includes(lead)) setLead('')
  }

  const create = useMutation({
    mutationFn: () => api.post<{ id: string }>('/api/projects', { name: name.trim(), description: brief, lead, client, members: picked }),
    onSuccess: r => { ui.toast('Project created'); qc.invalidateQueries(); reset(); onCreated(r.id) },
    onError: e => setError(errMsg(e)),
  })
  const submit = () => {
    setError('')
    if (!name.trim()) { setError('Give the project a name.'); return }
    create.mutate()
  }

  return (
    <Drawer open={open} onClose={close} title="New project" sub="Only what's needed to start. Model, rules, channel and code repo live in the project's Settings."
      footer={<><Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="primary" icon={<Check className="size-4" />} loading={create.isPending} onClick={submit}>Create project</Button></>}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); submit() }}>
        <Field label="Name *" error={error && !name.trim() ? error : undefined}>
          <Input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Mobile app" required />
        </Field>
        <Field label="Brief">
          <Textarea rows={3} value={brief} onChange={e => setBrief(e.target.value)} placeholder="What it is and the goal — everyone on the project reads this" />
        </Field>
        <div className="space-y-1.5">
          <span className="text-[13px] font-medium">Who's on it</span>
          {people.length === 0 ? <p className="text-[13px] text-muted">Nobody in the company yet — add people on the People page.</p> : (
            <div className="flex flex-wrap gap-1.5">
              {people.map(m => {
                const on = picked.includes(m.id)
                return (
                  <button type="button" key={m.id} aria-pressed={on} onClick={() => toggle(m.id)}
                    className={cx('inline-flex items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-0.5 text-[13px] transition',
                      on ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-surface text-ink hover:border-line-strong')}>
                    <Avatar name={m.name} size={22} />{m.name}{on && <Check className="size-3.5" />}
                  </button>
                )
              })}
            </div>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Lead" hint={picked.length ? undefined : 'Pick people first'}>
            <Select value={lead} onChange={e => setLead(e.target.value)}>
              <option value="">No lead (the manager answers)</option>
              {people.filter(m => picked.includes(m.id)).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </Field>
          <Field label="Client">
            <Select value={client} onChange={e => setClient(e.target.value)}>
              <option value="">Internal (no client)</option>
              {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        </div>
        {error && name.trim() && <p className="text-[13px] text-bad" role="alert">{error}</p>}
        <p className="text-[12px] text-muted">It gets its own room, board and team.</p>
      </form>
    </Drawer>
  )
}
