// Thin client for the james-monitoring HTTP API. Every call sends the console key as X-JM-Key.

const KEY = 'jm.key'

function store(): Storage | null {
  try { return window.localStorage } catch { return null }
}

/** A key in the URL (?k=… from `jm run` or a sign-in link) wins, is saved, then removed from the address bar. */
export function bootKey(): string {
  const url = new URL(window.location.href)
  const k = url.searchParams.get('k')
  if (k) {
    setKey(k)
    url.searchParams.delete('k')
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
    return k
  }
  return getKey()
}
export function getKey(): string { return store()?.getItem(KEY) ?? '' }
export function setKey(k: string) { store()?.setItem(KEY, k.trim()) }
export function clearKey() { store()?.removeItem(KEY) }

/** Accept a bare key or any link that contains ?k=… */
export function keyFromInput(raw: string): string {
  const s = raw.trim()
  try {
    const u = new URL(s)
    return u.searchParams.get('k') ?? ''
  } catch {
    return s.replace(/^k=/, '')
  }
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

type Listener = () => void
const authListeners = new Set<Listener>()
export function onAuthLost(fn: Listener) { authListeners.add(fn); return () => { authListeners.delete(fn) } }

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown, key = getKey()): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'X-JM-Key': key, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  let data: unknown = null
  const text = await res.text()
  try { data = text ? JSON.parse(text) : null } catch { data = { error: text } }
  const err = (data && typeof data === 'object' && 'error' in data) ? String((data as { error: unknown }).error) : ''
  if (!res.ok || err) {
    if (res.status === 403 && err === 'forbidden') authListeners.forEach(f => f())
    throw new ApiError(res.status, err || `Request failed (${res.status})`)
  }
  return data as T
}

export const api = {
  get: <T,>(path: string, params?: Record<string, string | number | undefined>) => {
    const q = params ? Object.entries(params).filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&') : ''
    return request<T>('GET', q ? `${path}?${q}` : path)
  },
  post: <T,>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  /** A binary response (e.g. a browser screenshot), fetched with the console key — never a bare <img src>. */
  blob: async (path: string, params: Record<string, string>) => {
    const q = Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
    const res = await fetch(`${path}?${q}`, { headers: { 'X-JM-Key': getKey() } })
    if (!res.ok) {
      let err = ''
      try { err = String((await res.json())?.error ?? '') } catch { /* not JSON */ }
      throw new ApiError(res.status, err || `Request failed (${res.status})`)
    }
    return res.blob()
  },
  /** Check a key without saving it (sign-in page). */
  probe: (key: string) => request<State>('GET', '/api/state', undefined, key),
}

/* ---------- Shared types (only the fields the UI reads) ---------- */
export interface Me { id: string; name: string; role: 'owner' | 'admin' | 'member' | 'viewer' }
export interface Member {
  id: string; name: string; role: string; title?: string; monitor?: boolean; assistant?: boolean
  department?: string; status?: string; paused?: boolean; model?: string; provider?: string; [k: string]: unknown
}
export interface Project { id: string; name: string; description?: string; lead?: string; status?: string; members?: string[]; [k: string]: unknown }
export interface State {
  setup_needed: boolean; company: string; owner?: string; me: Me; timezone?: string; manager?: string
  members?: Member[]; projects?: Project[]; paused_all?: boolean; paused?: string[]
  telegram?: unknown; slack?: unknown; llm_error?: string; [k: string]: unknown
}
export interface Task {
  id: string; title: string; owner: string; priority: string; status: string; due: string; project: string
  blocked_on: string; overdue: boolean; updated: string; done_on: string; reviewer: string; personal: boolean
  depends_on: string[]; estimate_min?: number; spent_sec?: number; [k: string]: unknown
}
