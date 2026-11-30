// Navigation helpers for overlays that live outside the router (palette, notifications): they set the hash directly.

export const PROJECT_ROOM = 'p-'

export function go(path: string) {
  window.location.hash = '#' + (path.startsWith('/') ? path : '/' + path)
}

/** A chat message: project rooms open in the project's chat tab, everything else in Chat. */
export function roomPath(room: string, i?: number) {
  const hl = i !== undefined && i !== null ? `?highlight=${encodeURIComponent(String(i))}` : ''
  if (room.startsWith(PROJECT_ROOM)) return `/projects/${encodeURIComponent(room.slice(PROJECT_ROOM.length))}/chat${hl}`
  return `/chat/${encodeURIComponent(room)}${hl}`
}

// Old console view names → new routes.
const VIEW_ROUTE: Record<string, string> = { team: 'people', board: 'tasks', project: 'projects' }

export interface Link { task?: string; room?: string; i?: number; view?: string; tab?: string }

/** Opens a server-provided link. `openTask` comes from useUI(). */
export function openLink(l: Link | null | undefined, openTask: (id: string) => void) {
  if (!l) return
  if (l.task) return openTask(l.task)
  if (l.room) return go(roomPath(l.room, l.i))
  if (l.view) {
    // Settings tabs that became their own pages.
    if (l.view === 'settings' && l.tab === 'models') return go('/models')
    if (l.view === 'settings' && (l.tab === 'channels' || l.tab === 'github')) return go(`/integrations/${l.tab}`)
    if (l.view === 'settings' && l.tab === 'secrets') return go('/vault')
    if (l.view === 'overview') return go('/home')
    const v = VIEW_ROUTE[l.view] ?? l.view
    go(l.tab ? `/${v}/${encodeURIComponent(l.tab)}` : `/${v}`)
  }
}
