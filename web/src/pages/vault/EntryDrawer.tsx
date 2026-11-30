// Add or edit a Vault entry. The secret value is only asked for when adding — editing never shows or touches it
// (use "Replace value" for that). Saves with POST /api/vault {action:"save"}.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Info, Lock, MonitorSmartphone } from 'lucide-react'
import { useMemo, useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, cx, Drawer, ErrorNote, Field, Input, Select, Textarea } from '@/components/ui'
import { Chip } from '@/pages/settings/bits'
import {
  API_KINDS, APPROVAL_DESC, APPROVAL_TXT, KIND_FALLBACK, MODE_DESC, MODE_TXT, PLATFORMS,
  type Approval, type Mode, type VaultData, type VaultEntry,
} from './types'

const APPROVALS: Approval[] = ['every_use', 'first_use', 'never']
const MODES: Mode[] = ['read', 'act']
type AuthKind = 'bearer' | 'header' | 'query'
const VALUE_LABEL: Record<string, string> = { api_key: 'API key', login: 'Password', token: 'Token' }

export function EntryDrawer({ entry, data, onClose }: { entry: VaultEntry | 'new' | null; data?: VaultData; onClose: () => void }) {
  return (
    <Drawer open={!!entry} onClose={onClose} width={600}
      title={entry === 'new' ? 'Add a credential' : entry ? `Edit ${entry.platform}${entry.label ? ` · ${entry.label}` : ''}` : ''}
      sub={entry === 'new' ? 'The value is saved to the secret store and never shown again.' : 'Changes who may use it and how. The stored value is not touched.'}>
      {entry && <Form key={entry === 'new' ? 'new' : entry.id} entry={entry === 'new' ? null : entry} data={data} onClose={onClose} />}
    </Drawer>
  )
}

function Form({ entry, data, onClose }: { entry: VaultEntry | null; data?: VaultData; onClose: () => void }) {
  const { state, name } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const isNew = !entry
  const [platform, setPlatform] = useState(entry?.platform ?? '')
  const [label, setLabel] = useState(entry?.label ?? '')
  const [kind, setKind] = useState<string>(entry?.kind ?? 'api_key')
  const [username, setUsername] = useState(entry?.username ?? '')
  const [secret, setSecret] = useState('')
  const [projects, setProjects] = useState<string[]>(entry?.projects ?? [])
  const [agents, setAgents] = useState<string[]>(entry?.agents ?? [])
  const [mode, setMode] = useState<Mode>(entry?.mode ?? 'read')
  const [approval, setApproval] = useState<Approval>(entry?.approval ?? 'first_use')
  const [notes, setNotes] = useState(entry?.notes ?? '')
  const [baseUrl, setBaseUrl] = useState(entry?.base_url ?? '')
  const initAuth = entry?.auth || 'bearer'
  const [authKind, setAuthKind] = useState<AuthKind>(initAuth.startsWith('header:') ? 'header' : initAuth.startsWith('query:') ? 'query' : 'bearer')
  const [authName, setAuthName] = useState(initAuth.includes(':') ? initAuth.split(':')[1] : '')
  const [tried, setTried] = useState(false)
  const [err, setErr] = useState('')

  const kinds = data?.kinds && Object.keys(data.kinds).length ? data.kinds : KIND_FALLBACK
  // Only real projects (not ones still waiting to be approved); keep any the entry already names.
  const allProjects = useMemo(() => (state.projects ?? [])
    .filter(p => p.status !== 'proposed' || entry?.projects.includes(p.id)), [state.projects, entry])
  const teammates = (state.members ?? []).filter(m => !m.assistant)
  const onProjects = useMemo(() => {
    const ids = new Set<string>()
    for (const p of allProjects) if (projects.includes(p.id)) for (const m of p.members ?? []) ids.add(m)
    for (const m of teammates) if (((m.projects as string[] | undefined) ?? []).some(p => projects.includes(p))) ids.add(m.id)
    return teammates.filter(m => ids.has(m.id))
  }, [allProjects, teammates, projects])
  const eligibleAgents = agents.filter(a => onProjects.some(m => m.id === a))

  const toggle = (list: string[], set: (v: string[]) => void, id: string) =>
    set(list.includes(id) ? list.filter(x => x !== id) : [...list, id])
  const isApi = API_KINDS.includes(kind)
  const urlBad = isApi && !!baseUrl.trim() && !/^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[\w./~%-]*)?$/.test(baseUrl.trim().replace(/\/+$/, ''))
  const nameBad = isApi && authKind !== 'bearer' && !(authKind === 'header' ? /^[A-Za-z0-9-]{1,60}$/ : /^[A-Za-z0-9_]{1,40}$/).test(authName.trim())
  const auth = !isApi || authKind === 'bearer' ? 'bearer' : `${authKind}:${authName.trim()}`
  const pickMode = (m: Mode) => { setMode(m); if (m === 'act' && approval === 'never') setApproval('first_use') }

  const save = useMutation({
    mutationFn: () => api.post<{ id: string }>('/api/vault', {
      action: 'save', ...(entry ? { id: entry.id } : {}), platform: platform.trim(), label: label.trim(), kind, mode, approval,
      projects, agents: eligibleAgents, username: kind === 'login' ? username.trim() : '', notes: notes.trim(),
      base_url: isApi ? baseUrl.trim().replace(/\/+$/, '') : '', auth,
      ...(isNew && kind !== 'browser_session' && secret ? { secret } : {}),
    }),
    onSuccess: () => {
      ui.toast(isNew ? `${platform.trim()} added to the Vault` : 'Saved')
      qc.invalidateQueries({ queryKey: ['vault'] })
      onClose()
    },
    onError: e => setErr((e as Error).message),
    onSettled: () => setSecret(''),
  })
  const submit = () => {
    setErr(''); setTried(true)
    if (!platform.trim() || !projects.length || urlBad || nameBad) return
    save.mutate()
  }

  return (
    <form className="space-y-5" autoComplete="off" onSubmit={e => { e.preventDefault(); submit() }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Platform *" error={tried && !platform.trim() ? 'Name the platform.' : undefined}>
          <Input list="vault-platforms" value={platform} onChange={e => setPlatform(e.target.value)} placeholder="e.g. GitHub" autoFocus={isNew} />
        </Field>
        <Field label="Label" hint="Tells two entries for one platform apart.">
          <Input value={label} onChange={e => setLabel(e.target.value)} placeholder="e.g. Company account" />
        </Field>
        <datalist id="vault-platforms">{PLATFORMS.map(p => <option key={p} value={p} />)}</datalist>
      </div>
      {isNew && !platform && (
        <div className="-mt-2 flex flex-wrap gap-1.5" aria-label="Common platforms">
          {PLATFORMS.map(p => <Chip key={p} on={false} onClick={() => setPlatform(p)}>{p}</Chip>)}
        </div>
      )}

      <Field label="Kind">
        <Select value={kind} onChange={e => setKind(e.target.value)} disabled={!isNew} className="sm:max-w-sm">
          {Object.entries(kinds).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
        </Select>
      </Field>
      {!isNew && <p className="-mt-3 text-xs text-muted">To change the kind, remove this entry and add a new one.</p>}

      {kind === 'login' && (
        <Field label="Username" hint="Not secret — teammates see it so they know which account they act as.">
          <Input value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" spellCheck={false} className="sm:max-w-sm" />
        </Field>
      )}

      {kind === 'browser_session' ? (
        <div className="flex gap-2.5 border border-line bg-sunken px-3.5 py-3 text-[13px]">
          <MonitorSmartphone className="mt-0.5 size-4 shrink-0 text-muted" />
          <p className="text-muted"><b className="text-ink">No secret to paste.</b> A browser session is an isolated browser profile that you
            log into yourself, once. Teammates use that signed-in profile — never your own browser or your password.</p>
        </div>
      ) : isNew ? (
        <Field label={VALUE_LABEL[kind] ?? 'Value'} hint="Write-only: saved to the secret store and never shown again. Leave empty to add it later with “Replace value”.">
          <Input type="password" autoComplete="new-password" spellCheck={false} value={secret} onChange={e => setSecret(e.target.value)}
            placeholder="Paste the value" className="font-mono sm:max-w-sm" />
        </Field>
      ) : (
        <p className="flex items-center gap-2 text-[12.5px] text-muted"><Lock className="size-3.5" /> The stored value isn’t shown or changed here. Use “Replace value” in the list.</p>
      )}

      {isApi && (
        <div className="space-y-4 border-t border-line pt-4">
          <Field label="API base URL" error={tried && urlBad ? 'Use https://host or https://host/path.' : undefined}
            hint="Optional. Needed for agents to call this platform’s API — e.g. https://api.github.com or https://sheets.googleapis.com. Without it, agents can’t use this entry to call an API.">
            <Input value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://api.example.com"
              spellCheck={false} autoComplete="off" className="font-mono" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="How the key is sent">
              <Select value={authKind} onChange={e => setAuthKind(e.target.value as AuthKind)}>
                <option value="bearer">Bearer token (Authorization header)</option>
                <option value="header">Header (name)</option>
                <option value="query">Query parameter (name)</option>
              </Select>
            </Field>
            {authKind !== 'bearer' && (
              <Field label={authKind === 'header' ? 'Header name' : 'Parameter name'}
                error={tried && nameBad ? (authKind === 'header' ? 'Letters, numbers and dashes only.' : 'Letters, numbers and _ only.') : undefined}>
                <Input value={authName} onChange={e => setAuthName(e.target.value)} placeholder={authKind === 'header' ? 'X-Api-Key' : 'key'}
                  spellCheck={false} autoComplete="off" className="font-mono" />
              </Field>
            )}
          </div>
        </div>
      )}

      <div className="space-y-2 border-t border-line pt-4">
        <div className="text-[12px] font-medium">Projects *</div>
        {allProjects.length ? (
          <div className="flex flex-wrap gap-1.5">
            {allProjects.map(p => <Chip key={p.id} on={projects.includes(p.id)} onClick={() => toggle(projects, setProjects, p.id)}>{p.name}</Chip>)}
          </div>
        ) : <p className="text-[13px] text-muted">There are no projects yet. Start one first — a credential always belongs to at least one project.</p>}
        {tried && !projects.length ? <p className="text-xs text-bad">Pick at least one project.</p>
          : <p className="text-xs text-muted">It can only be used on these projects.</p>}
      </div>

      <div className="space-y-2">
        <div className="text-[12px] font-medium">Teammates</div>
        {!projects.length ? <p className="text-[13px] text-muted">Pick a project to choose teammates.</p>
          : !onProjects.length ? <p className="text-[13px] text-muted">No AI teammates are on those projects yet.</p>
          : <div className="flex flex-wrap gap-1.5">
            {onProjects.map(m => <Chip key={m.id} on={agents.includes(m.id)} onClick={() => toggle(agents, setAgents, m.id)}>{name(m.id)}</Chip>)}
          </div>}
        <p className="text-xs text-muted">{eligibleAgents.length ? 'Only the teammates picked here may use it.' : 'None picked = everyone on those projects may use it.'}</p>
      </div>

      <fieldset className="space-y-2 border-t border-line pt-4">
        <legend className="text-[12px] font-medium">What they may do</legend>
        <div role="radiogroup" className="grid gap-2 sm:grid-cols-2">
          {MODES.map(m => (
            <Choice key={m} on={mode === m} onClick={() => pickMode(m)} title={MODE_TXT[m]} desc={MODE_DESC[m]} />
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-[12px] font-medium">When you approve</legend>
        <div role="radiogroup" className="grid gap-2">
          {APPROVALS.map(a => {
            const off = a === 'never' && mode === 'act'
            return <Choice key={a} on={approval === a} disabled={off} onClick={() => setApproval(a)} title={APPROVAL_TXT[a]}
              desc={off ? 'Not for a credential that can act — sending, posting, buying or changing needs your approval at least the first time on each project.' : APPROVAL_DESC[a]} />
          })}
        </div>
      </fieldset>

      <Field label="Notes" hint="Visible to the teammates who may use it — e.g. what it’s for, limits, which account. Never put the secret here.">
        <Textarea rows={3} value={notes} onChange={e => setNotes(e.target.value)} />
      </Field>

      {err && <ErrorNote error={err} />}
      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={save.isPending}>{isNew ? 'Add credential' : 'Save changes'}</Button>
      </div>
      <p className="flex gap-1.5 text-xs text-muted"><Info className="mt-0.5 size-3.5 shrink-0" />
        Changing projects or teammates drops earlier approvals that no longer fit.</p>
    </form>
  )
}

function Choice({ on, disabled, onClick, title, desc }: { on: boolean; disabled?: boolean; onClick: () => void; title: string; desc: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} disabled={disabled} onClick={onClick}
      className={cx('flex items-start gap-2.5 border px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-60',
        on ? 'border-accent bg-accent-soft' : 'border-line bg-surface enabled:hover:border-line-strong')}>
      <span aria-hidden className={cx('mt-1 size-3 shrink-0 rounded-full border', on ? 'border-accent bg-accent' : 'border-line-strong')} />
      <span className="min-w-0">
        <span className={cx('block text-[13px] font-medium', on && 'text-accent')}>{title}</span>
        <span className="block text-[12px] text-muted">{desc}</span>
      </span>
    </button>
  )
}
