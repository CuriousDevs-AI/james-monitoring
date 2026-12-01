import type { State, Task } from '@/lib/api'
import type { Tone } from '@/components/ui'

export interface BoardFilters {
  /** Project id, or "-" for tasks with no project. */
  project?: string
  owner?: string
  q?: string
  /** "P0" | "P1" | "P2" | "late" */
  priority?: string
  department?: string
  showCut?: boolean
  showPersonal?: boolean
}

export const PRI_TONE: Record<string, Tone> = { P0: 'bad', P1: 'warn', P2: 'neutral' }
export const priTone = (p: string): Tone => PRI_TONE[p] ?? 'neutral'

/** Full detail from GET /api/task?id= */
export interface TaskDetail {
  id: string; title: string; status: string; priority: string; due: string; overdue: boolean; project: string
  owner: string; reviewer: string; blocked_on: string; depends_on: string[]; personal?: boolean
  deps?: { id: string; status?: string }[]; needed_by?: { id: string; status?: string }[]
  github?: string; meta?: Record<string, string>
  sections?: Partial<Record<'Goal' | 'Done means' | 'Output' | 'Feedback' | 'Log', string>>
  history?: { hash: string; subject: string; at: string; author?: string }[]
  review_stage?: string; review_rounds?: number
}

/** Where a task in review sits in the QA → manager → founder pipeline ("" means QA hasn't run yet). */
export type ReviewStage = 'qa' | 'manager' | 'owner'
export const REVIEW_STAGES: ReviewStage[] = ['qa', 'manager', 'owner']
export const REVIEW_STAGE_LABEL: Record<ReviewStage, string> = { qa: 'QA checking', manager: 'Manager review', owner: 'Waiting for you' }
export const REVIEW_STAGE_TONE: Record<ReviewStage, Tone> = { qa: 'info', manager: 'accent', owner: 'warn' }

export function reviewStage(t: { status: string; review_stage?: unknown }): ReviewStage | null {
  if (t.status !== 'review') return null
  const s = String(t.review_stage ?? '')
  return s === 'manager' || s === 'owner' ? s : 'qa'
}
export const reviewRounds = (t: { status: string; review_rounds?: unknown }) => Number(t.review_rounds ?? 0) || 0

/**
 * Person ids → display names for standalone words ("riya_sharma" → "Riya Sharma"), never inside links, paths or code.
 * Mirrors the old console's humanIds.
 */
export function humanize(text: string, state: State): string {
  const members = state.members ?? []
  return String(text ?? '').replace(/(^|[^\w/.:@#-])([a-z][a-z0-9_-]{2,})(?![\w/.-]*[\w/])/g, (all, pre: string, w: string) => {
    const m = members.find(x => x.id === w)
    if (m) return pre + m.name
    if (w === state.owner_key && state.owner) return pre + state.owner
    return all
  })
}

/** Applies the board filters exactly like the old console. */
export function filterTasks(tasks: Task[], f: BoardFilters, ctx: { dept: (id: string) => string; name: (id: string) => string }) {
  const needle = (f.q ?? '').toLowerCase().trim()
  return tasks.filter(t =>
    (f.showPersonal || !t.personal)
    && (!f.department || ctx.dept(t.owner) === f.department)
    && (!f.project || (f.project === '-' ? !t.project : t.project === f.project))
    && (!f.owner || t.owner === f.owner)
    && (!f.priority || (f.priority === 'late' ? t.overdue : t.priority === f.priority))
    && (!needle || `${t.id} ${t.title} ${ctx.name(t.owner)} ${t.blocked_on}`.toLowerCase().includes(needle)))
}

