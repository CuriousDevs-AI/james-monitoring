import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Download, FileText, Link2, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type Project } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, cx, Dialog, Drawer, ErrorNote, Field, Input, Spinner, Textarea } from '@/components/ui'
import { Markdown } from '../reports/Markdown'

export interface Client {
  id: string; name: string; contact: string; notes?: string; progress: number
  projects: (Project & { id: string; name: string })[]; open: number; blocked: number; users: string[]
}

export function ClientDrawer({ client, onClose }: { client: Client | 'new' | null; onClose: () => void }) {
  const c = client === 'new' ? null : client
  return (
    <Drawer open={!!client} onClose={onClose} title={c ? c.name : 'New client'} sub={c ? c.contact || 'No contact yet' : undefined}>
      {client && <Body key={c?.id ?? 'new'} client={c} onClose={onClose} />}
    </Drawer>
  )
}

function Body({ client: c, onClose }: { client: Client | null; onClose: () => void }) {
  const { state, can } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const nav = useNavigate()
  const admin = can('admin')
  const [name, setName] = useState(c?.name ?? '')
  const [contact, setContact] = useState(c?.contact ?? '')
  const [notes, setNotes] = useState(c?.notes ?? '')
  const [picked, setPicked] = useState<Set<string>>(() => new Set((c?.projects ?? []).map(p => p.id)))
  const [confirmDelete, setConfirmDelete] = useState(false)
  const projects = state.projects ?? []

  const done = () => { qc.invalidateQueries({ queryKey: ['clients'] }); qc.invalidateQueries({ queryKey: ['state'] }); qc.invalidateQueries({ queryKey: ['projects'] }) }
  const save = useMutation({
    mutationFn: () => api.post<{ id: string }>('/api/clients', { id: c?.id, name: name.trim(), contact, notes, projects: [...picked] }),
    onSuccess: () => { ui.toast('Client saved'); done(); onClose() },
  })
  const remove = useMutation({
    mutationFn: () => api.post('/api/clients', { id: c!.id, action: 'delete' }),
    onSuccess: () => { ui.toast(`${c!.name} removed`); setConfirmDelete(false); done(); onClose() },
    onError: e => { setConfirmDelete(false); ui.toast((e as Error).message, 'bad') },
  })
  const report = useMutation({ mutationFn: () => api.get<{ text: string }>('/api/client_report', { id: c!.id }) })

  const toggle = (id: string) => {
    if (!admin) return
    setPicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  }
  const download = (text: string) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${c!.id}-status-${new Date().toISOString().slice(0, 10)}.md`
    document.body.append(a); a.click(); a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 2000)
  }
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); ui.toast('Copied') } catch { ui.toast("Couldn't copy — use Download instead", 'bad') }
  }

  return (
    <div className="space-y-7">
      <section className="space-y-4">
        <Field label="Name"><Input value={name} disabled={!admin} onChange={e => setName(e.target.value)} placeholder="e.g. Globex" /></Field>
        <Field label="Contact"><Input value={contact} disabled={!admin} onChange={e => setContact(e.target.value)} placeholder="Who to talk to — name, email" /></Field>
        <Field label="Notes"><Textarea rows={3} value={notes} disabled={!admin} onChange={e => setNotes(e.target.value)} placeholder="Anything the team should know" /></Field>
        <div className="space-y-1.5">
          <span className="text-[13px] font-medium">Their projects</span>
          {projects.length ? (
            <div className="flex flex-wrap gap-1.5">
              {projects.map(p => {
                const on = picked.has(p.id)
                return (
                  <button key={p.id} type="button" aria-pressed={on} disabled={!admin} onClick={() => toggle(p.id)}
                    className={cx('inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12.5px] transition disabled:cursor-default',
                      on ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted enabled:hover:border-line-strong enabled:hover:text-ink')}>
                    {on && <Check className="size-3" />}{p.name}
                  </button>
                )
              })}
            </div>
          ) : <p className="text-xs text-muted">No projects yet.</p>}
          {admin && <p className="text-xs text-muted">Click a project to link or unlink it.</p>}
        </div>
        {save.isError && <ErrorNote error={save.error} />}
        {admin && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" icon={<Check className="size-4" />} loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
              {c ? 'Save' : 'Add client'}
            </Button>
            {c && <Button variant="ghost" className="text-bad hover:text-bad" icon={<Trash2 className="size-4" />} onClick={() => setConfirmDelete(true)}>Remove</Button>}
          </div>
        )}
      </section>

      {c && (
        <section className="space-y-3 border-t border-line pt-5">
          <div>
            <h3 className="text-[14px] font-semibold">Status report for the client</h3>
            <p className="text-xs text-muted">Client-safe: only their projects, no internal names or chat.</p>
          </div>
          <Button size="sm" icon={<FileText className="size-3.5" />} loading={report.isPending} onClick={() => report.mutate()}>
            {report.data ? 'Write it again' : 'Write it now'}
          </Button>
          {report.isPending && <div className="flex justify-center py-4"><Spinner /></div>}
          {report.isError && <ErrorNote error={report.error} />}
          {report.data && (
            <div className="rounded-lg border border-line">
              <div className="flex flex-wrap justify-end gap-2 border-b border-line px-3 py-2">
                <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} onClick={() => download(report.data.text)}>Download .md</Button>
                <Button size="sm" variant="ghost" icon={<Copy className="size-3.5" />} onClick={() => copy(report.data.text)}>Copy</Button>
              </div>
              <div className="px-4 py-3">
                {report.data.text?.trim() ? <Markdown text={report.data.text} /> : <p className="text-[13px] text-muted">The report came back empty.</p>}
              </div>
            </div>
          )}
        </section>
      )}

      {c && can('owner') && (
        <section className="space-y-2 border-t border-line pt-5">
          <h3 className="text-[14px] font-semibold">Portal</h3>
          <p className="text-[13px] text-muted">A read-only link for someone at the client: they see only these projects and the report.</p>
          <Button size="sm" icon={<Link2 className="size-3.5" />}
            onClick={() => { onClose(); nav(`/settings/access?add=client&client=${encodeURIComponent(c.id)}`) }}>Make a portal link</Button>
        </section>
      )}

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Remove ${c?.name}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove client</Button>
        </>}>
        <p className="text-[13.5px]">Their projects stay, as internal projects. Any portal sign-in links for this client must be removed first.</p>
      </Dialog>
    </div>
  )
}
