import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, Circle, CircleDot, FileText, FolderKanban, LogOut } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { ThemeButton } from '@/components/ThemeButton'
import { Badge, Card, CardHeader, Empty, ErrorNote, IconButton, Spinner, type Tone } from '@/components/ui'
import { Markdown } from '@/features/palette/Markdown'

interface PortalTask { title: string; status: string; due?: string; done_on?: string }
interface PortalProject {
  id?: string; name: string; status: string; description?: string
  counts: { total: number; done: number; open?: number; blocked?: number; review?: number; overdue?: number }
  tasks: PortalTask[]
}
interface Portal { company: string; client: { id?: string; name: string }; projects: PortalProject[]; report: string }

const P_TONE: Record<string, Tone> = { active: 'ok', paused: 'warn', done: 'neutral' }
const COLUMNS: { title: string; statuses: string[]; icon: ReactNode }[] = [
  { title: 'In progress', statuses: ['doing', 'review'], icon: <CircleDot className="size-3.5 text-info" /> },
  { title: 'Next up', statuses: ['todo', 'blocked'], icon: <Circle className="size-3.5 text-faint" /> },
  { title: 'Done', statuses: ['done'], icon: <CheckCircle2 className="size-3.5 text-ok" /> },
]

export default function PortalPage() {
  const { state, signOut } = useSession()
  const q = useQuery({ queryKey: ['portal'], queryFn: () => api.get<Portal>('/api/portal'), refetchOnWindowFocus: false })
  const d = q.data
  const company = d?.company || state.company || 'Company'

  useEffect(() => { if (d) document.title = `${d.client.name} · ${d.company}` }, [d])

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-[1000px] items-center gap-3 px-4 py-3 sm:px-8">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-[14px] font-semibold text-accent-ink" aria-hidden>
            {company.trim()[0]?.toUpperCase() ?? '?'}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-semibold tracking-tight">{company}</p>
            <p className="truncate text-[12px] text-muted">{d ? `Project portal for ${d.client.name} · read only` : 'Project portal · read only'}</p>
          </div>
          <ThemeButton />
          <IconButton label="Sign out" onClick={signOut}><LogOut className="size-4" /></IconButton>
        </div>
      </header>

      <main className="mx-auto max-w-[1000px] px-4 py-7 sm:px-8">
        {q.isPending ? (
          <div className="flex items-center justify-center gap-2 py-24 text-[13.5px] text-muted"><Spinner /> Loading your projects…</div>
        ) : q.isError ? (
          <ErrorNote error={q.error} />
        ) : (
          <div className="space-y-5">
            <div>
              <h1 className="text-[22px] font-semibold tracking-tight">Your projects</h1>
              <p className="mt-1 text-[13.5px] text-muted">Where things stand right now, straight from the team's board.</p>
            </div>

            {d!.projects.length === 0 ? (
              <Card><Empty icon={<FolderKanban />} title="No projects yet">Your projects appear here as soon as they start.</Empty></Card>
            ) : d!.projects.map(p => <ProjectCard key={p.id ?? p.name} p={p} />)}

            <Card>
              <CardHeader title="Latest status report" icon={<FileText />} />
              <div className="px-5 pb-5">
                {d!.report?.trim()
                  ? <Markdown text={d!.report} />
                  : <p className="text-[13px] text-muted">No status report yet.</p>}
              </div>
            </Card>
          </div>
        )}
      </main>
    </div>
  )
}

function ProjectCard({ p }: { p: PortalProject }) {
  const total = p.counts?.total ?? 0, done = p.counts?.done ?? 0
  const pct = total ? Math.round((100 * done) / total) : 0
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2.5 px-5 pt-4">
        <h2 className="min-w-0 text-[15px] font-semibold tracking-tight">{p.name}</h2>
        <Badge tone={P_TONE[p.status] ?? 'neutral'} dot>{p.status}</Badge>
        <span className="flex-1" />
        <span className="font-mono text-[12px] text-muted tabular-nums">{done}/{total} · {pct}%</span>
      </div>
      <div className="px-5 pb-5">
        {p.description && <p className="mt-1 text-[13px] text-muted">{p.description}</p>}
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${p.name} progress`}>
          <div className="h-full rounded-full bg-ok transition-[width]" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {COLUMNS.map(col => {
            const items = (p.tasks ?? []).filter(t => col.statuses.includes(t.status))
            const isDone = col.statuses[0] === 'done'
            return (
              <section key={col.title} className="min-w-0">
                <h3 className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold tracking-wide text-faint uppercase">
                  {col.title}<span className="font-normal tabular-nums">{items.length || ''}</span>
                </h3>
                {items.length === 0 ? <p className="text-[13px] text-faint">—</p> : (
                  <ul className="space-y-1">
                    {items.slice(0, 12).map((t, i) => (
                      <li key={i} className="flex items-start gap-2 text-[13px] leading-snug">
                        <span className="mt-0.5 shrink-0">{col.icon}</span>
                        <span className="min-w-0">
                          <span className={isDone ? 'text-muted' : 'text-ink'}>{t.title}</span>
                          {t.status === 'blocked' && <Badge tone="bad" className="ml-1.5 align-middle">blocked</Badge>}
                          {t.status === 'review' && <Badge tone="warn" className="ml-1.5 align-middle">in review</Badge>}
                          {t.due && !isDone && <span className="ml-1 text-[12px] text-faint">· due {t.due}</span>}
                        </span>
                      </li>
                    ))}
                    {items.length > 12 && <li className="text-[12px] text-faint">+{items.length - 12} more</li>}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      </div>
    </Card>
  )
}
