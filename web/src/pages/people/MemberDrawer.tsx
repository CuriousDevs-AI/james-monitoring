import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, Check, ExternalLink, MessageSquare, Pause, Pencil, Pin, PinOff, Play, Plus, Trash2, UserMinus, X } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { STATUS_LABEL, STATUS_TONE } from '@/lib/format'
import {
  Avatar, Badge, Button, Card, Dialog, Drawer, Empty, ErrorNote, Field, IconButton, Input, Select, Spinner, Textarea, type Tone,
} from '@/components/ui'
import { ACTION_TXT, Chip, DangerGhost, errText, LEVEL_TXT, LiveBadge, modelLabel, ModelFields, ProjectChips, Section, TOOL_NAMES, TOOL_TXT, type Live } from './common'
import type { TeamMember } from './MemberCard'

interface MemberTask { id: string; title: string; status: string }
interface MemberDetail {
  id: string; name: string; role: string; manager: boolean; status: string[]; projects: string[]; persona: string
  llm: { own: boolean; provider: string; model: string; allow_free: boolean }; permissions: Record<string, string>
  department: string; assistant: boolean; skill_files: string[]; tasks: MemberTask[]; log: string; live?: Live
  tools?: string[] | null; tools_effective?: string[]; tools_available?: Record<string, boolean>
  tool_caps?: Record<string, number>; tool_uses_today?: Record<string, number>
}
interface MemberStatus { ok: boolean; username?: string; in_group?: boolean; manager?: boolean; reads_groups?: boolean; error?: string }
interface MemoryEntry { id: string; text: string; pinned: boolean; date?: string }
interface Reminder { id: string; at: string; text: string; member: string }

const PERSON_TONE: Record<string, Tone> = { 'on track': 'ok', 'at risk': 'warn', blocked: 'bad', 'not started': 'neutral' }

export function MemberDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['member', id], enabled: !!id,
    queryFn: () => api.get<MemberDetail>('/api/member', { id: id! }),
  })
  const m = q.data
  return (
    <Drawer open={!!id} onClose={onClose} width={640}
      title={m?.name ?? 'Profile'} sub={m?.role}>
      {q.isPending ? <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
        : q.isError ? <ErrorNote error={q.error} />
        : <Profile key={m!.id} m={m!} onRemoved={onClose} />}
    </Drawer>
  )
}

function Profile({ m, onRemoved }: { m: MemberDetail; onRemoved: () => void }) {
  const { state, can, name } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const admin = can('admin')
  const isOwner = state.me?.role === 'owner'
  const paused = (state.paused ?? []).includes(m.id) || !!state.members?.find(x => x.id === m.id)?.paused
  const actionTypes = (state.action_types as string[] | undefined) ?? []
  const companyPerms = (state.permissions as Record<string, string> | undefined) ?? {}
  const departments = (state.departments as { id: string; name: string }[] | undefined) ?? []
  const nowModel = state.members?.find(x => x.id === m.id)?.model

  const [role, setRole] = useState(m.role)
  const [projects, setProjects] = useState(m.projects ?? [])
  const [dept, setDept] = useState(m.department ?? '')
  const [assistant, setAssistant] = useState(!!m.assistant)
  const [provider, setProvider] = useState(m.llm.own ? m.llm.provider : '')
  const [model, setModel] = useState(m.llm.own ? m.llm.model : '')
  const [allowFree, setAllowFree] = useState(!!(m.llm.own && m.llm.allow_free))
  const [perms, setPerms] = useState<Record<string, string>>(m.permissions ?? {})
  const [persona, setPersona] = useState(m.persona ?? '')
  const [showDone, setShowDone] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const team = useQuery({ queryKey: ['team'], queryFn: () => api.get<{ members: TeamMember[] }>('/api/team') })
  const tm = team.data?.members.find(x => x.id === m.id)
  const live = m.live ?? tm?.live
  const manager = name(state.manager ?? '') || 'the manager'
  const remove = useMutation({
    mutationFn: () => api.post<{ tasks_moved?: string[] }>('/api/remove', { id: m.id }),
    onSuccess: r => {
      setConfirmRemove(false)
      ui.toast(`Removed ${m.name}` + (r.tasks_moved?.length ? ` — ${r.tasks_moved.length} open task${r.tasks_moved.length > 1 ? 's' : ''} went to ${manager}` : ''))
      qc.invalidateQueries()
      onRemoved()
    },
    onError: e => ui.toast(errText(e), 'bad'),
  })

  const pause = useMutation({
    mutationFn: () => api.post<{ message?: string }>('/api/pause', { who: m.id, pause: !paused }),
    onSuccess: r => { ui.toast(r?.message || (paused ? 'Resumed' : 'Paused')); qc.invalidateQueries() },
    onError: e => ui.toast(errText(e), 'bad'),
  })
  const save = useMutation({
    mutationFn: () => api.post('/api/member', {
      id: m.id, role, projects, persona, department: dept,
      ...(isOwner && !m.manager ? { assistant } : {}),
      llm: { provider, model, allow_free: allowFree },
      permissions: Object.fromEntries(Object.entries(perms).filter(([, v]) => v)),
    }),
    onSuccess: () => { ui.toast('Profile saved'); qc.invalidateQueries() },
    onError: e => ui.toast(errText(e), 'bad'),
  })

  const status = m.status?.[0] ?? ''
  const open = m.tasks.filter(t => t.status !== 'done' && t.status !== 'cut')
  const finished = m.tasks.length - open.length
  const shown = showDone ? m.tasks : open
  const ro = !admin

  return (
    <div>
      <div className="mb-4 border border-line bg-sunken px-3.5 py-3" aria-live="polite">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11.5px] font-semibold tracking-wide text-faint uppercase">Right now</span>
          {live ? <LiveBadge live={live} /> : <span className="text-[12.5px] text-faint">Unknown</span>}
          <span className="flex-1" />
          {live?.task && <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => ui.openTask(live.task!)}>Open {live.task}</Button>}
          {live?.ask && can('approve') && <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => nav('/inbox')}>Open Inbox</Button>}
        </div>
        {live?.detail && <p className="mt-1 text-[13px] break-words">{live.detail}</p>}
      </div>
      <div className="flex items-center gap-3">
        <Avatar name={m.name} size={48} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {m.manager && <Badge tone="info">Manager</Badge>}
            {m.assistant && <Badge tone="info">Personal assistant</Badge>}
            {status && <Badge tone={PERSON_TONE[status] ?? 'neutral'} dot>{status}</Badge>}
            {paused && <Badge tone="warn">Paused</Badge>}
          </div>
          {m.status?.[1] && <p className="mt-1 line-clamp-2 text-[12.5px] text-muted">{m.status[1]}</p>}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {tm && (tm.has_token ? (admin ? <TelegramStatus id={m.id} /> : <Badge tone="accent">Telegram</Badge>) : <Badge>Console only</Badge>)}
            {tm && <Badge>{tm.persona_lines ? `Persona · ${tm.persona_lines} lines` : 'No persona'}</Badge>}
          </div>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {can('chat') && <Button size="sm" icon={<MessageSquare className="size-3.5" />} onClick={() => nav(`/chat/${m.id}`)}>Message</Button>}
        {can('task') && <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => ui.newTask({ owner: m.id })}>Task</Button>}
        {admin && <Button size="sm" icon={paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          loading={pause.isPending} onClick={() => pause.mutate()}>{paused ? 'Resume' : 'Pause'}</Button>}
        <span className="flex-1" />
        {admin && !m.manager && <DangerGhost icon={<UserMinus className="size-3.5" />} onClick={() => setConfirmRemove(true)}>Remove</DangerGhost>}
      </div>
      <Dialog open={confirmRemove} onClose={() => setConfirmRemove(false)} title={`Remove ${m.name}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmRemove(false)}>Keep {m.name}</Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove</Button>
        </>}>
        <p className="text-[14px]">{m.name} leaves the team. Their open tasks go to <b>{manager}</b> to hand out again.</p>
        <p className="mt-2 text-[13px] text-muted">Their persona, memory and work stay in the team repo history.</p>
      </Dialog>

      <Section title={`Tasks · ${open.length} open`}
        action={finished > 0 && <Button size="sm" variant="ghost" onClick={() => setShowDone(v => !v)}>{showDone ? 'Hide finished' : `Show finished (${finished})`}</Button>}>
        {shown.length ? (
          <Card className="overflow-hidden">
            <ul className="divide-y divide-line">
              {shown.map(t => (
                <li key={t.id}>
                  <button type="button" onClick={() => ui.openTask(t.id)} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-raised">
                    <span className="font-mono text-[11.5px] text-faint">{t.id}</span>
                    <span className="min-w-0 flex-1 truncate text-[13.5px]">{t.title}</span>
                    <Badge tone={STATUS_TONE[t.status] ?? 'neutral'}>{STATUS_LABEL[t.status] ?? t.status}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        ) : <p className="text-[13px] text-muted">No open tasks.</p>}
      </Section>

      <Section title="Profile">
        {ro && <p className="mb-3 text-xs text-muted">Only the founder and admins can change a profile.</p>}
        <div className="space-y-4">
          <Field label="Role"><Input value={role} disabled={ro} onChange={e => setRole(e.target.value)} /></Field>
          <div className="space-y-1.5">
            <span className="text-[13px] font-medium">Projects</span>
            <ProjectChips projects={state.projects ?? []} value={projects} onChange={setProjects} disabled={ro} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Department">
              <Select value={dept} disabled={ro} onChange={e => setDept(e.target.value)}>
                <option value="">No department</option>
                {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </Field>
            <div className="space-y-1.5">
              <span className="text-[13px] font-medium">Personal assistant</span>
              <label className="flex items-start gap-2 text-[12.5px] text-muted">
                <input type="checkbox" className="mt-0.5" checked={assistant}
                  disabled={ro || m.manager || !isOwner} onChange={e => setAssistant(e.target.checked)} />
                <span>Works only for you: private chat and tasks, reminders, a morning brief{!isOwner && ' (only the founder can change this)'}</span>
              </label>
            </div>
          </div>
          <div className="space-y-1.5">
            <span className="text-[13px] font-medium">AI model — each person can run on a different one</span>
            <ModelFields provider={provider} model={model} onProvider={setProvider} onModel={setModel} disabled={ro}
              defaultPlaceholder="blank = the tool's default · e.g. sonnet, opus, gpt-5-codex" />
            <label className="flex items-start gap-2 text-[12.5px] text-muted">
              <input type="checkbox" className="mt-0.5" checked={allowFree} disabled={ro} onChange={e => setAllowFree(e.target.checked)} />
              <span>Allow a free OpenCode model for this person (isolated; runs OpenCode's own agent)</span>
            </label>
            {nowModel && <p className="text-xs text-muted">Now: {modelLabel(nowModel)}</p>}
          </div>
          {actionTypes.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-[13px] font-medium">What they may do on their own</span>
              <div className="divide-y divide-line border border-line">
                {actionTypes.map(a => (
                  <div key={a} className="flex flex-col gap-1.5 px-3 py-2 sm:flex-row sm:items-center">
                    <span className="flex-1 text-[13px]">{ACTION_TXT[a] ?? a}</span>
                    <Select aria-label={ACTION_TXT[a] ?? a} className="sm:w-52" value={perms[a] ?? ''} disabled={ro}
                      onChange={e => setPerms(p => ({ ...p, [a]: e.target.value }))}>
                      <option value="">Company ({LEVEL_TXT[companyPerms[a]] ?? companyPerms[a] ?? 'default'})</option>
                      {['green', 'yellow', 'red'].map(l => <option key={l} value={l}>{LEVEL_TXT[l]}</option>)}
                    </Select>
                  </div>
                ))}
              </div>
            </div>
          )}
          <Field label="Persona — what the agent reads"
            hint={m.skill_files.length ? <>Stored skill package: <span className="font-mono">{m.skill_files.join(', ')}</span></> : undefined}>
            <Textarea value={persona} disabled={ro} onChange={e => setPersona(e.target.value)} spellCheck={false}
              className="min-h-[300px] font-mono" style={{ fontSize: 12 }} />
          </Field>
          {admin && (
            <div className="flex justify-end">
              <Button variant="primary" icon={<Check className="size-4" />} loading={save.isPending} onClick={() => save.mutate()}>Save profile</Button>
            </div>
          )}
        </div>
      </Section>

      {!m.assistant && m.tools_available && <Section title="Tools"><ToolGrants m={m} ro={ro} /></Section>}

      <Section title="Memory — pinned corrections are binding">
        {admin ? <MemoryEditor id={m.id} /> : <p className="text-[13px] text-muted">Only the founder and admins see what someone remembers.</p>}
      </Section>

      {m.assistant && <Section title="Reminders"><Reminders member={m.id} /></Section>}

      <Section title="Activity">
        {m.log ? <pre className="max-h-80 overflow-auto border border-line bg-sunken p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-muted">{m.log}</pre>
          : <p className="text-[13px] text-muted">No activity yet.</p>}
      </Section>
    </div>
  )
}

/** Which outside tools this person may use. Unset = everything the company enabled; a list = exactly those. */
function ToolGrants({ m, ro }: { m: MemberDetail; ro: boolean }) {
  const ui = useUI()
  const qc = useQueryClient()
  const avail = m.tools_available ?? {}
  const [grant, setGrant] = useState<string[] | null>(m.tools ?? null)
  const dirty = JSON.stringify(grant) !== JSON.stringify(m.tools ?? null)
  const save = useMutation({
    mutationFn: () => api.post('/api/member', { id: m.id, tools: grant }),
    onSuccess: () => { ui.toast('Tools saved'); qc.invalidateQueries({ queryKey: ['member', m.id] }) },
    onError: e => ui.toast(errText(e), 'bad'),
  })
  const on = (t: string) => grant === null || grant.includes(t)
  const toggle = (t: string) => setGrant(g => {
    const cur = g ?? TOOL_NAMES.filter(x => avail[x])
    return cur.includes(t) ? cur.filter(x => x !== t) : [...cur, t]
  })
  return (
    <div className="space-y-2.5">
      <p className="text-[12.5px] text-muted">Give each agent only the tools it needs. A tool the company hasn't enabled (Integrations) can't be used even if granted.</p>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={grant === null} disabled={ro}
          onChange={e => setGrant(e.target.checked ? null : TOOL_NAMES.filter(x => avail[x]))} />
        Everything the company enabled
      </label>
      <div className="divide-y divide-line border border-line">
        {TOOL_NAMES.map(t => (
          <div key={t} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <span className="flex-1 text-[13px]">{TOOL_TXT[t]} <span className="font-mono text-[11.5px] text-faint">{t}</span></span>
            <Badge tone={avail[t] ? 'ok' : 'neutral'}>{avail[t] ? 'Company: on' : 'Company: off'}</Badge>
            <Chip on={on(t)} disabled={ro || grant === null} onClick={() => toggle(t)}>{on(t) ? 'Granted' : 'Not granted'}</Chip>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted">Can use now: {(m.tools_effective ?? []).map(t => TOOL_TXT[t] ?? t).join(', ') || 'no outside tools'}</p>
      <ToolUsage caps={m.tool_caps ?? {}} uses={m.tool_uses_today ?? {}} />
      {!ro && (
        <div className="flex justify-end">
          <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Save tools</Button>
        </div>
      )}
    </div>
  )
}

function MemoryEditor({ id }: { id: string }) {
  const ui = useUI()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['memory', id], queryFn: () => api.get<{ entries: MemoryEntry[]; prompt_chars: number }>('/api/memory', { id }) })
  const [text, setText] = useState('')
  const [pin, setPin] = useState(false)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [forget, setForget] = useState<string | null>(null)
  const act = useMutation({
    mutationFn: (b: { action: string; entry?: string; text?: string; pinned?: boolean; msg: string }) => {
      const { msg: _msg, ...body } = b
      return api.post('/api/memory', { id, ...body })
    },
    onSuccess: (_r, b) => {
      ui.toast(b.msg)
      if (b.action === 'add') { setText(''); setPin(false) }
      setEditing(null); setForget(null)
      qc.invalidateQueries({ queryKey: ['memory', id] })
    },
    onError: e => ui.toast(errText(e), 'bad'),
  })
  if (q.isPending) return <Spinner />
  if (q.isError) return <ErrorNote error={q.error} />
  const entries = [...q.data.entries].reverse()
  return (
    <div className="space-y-2.5">
      {entries.length ? (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-line">
            {entries.map(e => (
              <li key={e.id} className="flex items-start gap-2.5 px-3.5 py-2.5">
                {e.pinned ? <Pin className="mt-0.5 size-3.5 shrink-0 text-accent" aria-label="Pinned" />
                  : <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-line-strong" />}
                <div className="min-w-0 flex-1">
                  {editing?.id === e.id ? (
                    <form className="flex gap-1.5" onSubmit={ev => { ev.preventDefault(); if (editing.text.trim() && editing.text !== e.text) act.mutate({ action: 'edit', entry: e.id, text: editing.text, msg: 'Updated' }); else setEditing(null) }}>
                      <Input autoFocus aria-label="Edit memory" value={editing.text} onChange={ev => setEditing({ id: e.id, text: ev.target.value })} />
                      <IconButton label="Save" type="submit"><Check className="size-4" /></IconButton>
                      <IconButton label="Cancel" type="button" onClick={() => setEditing(null)}><X className="size-4" /></IconButton>
                    </form>
                  ) : <p className="text-[13px] break-words">{e.text}</p>}
                  <p className="text-[11.5px] text-faint">{e.pinned ? 'pinned correction' : 'note'}{e.date && ` · ${e.date}`}</p>
                  {forget === e.id && (
                    <div className="mt-1.5 flex items-center gap-2 text-[12.5px]">
                      <span className="text-bad">Forget this? They won't know it any more.</span>
                      <Button size="sm" variant="danger" loading={act.isPending} onClick={() => act.mutate({ action: 'delete', entry: e.id, msg: 'Forgotten' })}>Forget</Button>
                      <Button size="sm" variant="ghost" onClick={() => setForget(null)}>Keep</Button>
                    </div>
                  )}
                </div>
                {editing?.id !== e.id && (
                  <div className="flex shrink-0">
                    <IconButton label={e.pinned ? 'Unpin (becomes a note)' : 'Pin as a binding correction'}
                      onClick={() => act.mutate({ action: e.pinned ? 'unpin' : 'pin', entry: e.id, msg: e.pinned ? 'Unpinned' : 'Pinned' })}>
                      {e.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                    </IconButton>
                    <IconButton label="Edit" onClick={() => setEditing({ id: e.id, text: e.text })}><Pencil className="size-3.5" /></IconButton>
                    <IconButton label="Delete" onClick={() => setForget(e.id)}><Trash2 className="size-3.5" /></IconButton>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      ) : <p className="text-[13px] text-muted">Nothing yet — they remember corrections and facts from your conversations.</p>}
      <form className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
        onSubmit={e => { e.preventDefault(); if (text.trim()) act.mutate({ action: 'add', text, pinned: pin, msg: 'Remembered' }) }}>
        <Input aria-label="New memory" placeholder="Add something they should always know…" value={text} onChange={e => setText(e.target.value)} />
        <label className="flex items-center gap-1.5 text-[12.5px] whitespace-nowrap text-muted">
          <input type="checkbox" checked={pin} onChange={e => setPin(e.target.checked)} /> Pin
        </label>
        <Button type="submit" icon={<Plus className="size-4" />} disabled={!text.trim()}>Add</Button>
      </form>
      <p className="text-xs text-muted">{q.data.entries.length} entries · {Math.round(q.data.prompt_chars / 100) / 10}k characters go into every prompt</p>
    </div>
  )
}

function Reminders({ member }: { member: string }) {
  const ui = useUI()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['reminders'], queryFn: () => api.get<Reminder[]>('/api/reminders') })
  const [at, setAt] = useState('')
  const [text, setText] = useState('')
  const done = () => qc.invalidateQueries({ queryKey: ['reminders'] })
  const add = useMutation({
    mutationFn: () => api.post('/api/reminders', { member, at: at || 'in 1h', text }),
    onSuccess: () => { ui.toast('Reminder set'); setAt(''); setText(''); done() },
    onError: e => ui.toast(errText(e), 'bad'),
  })
  const del = useMutation({
    mutationFn: (rid: string) => api.post('/api/reminders', { action: 'delete', id: rid }),
    onSuccess: done, onError: e => ui.toast(errText(e), 'bad'),
  })
  if (q.isPending) return <Spinner />
  if (q.isError) return <ErrorNote error={q.error} />
  const mine = (q.data ?? []).filter(r => r.member === member)
  return (
    <div className="space-y-2.5">
      {mine.length ? (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-line">
            {mine.map(r => (
              <li key={r.id} className="flex items-center gap-3 px-3.5 py-2">
                <Bell className="size-3.5 shrink-0 text-muted" />
                <span className="font-mono text-[11.5px] text-muted">{r.at.replace('T', ' ').slice(0, 16)}</span>
                <span className="min-w-0 flex-1 text-[13px]">{r.text}</span>
                <IconButton label="Delete reminder" onClick={() => del.mutate(r.id)}><Trash2 className="size-3.5" /></IconButton>
              </li>
            ))}
          </ul>
        </Card>
      ) : <Card><Empty title="No reminders" /></Card>}
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={e => { e.preventDefault(); if (text.trim()) add.mutate() }}>
        <Input aria-label="When" className="sm:w-56" placeholder="18:00 · in 2h · 2026-10-02 09:30" value={at} onChange={e => setAt(e.target.value)} />
        <Input aria-label="Reminder" placeholder="Remind me to…" value={text} onChange={e => setText(e.target.value)} />
        <Button type="submit" loading={add.isPending} disabled={!text.trim()}>Add</Button>
      </form>
    </div>
  )
}

function TelegramStatus({ id }: { id: string }) {
  const q = useQuery({
    queryKey: ['member_status', id], staleTime: 60_000, retry: false,
    queryFn: () => api.post<MemberStatus>('/api/member_status', { id }),
  })
  if (q.isPending) return <Badge>Checking Telegram…</Badge>
  if (q.isError) return null
  const s = q.data
  if (!s.ok) return <Badge tone="bad">Bot token not working</Badge>
  return <>
    <Badge tone="accent">@{s.username}</Badge>
    <Badge tone={s.in_group ? 'ok' : 'bad'} dot>{s.in_group ? 'In the group' : 'Not in the group'}</Badge>
    {s.manager && <Badge tone={s.reads_groups ? 'ok' : 'warn'}>{s.reads_groups ? 'Reads the group' : 'Privacy on — send /setprivacy → Disable to @BotFather'}</Badge>}
  </>
}

/** Today's tool uses against the daily caps (Integrations → Web tools → Daily caps). */
function ToolUsage({ caps, uses }: { caps: Record<string, number>; uses: Record<string, number> }) {
  const keys = Array.from(new Set([...Object.keys(caps), ...Object.keys(uses)])).sort()
  if (!keys.length) return <p className="text-xs text-muted">No tool uses today. No daily caps set.</p>
  return (
    <p className="text-xs text-muted">Today: {keys.map(k => `${k.replace(/_/g, ' ')} ${uses[k] ?? 0}${caps[k] ? ` / ${caps[k]}` : ''}`).join(' · ')}</p>
  )
}
