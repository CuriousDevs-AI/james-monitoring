import { useQueryClient } from '@tanstack/react-query'
import { Check, CircleDashed, FileUp, FolderOpen, Loader2, Plus, Upload, XCircle } from 'lucide-react'
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, Card, cx, Drawer, Field, Input } from '@/components/ui'
import { errText, ProjectChips } from './common'

interface UploadItem { name?: string; role?: string; project?: string; source?: string; lines?: number; files?: number; upload_id?: string }
type TokenState = 'none' | 'format' | 'checking' | 'ok' | 'failed'
interface Draft {
  key: number; pre: UploadItem; name: string; role: string; projects: string[]
  token: string; tokenState: TokenState; username: string; inGroup: boolean; dm: boolean; error: string; saving: boolean
}

/* ---------- file helpers (same rules as the old console) ---------- */
const SKIP_DIR = /(^|\/)(\.git|node_modules|__pycache__|\.venv|__MACOSX)(\/|$)/
async function b64(f: File): Promise<string> {
  const buf = new Uint8Array(await f.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}
// Minimal typings for the drag-and-drop file system entries API.
interface FsEntry { isFile: boolean; isDirectory: boolean; name: string; file?: (ok: (f: File) => void, bad: () => void) => void; createReader?: () => { readEntries: (ok: (e: FsEntry[]) => void, bad: () => void) => void } }
async function walkEntry(entry: FsEntry, prefix: string, out: [string, File][]): Promise<void> {
  if (entry.isFile && entry.file) {
    return new Promise(res => entry.file!(f => { out.push([prefix + entry.name, f]); res() }, () => res()))
  }
  if (!entry.isDirectory || !entry.createReader || SKIP_DIR.test(prefix + entry.name + '/')) return
  const reader = entry.createReader()
  let batch: FsEntry[]
  do {
    batch = await new Promise<FsEntry[]>(res => reader.readEntries(res, () => res([])))
    for (const en of batch) await walkEntry(en, prefix + entry.name + '/', out)
  } while (batch.length)
}

let seq = 0
const newDraft = (pre: UploadItem): Draft => ({
  key: ++seq, pre, name: pre.name ?? '', role: pre.role ?? '', projects: pre.project ? [pre.project] : [],
  token: '', tokenState: 'none', username: '', inGroup: false, dm: false, error: '', saving: false,
})

export function AddPeopleDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ui = useUI()
  const qc = useQueryClient()
  const { state } = useSession()
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [busy, setBusy] = useState('')
  const [over, setOver] = useState(false)
  const [bulkProjects, setBulkProjects] = useState<string[]>([])
  const [bulkNote, setBulkNote] = useState('')
  const pickFiles = useRef<HTMLInputElement>(null)
  const pickDir = useRef<HTMLInputElement>(null)
  const draftsRef = useRef(drafts)
  draftsRef.current = drafts

  const patch = (key: number, p: Partial<Draft>) => setDrafts(ds => ds.map(d => d.key === key ? { ...d, ...p } : d))
  const addDrafts = (items: UploadItem[]) => setDrafts(ds => [...ds, ...items.map(newDraft)])

  async function handleFiles(files: File[]) {
    let n = 0
    setBusy(`Reading ${files.length} file${files.length > 1 ? 's' : ''}…`)
    for (const f of files) {
      try {
        const r = await api.post<UploadItem & { items?: UploadItem[] }>('/api/upload', { filename: f.name, data: await b64(f) })
        const items = r.items ?? [r]
        addDrafts(items); n += items.length
      } catch (e) { ui.toast(`${f.name}: ${errText(e)}`, 'bad') }
    }
    setBusy('')
    if (n) ui.toast(`${n} ${n === 1 ? 'person' : 'people'} read — check names and roles, then add`)
  }

  async function handleFolder(pairs: [string, File][]) {
    pairs = pairs.filter(([p, f]) => !SKIP_DIR.test(p) && f.size < 5e6).slice(0, 1000)
    if (!pairs.length) { ui.toast('That folder has no usable files', 'bad'); return }
    const name = pairs[0][0].split('/')[0]
    const strip = new Set(pairs.map(([p]) => p.split('/')[0])).size === 1 // one parent folder: drop its name
    setBusy(`Reading ${pairs.length} files from ${name}…`)
    try {
      const files = await Promise.all(pairs.map(async ([path, f]) => ({
        path: strip ? (path.split('/').slice(1).join('/') || path) : path, data: await b64(f),
      })))
      const r = await api.post<{ items: UploadItem[] }>('/api/upload_folder', { name, files })
      addDrafts(r.items)
      ui.toast(`${r.items.length} ${r.items.length === 1 ? 'person' : 'people'} found in ${name}`)
    } catch (e) { ui.toast(`${name}: ${errText(e)}`, 'bad') }
    setBusy('')
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault(); setOver(false)
    const entries = [...e.dataTransfer.items]
      .map(i => (i as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.())
      .filter(Boolean) as FsEntry[]
    if (entries.some(en => en.isDirectory)) {
      const out: [string, File][] = []
      for (const en of entries) await walkEntry(en, '', out)
      handleFolder(out)
    } else handleFiles([...e.dataTransfer.files])
  }

  async function save(key: number, opts: { quiet?: boolean; projects?: string[] } = {}): Promise<boolean> {
    const d = draftsRef.current.find(x => x.key === key)
    if (!d) return false
    if (!opts.quiet && d.token && !(d.inGroup && d.dm) && !confirm("Telegram group/DM isn't confirmed yet. Save anyway?")) return false
    patch(key, { saving: true, error: '' })
    try {
      await api.post('/api/add', {
        name: d.name, role: d.role, token: d.token, upload_id: d.pre.upload_id || '',
        projects: [...new Set([...d.projects, ...(opts.projects ?? [])])],
      })
      setDrafts(ds => ds.filter(x => x.key !== key))
      if (!opts.quiet) {
        ui.toast(`${d.name} joined the team`)
        qc.invalidateQueries()
        if (draftsRef.current.length <= 1) onClose()
      }
      return true
    } catch (e) {
      patch(key, { saving: false, error: errText(e) })
      return false
    }
  }

  async function addAll() {
    let ok = 0, bad = 0
    for (const d of [...draftsRef.current]) {
      setBulkNote(`Adding ${d.name || 'someone'}…`)
      if (await save(d.key, { quiet: true, projects: bulkProjects })) ok++; else bad++
    }
    setBulkNote('')
    ui.toast(`${ok} added${bad ? ` · ${bad} need a fix (see the red notes)` : ''}`, bad ? 'bad' : 'ok')
    qc.invalidateQueries()
    if (!bad) { setBulkProjects([]); onClose() }
  }

  const bulkBusy = !!bulkNote
  return (
    <Drawer open={open} onClose={onClose} width={680} title="Add people"
      sub="Drop persona files and we read each person's name and role. Telegram bots are optional — everyone can be reached in Chat.">
      <input ref={pickFiles} type="file" multiple accept=".skill,.zip,.md,.markdown,.txt" className="hidden"
        onChange={e => { handleFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
      <input ref={pickDir} type="file" multiple className="hidden"
        {...{ webkitdirectory: '', directory: '' } as Record<string, string>}
        onChange={e => { handleFolder([...(e.target.files ?? [])].map(f => [f.webkitRelativePath || f.name, f] as [string, File])); e.target.value = '' }} />

      <div onDragEnter={e => { e.preventDefault(); setOver(true) }} onDragOver={e => { e.preventDefault(); setOver(true) }}
        onDragLeave={e => { e.preventDefault(); setOver(false) }} onDrop={onDrop}
        className={cx('rounded-[var(--radius-card)] border-2 border-dashed px-5 py-7 text-center transition',
          over ? 'border-accent bg-accent-soft' : 'border-line bg-sunken/50')}>
        <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
          {busy ? <Loader2 className="size-5 animate-spin" /> : <Upload className="size-5" />}
        </div>
        <p className="text-[14.5px] font-semibold">{busy || 'Drop your whole team here'}</p>
        <p className="mx-auto mt-1 max-w-md text-[12.5px] text-muted">
          Many files at once, a folder with one sub-folder per person, or one .zip of everyone · .skill, .zip, SKILL.md or any .md ·
          names and roles are read from each file
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button icon={<FileUp className="size-4" />} disabled={!!busy} onClick={() => pickFiles.current?.click()}>Choose files…</Button>
          <Button icon={<FolderOpen className="size-4" />} disabled={!!busy} onClick={() => pickDir.current?.click()}>Choose a folder…</Button>
          <Button variant="ghost" icon={<Plus className="size-4" />} onClick={() => addDrafts([{}])}>Add without a file</Button>
        </div>
      </div>

      {drafts.length >= 2 && (
        <Card className="sticky top-0 z-10 mt-4 border-accent/40 p-4">
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-[200px] flex-1">
              <p className="text-[14px] font-semibold">{drafts.length} people ready</p>
              <p className="text-xs text-muted">Check the names and roles below. Telegram tokens are optional — add them later from each profile.</p>
            </div>
            <Button variant="primary" icon={<Check className="size-4" />} loading={bulkBusy} onClick={addAll}>Add all {drafts.length}</Button>
          </div>
          {!!state.projects?.length && (
            <div className="mt-3">
              <p className="mb-1.5 text-xs text-muted">Put everyone on</p>
              <ProjectChips projects={state.projects} value={bulkProjects} onChange={setBulkProjects} />
            </div>
          )}
          {bulkNote && <p className="mt-2 text-xs text-muted">{bulkNote}</p>}
        </Card>
      )}

      <div className="mt-4 space-y-3">
        {drafts.map(d => (
          <DraftCard key={d.key} d={d} patch={p => patch(d.key, p)} onSave={() => save(d.key)}
            onDiscard={() => setDrafts(ds => ds.filter(x => x.key !== d.key))} />
        ))}
      </div>
    </Drawer>
  )
}

function Step({ state, children }: { state: 'idle' | 'wait' | 'ok' | 'bad'; children: ReactNode }) {
  const icon = state === 'ok' ? <Check className="size-3.5 text-ok" />
    : state === 'bad' ? <XCircle className="size-3.5 text-bad" />
    : state === 'wait' ? <Loader2 className="size-3.5 animate-spin text-warn" />
    : <CircleDashed className="size-3.5 text-faint" />
  return <li className={cx('flex items-center gap-2 text-[12.5px]', state === 'ok' ? 'text-ink' : 'text-muted')}>{icon}<span>{children}</span></li>
}

function DraftCard({ d, patch, onSave, onDiscard }:
  { d: Draft; patch: (p: Partial<Draft>) => void; onSave: () => void; onDiscard: () => void }) {
  const { state } = useSession()
  const nameRef = useRef(d.name), roleRef = useRef(d.role)
  nameRef.current = d.name; roleRef.current = d.role
  const patchRef = useRef(patch)
  patchRef.current = patch

  // Check the token whenever it changes.
  useEffect(() => {
    const t = d.token
    if (!t) { patchRef.current({ tokenState: 'none', username: '', inGroup: false, dm: false }); return }
    if (!/^\d+:[\w-]{20,}$/.test(t)) { patchRef.current({ tokenState: 'format', username: '' }); return }
    let alive = true
    patchRef.current({ tokenState: 'checking', username: '', inGroup: false, dm: false, error: '' })
    api.post<{ ok: boolean; username?: string; error?: string }>('/api/token', { token: t })
      .catch(e => ({ ok: false, error: errText(e), username: '' }))
      .then(r => {
        if (!alive) return
        if (r.ok) patchRef.current({ tokenState: 'ok', username: r.username ?? '' })
        else patchRef.current({ tokenState: 'failed', error: r.error ?? "Token didn't work" })
      })
    return () => { alive = false }
  }, [d.token])

  // Once connected, check group + DM every 3s until both work.
  const linked = d.inGroup && d.dm
  useEffect(() => {
    if (d.tokenState !== 'ok' || linked) return
    let alive = true
    const poll = async () => {
      try {
        const r = await api.post<{ in_group: boolean; dm: boolean }>('/api/links', { token: d.token, name: nameRef.current, role: roleRef.current })
        if (alive) patchRef.current({ inGroup: r.in_group, dm: r.dm })
      } catch (e) { if (alive) patchRef.current({ error: errText(e) }) }
    }
    poll()
    const t = window.setInterval(poll, 3000)
    return () => { alive = false; window.clearInterval(t) }
  }, [d.tokenState, d.token, linked])

  const u = d.username
  return (
    <Card>
      <div className="flex items-center gap-3 border-b border-line px-4 py-3">
        <Avatar name={d.name || '?'} size={30} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold">{d.name || 'New person'}</p>
          {d.pre.source && <p className="truncate font-mono text-[11.5px] text-faint">{d.pre.source}</p>}
        </div>
        {d.pre.lines ? <Badge tone="ok">{d.pre.lines} lines · {d.pre.files} file{d.pre.files === 1 ? '' : 's'}</Badge> : <Badge>Persona generated</Badge>}
      </div>
      <div className="space-y-3 px-4 py-3.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input value={d.name} placeholder="Name" autoFocus={!d.pre.name} onChange={e => patch({ name: e.target.value })} /></Field>
          <Field label="Role"><Input value={d.role} placeholder="Role" onChange={e => patch({ role: e.target.value })} /></Field>
        </div>
        <div className="space-y-1.5">
          <span className="text-[13px] font-medium">Projects</span>
          <ProjectChips projects={state.projects ?? []} value={d.projects} onChange={v => patch({ projects: v })}
            empty="No projects yet — you can add them to projects later." />
        </div>
        <Field label="Telegram bot (optional)" hint={<>Create one: <a className="text-accent underline-offset-2 hover:underline" href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">@BotFather</a> → /newbot → copy the token. Skip it to chat only here.</>}>
          <Input type="password" autoComplete="off" placeholder="Bot token from @BotFather" value={d.token}
            onChange={e => patch({ token: e.target.value.trim() })} />
        </Field>
        {d.tokenState !== 'none' && (
          <ul className="space-y-1.5 rounded-lg bg-sunken px-3 py-2.5">
            <Step state={d.tokenState === 'ok' ? 'ok' : d.tokenState === 'failed' ? 'bad' : d.tokenState === 'checking' ? 'wait' : 'idle'}>
              {d.tokenState === 'ok' ? <>Connected: <b>@{u}</b></> : d.tokenState === 'failed' ? "Token didn't work"
                : d.tokenState === 'checking' ? 'Checking the token…' : "That doesn't look like a bot token yet"}
            </Step>
            {d.tokenState === 'ok' && <>
              <Step state={d.inGroup ? 'ok' : 'wait'}>{d.inGroup ? 'In the group' : <>Add <b>@{u}</b> to your team group</>}</Step>
              <Step state={d.dm ? 'ok' : 'wait'}>{d.dm ? 'DM works — check Telegram'
                : <>Open <a className="text-accent hover:underline" href={`https://t.me/${u}`} target="_blank" rel="noopener noreferrer">t.me/{u}</a> and press Start</>}</Step>
            </>}
          </ul>
        )}
        {d.error && <p className="text-[12.5px] text-bad">{d.error}</p>}
        <div className="flex items-center gap-2 pt-1">
          <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={d.saving}
            disabled={!d.name.trim()} onClick={onSave}>Save</Button>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" onClick={onDiscard}>Discard</Button>
        </div>
      </div>
    </Card>
  )
}
