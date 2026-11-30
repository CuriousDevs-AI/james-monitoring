export function ago(ts?: number | string): string {
  if (!ts) return ''
  const t = typeof ts === 'number' ? ts * (ts < 1e12 ? 1000 : 1) : Date.parse(ts)
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}
export function dueText(due?: string, overdue?: boolean): string {
  if (!due) return ''
  const d = new Date(due + 'T00:00:00')
  const days = Math.round((d.getTime() - new Date(new Date().toDateString()).getTime()) / 86400000)
  if (overdue || days < 0) return `${Math.abs(days)}d late`
  if (days === 0) return 'due today'
  if (days === 1) return 'due tomorrow'
  if (days < 7) return `due in ${days}d`
  return `due ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
}
export const STATUS_LABEL: Record<string, string> = {
  todo: 'To do', doing: 'In progress', blocked: 'Blocked', review: 'In review', done: 'Done', cut: 'Cut',
}
export const STATUS_TONE: Record<string, 'neutral' | 'info' | 'bad' | 'warn' | 'ok'> = {
  todo: 'neutral', doing: 'info', blocked: 'bad', review: 'warn', done: 'ok', cut: 'neutral',
}
