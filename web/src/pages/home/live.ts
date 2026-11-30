import { useQuery } from '@tanstack/react-query'
import { api, type Project, type Task } from '@/lib/api'
import type { Tone } from '@/components/ui'

/* ---------- /api/live ---------- */
export type LiveState = 'working' | 'paused' | 'error' | 'waiting_for_approval' | 'blocked' | 'waiting_for_you' | 'idle'
export interface Live { state: LiveState; detail?: string; task?: string; room?: string; since?: number | string | null; ask?: string }
export interface LiveMember { id: string; name: string; role: string; projects?: string[]; manager?: boolean; live: Live }
export interface LiveData { members: LiveMember[]; counts: Partial<Record<LiveState, number>> }

/** Who is doing what right now. Shared by the sidebar and Mission control (same key → one request every 4s). */
export function useLive() {
  return useQuery({
    queryKey: ['live'], queryFn: () => api.get<LiveData>('/api/live'),
    refetchInterval: 4000, refetchIntervalInBackground: false, retry: 1,
  })
}

export const LIVE_META: Record<LiveState, { label: string; tone: Tone; order: number }> = {
  working: { label: 'Working', tone: 'accent', order: 0 },
  error: { label: 'Error', tone: 'bad', order: 1 },
  blocked: { label: 'Blocked', tone: 'bad', order: 2 },
  waiting_for_you: { label: 'Waiting for you', tone: 'warn', order: 3 },
  waiting_for_approval: { label: 'Waiting for approval', tone: 'warn', order: 4 },
  paused: { label: 'Paused', tone: 'neutral', order: 5 },
  idle: { label: 'Idle', tone: 'neutral', order: 6 },
}
export const liveMeta = (s?: string) => LIVE_META[(s ?? 'idle') as LiveState] ?? LIVE_META.idle

/** Seconds since a `since` value (epoch seconds, epoch ms or ISO text) → "4m 12s" / "1h 05m". */
export function elapsed(since: number | string | null | undefined, now = Date.now()): string {
  if (since === null || since === undefined || since === '') return ''
  const t = typeof since === 'number' ? (since < 1e12 ? since * 1000 : since) : Date.parse(since)
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, Math.floor((now - t) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  return `${h}h ${String(m % 60).padStart(2, '0')}m`
}

/** "2026-11-30T10:00+05:30" or epoch → "2h" (for "waiting 2h"). */
export function waitedFor(ts?: number | string | null): string {
  if (ts === null || ts === undefined || ts === '') return ''
  const t = typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(ts)
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (s < 60) return 'under a minute'
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}

/* ---------- /api/dashboard (only the fields Mission control and Inbox read) ---------- */
export interface Ask {
  id: string; summary: string; level: string; from: string; status?: string; task?: string; kind?: string
  created?: string; deadline?: string; details?: string; recommendation?: string; execution?: { status?: string } | null
}
export interface DashPerson { id: string; name: string; status: string; line: string; error?: string; tokens?: number; live?: Live }
export type DashProject = Project & { counts?: { total: number; done: number; open: number; blocked: number; review: number; overdue: number } }
export interface Dashboard {
  tasks: { open: number; review: number; blocked: number; overdue: number; done: number }
  asks: Ask[]; review: Task[]; blocked_on_you: Task[]; decisions: string[]; attention: Task[]; critical: Task[]
  projects: DashProject[]; people: DashPerson[]; commits: string[]; push_error?: string; queued?: number
  budget?: number
}
