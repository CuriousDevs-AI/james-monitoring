import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, AlertTriangle } from 'lucide-react'
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '@/lib/api'
import { cx } from '@/components/ui'
import { CommandPalette } from '@/features/CommandPalette'
import { NotificationsPanel } from '@/features/Notifications'
import { NewTaskDialog, type NewTaskPrefill } from '@/features/NewTask'
import { TaskDrawer } from '@/features/TaskDrawer'

/** App-wide overlays: toasts, ⌘K, notifications, new task, task drawer. Any page opens them through useUI(). */
interface UI {
  toast: (text: string, tone?: 'ok' | 'bad') => void
  openPalette: () => void
  openNotifications: () => void
  newTask: (prefill?: NewTaskPrefill) => void
  openTask: (id: string) => void
  unread: number
}
const Ctx = createContext<UI | null>(null)
export function useUI() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useUI outside UIProvider')
  return v
}

interface Toast { id: number; text: string; tone: 'ok' | 'bad' }
export interface Notifs { unread: number; items: unknown[]; quiet?: boolean; quiet_hours?: string[] }

export function UIProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const [palette, setPalette] = useState(false)
  const [notifs, setNotifs] = useState(false)
  const [newTask, setNewTask] = useState<NewTaskPrefill | null>(null)
  const [task, setTask] = useState<string | null>(null)
  const seq = useRef(0)
  const notifQ = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<Notifs>('/api/notifications'), refetchInterval: 30_000 })

  const toast = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    const id = ++seq.current
    setToasts(t => [...t, { id, text, tone }])
    window.setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), tone === 'bad' ? 6000 : 3200)
  }, [])

  const value = useMemo<UI>(() => ({
    toast,
    openPalette: () => setPalette(true),
    openNotifications: () => setNotifs(true),
    newTask: (p?: NewTaskPrefill) => setNewTask(p ?? {}),
    openTask: (id: string) => setTask(id),
    unread: notifQ.data?.unread ?? 0,
  }), [toast, notifQ.data?.unread])

  return (
    <Ctx.Provider value={value}>
      {children}
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      <NotificationsPanel open={notifs} onClose={() => setNotifs(false)} />
      <NewTaskDialog prefill={newTask} onClose={() => setNewTask(null)} />
      <TaskDrawer id={task} onClose={() => setTask(null)} />
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4" aria-live="polite">
        {toasts.map(t => (
          <div key={t.id} className={cx('pointer-events-auto flex max-w-md items-center gap-2 rounded-xl border px-3.5 py-2.5 text-[13.5px] shadow-pop',
            'border-line bg-raised text-ink')}>
            {t.tone === 'ok' ? <CheckCircle2 className="size-4 shrink-0 text-ok" /> : <AlertTriangle className="size-4 shrink-0 text-bad" />}
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  )
}
