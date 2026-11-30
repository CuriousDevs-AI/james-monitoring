import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, bootKey, clearKey, getKey, onAuthLost, setKey, type Me, type State } from './api'

export type Perm = 'read' | 'chat' | 'task' | 'approve' | 'admin' | 'owner'
const ROLE_PERMS: Record<Me['role'], Perm[]> = {
  owner: ['read', 'chat', 'task', 'approve', 'admin', 'owner'],
  admin: ['read', 'chat', 'task', 'approve', 'admin'],
  member: ['read', 'chat', 'task'],
  viewer: ['read'],
}

export type PulseArea = 'tasks' | 'asks' | 'chat' | 'docs' | 'config'

export interface Pulse {
  version?: number | string; versions?: Partial<Record<PulseArea, string>>
  rooms?: Record<string, number>; last_who?: Record<string, string>
  asks?: string[]; red?: number; needs_you?: number; paused_all?: boolean
}

/** What each pulse area invalidates: only the views that show it (config changes refetch everything). */
const AREA_KEYS: Record<Exclude<PulseArea, 'config'>, string[]> = {
  tasks: ['tasks', 'task', 'dashboard', 'project', 'project-live', 'live', 'member'],
  asks: ['asks', 'dashboard', 'notifications', 'executions'],
  chat: ['rooms', 'notifications'],
  docs: ['dashboard', 'decisions', 'reports', 'report', 'doc'],
}

interface SessionValue {
  state: State
  pulse: Pulse | null
  offline: boolean
  can: (p: Perm) => boolean
  name: (id: string) => string
  refresh: () => Promise<void>
  signOut: () => void
}

const Ctx = createContext<SessionValue | null>(null)
export function useSession() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSession outside SessionProvider')
  return v
}

/** Signs in with a key (validated against /api/state) and keeps it for this browser. */
export async function signIn(key: string) {
  const state = await api.probe(key)
  setKey(key)
  return state
}

export function useBootKey() {
  const [key, setK] = useState(() => bootKey())
  useEffect(() => onAuthLost(() => { clearKey(); setK('') }), [])
  return { key, setKey: (k: string) => setK(k) }
}

export function SessionProvider({ children, onSignedOut, fallback }:
  { children: (s: SessionValue) => ReactNode; onSignedOut: () => void; fallback: ReactNode }) {
  const qc = useQueryClient()
  const stateQ = useQuery({ queryKey: ['state'], queryFn: () => api.get<State>('/api/state'), staleTime: 15_000 })
  const [pulse, setPulse] = useState<Pulse | null>(null)
  const [offline, setOffline] = useState(false)
  const fails = useRef(0)
  const lastVersion = useRef<unknown>(undefined)
  const lastAreas = useRef<Pulse['versions']>(undefined)

  // One cheap poll drives every live surface: counts, "needs you", and invalidation when the server changes.
  useEffect(() => {
    if (!stateQ.data || stateQ.data.setup_needed) return
    let alive = true
    const tick = async () => {
      if (document.hidden && lastVersion.current !== undefined) return
      try {
        const p = await api.get<Pulse>('/api/pulse')
        if (!alive) return
        fails.current = 0
        setOffline(false)
        setPulse(p)
        const prev = lastAreas.current
        if (p.versions && prev) {
          const changed = (Object.keys(p.versions) as PulseArea[]).filter(a => p.versions![a] !== prev[a])
          if (changed.includes('config')) {
            qc.invalidateQueries({ predicate: q => q.queryKey[0] !== 'chat' })
          } else if (changed.length) {
            const keys = new Set(changed.flatMap(a => AREA_KEYS[a as Exclude<PulseArea, 'config'>] ?? []))
            qc.invalidateQueries({ predicate: q => keys.has(String(q.queryKey[0])) })
          }
        } else if (!p.versions && lastVersion.current !== undefined && p.version !== lastVersion.current) {
          qc.invalidateQueries({ predicate: q => q.queryKey[0] !== 'chat' })     // an older server: one version
        }
        lastVersion.current = p.version
        lastAreas.current = p.versions
      } catch {
        if (++fails.current >= 2) setOffline(true)
      }
    }
    tick()
    const t = window.setInterval(tick, 4000)
    const vis = () => { if (!document.hidden) tick() }
    document.addEventListener('visibilitychange', vis)
    return () => { alive = false; window.clearInterval(t); document.removeEventListener('visibilitychange', vis) }
  }, [stateQ.data, qc])

  const state = stateQ.data
  const can = useCallback((p: Perm) => !!state && ROLE_PERMS[state.me?.role ?? 'owner']?.includes(p), [state])
  const name = useCallback((id: string) => {
    if (!state || !id) return id
    if (id === state.me?.id || id === (state.owner_key as string)) return state.me?.id === id ? 'You' : (state.owner ?? id)
    return state.members?.find(m => m.id === id)?.name ?? id
  }, [state])
  const refresh = useCallback(async () => { await qc.invalidateQueries() }, [qc])
  const signOut = useCallback(() => { clearKey(); qc.clear(); onSignedOut() }, [qc, onSignedOut])

  useEffect(() => {
    if (state) document.title = `${pulse?.needs_you ? `(${pulse.needs_you}) ` : ''}${state.company || 'Company'} · Foundry`
  }, [state, pulse?.needs_you])

  if (stateQ.isPending) return <>{fallback}</>
  if (stateQ.isError) {
    if (!getKey()) { onSignedOut(); return null }
    return <BootError error={stateQ.error} retry={() => stateQ.refetch()} signOut={signOut} />
  }
  return <Ctx.Provider value={{ state: state!, pulse, offline, can, name, refresh, signOut }}>{children({ state: state!, pulse, offline, can, name, refresh, signOut })}</Ctx.Provider>
}

function BootError({ error, retry, signOut }: { error: unknown; retry: () => void; signOut: () => void }) {
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="max-w-sm border border-line bg-surface p-6 text-center">
        <p className="font-semibold">Foundry can't reach your company</p>
        <p className="mt-1 text-[13px] text-muted">{String((error as Error)?.message)} — is <code className="font-mono">jm run</code> still running?</p>
        <div className="mt-4 flex justify-center gap-2">
          <button className="h-8 bg-accent px-3 text-sm font-medium text-accent-ink" onClick={retry}>Try again</button>
          <button className="h-8 px-3 text-sm text-muted hover:bg-sunken" onClick={signOut}>Sign out</button>
        </div>
      </div>
    </div>
  )
}
