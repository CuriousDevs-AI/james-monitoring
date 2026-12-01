import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, ArrowRightLeft, User } from 'lucide-react'
import { useState, type DragEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { dueText, STATUS_LABEL } from '@/lib/format'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, cx, Dialog, ErrorNote, Spinner } from '@/components/ui'
import { TaskDrawer } from '@/features/TaskDrawer'
import { filterTasks, humanize, priTone, REVIEW_STAGE_LABEL, REVIEW_STAGE_TONE, reviewRounds, reviewStage, type BoardFilters } from './lib'

const COLS = ['todo', 'doing', 'blocked', 'review', 'done', 'cut'] as const
const COL_DOT: Record<string, string> = { todo: 'bg-faint', doing: 'bg-info', blocked: 'bg-bad', review: 'bg-warn', done: 'bg-ok', cut: 'bg-faint' }
const RECENT_DAYS = 14

/** Kanban board that loads /api/tasks itself. Used by the Tasks page and the project page's Board tab. */
export function Board(props: { project?: string; owner?: string; q?: string } & Omit<BoardFilters, 'project' | 'owner' | 'q'>) {
  const { state, can, name } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['tasks'], queryFn: () => api.get<Task[]>('/api/tasks') })
  const [allDone, setAllDone] = useState(false)
  const [now] = useState(() => Date.now())
  const [over, setOver] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [blockedId, setBlockedId] = useState<string | null>(null)
  const [accepting, setAccepting] = useState<Task | null>(null)

  const projects = state.projects ?? []
  const shown = filterTasks(q.data ?? [], props, {
    dept: id => String(state.members?.find(m => m.id === id)?.department ?? ''),
    name,
  })

  const move = useMutation({
    mutationFn: ({ id, to }: { id: string; to: string }) =>
      api.post<{ message?: string }>('/api/task', to === 'done' ? { id, action: 'accept' } : { id, action: 'status', status: to }),
    onSuccess: (r, v) => { ui.toast(humanize(r?.message || `${v.id} → ${STATUS_LABEL[v.to] ?? v.to}`, state)); setAccepting(null); qc.invalidateQueries() },
    onError: e => { ui.toast((e as Error).message, 'bad'); setAccepting(null) },
  })

  const requestMove = (id: string, to: string) => {
    const t = q.data?.find(x => x.id === id)
    if (!t || t.status === to) return
    if (!can('task')) return ui.toast("Moving tasks isn't part of your role", 'bad')
    if (to === 'done' && !can('approve')) return ui.toast('Only the founder or an admin accepts work — move it to Review', 'bad')
    if (to === 'blocked') { ui.toast("Say who it's blocked on and what's needed, then save"); setBlockedId(id); return }
    if (to === 'cut') return ui.toast('Cut a task from its panel — it asks for a reason', 'bad')
    if (to === 'done') { setAccepting(t); return }
    move.mutate({ id, to })
  }

  if (q.isPending) return <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
  if (q.isError) return <ErrorNote error={q.error} />

  const cols = COLS.filter(c => c !== 'cut' || props.showCut)
  const recent = now - RECENT_DAYS * 864e5
  const showProject = !props.project || props.project === '-'
  const writable = can('task')

  const onDrop = (e: DragEvent, st: string) => {
    e.preventDefault(); setOver(null)
    const id = e.dataTransfer.getData('text/plain')
    if (id) requestMove(id, st)
  }

  return (
    <>
      <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
        <div className="flex gap-3">
          {cols.map(st => {
            let items = shown.filter(t => t.status === st).sort((a, b) => st === 'done'
              ? String(b.done_on).localeCompare(String(a.done_on))
              : (a.priority + a.id).localeCompare(b.priority + b.id))
            const older = st === 'done' && !allDone ? items.filter(t => t.done_on && new Date(t.done_on).getTime() < recent).length : 0
            if (older) items = items.filter(t => !t.done_on || new Date(t.done_on).getTime() >= recent)
            return (
              <section key={st} aria-label={STATUS_LABEL[st]}
                onDragOver={writable ? e => { e.preventDefault(); if (over !== st) setOver(st) } : undefined}
                onDragLeave={writable ? e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null) } : undefined}
                onDrop={writable ? e => onDrop(e, st) : undefined}
                className={cx('flex min-w-[240px] flex-1 basis-0 flex-col rounded-[var(--radius-card)] border bg-sunken/50 transition',
                  over === st ? 'border-accent bg-accent-soft/40' : 'border-line')}>
                <header className="flex items-center gap-2 px-3 pt-3 pb-2">
                  <span className={cx('size-2 rounded-full', COL_DOT[st])} />
                  <h2 className="flex-1 text-[13px] font-semibold">{STATUS_LABEL[st]}</h2>
                  <span className="rounded-full bg-surface px-1.5 text-[11.5px] tabular-nums text-muted">{items.length}{older ? `+${older}` : ''}</span>
                </header>
                <div className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
                  {items.length === 0 && !older && (
                    <p className="px-1.5 py-2 text-[12.5px] text-faint">{st === 'todo' ? 'Nothing to do yet.' : 'Nothing here.'}</p>
                  )}
                  {items.map(t => (
                    <TaskCard key={t.id} t={t} cols={cols} writable={writable} showProject={showProject}
                      projectName={projects.find(p => p.id === t.project)?.name ?? t.project}
                      ownerName={name(t.owner)} dragging={dragging === t.id}
                      onOpen={() => ui.openTask(t.id)} onProject={() => nav(`/projects/${t.project}`)}
                      onMove={to => requestMove(t.id, to)}
                      onDragStart={() => setDragging(t.id)} onDragEnd={() => { setDragging(null); setOver(null) }} />
                  ))}
                  {older > 0 && (
                    <Button size="sm" variant="ghost" className="self-start" onClick={() => setAllDone(true)}>+ {older} done earlier</Button>
                  )}
                </div>
              </section>
            )
          })}
        </div>
      </div>

      <TaskDrawer id={blockedId} preset={{ status: 'blocked' }} onClose={() => setBlockedId(null)} />

      <Dialog open={!!accepting} onClose={() => setAccepting(null)} title={accepting ? `Accept ${accepting.id} as done?` : ''}
        footer={<>
          <Button variant="ghost" onClick={() => setAccepting(null)}>Cancel</Button>
          <Button variant="ok" loading={move.isPending} onClick={() => accepting && move.mutate({ id: accepting.id, to: 'done' })}>Accept</Button>
        </>}>
        {accepting && <div className="space-y-2 text-[13.5px]">
          <p className="font-medium">{accepting.title}</p>
          <p className="text-muted">It moves to Done and {name(accepting.owner)} is told the work was accepted.</p>
        </div>}
      </Dialog>
    </>
  )
}

function TaskCard({ t, cols, writable, showProject, projectName, ownerName, dragging, onOpen, onProject, onMove, onDragStart, onDragEnd }: {
  t: Task; cols: readonly string[]; writable: boolean; showProject: boolean; projectName: string; ownerName: string; dragging: boolean
  onOpen: () => void; onProject: () => void; onMove: (to: string) => void; onDragStart: () => void; onDragEnd: () => void
}) {
  const due = t.due && t.status !== 'done' && t.status !== 'cut' ? dueText(t.due, t.overdue) : ''
  const stage = reviewStage(t)
  const rounds = reviewRounds(t)
  return (
    <article draggable={writable}
      onDragStart={e => { e.dataTransfer.setData('text/plain', t.id); e.dataTransfer.effectAllowed = 'move'; onDragStart() }}
      onDragEnd={onDragEnd}
      className={cx('group relative rounded-lg border border-line bg-surface p-3 shadow-card transition hover:border-line-strong',
        writable && 'cursor-grab active:cursor-grabbing', dragging && 'opacity-50')}>
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-[11px] text-faint">{t.id}</span>
        <Badge tone={priTone(t.priority)}>{t.priority}</Badge>
        {t.overdue && <Badge tone="bad"><AlertCircle className="size-3" />Overdue</Badge>}
      </div>
      {stage && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Badge tone={REVIEW_STAGE_TONE[stage]} dot>{REVIEW_STAGE_LABEL[stage]}</Badge>
          {rounds > 0 && <span className="text-[11.5px] text-muted" title={`Sent back ${rounds}× by review`}>round {rounds + 1}</span>}
        </div>
      )}
      <h3 className="mt-1.5 text-[13.5px] leading-snug font-medium">
        {/* Stretched button: the whole card opens the task, inner controls sit above it. */}
        <button type="button" onClick={onOpen}
          className="text-left after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent">
          {t.title}
        </button>
      </h3>
      <div className="mt-2 flex items-center gap-1.5 text-[12px] text-muted">
        {t.owner ? <Avatar name={ownerName} size={18} /> : <User className="size-3.5" />}
        <span className="min-w-0 truncate">{ownerName || 'Unassigned'}</span>
        <span className="flex-1" />
        {due && <span title={t.due} className={cx('shrink-0 tabular-nums', t.overdue && 'font-medium text-bad')}>{due}</span>}
      </div>
      {(showProject && t.project) || t.personal || t.depends_on?.length ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {showProject && t.project && (
            <button type="button" onClick={onProject}
              className="relative z-10 rounded-full border border-line px-2 py-0.5 text-[11.5px] text-muted transition hover:border-line-strong hover:text-ink">
              # {projectName}
            </button>
          )}
          {t.personal && <Badge tone="info">Personal</Badge>}
          {!!t.depends_on?.length && <span className="font-mono text-[11px] text-faint">after {t.depends_on.join(', ')}</span>}
        </div>
      ) : null}
      {writable && (
        <label className="relative z-10 mt-2 flex items-center gap-1 text-[12px] text-muted">
          <ArrowRightLeft className="size-3.5" aria-hidden />
          <span className="sr-only">Move {t.id} to</span>
          <select value="" onChange={e => { const v = e.target.value; if (v) onMove(v) }}
            className="h-7 flex-1 cursor-pointer rounded-md border border-transparent bg-transparent px-1 text-[12px] text-muted transition hover:border-line hover:bg-sunken focus:border-accent focus:outline-none">
            <option value="">Move to…</option>
            {cols.filter(c => c !== t.status && c !== 'cut').map(c => <option key={c} value={c}>{STATUS_LABEL[c]}</option>)}
          </select>
        </label>
      )}
    </article>
  )
}
