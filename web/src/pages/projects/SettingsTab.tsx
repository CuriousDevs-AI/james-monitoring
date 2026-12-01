import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, FolderKanban, RotateCcw } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import {
  Avatar, Badge, Button, Card, CardHeader, cx, ErrorNote, Field, Input, Select, Spinner, Textarea,
} from '@/components/ui'
import {
  ACTION_TXT, LEVEL_TONE, LEVEL_TXT, SRC_TXT, errMsg, modelLabel, type ProjectDetail,
} from './shared'
import { Chip, TOOL_NAMES, TOOL_TXT } from '@/pages/people/common'

/* ---------- API shapes ---------- */
interface Llm { provider?: string; model?: string; allow_free?: boolean }
type Perms = Record<string, string>
interface AgentOverride { role?: string; llm?: Llm | null; instructions?: string; permissions?: Perms; tools?: string[] | null }
interface SettingsPerson {
  id: string; name: string; role: string; model: string; model_source: string; assistant?: boolean
  permissions: Record<string, { level: string; source: string }>
  /** This project's grant (null = inherit theirs), their own grant, and what they can use here as saved. */
  tools?: string[] | null; tools_own?: string[] | null; tools_effective?: string[]
}
interface SettingsResp {
  company: { llm: Llm; permissions: Perms; tools_available?: Record<string, boolean> }
  tool_names?: string[]
  llm: Llm; instructions: string; permissions: Perms
  agents: Record<string, AgentOverride>
  people: SettingsPerson[]
}
interface CatalogEntry { id: string; label: string; models?: string[]; providers?: { provider: string; models: string[] }[] }

/** Used only if the catalog can't be loaded, so the provider list is never empty. */
const FALLBACK_PROVIDERS: [string, string][] = [
  ['claude-code', 'Claude subscription — claude CLI'], ['codex-cli', 'ChatGPT / Codex subscription — codex CLI'],
  ['opencode', 'OpenCode'], ['ollama', 'Ollama — models on this machine'], ['openrouter', 'OpenRouter'], ['gemini', 'Gemini API'],
  ['groq', 'Groq API'], ['mistral', 'Mistral API'], ['bedrock', 'Amazon Bedrock'], ['anthropic', 'Anthropic API key'], ['openai', 'OpenAI API key'],
]

/* ---------- Form state ---------- */
interface ModelForm { provider: string; model: string; allow_free: boolean }
/** tools: null = inherit from the person; a list (even empty) = exactly those tools on this project. */
interface PersonForm { role: string; llm: ModelForm; instructions: string; permissions: Perms; tools: string[] | null }
interface Form {
  name: string; status: string; description: string; lead: string; channel: string; repo: string; tg: string
  auto_tasks: boolean
  llm: ModelForm; instructions: string; permissions: Perms; agents: Record<string, PersonForm>
}
const toModelForm = (l?: Llm | null): ModelForm => ({ provider: l?.provider ?? '', model: l?.model ?? '', allow_free: !!l?.allow_free })
const fromModelForm = (m: ModelForm) => (m.provider ? { provider: m.provider, model: m.model.trim(), allow_free: m.allow_free } : null)
const cleanPerms = (p: Perms) => Object.fromEntries(Object.entries(p).filter(([, v]) => v))

function initialForm(p: ProjectDetail, d: SettingsResp): Form {
  return {
    name: p.name ?? '', status: p.status || 'active', description: p.description ?? '', lead: p.lead ?? '',
    channel: p.channel ?? '', repo: p.repo ?? '', tg: p.telegram_chat_id ? String(p.telegram_chat_id) : '',
    auto_tasks: p.auto_tasks === true,
    llm: toModelForm(d.llm), instructions: d.instructions ?? '', permissions: { ...(d.permissions ?? {}) },
    agents: Object.fromEntries(d.people.map(x => {
      const a = d.agents?.[x.id] ?? {}
      const tools = a.tools ?? x.tools ?? null
      return [x.id, { role: a.role ?? '', llm: toModelForm(a.llm), instructions: a.instructions ?? '', permissions: { ...(a.permissions ?? {}) },
        tools: tools === null ? null : [...tools] }]
    })),
  }
}

export function SettingsTab({ p }: { p: ProjectDetail }) {
  const q = useQuery({ queryKey: ['project-settings', p.id], queryFn: () => api.get<SettingsResp>('/api/project/settings', { id: p.id }) })
  const cat = useQuery({ queryKey: ['models-catalog'], queryFn: () => api.get<CatalogEntry[]>('/api/models/catalog'), staleTime: 60_000 })
  if (q.isPending) return <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-muted"><Spinner /> Loading settings…</div>
  if (q.isError) return <ErrorNote error={q.error} />
  return <SettingsForm key={p.id} p={p} d={q.data} catalog={cat.data ?? null} />
}

function SettingsForm({ p, d, catalog }: { p: ProjectDetail; d: SettingsResp; catalog: CatalogEntry[] | null }) {
  const { state } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const [saved, setSaved] = useState(() => initialForm(p, d))
  const [f, setF] = useState(saved)
  const [error, setError] = useState('')
  const dirty = JSON.stringify(f) !== JSON.stringify(saved)
  const actions = (state.action_types as string[] | undefined) ?? Object.keys(ACTION_TXT)
  const delivery = state.delivery as { home?: string } | undefined
  const onProject = (state.members ?? []).filter(m => p.members.includes(m.id))
  const companyModel = (d.company.llm.provider ?? '') + (d.company.llm.model ? '/' + d.company.llm.model : '')

  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF(x => ({ ...x, [k]: v }))
  const setAgent = (id: string, patch: Partial<PersonForm>) => setF(x => ({ ...x, agents: { ...x.agents, [id]: { ...x.agents[id], ...patch } } }))

  const save = useMutation({
    mutationFn: async () => {
      if (!f.name.trim()) throw new Error('The project needs a name.')
      await api.post('/api/projects', {
        id: p.id, name: f.name, description: f.description, lead: f.lead, status: f.status, repo: f.repo,
        channel: f.channel, telegram_chat_id: f.tg, auto_tasks: f.auto_tasks,
      })
      await api.post('/api/project/settings', {
        id: p.id, llm: fromModelForm(f.llm), instructions: f.instructions, permissions: cleanPerms(f.permissions),
        agents: Object.fromEntries(Object.entries(f.agents).map(([id, a]) => [id, {
          role: a.role, llm: fromModelForm(a.llm), instructions: a.instructions, permissions: cleanPerms(a.permissions),
          tools: a.tools,
        }])),
      })
    },
    onSuccess: () => { ui.toast(`${f.name} saved`); setSaved(f); setError(''); qc.invalidateQueries() },
    onError: e => { setError(errMsg(e)); ui.toast(errMsg(e), 'bad') },
  })

  return (
    <div className="space-y-8 pb-4">
      {/* 1 — the project */}
      <section>
        <SectionTitle n={1} title="The project" />
        <Card className="space-y-4 px-5 py-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={!f.name.trim() ? 'The project needs a name.' : undefined}>
              <Input value={f.name} onChange={e => set('name', e.target.value)} />
            </Field>
            <Field label="Status">
              <Select value={f.status} onChange={e => set('status', e.target.value)}>
                <option value="active">Active</option>
                <option value="paused">Paused — nobody works on it</option>
                <option value="done">Done</option>
              </Select>
            </Field>
          </div>
          <Field label="Brief">
            <Textarea rows={3} value={f.description} onChange={e => set('description', e.target.value)}
              placeholder="What it is and the goal — everyone on the project reads this" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Lead">
              <Select value={f.lead} onChange={e => set('lead', e.target.value)}>
                <option value="">No lead (the manager answers)</option>
                {onProject.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label="Room lives on">
              <Select value={f.channel} onChange={e => set('channel', e.target.value)}>
                <option value="">Company default ({delivery?.home || 'console only'})</option>
                <option value="telegram">Telegram</option>
                <option value="slack">Slack</option>
                <option value="console">Console only</option>
              </Select>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Code repo" hint="Local path of its git repo, for code tasks">
              <Input value={f.repo} onChange={e => set('repo', e.target.value)} placeholder="optional" />
            </Field>
            <Field label="Telegram group (optional)" hint="Its own Telegram group id (-100…)">
              <Input className="font-mono" value={f.tg} onChange={e => set('tg', e.target.value)} placeholder="optional" />
            </Field>
          </div>
          <div className="border-t border-line pt-4">
            <div className="mb-1.5 text-[13px] font-medium">Planner tasks</div>
            <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
              <input type="checkbox" checked={f.auto_tasks} onChange={e => set('auto_tasks', e.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]" />
              <span className="min-w-0">
                Create the planner's tasks automatically
                <span className="block text-[12px] text-muted">
                  {f.auto_tasks ? 'When the board runs empty, the planner\'s next tasks go straight onto it.'
                    : 'The planner only drafts the next tasks — you add them from the Plan tab.'}
                </span>
              </span>
            </label>
          </div>
          <p className="text-[12px] text-muted">People are added on the Team tab.</p>
        </Card>
      </section>

      {/* 2 — how people work here */}
      <section>
        <SectionTitle n={2} title="How people work here"
          sub="These override the company's and each person's own settings, only on this project. Blank = use theirs." />
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="self-start">
            <CardHeader icon={<FolderKanban />} title="Everyone on this project" />
            <div className="space-y-4 px-5 pb-5">
              <ModelPicker label="Model" value={f.llm} onChange={v => set('llm', v)} catalog={catalog}
                fallback={`Default (company: ${modelLabel(companyModel)})`} />
              <Field label="Project instructions">
                <Textarea rows={5} value={f.instructions} onChange={e => set('instructions', e.target.value)}
                  placeholder="What everyone on this project should know and follow — the audience, tone, definitions of done, what never to do…" />
              </Field>
              <PermGrid label="What people may do on their own here" actions={actions} value={f.permissions}
                onChange={v => set('permissions', v)} inherited={a => d.company.permissions[a]} inheritedFrom="Default" />
            </div>
          </Card>
          <div className="space-y-3">
            <p className="text-[12.5px] text-muted">Per person on this project — only if someone needs something different:</p>
            {d.people.length === 0 ? <Card className="px-5 py-4 text-[13px] text-muted">Add people on the Team tab first.</Card>
              : d.people.map(x => <PersonOverride key={x.id} x={x} projectName={p.name} value={f.agents[x.id]} catalog={catalog}
                actions={actions} toolNames={d.tool_names ?? TOOL_NAMES} avail={d.company.tools_available ?? {}}
                onChange={patch => setAgent(x.id, patch)} />)}
          </div>
        </div>
      </section>

      {/* 3 — who ends up with what */}
      <section>
        <SectionTitle n={3} title="Who ends up with what" sub="As saved. Hover a level to see where it comes from." />
        <Card>
          {d.people.length === 0 ? <p className="px-5 py-4 text-[13px] text-muted">Nobody on this project yet.</p> : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="text-left text-[11.5px] text-muted">
                      <th className="px-4 py-2.5 font-medium">Person</th>
                      <th className="px-4 py-2.5 font-medium">Model</th>
                      {actions.map(a => <th key={a} className="px-2 py-2.5 font-medium">{ACTION_TXT[a] ?? a}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line border-t border-line">
                    {d.people.map(x => (
                      <tr key={x.id}>
                        <td className="px-4 py-2.5 whitespace-nowrap">{x.name}</td>
                        <td className="px-4 py-2.5">
                          <div>{modelLabel(x.model)}</div>
                          <div className="text-[11.5px] text-muted">{SRC_TXT[x.model_source] ?? x.model_source}</div>
                        </td>
                        {actions.map(a => {
                          const pm = x.permissions[a]
                          return <td key={a} className="px-2 py-2.5" title={pm ? `from: ${SRC_TXT[pm.source] ?? pm.source}` : undefined}>
                            {pm ? <Badge tone={LEVEL_TONE[pm.level]}>{LEVEL_TXT[pm.level] ?? pm.level}</Badge> : <span className="text-faint">—</span>}
                          </td>
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="divide-y divide-line md:hidden">
                {d.people.map(x => (
                  <li key={x.id} className="space-y-2 px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Avatar name={x.name} size={22} />
                      <span className="text-[13.5px] font-medium">{x.name}</span>
                    </div>
                    <p className="text-[12.5px]">{modelLabel(x.model)} <span className="text-muted">· {SRC_TXT[x.model_source] ?? x.model_source}</span></p>
                    <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[12.5px]">
                      {actions.map(a => {
                        const pm = x.permissions[a]
                        return [
                          <dt key={a + 'k'} className="text-muted">{ACTION_TXT[a] ?? a}</dt>,
                          <dd key={a + 'v'} title={pm ? `from: ${SRC_TXT[pm.source] ?? pm.source}` : undefined}>
                            {pm ? <Badge tone={LEVEL_TONE[pm.level]}>{LEVEL_TXT[pm.level] ?? pm.level}</Badge> : '—'}
                          </dd>,
                        ]
                      })}
                    </dl>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </section>

      {/* Save bar */}
      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-3 border-t border-line bg-canvas/95 px-4 py-3 backdrop-blur sm:-mx-8 sm:px-8">
        {dirty ? <Badge tone="warn" dot>Unsaved changes</Badge> : <span className="text-[12.5px] text-muted">All changes saved</span>}
        {error && <span className="min-w-0 flex-1 truncate text-[13px] text-bad" role="alert">{error}</span>}
        <span className="flex-1" />
        {dirty && <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => { setF(saved); setError('') }}>Discard</Button>}
        <Button variant="primary" icon={<Check className="size-4" />} disabled={!dirty || !f.name.trim()} loading={save.isPending}
          onClick={() => save.mutate()}>Save project settings</Button>
      </div>
    </div>
  )
}

function SectionTitle({ n, title, sub }: { n: number; title: string; sub?: string }) {
  return (
    <div className="mb-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
      <span className="flex size-5 items-center justify-center self-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">{n}</span>
      <h2 className="text-[15px] font-semibold">{title}</h2>
      {sub && <span className="text-[12.5px] text-muted">{sub}</span>}
    </div>
  )
}

function ModelPicker({ label, value, onChange, catalog, fallback }:
  { label: string; value: ModelForm; onChange: (v: ModelForm) => void; catalog: CatalogEntry[] | null; fallback: string }) {
  const listId = useId()
  const providers: [string, string][] = catalog?.length ? catalog.map(c => [c.id, c.label]) : FALLBACK_PROVIDERS
  if (value.provider && !providers.some(([id]) => id === value.provider)) providers.push([value.provider, value.provider])
  const entry = catalog?.find(c => c.id === value.provider)
  const suggestions = [...(entry?.models ?? []), ...(entry?.providers ?? []).flatMap(x => x.models)]
  return (
    <div className="space-y-1.5">
      <span className="text-[13px] font-medium">{label}</span>
      <div className="grid gap-2 sm:grid-cols-2">
        <Select aria-label={`${label}: provider`} value={value.provider} onChange={e => onChange({ ...value, provider: e.target.value })}>
          <option value="">{fallback}</option>
          {providers.map(([id, l]) => <option key={id} value={id}>{l}</option>)}
        </Select>
        <Input aria-label={`${label}: model`} list={suggestions.length ? listId : undefined} value={value.model} disabled={!value.provider}
          onChange={e => onChange({ ...value, model: e.target.value })}
          placeholder={value.provider === 'opencode' ? 'e.g. opencode/big-pickle' : "blank = the tool's default"} />
        {suggestions.length > 0 && <datalist id={listId}>{suggestions.map(m => <option key={m} value={m} />)}</datalist>}
      </div>
      {value.provider && (
        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          <input type="checkbox" className="accent-accent" checked={value.allow_free} onChange={e => onChange({ ...value, allow_free: e.target.checked })} />
          Allow a free OpenCode model (isolated)
        </label>
      )}
    </div>
  )
}

function PermGrid({ label, actions, value, onChange, inherited, inheritedFrom }:
  { label: string; actions: string[]; value: Perms; onChange: (v: Perms) => void; inherited: (a: string) => string | undefined; inheritedFrom: string }) {
  return (
    <div className="space-y-1.5">
      <span className="text-[13px] font-medium">{label}</span>
      <div className="divide-y divide-line rounded-lg border border-line">
        {actions.map(a => {
          const own = value[a] ?? ''
          const eff = own || inherited(a) || ''
          return (
            <div key={a} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
              <span className={cx('size-2 shrink-0 rounded-full', eff === 'green' ? 'bg-ok' : eff === 'yellow' ? 'bg-warn' : eff === 'red' ? 'bg-bad' : 'bg-line-strong',
                !own && 'opacity-40')} aria-hidden />
              <span className="min-w-0 flex-1 basis-40 text-[13px]">{ACTION_TXT[a] ?? a}</span>
              <Select aria-label={ACTION_TXT[a] ?? a} className="h-8 w-full text-[13px] sm:w-48" value={own}
                onChange={e => { const next = { ...value }; if (e.target.value) next[a] = e.target.value; else delete next[a]; onChange(next) }}>
                <option value="">{inheritedFrom} ({LEVEL_TXT[inherited(a) ?? ''] ?? 'inherit'})</option>
                {(['green', 'yellow', 'red'] as const).map(l => <option key={l} value={l}>{LEVEL_TXT[l]}</option>)}
              </Select>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Outside tools for one person on this project: inherit their own grant, an explicit grant here, or none. */
function ToolsGrant({ x, value, onChange, toolNames, avail }:
  { x: SettingsPerson; value: string[] | null; onChange: (v: string[] | null) => void; toolNames: string[]; avail: Record<string, boolean> }) {
  const mode = value === null ? 'inherit' : value.length === 0 ? 'none' : 'grant'
  const own = x.tools_own ?? null
  const ownTxt = own === null ? 'everything the company enabled' : own.length ? own.map(t => TOOL_TXT[t] ?? t).join(', ') : 'no outside tools'
  const on = (t: string) => (value === null ? own === null || own.includes(t) : value.includes(t))
  const toggle = (t: string) => {
    const cur = value ?? []
    onChange(cur.includes(t) ? cur.filter(v => v !== t) : toolNames.filter(n => n === t || cur.includes(n)))
  }
  return (
    <div className="space-y-1.5">
      <span className="text-[13px] font-medium">Outside tools on this project</span>
      <Select aria-label="Outside tools on this project" value={mode} onChange={e => {
        const m = e.target.value
        onChange(m === 'inherit' ? null : m === 'none' ? [] : (value?.length ? value : (own ?? toolNames.filter(t => avail[t]))))
      }}>
        <option value="inherit">Same as their own ({ownTxt})</option>
        <option value="grant">Only the tools picked here</option>
        <option value="none">No outside tools here</option>
      </Select>
      <div className="divide-y divide-line rounded-lg border border-line">
        {toolNames.map(t => (
          <div key={t} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <span className="min-w-0 flex-1 basis-40 text-[13px]">{TOOL_TXT[t] ?? t} <span className="font-mono text-[11.5px] text-faint">{t}</span></span>
            <Badge tone={avail[t] ? 'ok' : 'neutral'}>{avail[t] ? 'Company: on' : 'Company: off'}</Badge>
            <Chip on={on(t)} disabled={mode !== 'grant'} onClick={() => toggle(t)}
              title={mode !== 'grant' ? 'Pick "Only the tools picked here" to change this' : undefined}>
              {on(t) ? 'Granted' : 'Not granted'}
            </Chip>
          </div>
        ))}
      </div>
      <p className="text-[11.5px] text-muted">
        A tool the company hasn't enabled (Integrations) can't be used even if granted. Can use here now (as saved):{' '}
        {x.assistant ? 'none — assistants have no outside tools' : (x.tools_effective ?? []).map(t => TOOL_TXT[t] ?? t).join(', ') || 'no outside tools'}
      </p>
    </div>
  )
}

function PersonOverride({ x, projectName, value, catalog, actions, toolNames, avail, onChange }:
  { x: SettingsPerson; projectName: string; value: PersonForm; catalog: CatalogEntry[] | null; actions: string[]
    toolNames: string[]; avail: Record<string, boolean>; onChange: (patch: Partial<PersonForm>) => void }) {
  const custom = !!(value.role || value.llm.provider || value.instructions || Object.values(value.permissions).some(Boolean)
    || value.tools !== null)
  const [open, setOpen] = useState(custom)
  return (
    <Card>
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-3 text-left">
        <ChevronRight className={cx('size-4 shrink-0 text-muted transition', open && 'rotate-90')} />
        <Avatar name={x.name} size={24} />
        <span className="text-[13.5px] font-medium">{x.name}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{value.role || x.role}</span>
        {custom && <Badge tone="accent">custom here</Badge>}
        <Badge>{modelLabel(x.model)}</Badge>
        <span className="text-[11.5px] text-faint">· {SRC_TXT[x.model_source] ?? x.model_source}</span>
      </button>
      {open && (
        <div className="space-y-4 border-t border-line px-4 py-4">
          <Field label="Role on this project">
            <Input value={value.role} onChange={e => onChange({ role: e.target.value })}
              placeholder={`e.g. tech reviewer on ${projectName} (their role elsewhere: ${x.role})`} />
          </Field>
          <ModelPicker label="Model on this project" value={value.llm} onChange={llm => onChange({ llm })} catalog={catalog}
            fallback={`Default (now: ${modelLabel(x.model)})`} />
          <Field label="Instructions for them here">
            <Textarea rows={3} value={value.instructions} onChange={e => onChange({ instructions: e.target.value })}
              placeholder={`Only for ${x.name} on ${projectName} — e.g. "review every PR within a day"`} />
          </Field>
          <PermGrid label="What they may do on their own here" actions={actions} value={value.permissions}
            onChange={permissions => onChange({ permissions })} inherited={a => x.permissions[a]?.level} inheritedFrom="Default" />
          {!x.assistant && <ToolsGrant x={x} value={value.tools} onChange={tools => onChange({ tools })} toolNames={toolNames} avail={avail} />}
        </div>
      )}
    </Card>
  )
}

