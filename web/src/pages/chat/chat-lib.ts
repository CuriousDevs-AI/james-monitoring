// Chat helpers shared by the Chat page, the panel and the thread drawer.
import { useCallback, useEffect, useState } from 'react'
import type { Member, Project, State } from '@/lib/api'
import type { Pulse } from '@/lib/session'

export const PROOM = 'p-'

export interface ChatMsg {
  i: number; who: string; text: string; ts: number
  kind?: 'msg' | 'system' | 'ask' | 'notice' | 'internal' | string
  ask_id?: string; via?: string; reply_to?: number | null; reply_quote?: string; thread?: number | null
}
export interface ChatData { messages: ChatMsg[]; thinking: number; last: number }
export interface RoomPreview { room: string; last: ChatMsg | null; count: number }
export interface Ask {
  id: string; from?: string; summary?: string; status: string; decided_by?: string; decided_at?: string
  execution?: { status?: string } | null; level?: string
}

export type RoomKind = 'team' | 'back' | 'project' | 'dm'
export interface RoomInfo { kind: RoomKind; name: string; sub: string; project?: Project; member?: Member }

export function roomOf(p: Project): string { return (p.room as string | undefined) || PROOM + p.id }

export function roomInfo(id: string, state: State, name: (id: string) => string): RoomInfo {
  if (id === 'team') return { kind: 'team', name: 'All hands', sub: 'Whole company · announcements · @all status' }
  if (id === 'backchannel') return { kind: 'back', name: 'Team backchannel', sub: 'Teammates talking to each other · read-only' }
  if (id.startsWith(PROOM)) {
    const pid = id.slice(PROOM.length)
    const p = state.projects?.find(x => x.id === pid) ?? { id: pid, name: pid, members: [] }
    const n = p.members?.length ?? 0
    return { kind: 'project', project: p, name: p.name || pid, sub: `${n} ${n === 1 ? 'person' : 'people'} · project room` }
  }
  const m = state.members?.find(x => x.id === id)
  return { kind: 'dm', name: name(id), sub: m?.title || m?.role || '', member: m }
}

export function isMeFn(state: State) {
  return (who: string) => !!who && (who === state.me?.id || (state.me?.role === 'owner' && who === (state.owner_key as string)))
}

/** Ids → names ("riya_sharma" → "Riya Sharma") for standalone words only — never inside links, paths or code. */
export function humanIdsFn(state: State, name: (id: string) => string) {
  const ids = new Set((state.members ?? []).map(m => m.id))
  const ownerKey = state.owner_key as string | undefined
  return (s: string) => String(s ?? '').replace(/(^|[^\w/.:@#-])([a-z][a-z0-9_-]{2,})(?![\w/.-]*[\w/])/g, (all, pre: string, w: string) =>
    ids.has(w) ? pre + name(w) : (ownerKey && w === ownerKey) ? pre + (state.owner ?? w) : all)
}

export const MODEL_ERROR = /^⚠️ (I couldn't think|My AI model|I got stuck)/
export const isModelError = (m: ChatMsg) => MODEL_ERROR.test(m.text) || (m.kind === 'notice' && /^⚠️/.test(m.text))

/* ---------- localStorage (never throws) ---------- */
function ls(): Storage | null { try { return window.localStorage } catch { return null } }
export function readLS(key: string): string | null { try { return ls()?.getItem(key) ?? null } catch { return null } }
export function writeLS(key: string, v: string) { try { if (v) ls()?.setItem(key, v); else ls()?.removeItem(key) } catch { /* ignore */ } }

const SEEN_EVENT = 'jm:seen'
export function seenOf(room: string): number {
  const v = Number(readLS('jm:seen:' + room))
  return Number.isFinite(v) && readLS('jm:seen:' + room) !== null ? v : -1
}
export function markSeen(room: string, i: number) {
  if (i > seenOf(room)) {
    writeLS('jm:seen:' + room, String(i))
    window.dispatchEvent(new CustomEvent(SEEN_EVENT, { detail: room }))
  }
}
/** Re-renders when any room is marked seen (in this tab). */
export function useSeenTick() {
  const [n, setN] = useState(0)
  const bump = useCallback(() => setN(x => x + 1), [])
  useEffect(() => {
    window.addEventListener(SEEN_EVENT, bump)
    window.addEventListener('storage', bump)
    return () => { window.removeEventListener(SEEN_EVENT, bump); window.removeEventListener('storage', bump) }
  }, [bump])
  return n
}
export function unreadOf(room: string, pulse: Pulse | null, isMe: (w: string) => boolean): number {
  if (!pulse?.rooms) return 0
  if (isMe(pulse.last_who?.[room] ?? '')) return 0
  return Math.max(0, (pulse.rooms[room] ?? -1) - seenOf(room))
}

export function dayLabel(ts: number): string {
  const d = new Date(ts * 1000)
  if (d.toDateString() === new Date().toDateString()) return 'Today'
  const y = new Date(); y.setDate(y.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
}
export const timeOf = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
