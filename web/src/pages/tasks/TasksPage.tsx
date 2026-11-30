import { useQuery } from '@tanstack/react-query'
import { Plus, Search, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Task } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, Input, PageHeader, Select } from '@/components/ui'
import { Board } from './Board'
import type { BoardFilters } from './lib'

interface Named { id: string; name: string }

export default function TasksPage() {
  const { state, can } = useSession()
  const ui = useUI()
  // Shares the board's cache: only used to know whether personal tasks exist.
  const tasks = useQuery({ queryKey: ['tasks'], queryFn: () => api.get<Task[]>('/api/tasks') })
  const [f, setF] = useState<BoardFilters>({})
  const [search, setSearch] = useState('')
  const set = (patch: Partial<BoardFilters>) => setF(x => ({ ...x, ...patch }))

  useEffect(() => {
    const t = window.setTimeout(() => setF(x => ({ ...x, q: search })), 250)
    return () => window.clearTimeout(t)
  }, [search])

  const clients = (state.clients as Named[] | undefined) ?? []
  const departments = (state.departments as Named[] | undefined) ?? []
  const hasPersonal = !!tasks.data?.some(t => t.personal)
  const active = !!(f.project || f.owner || f.priority || f.client || f.department || search)

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-7 sm:px-8">
      <PageHeader title="Tasks"
        sub={can('task') ? 'Every task across projects. Drag cards or use Move to — Done means accepted by you.' : 'Every task across projects (read only).'}
        actions={can('task') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => ui.newTask(f.project && f.project !== '-' ? { project: f.project } : {})}>New task</Button>} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input type="search" aria-label="Search tasks" placeholder="Search tasks…" value={search}
            onChange={e => setSearch(e.target.value)} className="pl-8" />
        </div>
        <Select aria-label="Project" className="w-[calc(50%-4px)] sm:w-44" value={f.project ?? ''} onChange={e => set({ project: e.target.value })}>
          <option value="">All projects</option>
          {(state.projects ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          <option value="-">No project</option>
        </Select>
        <Select aria-label="Owner" className="w-[calc(50%-4px)] sm:w-40" value={f.owner ?? ''} onChange={e => set({ owner: e.target.value })}>
          <option value="">Everyone</option>
          {(state.members ?? []).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </Select>
        <Select aria-label="Priority" className="w-[calc(50%-4px)] sm:w-36" value={f.priority ?? ''} onChange={e => set({ priority: e.target.value })}>
          <option value="">Any priority</option>
          <option value="P0">P0 only</option>
          <option value="P1">P1</option>
          <option value="P2">P2</option>
          <option value="late">Overdue only</option>
        </Select>
        {clients.length > 0 && (
          <Select aria-label="Client" className="w-[calc(50%-4px)] sm:w-36" value={f.client ?? ''} onChange={e => set({ client: e.target.value })}>
            <option value="">Any client</option>
            {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        )}
        {departments.length > 0 && (
          <Select aria-label="Department" className="w-[calc(50%-4px)] sm:w-40" value={f.department ?? ''} onChange={e => set({ department: e.target.value })}>
            <option value="">All departments</option>
            {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        )}
        <label className="flex h-9 items-center gap-2 px-1 text-[13px] text-muted">
          <input type="checkbox" className="size-4 accent-accent" checked={!!f.showCut} onChange={e => set({ showCut: e.target.checked })} />
          Show cut
        </label>
        {hasPersonal && (
          <label className="flex h-9 items-center gap-2 px-1 text-[13px] text-muted" title="Your own tasks with your personal assistant">
            <input type="checkbox" className="size-4 accent-accent" checked={!!f.showPersonal} onChange={e => set({ showPersonal: e.target.checked })} />
            Show personal
          </label>
        )}
        {active && (
          <Button size="sm" variant="ghost" icon={<X className="size-3.5" />}
            onClick={() => { setSearch(''); setF(x => ({ showCut: x.showCut, showPersonal: x.showPersonal })) }}>Clear</Button>
        )}
      </div>

      <Board {...f} />
    </div>
  )
}
