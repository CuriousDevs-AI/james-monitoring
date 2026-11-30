// Models page: shared types, the role list, provider list, status wording and the "passed a Test" memory.
import { useSyncExternalStore } from 'react'
import type { Tone } from '@/components/ui'

export interface Route {
  provider?: string; model?: string; base_url?: string; region?: string; free_only?: boolean; allow_free?: boolean
  api_key_env?: string; fallbacks?: Route[]; [k: string]: unknown
}
export type RoleId = 'company' | 'planning' | 'work' | 'review' | 'research'
export type Routes = Partial<Record<RoleId, Route>>
export interface CatalogItem {
  id: string; label: string; detail?: string; ok: boolean; installed: boolean; install?: string; can_login?: boolean
  kind: 'cli' | 'api' | 'local' | 'opencode' | string; key_env?: string; base_url?: string; models?: string[]
  providers?: { provider: string; models: string[]; free?: boolean; signed_in?: boolean }[]; sessions?: boolean; fix?: string
}
export interface TeamRow {
  id: string; name: string; label?: string; provider: string; model?: string; ok: boolean; error?: string; own?: boolean
  fix?: string; detail?: string; sessions: { current?: boolean; room: string; calls: number; last?: number }[]
}
export interface TestReply { ok: boolean; reply?: string; tokens?: number; error?: string }

/** The roles, in the order the product spec lists them (docs/PRODUCT.md §2). */
export const ROLES: { id: RoleId; label: string; desc: string; tools?: boolean }[] = [
  { id: 'company', label: 'Default / chat', desc: 'Direct messages and rooms — and every role that has no model of its own.' },
  { id: 'planning', label: 'Planner', desc: 'Writes project plans and proposes who should be on the team.' },
  { id: 'work', label: 'Worker', desc: 'Does the tasks: uses tools, writes files and code.', tools: true },
  { id: 'review', label: 'Reviewer / judge', desc: 'Checks work against its “Done means” before you see it. Best as a different model.' },
  { id: 'research', label: 'Researcher', desc: 'Looks things up on the web and cites its sources.', tools: true },
]
export const roleLabel = (id: string) => ROLES.find(r => r.id === id)?.label ?? id

export const PROVIDERS: [string, string][] = [
  ['claude-code', 'Claude subscription — claude CLI, no API key'], ['codex-cli', 'ChatGPT / Codex subscription — codex CLI, no API key'],
  ['opencode', 'OpenCode — any model: GLM, Claude, GPT, Gemini, free models'],
  ['ollama', 'Ollama — models on this machine (free, private)'],
  ['openai', 'OpenAI API, or a private OpenAI-compatible endpoint (LM Studio, vLLM, gateway)'],
  ['openrouter', 'OpenRouter — many models, one API key'],
  ['gemini', 'Gemini API'], ['groq', 'Groq API — limited Free plan available'], ['mistral', 'Mistral API — limited Free mode available'],
  ['bedrock', 'Amazon Bedrock API key'], ['anthropic', 'Anthropic API key'],
]
export const providerLabel = (p?: string) => PROVIDERS.find(([id]) => id === p)?.[1].split(' — ')[0] ?? p ?? ''
export const BASE_URL_PROVIDERS = ['openai', 'openrouter', 'gemini', 'groq', 'mistral', 'ollama']

export function catStatus(o: CatalogItem): { tone: Tone; text: string } {
  if (o.ok) return { tone: 'ok', text: 'Ready' }
  if (!o.installed) return { tone: 'neutral', text: 'Not installed' }
  if (o.kind === 'api') return { tone: 'warn', text: 'Needs key' }
  if (o.kind === 'local') return { tone: 'bad', text: 'Not running' }
  return { tone: 'warn', text: 'Not signed in' }
}

const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/i
/** A model on this machine or a private endpoint — it must pass a Test before holding a tool-using role (§11.9). */
export function isLocal(r?: Route | null) {
  if (!r?.provider) return false
  if (r.provider === 'ollama') return true
  const url = (r.base_url || '').trim()
  if (LOCAL_URL.test(url)) return true
  return r.provider === 'openai' && !!url && !/api\.openai\.com/i.test(url)
}

/** The body /api/test_model takes for a route. */
export const testBody = (r: Route) => ({
  provider: r.provider, model: r.model || '', base_url: r.base_url || '', allow_free: !!r.allow_free,
  region: r.region || '', free_only: !!r.free_only, api_key_env: r.api_key_env || '',
})

/* ---- which models passed a Test in this browser session ---- */
const testKey = (r: Route) =>
  [r.provider, (r.model || '').trim(), r.provider === 'ollama' ? '' : (r.base_url || '').trim().replace(/\/+$/, '')].join('|')
const STORE = 'foundry.models.passed'
let passed: Set<string> = (() => {
  try { return new Set(JSON.parse(sessionStorage.getItem(STORE) || '[]') as string[]) } catch { return new Set<string>() }
})()
const listeners = new Set<() => void>()
export function markTested(r: Route, ok: boolean) {
  const k = testKey(r)
  if (passed.has(k) === ok) return
  passed = new Set(passed)
  if (ok) passed.add(k); else passed.delete(k)
  try { sessionStorage.setItem(STORE, JSON.stringify([...passed])) } catch { /* memory only */ }
  listeners.forEach(f => f())
}
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
/** Returns a checker: did this route pass a Test in this session? Re-renders when that changes. */
export function usePassed() {
  const set = useSyncExternalStore(subscribe, () => passed)
  return (r?: Route | null) => !!r?.provider && set.has(testKey(r))
}
