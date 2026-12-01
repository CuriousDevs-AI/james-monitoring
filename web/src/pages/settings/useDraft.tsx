// The shared settings draft as a hook, plus its Save bar and "leave without saving?" dialog. Used by Settings
// (company, schedule, approvals policy) and Integrations (channels). Both save with the same POST /api/settings.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useBlocker } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, Dialog } from '@/components/ui'
import { errText } from './text'
import { alertsError, draftError, same, toBody, toDraft, type Draft, type SetDraft, type SettingsData } from './draft'

/** One editable copy of /api/settings. `keepPrefix`: leaving to a path that starts with it doesn't ask to save. */
export function useSettingsDraft(keepPrefix: string) {
  const { state, refresh } = useSession()
  const { toast } = useUI()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/api/settings') })
  const git = state.git as { name?: string; email?: string } | undefined
  const [base, setBase] = useState<Draft | null>(null)
  const [draft, setDraftState] = useState<Draft | null>(null)
  const dirty = !!draft && !!base && !same(draft, base)
  // Take fresh server values only while nothing is being edited — never overwrite unsaved changes.
  const baseRef = useRef<Draft | null>(null)
  useEffect(() => {
    if (!q.data) return
    const fresh = toDraft(q.data, git)
    const prevBase = baseRef.current
    baseRef.current = fresh
    setBase(fresh)
    setDraftState(prev => (!prev || same(prev, prevBase)) ? fresh : prev)
  }, [q.data]) // eslint-disable-line react-hooks/exhaustive-deps
  const set: SetDraft = useCallback(patch => setDraftState(d => d && ({ ...d, ...(typeof patch === 'function' ? patch(d) : patch) })), [])

  const save = useMutation({
    mutationFn: (d: Draft) => {
      const problem = draftError(d) ?? alertsError(d.alerts)
      if (problem) throw new Error(problem)
      return api.post('/api/settings', toBody(d))
    },
    onSuccess: (_, d) => {
      baseRef.current = d
      setBase(d)
      toast('Saved — the team reloads in the background')
      qc.invalidateQueries(); refresh()
    },
    onError: e => toast(errText(e), 'bad'),
  })
  const discard = () => setDraftState(base)

  const blocker = useBlocker(({ nextLocation }) => dirty && !nextLocation.pathname.startsWith(keepPrefix))
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  return { q, draft, set, dirty, save, discard, blocker, discardAndLeave: () => { setDraftState(base); blocker.proceed?.() } }
}

export type SettingsDraft = ReturnType<typeof useSettingsDraft>

/** Floating "Unsaved changes" bar and the leave-without-saving dialog. */
export function DraftBar({ d }: { d: SettingsDraft }) {
  return <>
    {d.dirty && (
      <div role="region" aria-label="Unsaved changes" className="fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
        <div className="flex w-full max-w-xl flex-wrap items-center gap-3 border border-line bg-raised px-4 py-3 shadow-pop">
          <span className="size-2 shrink-0 rounded-full bg-warn" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-medium">Unsaved changes</div>
            <div className="text-xs text-muted">Saving reloads the team in the background — work in progress keeps going.</div>
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={d.discard} disabled={d.save.isPending}>Discard</Button>
            <Button variant="primary" loading={d.save.isPending} onClick={() => d.draft && d.save.mutate(d.draft)}>Save</Button>
          </div>
        </div>
      </div>
    )}
    <Dialog open={d.blocker.state === 'blocked'} onClose={() => d.blocker.reset?.()} title="Leave without saving?"
      footer={<>
        <Button variant="ghost" onClick={() => d.blocker.reset?.()}>Stay</Button>
        <Button variant="danger" onClick={d.discardAndLeave}>Discard and leave</Button>
      </>}>
      <p className="text-[13.5px]">You have changes that aren’t saved yet. Leaving now throws them away.</p>
    </Dialog>
  </>
}
