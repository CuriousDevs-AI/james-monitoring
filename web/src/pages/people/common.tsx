import { useQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { api, type Project } from '@/lib/api'
import { Badge, Input, Select, cx, type Tone } from '@/components/ui'

/** Shared bits for People and Agent Studio (same list the old console used). */
export const PROVIDERS: [string, string][] = [
  ['claude-code', 'Claude subscription — claude CLI, no API key'],
  ['codex-cli', 'ChatGPT / Codex subscription — codex CLI, no API key'],
  ['opencode', 'OpenCode — any model: GLM, Claude, GPT, Gemini, free models'],
  ['ollama', 'Ollama — models on this machine (free, private)'],
  ['openrouter', 'OpenRouter — many models, one API key'],
  ['gemini', 'Gemini API'],
  ['groq', 'Groq API — limited Free plan available'],
  ['mistral', 'Mistral API — limited Free mode available'],
  ['bedrock', 'Amazon Bedrock API key'],
  ['anthropic', 'Anthropic API key'],
  ['openai', 'OpenAI API key (or any OpenAI-compatible server)'],
]
export const LEVEL_TXT: Record<string, string> = { green: 'Just do it', yellow: 'Do it, tell me', red: 'Ask me first' }
export const ACTION_TXT: Record<string, string> = {
  create_task: 'Create tasks', update_task: 'Update tasks (status, dates)', write_file: 'Save documents (docs/)',
  message_agent: 'Message a teammate', post_group: 'Post in All hands', post_room: 'Post in a project room',
  run_code: 'Run the coding agent (branch only)',
}

export function modelLabel(raw: unknown): string {
  const s = String(raw || '')
  let m: RegExpExecArray | null
  if ((m = /^opencode:opencode\/(.+)$/.exec(s))) return 'OpenCode free · ' + m[1]
  if ((m = /^opencode:(.+)$/.exec(s))) return 'OpenCode · ' + m[1]
  const [p, ...rest] = s.split('/')
  const names: Record<string, string> = {
    'claude-code': 'Claude', 'codex-cli': 'Codex', anthropic: 'Anthropic API', openai: 'OpenAI API',
    openrouter: 'OpenRouter', ollama: 'Ollama', fake: 'Test model',
  }
  const name = names[p] || p
  return rest.length ? `${name} · ${rest.join('/')}` : name
}

/** Provider select + model box; OpenCode gets model suggestions (free ones first). */
export function ModelFields({ provider, model, onProvider, onModel, disabled, defaultPlaceholder }: {
  provider: string; model: string; onProvider: (v: string) => void; onModel: (v: string) => void
  disabled?: boolean; defaultPlaceholder?: string
}) {
  const listId = useId()
  const oc = provider === 'opencode'
  const models = useQuery({
    queryKey: ['opencode-models'], enabled: oc, staleTime: Infinity,
    queryFn: () => api.get<string[]>('/api/opencode/models').catch(() => [] as string[]),
  })
  const list = [...(models.data ?? [])].sort((a, b) => Number(b.startsWith('opencode/')) - Number(a.startsWith('opencode/')))
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Select aria-label="AI provider" value={provider} disabled={disabled} onChange={e => onProvider(e.target.value)}>
        <option value="">Company default</option>
        {PROVIDERS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </Select>
      <Input aria-label="Model" value={model} disabled={disabled} list={oc ? listId : undefined} autoComplete="off"
        placeholder={oc ? 'e.g. opencode/big-pickle (free), zhipuai/glm-4.6' : defaultPlaceholder ?? "blank = the tool's default"}
        onChange={e => onModel(e.target.value)} />
      {oc && <datalist id={listId}>{list.map(m => <option key={m} value={m}>{m.startsWith('opencode/') ? 'free' : ''}</option>)}</datalist>}
    </div>
  )
}

/** Toggleable chip (projects, skills, people). */
export function Chip({ on, onClick, disabled, title, children }:
  { on: boolean; onClick: () => void; disabled?: boolean; title?: string; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} title={title} disabled={disabled} onClick={onClick}
      className={cx('inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] transition',
        'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft disabled:opacity-60 disabled:pointer-events-none',
        on ? 'border-accent bg-accent-soft font-medium text-accent' : 'border-line bg-surface text-muted hover:border-line-strong hover:text-ink')}>
      {on && <Check className="size-3.5" />}
      {children}
    </button>
  )
}

export function ProjectChips({ projects, value, onChange, disabled, empty = 'No projects yet.' }:
  { projects: Project[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean; empty?: string }) {
  if (!projects.length) return <p className="text-xs text-muted">{empty}</p>
  return (
    <div className="flex flex-wrap gap-1.5">
      {projects.map(p => {
        const on = value.includes(p.id)
        return <Chip key={p.id} on={on} disabled={disabled} onClick={() => onChange(on ? value.filter(x => x !== p.id) : [...value, p.id])}>{p.name}</Chip>
      })}
    </div>
  )
}

/** Small uppercase section heading used inside drawers. */
export function Section({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-6 first:mt-0">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-[11.5px] font-semibold tracking-wide text-faint uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

export const errText = (e: unknown) => String((e as Error)?.message ?? e)

/** Outside tools an agent can be granted (docs/TOOLS.md). Least privilege: give each only what it needs. */
export const TOOL_TXT: Record<string, string> = {
  web_search: 'Web search', fetch_url: 'Read web pages', call_api: 'Call APIs (Vault)', deploy: 'Deploy sites', browser: 'Isolated browser',
}
export const TOOL_NAMES = Object.keys(TOOL_TXT)

/** Quiet red text button for destructive entry points (the real action is confirmed in a Dialog). */
export function DangerGhost({ icon, children, onClick }: { icon?: ReactNode; children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap text-bad transition hover:bg-bad-soft focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
      {icon}{children}
    </button>
  )
}

/* ---------- Live state (PRODUCT.md §11.1: one fixed set everywhere, derived from runs/tasks/asks) ---------- */
export type LiveStateName = 'working' | 'idle' | 'waiting_for_you' | 'waiting_for_approval' | 'blocked' | 'error' | 'paused'
export interface Live { state: LiveStateName | string; detail?: string; task?: string; room?: string; since?: string | number | null; ask?: string }

export const LIVE_LABEL: Record<string, string> = {
  working: 'Working now', idle: 'Idle', waiting_for_you: 'Waiting on you', waiting_for_approval: 'Needs approval',
  blocked: 'Blocked', error: 'Model error', paused: 'Paused',
}
export const LIVE_TONE: Record<string, Tone> = {
  working: 'accent', idle: 'neutral', waiting_for_you: 'warn', waiting_for_approval: 'warn',
  blocked: 'bad', error: 'bad', paused: 'neutral',
}

export function LiveBadge({ live }: { live?: Live | null }) {
  if (!live?.state) return null
  const working = live.state === 'working'
  return (
    <Badge tone={LIVE_TONE[live.state] ?? 'neutral'}>
      <span className={cx('size-1.5 rounded-full bg-current', working && 'animate-pulse')} aria-hidden />
      {LIVE_LABEL[live.state] ?? live.state}
    </Badge>
  )
}
