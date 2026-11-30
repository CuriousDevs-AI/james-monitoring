import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore, Download, ExternalLink, FileText, Paperclip, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, Drawer, Empty, ErrorNote, Field, Input, Select, Spinner, Textarea } from '@/components/ui'
import { errMsg } from './shared'

interface Resource {
  id: string; title: string; kind: string; archived: boolean; include: boolean; notes: string; url: string
  filename: string; revision: number; updated_at: string
}
const KINDS = ['brief', 'document', 'dataset', 'design', 'artifact', 'tool', 'link'] as const
const KIND_LABEL: Record<string, string> = { brief: 'Brief', document: 'Document', dataset: 'Dataset', design: 'Design', artifact: 'Artifact', tool: 'Tool', link: 'Link' }
const MAX_BYTES = 2_000_000

export function ResourcesTab({ id }: { id: string }) {
  const { can } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const [editing, setEditing] = useState<Resource | 'new' | null>(null)
  const q = useQuery({ queryKey: ['project-resources', id], queryFn: () => api.get<{ resources: Resource[] }>('/api/project/resources', { id }) })

  const archive = useMutation({
    mutationFn: (r: Resource) => api.post('/api/project/resources', { id, resource_id: r.id, revision: r.revision, archived: !r.archived }),
    onSuccess: (_, r) => { ui.toast(r.archived ? `${r.title} restored` : `${r.title} archived`); qc.invalidateQueries({ queryKey: ['project-resources', id] }) },
    onError: e => ui.toast(errMsg(e), 'bad'),
  })
  const download = useMutation({
    mutationFn: (r: Resource) => api.get<{ data: string; filename: string }>('/api/project/resources', { id, resource_id: r.id }),
    onSuccess: file => {
      const bytes = Uint8Array.from(atob(file.data), ch => ch.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
      const a = document.createElement('a')
      a.href = url; a.download = file.filename
      document.body.appendChild(a); a.click(); a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    },
    onError: e => ui.toast(errMsg(e), 'bad'),
  })

  const list = q.data?.resources ?? []
  const live = list.filter(r => !r.archived)
  const archived = list.filter(r => r.archived)

  const card = (r: Resource) => (
    <Card key={r.id} className="flex flex-col">
      <div className="flex-1 space-y-2 px-5 pt-4 pb-3">
        <div className="flex flex-wrap items-start gap-2">
          <h3 className="min-w-0 flex-1 text-[14px] font-semibold break-words">{r.title}</h3>
          <Badge>{KIND_LABEL[r.kind] ?? r.kind}</Badge>
          {r.archived ? <Badge>Archived</Badge> : <Badge tone={r.include ? 'info' : 'neutral'}>{r.include ? 'AI context' : 'Reference only'}</Badge>}
        </div>
        {r.notes && <p className="max-h-40 overflow-auto text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{r.notes}</p>}
        {r.url && (
          <a href={r.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[13px] text-accent hover:underline [overflow-wrap:anywhere]">
            <ExternalLink className="size-3.5 shrink-0" />{r.url}
          </a>
        )}
        {r.filename && <p className="flex items-center gap-1.5 text-[12.5px] text-muted"><Paperclip className="size-3.5" />{r.filename}</p>}
        <p className="text-[11.5px] text-faint">Revision {r.revision} · {String(r.updated_at || '').slice(0, 10)}</p>
      </div>
      {(r.filename || can('admin')) && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line px-3 py-2">
          {r.filename && <Button size="sm" icon={<Download className="size-3.5" />} loading={download.isPending && download.variables?.id === r.id} onClick={() => download.mutate(r)}>Download file</Button>}
          {can('admin') && <>
            <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(r)}>Edit</Button>
            <Button size="sm" variant="ghost" icon={r.archived ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
              loading={archive.isPending && archive.variables?.id === r.id} onClick={() => archive.mutate(r)}>{r.archived ? 'Restore' : 'Archive'}</Button>
          </>}
        </div>
      )}
    </Card>
  )

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold">Project resources</h2>
          <p className="text-[13px] text-muted">Briefs, documents, datasets, designs, artifacts and tool references in one place.</p>
        </div>
        {can('admin') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add resource</Button>}
      </div>
      <div className="rounded-xl border border-line bg-sunken/60 px-4 py-3 text-[12.5px] leading-relaxed text-muted">
        Included notes and text-file excerpts are given to the people assigned to this project's work. Links are not fetched.
        Office, PDF and image files are download-only — add notes or a text export if the AI should read them.
        Resources are visible to everyone who can read the console and are kept in the workspace's git history. Don't upload secrets or private-assistant material.
      </div>

      {q.isPending ? <div className="flex justify-center py-12"><Spinner className="size-5" /></div>
        : q.isError ? <ErrorNote error={q.error} />
        : list.length === 0 ? (
          <Card><Empty icon={<FileText />} title="No resources yet"
            action={can('admin') && <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setEditing('new')}>Add resource</Button>}>
            Add a brief, upload a file or attach a Sheets, Claude, repository or design link.
          </Empty></Card>
        ) : (
          <>
            {live.length > 0
              ? <div className="grid gap-4 md:grid-cols-2">{live.map(card)}</div>
              : <p className="text-[13px] text-muted">Every resource is archived.</p>}
            {archived.length > 0 && (
              <section>
                <h3 className="mb-3 text-[12px] font-semibold tracking-wide text-muted uppercase">Archived <span className="text-faint tabular-nums">{archived.length}</span></h3>
                <div className="grid gap-4 opacity-80 md:grid-cols-2">{archived.map(card)}</div>
              </section>
            )}
          </>
        )}

      <ResourceDrawer projectId={id} resource={editing} onClose={() => setEditing(null)} />
    </div>
  )
}

function readBase64(f: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('Could not read the file.'))
    reader.readAsDataURL(f)
  })
}

function ResourceDrawer({ projectId, resource, onClose }: { projectId: string; resource: Resource | 'new' | null; onClose: () => void }) {
  const r = resource && resource !== 'new' ? resource : null
  // Remount the form per resource so fields start from that resource's values.
  return (
    <Drawer open={!!resource} onClose={onClose} title={r ? 'Edit resource' : 'Add project resource'}
      sub="A link does not grant access. Put API keys in Settings → Secrets.">
      {resource && <ResourceForm key={r?.id ?? 'new'} projectId={projectId} r={r} onDone={onClose} />}
    </Drawer>
  )
}

function ResourceForm({ projectId, r, onDone }: { projectId: string; r: Resource | null; onDone: () => void }) {
  const ui = useUI()
  const qc = useQueryClient()
  const [title, setTitle] = useState(r?.title ?? '')
  const [kind, setKind] = useState(r?.kind ?? 'document')
  const [url, setUrl] = useState(r?.url ?? '')
  const [notes, setNotes] = useState(r?.notes ?? '')
  const [file, setFile] = useState<File | null>(null)
  const [include, setInclude] = useState(r ? r.include !== false : true)
  const [removeFile, setRemoveFile] = useState(false)
  const [error, setError] = useState('')

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        id: projectId, resource_id: r?.id, revision: r?.revision, title, kind, url, notes, include, remove_file: removeFile,
      }
      if (file) {
        if (file.size > MAX_BYTES) throw new Error('Choose a file up to 2 MB.')
        body.filename = file.name
        body.data = await readBase64(file)
      }
      return api.post('/api/project/resources', body)
    },
    onSuccess: () => { ui.toast('Resource saved'); qc.invalidateQueries({ queryKey: ['project-resources', projectId] }); onDone() },
    onError: e => setError(errMsg(e)),
  })

  return (
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(''); save.mutate() }}>
      <Field label="Title"><Input autoFocus value={title} maxLength={160} onChange={e => setTitle(e.target.value)} /></Field>
      <Field label="Type">
        <Select value={kind} onChange={e => setKind(e.target.value)}>
          {KINDS.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </Select>
      </Field>
      <Field label="Link (optional)" hint="Reference only — the AI does not open links.">
        <Input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://docs.google.com/…" />
      </Field>
      <Field label="Notes / context">
        <Textarea rows={6} maxLength={20000} value={notes} onChange={e => setNotes(e.target.value)}
          placeholder="Purpose, constraints, approved use and useful context. No secrets." />
      </Field>
      <Field label="File (optional, up to 2 MB)" error={file && file.size > MAX_BYTES ? 'That file is over 2 MB.' : undefined}
        hint={r?.filename ? `Current file: ${r.filename}. Choosing a file replaces it in the next revision.` : undefined}>
        <input type="file" accept=".txt,.md,.csv,.tsv,.json,.yaml,.yml,.pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.webp"
          onChange={e => setFile(e.target.files?.[0] ?? null)}
          className="block w-full text-[13px] text-muted file:mr-3 file:h-8 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:text-[13px] file:font-medium file:text-ink hover:file:bg-raised" />
      </Field>
      {r?.filename && (
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" className="mt-0.5 accent-accent" checked={removeFile} onChange={e => setRemoveFile(e.target.checked)} />
          <span>Detach the current file <span className="text-muted">(earlier revisions stay in git history)</span></span>
        </label>
      )}
      <label className="flex items-start gap-2 text-[13px]">
        <input type="checkbox" className="mt-0.5 accent-accent" checked={include} onChange={e => setInclude(e.target.checked)} />
        <span>Give notes and readable excerpts to the people working on this project</span>
      </label>
      {error && <ErrorNote error={error} />}
      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="primary" loading={save.isPending}>Save resource</Button>
      </div>
    </form>
  )
}
