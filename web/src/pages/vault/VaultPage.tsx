// Vault (owner): credentials for the platforms the team may use, scoped to projects and teammates, with a read/act
// mode and an approval rule. Values are write-only and live only in the secret store. Below it, the status of the
// model and channel keys (the old Secrets tab).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Eye, History, KeyRound, Lock, Pencil, Plus, RotateCcw, ShieldCheck, Trash2, Users } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { ago } from '@/lib/format'
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorNote, Field, Input, PageHeader, Spinner } from '@/components/ui'
import SecretsTab from './SecretsTab'
import { EntryDrawer } from './EntryDrawer'
import { APPROVAL_TXT, authText, KIND_SHORT, MODE_TXT, secretBadge, type VaultData, type VaultEntry } from './types'

type Confirm = { kind: 'revoke' | 'remove'; entry: VaultEntry }

export default function VaultPage() {
  const { can } = useSession()
  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      {!can('owner') ? (
        <>
          <PageHeader title="Vault" sub="Credentials for the platforms the team may use." />
          <Empty icon={<Lock />} title="Only the owner can open the Vault">Ask the owner if a credential needs adding or replacing.</Empty>
        </>
      ) : <Vault />}
    </div>
  )
}

function Vault() {
  const ui = useUI()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['vault'], queryFn: () => api.get<VaultData>('/api/vault') })
  const [editing, setEditing] = useState<VaultEntry | 'new' | null>(null)
  const [replacing, setReplacing] = useState<VaultEntry | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)

  const act = useMutation({
    mutationFn: (c: Confirm) => api.post<{ note?: string }>('/api/vault', { action: c.kind, id: c.entry.id }),
    onSuccess: (r, c) => {
      ui.toast(c.kind === 'revoke' ? `Approvals for ${c.entry.platform} cleared` : (r?.note || `${c.entry.platform} removed`))
      setConfirm(null)
      qc.invalidateQueries({ queryKey: ['vault'] })
    },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })

  const d = q.data
  const entries = d?.entries ?? []
  const add = <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add credential</Button>
  const rowActions = (e: VaultEntry) => ({
    edit: () => setEditing(e), replace: () => setReplacing(e),
    revoke: () => setConfirm({ kind: 'revoke', entry: e }), remove: () => setConfirm({ kind: 'remove', entry: e }),
  })

  return (
    <>
      <PageHeader title="Vault"
        sub={<>Logins and keys for the platforms your team may use, each limited to the projects and teammates you choose.<br />
          You decide whether they may only read or also act, and when they must ask you first.</>}
        actions={d && entries.length > 0 ? add : undefined} />

      <HowItWorks backend={d?.backend} />

      <Card className="mt-4">
        <CardHeader icon={<KeyRound />} title="Platform credentials"
          sub={d ? `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}` : undefined} />
        {q.isPending ? <div className="flex justify-center py-10"><Spinner /></div>
          : q.isError ? <div className="p-4"><ErrorNote error={q.error} /></div>
          : !entries.length ? (
            <Empty icon={<KeyRound />} title="No platform credentials yet" action={add}>
              Add a key, login or browser session for a platform like GitHub or Stripe, and choose which projects and teammates may use it.
            </Empty>
          ) : <EntryList entries={entries} actions={rowActions} />}
      </Card>

      <div className="mt-8">
        <h2 className="mb-1 text-[15px] font-semibold">Model &amp; channel keys</h2>
        <p className="mb-3 text-[13px] text-muted">Keys Foundry itself uses for AI models, Telegram and Slack. Same secret store, same rules: replace only, never shown.</p>
        <SecretsTab />
      </div>

      <EntryDrawer entry={editing} data={d} onClose={() => setEditing(null)} />
      <ReplaceDialog entry={replacing} onClose={() => setReplacing(null)} />
      <Dialog open={!!confirm} onClose={() => setConfirm(null)}
        title={confirm?.kind === 'revoke' ? `Revoke approvals for ${confirm.entry.platform}?` : `Remove ${confirm?.entry.platform ?? ''} from the Vault?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant="danger" loading={act.isPending} onClick={() => confirm && act.mutate(confirm)}>
            {confirm?.kind === 'revoke' ? 'Revoke approvals' : 'Remove'}
          </Button>
        </>}>
        {confirm?.kind === 'revoke' ? (
          <p className="text-[13.5px]">All {confirm.entry.approved.length} earlier approval{confirm.entry.approved.length === 1 ? '' : 's'} stop counting
            right away. The next use by any teammate waits for you again{confirm.entry.approval === 'never' ? ' — except that this entry needs no approval, so nothing changes until you pick a stricter rule' : ''}.
            The entry and its stored value stay.</p>
        ) : (
          <div className="space-y-2 text-[13.5px]">
            <p>No teammate can use it from now on, and it disappears from their list.</p>
            <p className="text-muted">The stored value stays in the secret store ({backendName(d?.backend)}) until you delete it there yourself.
              If it might have leaked, also revoke it on {confirm?.entry.platform}.</p>
          </div>
        )}
      </Dialog>
    </>
  )
}

const backendName = (b?: string) => b === 'keychain' ? 'macOS Keychain' : b === 'env' ? 'the .env file' : b || 'the secret store'

function HowItWorks({ backend }: { backend?: string }) {
  return (
    <div className="space-y-2">
      <div className="grid gap-px border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        <Fact icon={<Eye />} title="Write-only">You paste a value once. Nobody can read it back here — not even you.</Fact>
        <Fact icon={<Lock />} title={`Kept in ${backendName(backend)}`}>{backend
          ? 'Never in git, never in a backup, never in a prompt.' : 'The secret store — never in git, never in a prompt.'}</Fact>
        <Fact icon={<History />} title="Every use is recorded">Who used which entry, on which project, for what — in Activity.</Fact>
        <Fact icon={<Users />} title="Agents see names only">Teammates see which platforms they may use, never the values.</Fact>
      </div>
      {backend === 'env' && (
        <div className="flex gap-2.5 border border-warn/35 bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>Values are in a plain-text <code className="font-mono">.env</code> file (readable only by your user). Keep that file and its copies private;
            on a Mac, macOS Keychain is safer.</span>
        </div>
      )}
    </div>
  )
}

function Fact({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-2.5 bg-surface px-3.5 py-3">
      <span className="mt-0.5 text-muted [&>svg]:size-3.5">{icon}</span>
      <div className="min-w-0">
        <div className="text-[13px] font-semibold">{title}</div>
        <p className="text-[12.5px] text-muted">{children}</p>
      </div>
    </div>
  )
}

/* ---------- the list: a table on desktop, cards on mobile ---------- */
type Actions = (e: VaultEntry) => { edit: () => void; replace: () => void; revoke: () => void; remove: () => void }

function EntryList({ entries, actions }: { entries: VaultEntry[]; actions: Actions }) {
  return (
    <>
      <table className="hidden w-full text-[13px] lg:table">
        <thead>
          <tr className="border-b border-line text-left text-[11px] font-medium tracking-[.04em] text-muted uppercase">
            <th className="px-3.5 py-2 font-medium">Platform</th>
            <th className="px-3 py-2 font-medium">Who can use it</th>
            <th className="px-3 py-2 font-medium">Access</th>
            <th className="px-3 py-2 font-medium">Secret</th>
            <th className="px-3 py-2 font-medium">Use</th>
            <th className="px-3.5 py-2"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {entries.map(e => (
            <tr key={e.id} className="align-top">
              <td className="px-3.5 py-3"><Name e={e} /></td>
              <td className="px-3 py-3"><Scope e={e} /></td>
              <td className="px-3 py-3"><Access e={e} /></td>
              <td className="px-3 py-3"><Secret e={e} /></td>
              <td className="px-3 py-3"><Usage e={e} /></td>
              <td className="px-3.5 py-3"><RowActions e={e} a={actions(e)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="divide-y divide-line lg:hidden">
        {entries.map(e => (
          <li key={e.id} className="space-y-2.5 px-4 py-3.5">
            <div className="flex items-start justify-between gap-3">
              <Name e={e} />
              <Secret e={e} />
            </div>
            <Scope e={e} />
            <Access e={e} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Usage e={e} />
              <RowActions e={e} a={actions(e)} />
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}

function Name({ e }: { e: VaultEntry }) {
  return (
    <div className="min-w-0">
      <div className="font-medium break-words">{e.platform}{e.label && <span className="font-normal text-muted"> · {e.label}</span>}</div>
      <div className="text-[12px] text-muted">{KIND_SHORT[e.kind] ?? e.kind}{e.kind === 'login' && e.username && <> · <span className="font-mono">{e.username}</span></>}</div>
      {e.base_url && (
        <div className="text-[12px] text-muted" title={`Agents call this API · key sent as ${authText(e.auth)}`}>
          API <span className="font-mono break-all text-ink">{e.base_url}</span>
        </div>
      )}
    </div>
  )
}

function Scope({ e }: { e: VaultEntry }) {
  const { state, name } = useSession()
  const pname = (id: string) => (state.projects ?? []).find(p => p.id === id)?.name ?? id
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap gap-1">
        {e.projects.map(p => <Badge key={p} tone="accent">{pname(p)}</Badge>)}
      </div>
      <div className="text-[12px] text-muted">{e.agents.length ? e.agents.map(name).join(', ') : 'Everyone on those projects'}</div>
    </div>
  )
}

function Access({ e }: { e: VaultEntry }) {
  return (
    <div className="flex flex-wrap gap-1 lg:flex-col lg:items-start">
      <Badge tone={e.mode === 'act' ? 'warn' : 'info'}>{MODE_TXT[e.mode] ?? e.mode}</Badge>
      <span className="text-[12px] text-muted">{APPROVAL_TXT[e.approval] ?? e.approval}</span>
    </div>
  )
}

function Secret({ e }: { e: VaultEntry }) {
  const s = secretBadge(e.secret)
  return <Badge dot tone={s.tone}>{s.text}</Badge>
}

function Usage({ e }: { e: VaultEntry }) {
  const n = e.uses ?? 0
  return (
    <div className="text-[12px] text-muted">
      <div><span className="font-mono text-ink tabular-nums">{n}</span> {n === 1 ? 'use' : 'uses'}{e.last_used ? <> · last {ago(e.last_used)}</> : n ? '' : ' yet'}</div>
      {e.approval !== 'never' && (
        <div title={e.approved.length ? e.approved.join('\n') : undefined}>
          <ShieldCheck className="mr-1 inline size-3 align-[-1px]" />
          {e.approved.length ? `${e.approved.length} approved` : 'none approved'}
        </div>
      )}
    </div>
  )
}

function RowActions({ e, a }: { e: VaultEntry; a: ReturnType<Actions> }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-1 lg:max-w-[260px]">
      <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={a.edit}>Edit</Button>
      {e.kind !== 'browser_session' && <Button size="sm" variant="ghost" icon={<KeyRound className="size-3.5" />} onClick={a.replace}>Replace value</Button>}
      {e.approval !== 'never' && (
        <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} disabled={!e.approved.length} onClick={a.revoke}
          title={e.approved.length ? undefined : 'Nothing approved yet'}>Revoke approvals</Button>
      )}
      <Button size="sm" variant="ghost" className="text-bad hover:text-bad" icon={<Trash2 className="size-3.5" />} onClick={a.remove}>Remove</Button>
    </div>
  )
}

/* ---------- replace a stored value (write-only) ---------- */
function ReplaceDialog({ entry, onClose }: { entry: VaultEntry | null; onClose: () => void }) {
  const ui = useUI()
  const qc = useQueryClient()
  const [value, setValue] = useState('')
  const close = () => { setValue(''); onClose() }
  const m = useMutation({
    mutationFn: () => api.post('/api/vault', { action: 'secret', id: entry!.id, secret: value }),
    onSuccess: () => { ui.toast(`New value saved for ${entry!.platform}`); qc.invalidateQueries({ queryKey: ['vault'] }); close() },
    onError: e => ui.toast((e as Error).message, 'bad'),
    onSettled: () => setValue(''),
  })
  return (
    <Dialog open={!!entry} onClose={close} title={`Replace the value for ${entry?.platform ?? ''}${entry?.label ? ` · ${entry.label}` : ''}`}
      footer={<>
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="primary" icon={<Lock className="size-4" />} loading={m.isPending} disabled={!value.trim()} onClick={() => m.mutate()}>Save value</Button>
      </>}>
      <form autoComplete="off" className="space-y-3" onSubmit={e => { e.preventDefault(); if (value.trim()) m.mutate() }}>
        <Field label={entry?.kind === 'login' ? 'New password' : 'New value'} hint="Overwrites the stored value. It is never shown after saving.">
          <Input type="password" autoComplete="new-password" spellCheck={false} autoFocus value={value} onChange={e => setValue(e.target.value)} className="font-mono" />
        </Field>
        <p className="text-xs text-muted">Saving here doesn’t cancel the old value on {entry?.platform}. If it might have leaked, revoke it there too.</p>
      </form>
    </Dialog>
  )
}
