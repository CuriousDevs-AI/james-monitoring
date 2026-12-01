import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, FileText, Lock, MessageSquare, RotateCcw, Send, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import {
  Avatar, Badge, Button, Card, CardHeader, cx, Empty, ErrorNote, Field, Input, PageHeader, Select, Spinner, Textarea,
} from '@/components/ui'
import { Chip, errText, ModelFields, ProjectChips, TOOL_NAMES, TOOL_TXT } from '@/pages/people/common'

interface Template {
  id: string; role: string; department?: string; mission: string; responsibilities: string[]; style: string
  rules: string[]; skills: string[]; assistant?: boolean; tools?: string[]
}
interface Skill { id: string; label: string; text: string }
interface Form {
  name: string; role: string; department: string; mission: string; responsibilities: string[]; style: string
  rules: string[]; skills: string[]; assistant: boolean; projects: string[]; tools: string[]
}
interface ChatMsg { role: 'user' | 'assistant'; content: string; would?: string[]; error?: boolean }

const blank = (): Form => ({ name: '', role: '', department: '', mission: '', responsibilities: [], style: '', rules: [], skills: [], assistant: false, projects: [], tools: [] })

// Kept while the console is open, so leaving the Studio and coming back doesn't lose a half-designed teammate.
let draft: { tpl: string; f: Form; resp: string; rules: string; chat: ChatMsg[]; provider: string; model: string } | null = null

const titleCase = (s: string) => s.replace(/(^|[_-])(\w)/g, (_, a: string, b: string) => (a ? ' ' : '') + b.toUpperCase())
const lines = (s: string) => s.split('\n').filter(x => x.trim())

/** Same structure as the old console's persona builder — this is the file the agent reads. */
function personaText(F: Form, skills: Record<string, Skill>): string {
  const L = [`# ${F.name || 'New teammate'} — ${F.role || 'Teammate'}`, '']
  if (F.mission) L.push('## Mission', F.mission, '')
  if (F.responsibilities.length) L.push('## What I own', ...F.responsibilities.map(x => '- ' + x), '')
  if (F.skills.length) L.push('## Skills', ...F.skills.map(s => `- ${skills[s]?.label ?? s}: ${skills[s]?.text ?? ''}`), '')
  if (F.style) L.push('## How I work and talk', F.style, '')
  if (F.rules.length) L.push('## Rules I never break', ...F.rules.map(x => '- ' + x), '')
  return L.join('\n').trim() + '\n'
}

export default function StudioPage() {
  const { state, can } = useSession()
  if (!can('admin')) {
    return (
      <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
        <PageHeader title="Agent Studio" />
        <Card><Empty icon={<Lock />} title="Only the founder and admins can hire">Ask {state.owner || 'the founder'} to add someone to the team.</Empty></Card>
      </div>
    )
  }
  return <Studio />
}

function Studio() {
  const { state } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['studio-templates'], queryFn: () => api.get<{ templates: Template[]; skills: Skill[] }>('/api/studio/templates') })

  const [tpl, setTpl] = useState(draft?.tpl ?? '')
  const [F, setF] = useState<Form>(draft?.f ?? blank())
  // Line-based fields keep their raw text so typing a newline isn't swallowed.
  const [resp, setResp] = useState(draft?.resp ?? '')
  const [rules, setRules] = useState(draft?.rules ?? '')
  const [chat, setChat] = useState<ChatMsg[]>(draft?.chat ?? [])
  const [provider, setProvider] = useState(draft?.provider ?? '')
  const [model, setModel] = useState(draft?.model ?? '')
  const [msg, setMsg] = useState('')
  const [formErr, setFormErr] = useState('')
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => { draft = { tpl, f: F, resp, rules, chat, provider, model } }, [tpl, F, resp, rules, chat, provider, model])
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }) }, [chat])

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF(f => ({ ...f, [k]: v }))
  const skillMap = useMemo(() => Object.fromEntries((q.data?.skills ?? []).map(s => [s.id, s])), [q.data])
  const form: Form = { ...F, responsibilities: lines(resp), rules: lines(rules) }
  const persona = personaText(form, skillMap)

  const deps = (state.departments as { id: string; name: string }[] | undefined) ?? []
  const newDept = !!F.department && !deps.some(d => d.id === F.department)
  const isOwner = state.me?.role === 'owner'
  const hasAssistant = !!state.members?.some(m => m.assistant)
  const llm = provider ? { provider, model } : {}

  const pick = (t: Template) => {
    setTpl(t.id)
    setF(f => ({ ...f, role: t.role, department: t.department || '', mission: t.mission, style: t.style, skills: [...t.skills], tools: [...(t.tools ?? [])], assistant: !!t.assistant && isOwner && !hasAssistant }))
    setResp(t.responsibilities.join('\n'))
    setRules(t.rules.join('\n'))
    setChat([])
  }
  const reset = () => { setTpl(''); setF(blank()); setResp(''); setRules(''); setChat([]); setProvider(''); setModel(''); setFormErr('') }

  const tryIt = useMutation({
    mutationFn: (v: { text: string; history: ChatMsg[] }) => api.post<{ ok: boolean; reply?: string; would_do?: string[]; error?: string }>('/api/studio/try', {
      ...form, persona, message: v.text, history: v.history.filter(c => !c.error).map(({ role, content }) => ({ role, content })), llm,
    }).catch(e => ({ ok: false, error: errText(e), reply: '', would_do: [] })),
    onSuccess: r => setChat(c => [...c, r.ok ? { role: 'assistant', content: r.reply ?? '', would: r.would_do }
      : { role: 'assistant', content: r.error || 'No answer', error: true }]),
  })
  const ask = () => {
    const text = msg.trim()
    if (!text || tryIt.isPending) return
    setMsg('')
    const history = chat
    setChat(c => [...c, { role: 'user', content: text }])
    tryIt.mutate({ text, history })
  }

  const hire = useMutation({
    mutationFn: () => api.post<{ id: string; name: string }>('/api/studio/hire', {
      ...form, tools: F.tools ?? [], template: tpl, department_name: newDept ? titleCase(F.department) : '', persona, llm,
    }),
    onSuccess: r => {
      ui.toast(`Hired ${r.name} — logged in Activity`)
      draft = null
      qc.invalidateQueries()
      nav(`/people?id=${encodeURIComponent(r.id)}`)
    },
    onError: e => setFormErr(errText(e)),
  })
  const submit = () => {
    setFormErr('')
    if (!F.name.trim() || !F.role.trim()) { setFormErr('Give them a name and a role.'); return }
    hire.mutate()
  }

  if (q.isPending) return <div className="flex justify-center py-24"><Spinner className="size-5" /></div>
  if (q.isError) return <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8"><ErrorNote error={q.error} /></div>
  const { templates, skills } = q.data

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Agent Studio"
        sub="Design an AI teammate for your Foundry company: start from a role, shape who they are, try them out, then hire. You can change everything later in their profile."
        actions={<>
          <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={reset}>Start over</Button>
          <Button variant="primary" icon={<Check className="size-4" />} loading={hire.isPending} onClick={submit}>Hire {F.name.trim() || ''}</Button>
        </>} />

      {/* 1 · templates */}
      <StepTitle n={1} title="Start from a role" sub="Pick a template to prefill everything — or start blank." />
      {templates.length ? (
        <div className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {templates.map(t => (
            <button key={t.id} type="button" onClick={() => pick(t)} aria-pressed={tpl === t.id}
              className={cx('rounded-[var(--radius-card)] border bg-surface p-3.5 text-left shadow-card transition focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
                tpl === t.id ? 'border-accent ring-1 ring-accent' : 'border-line hover:border-line-strong')}>
              <div className="flex items-center gap-1.5">
                <span className="flex-1 text-[13.5px] font-semibold">{t.role}</span>
                {t.assistant && <Badge tone="info">private</Badge>}
                {tpl === t.id && <Check className="size-4 text-accent" />}
              </div>
              <p className="mt-1 line-clamp-2 text-[12.5px] text-muted">{t.mission}</p>
              {t.department && <p className="mt-2 text-[11.5px] text-faint">{titleCase(t.department)}</p>}
            </button>
          ))}
        </div>
      ) : <p className="mb-8 text-[13px] text-muted">No templates available — fill in the form from scratch.</p>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_420px]">
        {/* 2 · form */}
        <div className="min-w-0">
          <StepTitle n={2} title="Who they are" />
          <Card className="space-y-4 p-5">
            <div className="flex items-center gap-3 rounded-lg bg-sunken px-3 py-2.5">
              <Avatar name={F.name || '?'} size={36} />
              <div className="min-w-0">
                <p className="truncate text-[14px] font-semibold">{F.name || 'New teammate'}</p>
                <p className="truncate text-[12.5px] text-muted">{F.role || 'Role'}</p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name *"><Input value={F.name} placeholder="e.g. Quinn" onChange={e => set('name', e.target.value)} /></Field>
              <Field label="Role *"><Input value={F.role} placeholder="e.g. QA engineer" onChange={e => set('role', e.target.value)} /></Field>
            </div>
            <Field label="Mission"><Input value={F.mission} placeholder="One sentence: why they're here" onChange={e => set('mission', e.target.value)} /></Field>
            <Field label="What they own" hint="One per line">
              <Textarea value={resp} rows={4} placeholder={'Test plans\nBug reports'} onChange={e => setResp(e.target.value)} />
            </Field>
            {skills.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[13px] font-medium">Skills</span>
                <div className="flex flex-wrap gap-1.5">
                  {skills.map(s => {
                    const on = F.skills.includes(s.id)
                    return <Chip key={s.id} on={on} title={s.text} onClick={() => set('skills', on ? F.skills.filter(x => x !== s.id) : [...F.skills, s.id])}>{s.label}</Chip>
                  })}
                </div>
              </div>
            )}
            {!F.assistant && (
              <div className="space-y-1.5">
                <span className="text-[13px] font-medium">Tools</span>
                <p className="text-[12.5px] text-muted">Only what the role needs — you can change this later in their profile.</p>
                <div className="flex flex-wrap gap-1.5">
                  {TOOL_NAMES.map(t => {
                    const on = (F.tools ?? []).includes(t)
                    return <Chip key={t} on={on} onClick={() => set('tools', on ? F.tools.filter(x => x !== t) : [...(F.tools ?? []), t])}>{TOOL_TXT[t]}</Chip>
                  })}
                </div>
              </div>
            )}
            <Field label="How they work and talk">
              <Textarea value={F.style} rows={3} placeholder="e.g. Precise and brief." onChange={e => set('style', e.target.value)} />
            </Field>
            <Field label="Rules they never break" hint="One per line">
              <Textarea value={rules} rows={3} placeholder="e.g. Nothing public without approval" onChange={e => setRules(e.target.value)} />
            </Field>
            <Field label="Department">
              <Select value={F.department} onChange={e => set('department', e.target.value)}>
                <option value="">No department</option>
                {deps.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                {newDept && <option value={F.department}>{titleCase(F.department)} (new — created on hire)</option>}
              </Select>
            </Field>
            <div className="space-y-1.5">
              <span className="text-[13px] font-medium">Projects</span>
              <ProjectChips projects={state.projects ?? []} value={F.projects} onChange={v => set('projects', v)} />
            </div>
            <div className="space-y-1.5">
              <span className="text-[13px] font-medium">AI model</span>
              <ModelFields provider={provider} model={model} onProvider={setProvider} onModel={setModel} />
            </div>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-0.5" checked={F.assistant} disabled={!isOwner || hasAssistant}
                onChange={e => set('assistant', e.target.checked)} />
              <span>
                <span className="font-medium">Personal assistant</span>
                <span className="block text-[12.5px] text-muted">
                  Works only for you — private chat and tasks, reminders, a morning brief
                  {hasAssistant ? ' · you already have one' : !isOwner ? ' · only the founder can hire one' : ''}
                </span>
              </span>
            </label>
            {formErr && <ErrorNote error={formErr} />}
            <div className="flex justify-end border-t border-line pt-4">
              <Button variant="primary" size="lg" icon={<Check className="size-4" />} loading={hire.isPending} onClick={submit}>
                Hire {F.name.trim() || 'them'}
              </Button>
            </div>
          </Card>
        </div>

        {/* 3 · try + preview */}
        <div className="min-w-0 space-y-6 lg:sticky lg:top-6 lg:self-start">
          <div>
            <StepTitle n={3} title="Try them" />
            <Card className="flex flex-col">
              <CardHeader icon={<MessageSquare />} title="Trial chat" sub="A throwaway conversation — nothing is saved and no action runs." />
              <div ref={logRef} className="mx-4 h-72 space-y-3 overflow-y-auto rounded-lg border border-line bg-sunken p-3">
                {chat.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center text-[13px] text-muted">
                    <Sparkles className="mb-2 size-5 text-faint" />
                    Ask them something before hiring, e.g. “What would you do in your first week?”
                  </div>
                ) : chat.map((c, i) => (
                  <div key={i} className={cx('flex flex-col', c.role === 'user' ? 'items-end' : 'items-start')}>
                    <div className={cx('max-w-[90%] rounded-xl px-3 py-2 text-[13px] leading-relaxed whitespace-pre-wrap break-words',
                      c.role === 'user' ? 'bg-accent text-accent-ink' : c.error ? 'border border-bad/30 bg-bad-soft text-bad' : 'border border-line bg-surface')}>
                      {c.content}
                    </div>
                    {!!c.would?.length && (
                      <div className="mt-1.5 flex max-w-[90%] flex-wrap items-center gap-1">
                        <span className="text-[11.5px] text-faint">Would do</span>
                        {c.would.map((w, j) => <Badge key={j} tone="warn">{w}</Badge>)}
                      </div>
                    )}
                  </div>
                ))}
                {tryIt.isPending && <div className="flex items-center gap-2 text-[12.5px] text-muted"><Spinner className="size-3.5" />Thinking…</div>}
              </div>
              <form className="flex gap-2 p-4" onSubmit={e => { e.preventDefault(); ask() }}>
                <Input aria-label="Message" value={msg} placeholder="Ask them something…" onChange={e => setMsg(e.target.value)} />
                <Button type="submit" icon={<Send className="size-3.5" />} disabled={!msg.trim() || tryIt.isPending}>Ask</Button>
              </form>
            </Card>
          </div>
          <Card>
            <CardHeader icon={<FileText />} title="Persona file" sub={<>What the agent reads — <span className="font-mono">team/&lt;id&gt;/persona.md</span></>}
              action={<Bot className="size-4 text-faint" />} />
            <pre className="mx-4 mb-4 max-h-80 overflow-auto rounded-lg border border-line bg-sunken p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words">{persona}</pre>
          </Card>
        </div>
      </div>
    </div>
  )
}

function StepTitle({ n, title, sub }: { n: number; title: string; sub?: string }) {
  return (
    <div className="mb-3 flex items-baseline gap-2.5">
      <span className="flex size-5 shrink-0 translate-y-[3px] items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">{n}</span>
      <div>
        <h2 className="text-[14px] font-semibold tracking-tight">{title}</h2>
        {sub && <p className="text-[12.5px] text-muted">{sub}</p>}
      </div>
    </div>
  )
}
