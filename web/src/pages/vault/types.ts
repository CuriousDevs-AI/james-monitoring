// Shapes of GET /api/vault and the plain-language copy shared by the Vault screens.
import type { Tone } from '@/components/ui'

export type Mode = 'read' | 'act'
export type Approval = 'never' | 'first_use' | 'every_use'
export type Kind = 'api_key' | 'login' | 'token' | 'browser_session'

export interface VaultEntry {
  id: string; platform: string; label?: string; kind: Kind | string; mode: Mode; approval: Approval
  projects: string[]; agents: string[]; username?: string; notes?: string
  base_url?: string                                    // api_key / token only: agents call this API with it
  auth?: string                                        // "bearer" | "header:<Name>" | "query:<name>"
  uses?: number; last_used?: number; created?: number; updated?: number
  approved: string[]                                   // "project:member" grants
  secret: 'configured' | 'missing' | 'not needed' | string
}
export interface VaultData {
  entries: VaultEntry[]; kinds: Record<string, string>; modes: string[]; approvals: string[]
  backend: 'keychain' | 'env' | string
}

export const MODE_TXT: Record<Mode, string> = { read: 'Read-only', act: 'Can act' }
export const MODE_DESC: Record<Mode, string> = {
  read: 'Look things up only — no sending, posting, buying or changing.',
  act: 'May send, post, buy or change things on that platform.',
}
export const APPROVAL_TXT: Record<Approval, string> = {
  every_use: 'Ask every time', first_use: 'Ask first time per project', never: 'No approval',
}
export const APPROVAL_DESC: Record<Approval, string> = {
  every_use: 'Each single use waits for your Approve.',
  first_use: 'The first use by each teammate on each project waits for you; after that it’s allowed.',
  never: 'Teammates in scope use it without asking. Every use is still recorded.',
}
export const KIND_FALLBACK: Record<string, string> = {
  api_key: 'API key', login: 'Username + password', token: 'Access token (OAuth/PAT)',
  browser_session: 'Browser session (isolated profile you log into)',
}
/** Short kind label for the list (the long text lives in the editor). */
export const KIND_SHORT: Record<string, string> = {
  api_key: 'API key', login: 'Login', token: 'Access token', browser_session: 'Browser session',
}

export function secretBadge(s: string): { tone: Tone; text: string } {
  if (s === 'configured') return { tone: 'ok', text: 'Stored' }
  if (s === 'missing') return { tone: 'bad', text: 'Missing' }
  if (s === 'not needed') return { tone: 'neutral', text: 'No secret needed' }
  return { tone: 'warn', text: s || 'Unknown' }
}

export const PLATFORMS = ['GitHub', 'Stripe', 'Google', 'Vercel', 'Netlify', 'OpenAI', 'Notion', 'Slack', 'Handshake', 'LinkedIn']

/** Kinds that can carry an API base URL (agents call that platform's API with them). */
export const API_KINDS = ['api_key', 'token']
/** "bearer" | "header:X" | "query:k" → readable text. */
export function authText(auth?: string): string {
  const a = auth || 'bearer'
  if (a.startsWith('header:')) return `Header ${a.slice(7)}`
  if (a.startsWith('query:')) return `Query ?${a.slice(6)}=`
  return 'Bearer token'
}
