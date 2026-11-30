import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Button, Card, Dialog, Drawer, Empty, ErrorNote, Field, Input, Select } from '@/components/ui'
import { Chip, DangerGhost, errText, Section } from './common'

export interface Department { id: string; name: string; head?: string }

function DepartmentRow({ d }: { d: Department }) {
  const { state } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const people = (state.members ?? []).filter(m => !m.assistant)
  const [head, setHead] = useState(d.head ?? '')
  const [picked, setPicked] = useState<string[]>(() => (state.members ?? []).filter(m => m.department === d.id).map(m => m.id))
  const [del, setDel] = useState(false)
  const save = useMutation({
    mutationFn: () => api.post('/api/departments', { id: d.id, name: d.name, head, members: picked }),
    onSuccess: () => { ui.toast(`${d.name} saved`); qc.invalidateQueries() },
    onError: e => ui.toast(errText(e), 'bad'),
  })
  const remove = useMutation({
    mutationFn: () => api.post('/api/departments', { id: d.id, action: 'delete' }),
    onSuccess: () => { setDel(false); ui.toast(`${d.name} deleted`); qc.invalidateQueries() },
    onError: e => ui.toast(errText(e), 'bad'),
  })
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold">{d.name}</p>
          <p className="font-mono text-[11.5px] text-faint">@{d.id}</p>
        </div>
        <DangerGhost icon={<Trash2 className="size-3.5" />} onClick={() => setDel(true)}>Delete</DangerGhost>
      </div>
      <div className="space-y-3">
        <Field label="Head">
          <Select value={head} onChange={e => setHead(e.target.value)}>
            <option value="">No head</option>
            {people.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </Field>
        <div className="space-y-1.5">
          <span className="text-[13px] font-medium">People</span>
          <div className="flex flex-wrap gap-1.5">
            {people.map(m => {
              const on = picked.includes(m.id)
              return <Chip key={m.id} on={on} onClick={() => setPicked(on ? picked.filter(x => x !== m.id) : [...picked, m.id])}>
                <Avatar name={m.name} size={16} />{m.name}
              </Chip>
            })}
          </div>
        </div>
        <Button size="sm" icon={<Check className="size-3.5" />} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
      </div>
      <Dialog open={del} onClose={() => setDel(false)} title={`Delete ${d.name}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setDel(false)}>Cancel</Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Delete department</Button>
        </>}>
        <p className="text-[14px]">People stay on the team — they just leave the department.</p>
      </Dialog>
    </Card>
  )
}

export function DepartmentsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state } = useSession()
  const qc = useQueryClient()
  const ui = useUI()
  const deps = (state.departments as Department[] | undefined) ?? []
  const [name, setName] = useState('')
  const add = useMutation({
    mutationFn: () => api.post('/api/departments', { name }),
    onSuccess: () => { ui.toast(`${name} added`); setName(''); qc.invalidateQueries() },
  })
  return (
    <Drawer open={open} onClose={onClose} title="Departments" width={600}
      sub="Group people, give each group a head, and write @engineering in All hands to reach a whole department. The daily report shows each one.">
      <Section title="New department">
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (name.trim()) add.mutate() }}>
          <Input aria-label="Department name" placeholder="e.g. Engineering" value={name} onChange={e => setName(e.target.value)} />
          <Button type="submit" variant="primary" icon={<Plus className="size-4" />} loading={add.isPending} disabled={!name.trim()}>Add</Button>
        </form>
        {add.isError && <div className="mt-2"><ErrorNote error={add.error} /></div>}
      </Section>
      <Section title={`Departments · ${deps.length}`}>
        {deps.length ? (
          <div className="space-y-3">
            {/* key includes the head so a server change re-seeds the row */}
            {deps.map(d => <DepartmentRow key={`${d.id}:${d.head ?? ''}`} d={d} />)}
          </div>
        ) : <Card><Empty title="No departments yet">Add one above, then pick its head and people.</Empty></Card>}
      </Section>
    </Drawer>
  )
}
