import { ArrowRight, Hash, Hourglass, Inbox, KanbanSquare, FolderKanban, Pencil, Plus, Users } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useSession } from '@/lib/session'
import { Badge, Button, Card, cx, Empty, PageHeader } from '@/components/ui'
import {
  agentLeftText, EMPTY_COUNTS, Facepile, P_STATUS_LABEL, P_STATUS_TONE, pctOf, Progress, ProjectMark, type ProjectRow,
} from './shared'
import { NewProjectWizard } from './NewProjectWizard'

const GROUPS = ['proposed', 'active', 'paused', 'done'] as const
const GROUP_TITLE: Record<string, string> = { proposed: 'Drafts' }

export default function ProjectsPage() {
  const { state, can } = useSession()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const creating = params.get('new') === '1' && can('admin')
  const editId = params.get('edit') || undefined
  const projects = (state.projects ?? []) as ProjectRow[]
  const groups = GROUPS.map(st => [st, projects.filter(p => (p.status || 'active') === st)] as const).filter(([, l]) => l.length)

  const openNew = () => setParams(p => { p.set('new', '1'); p.delete('edit'); return p })
  const closeNew = () => setParams(p => { p.delete('new'); p.delete('edit'); return p }, { replace: true })
  const editDraft = (id: string) => nav(`/projects?new=1&edit=${encodeURIComponent(id)}`)

  if (creating) {
    return <NewProjectWizard key={editId ?? 'new'} editId={editId} onExit={closeNew} onSent={id => nav(`/projects/${id}`)} />
  }

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Projects"
        sub="Each project has its own team, room, board and progress. A person can be on several projects."
        actions={can('admin') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={openNew}>New project</Button>} />

      {projects.length === 0 ? (
        <Card>
          <Empty icon={<FolderKanban />} title="No projects yet"
            action={can('admin') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={openNew}>New project</Button>}>
            Write a brief, pick or propose a team, and approve the start. It gets its own room and board.
          </Empty>
        </Card>
      ) : (
        <div className="space-y-8">
          {groups.map(([st, list]) => (
            <section key={st}>
              {groups.length > 1 && (
                <h2 className="mb-3 flex items-center gap-2 text-[12px] font-semibold tracking-wide text-muted uppercase">
                  {GROUP_TITLE[st] ?? P_STATUS_LABEL[st]} <span className="tabular-nums text-faint">{list.length}</span>
                </h2>
              )}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {list.map(p => <ProjectCard key={p.id} p={p} onOpen={tab => nav(`/projects/${p.id}${tab ? '/' + tab : ''}`)} onRoom={() => nav(`/chat/p-${p.id}`)}
                  onInbox={() => nav('/inbox')} onEdit={can('admin') ? () => editDraft(p.id) : undefined} />)}
              </div>
            </section>
          ))}
        </div>
      )}

    </div>
  )
}

function ProjectCard({ p, onOpen, onRoom, onInbox, onEdit }: {
  p: ProjectRow; onOpen: (tab?: string) => void; onRoom: () => void; onInbox: () => void; onEdit?: () => void
}) {
  const { name } = useSession()
  const c = p.counts ?? EMPTY_COUNTS
  const pct = pctOf(c)
  const members = p.members ?? []
  const status = p.status || 'active'
  const proposed = status === 'proposed'
  const left = agentLeftText(p.agent_time)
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
        {proposed ? (
          <p className="mt-3 text-[12px] text-muted">Starts when you approve it in Inbox. Nothing has been created or hired yet.</p>
        ) : <>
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
        {left && (
          <p className="mt-2 flex items-center gap-1.5 text-[12px] text-muted">
            <Hourglass className="size-3 shrink-0" aria-hidden /><span className="truncate">{left}</span>
          </p>
        )}
        </>}
      </button>
      <div className="flex flex-wrap items-center gap-1 border-t border-line px-3 py-2">
        {proposed ? <>
          <Button size="sm" variant="primary" icon={<Inbox className="size-3.5" />} onClick={onInbox}>Review &amp; approve</Button>
          {onEdit && <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={onEdit}>Edit draft</Button>}
        </> : <>
          <Button size="sm" variant="ghost" icon={<Hash className="size-3.5" />} onClick={onRoom}>Room</Button>
          <Button size="sm" variant="ghost" icon={<KanbanSquare className="size-3.5" />} onClick={() => onOpen('board')}>Board</Button>
          <Button size="sm" variant="ghost" icon={<Users className="size-3.5" />} onClick={() => onOpen('team')}>Team</Button>
        </>}
        <span className="flex-1" />
        <ArrowRight className="mr-1 size-4 text-faint" aria-hidden />
      </div>
    </Card>
  )
}
