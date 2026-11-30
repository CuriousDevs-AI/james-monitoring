// Access (owner): who else can open this console, each with their own sign-in link and role.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, KeyRound, Plus, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, Card, CardHeader, Dialog, Empty, ErrorNote, Field, Input, Select, Spinner, type Tone } from '@/components/ui'
import { CopyButton } from './bits'
import { errText } from './text'

interface User { id: string; name: string; role: string; role_text?: string; client?: string }
const ROLES: [string, string][] = [
  ['admin', 'Admin — runs the company with you'], ['member', 'Team member — chats and moves tasks'],
  ['viewer', 'Viewer — read only'], ['client', 'Client — only their projects (portal)'],
]
const ROLE_TONE: Record<string, Tone> = { admin: 'info', client: 'warn', member: 'neutral', viewer: 'neutral' }

export default function AccessTab() {
  const { state } = useSession()
  const qc = useQueryClient()
  const { toast } = useUI()
  const [params, setParams] = useSearchParams()
  const q = useQuery({ queryKey: ['users'], queryFn: () => api.get<User[]>('/api/users') })
  const clients = (state.clients ?? []) as { id: string; name: string }[]
  const [editing, setEditing] = useState<Partial<User> | null>(null)
  const [link, setLink] = useState<{ name: string; key: string } | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'rotate' | 'remove'; user: User } | null>(null)

  // ?add=client&client=<id> opens "Add" prefilled as a client (from the Clients page).
  useEffect(() => {
    if (params.get('add')) {
      setEditing({ role: params.get('add') === 'client' ? 'client' : 'member', client: params.get('client') ?? '' })
      const p = new URLSearchParams(params); p.delete('add'); p.delete('client'); setParams(p, { replace: true })
    }
  }, [params, setParams])

  const act = useMutation({
    mutationFn: (v: { kind: 'rotate' | 'remove'; user: User }) => api.post<{ key?: string }>('/api/users', { action: v.kind, id: v.user.id }),
    onSuccess: (r, v) => {
      setConfirm(null)
      qc.invalidateQueries()
      if (v.kind === 'rotate' && r.key) setLink({ name: v.user.name, key: r.key })
      else toast('Access removed')
    },
    onError: e => toast(errText(e), 'bad'),
  })

  const clientName = (id?: string) => clients.find(c => c.id === id)?.name ?? id
  return (
    <Card>
      <CardHeader icon={<ShieldCheck />} title="Sign-in links" sub="People who can open this console — each with their own link and role."
        action={<Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setEditing({ role: 'member' })}>Add person</Button>} />
      <div className="border-t border-line">
        {q.isPending ? <div className="flex justify-center py-8"><Spinner /></div>
          : q.isError ? <div className="p-4"><ErrorNote error={q.error} /></div>
          : !q.data.length ? <Empty icon={<KeyRound />} title="Only you can open this console">
            You sign in with the key from <code className="font-mono">jm run</code>. Add a teammate, a co-founder or a client — each gets a personal link.
          </Empty>
          : <ul className="divide-y divide-line">
            {q.data.map(u => (
              <li key={u.id} className="flex flex-col gap-2.5 px-5 py-3.5 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar name={u.name} size={30} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[13.5px] font-medium">{u.name}</span>
                      <Badge tone={ROLE_TONE[u.role] ?? 'neutral'}>{u.role}</Badge>
                      {u.client && <Badge tone="accent">{clientName(u.client)}</Badge>}
                    </div>
                    {u.role_text && <div className="text-xs text-muted">{u.role_text}</div>}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1.5 pl-[42px] sm:pl-0">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(u)}>Change</Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirm({ kind: 'rotate', user: u })}>New link</Button>
                  <Button size="sm" variant="ghost" className="text-bad hover:text-bad" onClick={() => setConfirm({ kind: 'remove', user: u })}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>}
      </div>
      <p className="border-t border-line px-5 py-3 text-xs text-muted">Only a fingerprint of each link is stored, so nobody can read it back from the config. Everything they do is in Activity.</p>

      {editing && <UserDialog user={editing} clients={clients} onClose={() => setEditing(null)}
        onSaved={(name, key) => { setEditing(null); qc.invalidateQueries(); if (key) setLink({ name, key }); else toast('Saved') }} />}

      <Dialog open={!!confirm} onClose={() => setConfirm(null)}
        title={confirm?.kind === 'rotate' ? `Give ${confirm.user.name} a new link?` : `Remove ${confirm?.user.name}’s access?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant={confirm?.kind === 'remove' ? 'danger' : 'primary'} loading={act.isPending} onClick={() => confirm && act.mutate(confirm)}>
            {confirm?.kind === 'rotate' ? 'Make new link' : 'Remove access'}
          </Button>
        </>}>
        <p className="text-[13.5px]">{confirm?.kind === 'rotate'
          ? 'Their current link stops working at once. You’ll see the new link one time only.'
          : 'Their link stops working at once. Their past activity stays in the log.'}</p>
      </Dialog>

      <LinkDialog link={link} onClose={() => setLink(null)} />
    </Card>
  )
}

function UserDialog({ user, clients, onClose, onSaved }:
  { user: Partial<User>; clients: { id: string; name: string }[]; onClose: () => void; onSaved: (name: string, key?: string) => void }) {
  const isNew = !user.id
  const [name, setName] = useState(user.name ?? '')
  const [role, setRole] = useState(user.role ?? 'member')
  const [client, setClient] = useState(user.client ?? '')
  const [err, setErr] = useState('')
  const save = useMutation({
    mutationFn: () => api.post<{ key?: string }>('/api/users', isNew
      ? { action: 'add', name: name.trim(), role, client: role === 'client' ? client : '' }
      : { action: 'update', id: user.id, role, client: role === 'client' ? client : '' }),
    onSuccess: r => onSaved(name.trim(), r?.key),
    onError: e => setErr(errText(e)),
  })
  const submit = () => {
    setErr('')
    if (isNew && !name.trim()) return setErr('Enter their name.')
    if (role === 'client' && !client) return setErr('Pick which client they’re from.')
    save.mutate()
  }
  return (
    <Dialog open onClose={onClose} title={isNew ? 'Add a person' : `Change ${user.name}`}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={save.isPending} onClick={submit}>{isNew ? 'Create link' : 'Save'}</Button>
      </>}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); submit() }}>
        <Field label="Name"><Input value={name} onChange={e => setName(e.target.value)} disabled={!isNew} placeholder="Their name" autoFocus={isNew} /></Field>
        <Field label="Role">
          <Select value={role} onChange={e => setRole(e.target.value)}>
            {ROLES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </Select>
        </Field>
        {role === 'client' && (
          <Field label="Client" hint={!clients.length ? 'No clients yet — add one on the Clients page first.' : undefined}>
            <Select value={client} onChange={e => setClient(e.target.value)}>
              <option value="">Pick the client…</option>
              {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        )}
        {err && <ErrorNote error={err} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

function LinkDialog({ link, onClose }: { link: { name: string; key: string } | null; onClose: () => void }) {
  const url = link ? `${location.origin}/?k=${link.key}` : ''
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  return (
    <Dialog open={!!link} onClose={onClose} title={`Link for ${link?.name ?? ''}`} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="space-y-3">
        <div className="flex gap-2.5 rounded-lg border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>This link is shown <b>only now</b> — it won’t be shown again. If it’s lost, make a new one.</span>
        </div>
        <p className="text-[13px]">Send it to <b>{link?.name}</b> privately. Anyone with it can sign in as them.</p>
        <div className="flex gap-2">
          <Input readOnly value={url} onFocus={e => e.target.select()} onClick={e => e.currentTarget.select()} className="font-mono text-[12.5px]" aria-label="Sign-in link" />
          <CopyButton text={url} />
        </div>
        {local && <p className="text-xs text-muted">This console listens on this machine only — for others to use the link, run it where they can reach it (for example behind an SSH tunnel or a private network).</p>}
      </div>
    </Dialog>
  )
}
