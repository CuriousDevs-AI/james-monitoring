import { useQuery } from '@tanstack/react-query'
import { Briefcase, Plus } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Avatar, Badge, Button, Card, Empty, ErrorNote, PageHeader, Spinner } from '@/components/ui'
import { ClientDrawer, type Client } from './ClientDrawer'

export default function ClientsPage() {
  const { can } = useSession()
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['clients'], queryFn: () => api.get<Client[]>('/api/clients') })
  const [open, setOpen] = useState<Client | 'new' | null>(null)
  const admin = can('admin')
  const addBtn = admin && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setOpen('new')}>New client</Button>
  // Keep the drawer pointing at fresh data after a save.
  const current = open && open !== 'new' ? q.data?.find(c => c.id === open.id) ?? open : open

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Clients" sub="Who you work for: their projects and progress, a client-safe report, and a read-only portal if you want one." actions={addBtn} />
      {q.isPending ? <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
        : q.isError ? <ErrorNote error={q.error} />
          : !q.data.length ? (
            <Card>
              <Empty icon={<Briefcase />} title="No clients yet" action={addBtn}>
                Add a client, link their projects, and send them a status report — or give them a portal to see progress themselves.
              </Empty>
            </Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {q.data.map(c => (
                <Card key={c.id} className="flex flex-col transition hover:border-line-strong">
                  <button className="flex-1 px-5 pt-4 pb-3 text-left" onClick={() => setOpen(c)}>
                    <div className="flex items-center gap-3">
                      <Avatar name={c.name} size={34} className="rounded-lg" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-semibold">{c.name}</div>
                        <div className="truncate text-xs text-muted">{c.contact || 'No contact yet'}</div>
                      </div>
                    </div>
                    <div className="mt-4 flex items-center gap-3">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={c.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`${c.name} progress`}>
                        <div className="h-full rounded-full bg-accent" style={{ width: `${c.progress}%` }} />
                      </div>
                      <span className="font-mono text-xs tabular-nums text-muted">{c.progress}%</span>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                      <span>{c.projects.length} project{c.projects.length === 1 ? '' : 's'} · {c.open} open</span>
                      {c.blocked > 0 && <Badge tone="bad">{c.blocked} blocked</Badge>}
                      {c.users.length > 0 && <Badge tone="info">{c.users.length} portal login{c.users.length === 1 ? '' : 's'}</Badge>}
                    </div>
                  </button>
                  {c.projects.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 border-t border-line px-5 py-2.5">
                      {c.projects.map(p => (
                        <button key={p.id} onClick={() => nav(`/projects/${p.id}`)}
                          className="rounded-full border border-line px-2 py-0.5 text-[12px] text-muted transition hover:border-line-strong hover:text-ink">
                          # {p.name}
                        </button>
                      ))}
                    </div>
                  )}
                </Card>
              ))}
            </div>
          )}
      <ClientDrawer client={current} onClose={() => setOpen(null)} />
    </div>
  )
}
