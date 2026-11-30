export interface Ask {
  id: string; status: string; level: string; summary: string; from: string; task?: string
  created?: string; deadline?: string; decided_by?: string; decided_at?: string
  kind?: 'action' | 'merge' | string; details?: string; recommendation?: string
  execution?: { status?: string; started_at?: string }
}
export interface ScheduleRun { id?: string; job: string; status: string; acknowledgment?: unknown; scheduled_at: string }
export interface ScheduleRuns { recent: ScheduleRun[]; needs_review: (ScheduleRun & { id: string })[] }

export const EXEC_LABEL: Record<string, string> = {
  started: 'Started · owner review needed',
  uncertain: 'Uncertain · owner review needed',
  succeeded: 'Handler returned',
  reconciled: 'Owner reconciled',
}

/** "2026-12-01T22:34+05:30" → "1 Dec, 22:34" in the viewer's time; falls back to the raw text. */
export function stamp(s?: string): string {
  if (!s) return ''
  const t = Date.parse(s)
  if (Number.isNaN(t)) return s.slice(0, 16).replace('T', ' ')
  return new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
