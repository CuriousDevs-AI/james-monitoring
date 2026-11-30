// Who uses what: each teammate's model (own or the company default), their saved sessions, Use default / New session.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Users } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { ago } from '@/lib/format'
import { Avatar, Badge, Button, Card, CardHeader, Dialog, Empty, ErrorNote, Spinner } from '@/components/ui'
import { errText, roomName } from '@/pages/settings/text'
import type { TeamRow } from './lib'

export function TeamCard() {
  const qc = useQueryClient()
  const { toast } = useUI()
  const { name, state, refresh } = useSession()
  const q = useQuery({ queryKey: ['models', 'team'], queryFn: () => api.get<TeamRow[]>('/api/models/team') })
  const [confirmReset, setConfirmReset] = useState<TeamRow | null>(null)
  const useDefault = useMutation({
    mutationFn: (p: TeamRow) => api.post('/api/models/default', { member: p.id }),
    onSuccess: (_, p) => { toast(`${p.name} uses the company default`); qc.invalidateQueries(); refresh() },
    onError: e => toast(errText(e), 'bad'),
  })
  const reset = useMutation({
    mutationFn: (p: TeamRow) => api.post<{ reset: number }>('/api/models/sessions/reset', { member: p.id }),
    onSuccess: r => { toast(`${r.reset} session${r.reset === 1 ? '' : 's'} cleared`); setConfirmReset(null); qc.invalidateQueries({ queryKey: ['models'] }) },
    onError: e => toast(errText(e), 'bad'),
  })
  const projects = (state.projects ?? []) as { id: string; name: string }[]
  return (
    <Card>
      <CardHeader icon={<Users />} title="Who uses what" sub="Each teammate’s model and their saved sessions." />
      <div>
        {q.isPending ? <div className="flex justify-center py-6"><Spinner /></div>
          : q.isError ? <div className="p-4"><ErrorNote error={q.error} /></div>
          : !q.data.length ? <Empty icon={<Users />} title="No teammates yet" />
          : <ul className="divide-y divide-line">
            {q.data.map(p => {
              const cur = p.sessions.filter(x => x.current)
              const last = Math.max(0, ...cur.map(x => x.last || 0))
              return (
                <li key={p.id} className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start">
                  <div className="flex min-w-0 flex-1 gap-3">
                    <Avatar name={p.name} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13.5px] font-medium">{p.name}</span>
                        <Badge dot tone={p.ok && !p.error ? 'ok' : 'bad'}>{(p.label || p.provider) + (p.model ? ` · ${p.model}` : '')}</Badge>
                        <Badge tone={p.own ? 'accent' : 'neutral'}>{p.own ? 'Own model' : 'Company default'}</Badge>
                      </div>
                      <div className="mt-0.5 text-xs text-muted">
                        {cur.length
                          ? `${cur.length} session${cur.length > 1 ? 's' : ''} (${cur.map(x => roomName(x.room, name, projects)).join(', ')}) · ${cur.reduce((a, x) => a + x.calls, 0)} calls · last ${last ? ago(last) : 'never'}`
                          : 'No saved session yet — one starts with the next message'}
                      </div>
                      {p.error ? <div className="mt-1 text-xs break-words text-bad">{p.error}</div>
                        : !p.ok && (p.fix || p.detail) ? <div className="mt-1 text-xs text-warn">{p.fix || p.detail}</div> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2 pl-[42px] sm:pl-0">
                    {p.own && <Button size="sm" variant="ghost" loading={useDefault.isPending && useDefault.variables?.id === p.id} onClick={() => useDefault.mutate(p)}>Use default</Button>}
                    {cur.length > 0 && <Button size="sm" title="Their next message starts a new session" onClick={() => setConfirmReset(p)}>New session</Button>}
                  </div>
                </li>
              )
            })}
          </ul>}
      </div>
      <Dialog open={!!confirmReset} onClose={() => setConfirmReset(null)} title={`Start a new session for ${confirmReset?.name ?? ''}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmReset(null)}>Cancel</Button>
          <Button variant="primary" loading={reset.isPending} onClick={() => confirmReset && reset.mutate(confirmReset)}>Start new session</Button>
        </>}>
        <p className="text-[13.5px]">The model’s running conversation starts over. Their memory, tasks and chats stay.</p>
      </Dialog>
    </Card>
  )
}
