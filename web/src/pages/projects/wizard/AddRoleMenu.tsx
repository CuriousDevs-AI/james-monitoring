// "Add role" popover: an existing teammate, a blank new hire, or a new hire from a Studio template.
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, LayoutTemplate, Plus, UserPlus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { Avatar, Button, cx, Spinner } from '@/components/ui'
import { errMsg } from '../shared'
import type { StudioTemplate } from '../newProject'
import type { Person } from './RoleCard'

export function AddRoleMenu({ people, onTeam, onMember, onHire, onTemplate, variant = 'secondary' }: {
  people: Person[]; onTeam: Set<string>; variant?: 'primary' | 'secondary'
  onMember: (id: string) => void; onHire: () => void; onTemplate: (t: StudioTemplate) => void
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const templates = useQuery({
    queryKey: ['studio-templates'],
    queryFn: () => api.get<{ templates: StudioTemplate[] }>('/api/studio/templates'),
    enabled: open, staleTime: 5 * 60_000,
  })

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const pick = (fn: () => void) => { fn(); setOpen(false) }
  const free = people.filter(p => !onTeam.has(p.id))
  const item = 'flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] hover:bg-sunken focus:bg-sunken focus:outline-none'

  return (
    <div ref={box} className="relative inline-block">
      <Button variant={variant} icon={<Plus className="size-4" />} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        Add role <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <div role="menu" className="absolute left-0 z-30 mt-1 max-h-[min(440px,70vh)] w-[320px] max-w-[calc(100vw-32px)] overflow-y-auto border border-line-strong bg-surface py-1">
          <p className="px-3 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Existing teammate</p>
          {free.length === 0 && <p className="px-3 py-1.5 text-[12.5px] text-muted">{people.length ? 'Everyone is already on this team.' : 'No teammates yet.'}</p>}
          {free.map(p => (
            <button key={p.id} role="menuitem" type="button" className={item} onClick={() => pick(() => onMember(p.id))}>
              <Avatar name={p.name} size={22} />
              <span className="min-w-0 flex-1 truncate"><span className="font-medium">{p.name}</span> <span className="text-muted">— {p.role}</span></span>
            </button>
          ))}

          <div className="my-1 border-t border-line" />
          <button role="menuitem" type="button" className={item} onClick={() => pick(onHire)}>
            <UserPlus className="size-4 text-muted" aria-hidden />
            <span><span className="font-medium">New hire</span> <span className="text-muted">— start blank</span></span>
          </button>

          <div className="my-1 border-t border-line" />
          <p className="px-3 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">From a Studio template</p>
          {templates.isPending && <p className="flex items-center gap-2 px-3 py-1.5 text-[12.5px] text-muted"><Spinner className="size-3.5" /> Loading templates…</p>}
          {templates.isError && <p className="px-3 py-1.5 text-[12.5px] text-bad">{errMsg(templates.error)}</p>}
          {templates.data && templates.data.templates.length === 0 && <p className="px-3 py-1.5 text-[12.5px] text-muted">No templates.</p>}
          {templates.data?.templates.map(t => (
            <button key={t.id} role="menuitem" type="button" className={cx(item, 'items-start')} onClick={() => pick(() => onTemplate(t))}>
              <LayoutTemplate className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0">
                <span className="block font-medium">{t.role}</span>
                {t.mission && <span className="block truncate text-[12px] text-muted">{t.mission}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
