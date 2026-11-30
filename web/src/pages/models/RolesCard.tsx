// Roles: which model each job uses (from /api/models/routes), with Change / Reset / Test per role.
import { useMutation, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { AlertTriangle, FlaskConical, Pencil, RotateCcw, Workflow } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, CardHeader, Dialog, ErrorNote, Spinner } from '@/components/ui'
import { errText } from '@/pages/settings/text'
import { isLocal, providerLabel, ROLES, usePassed, type RoleId, type Route, type Routes } from './lib'
import { TestResult, useModelTest } from './TestResult'

export function RolesCard({ q, onChange }: { q: UseQueryResult<Routes>; onChange: (role: RoleId) => void }) {
  const qc = useQueryClient()
  const { refresh } = useSession()
  const { toast } = useUI()
  const [confirmReset, setConfirmReset] = useState<RoleId | null>(null)
  const reset = useMutation({
    mutationFn: (who: RoleId) => api.post('/api/models/assign', { who, reset: true }),
    onSuccess: async (_, who) => {
      toast(`${ROLES.find(r => r.id === who)?.label} now uses the default`); setConfirmReset(null)
      await qc.invalidateQueries(); refresh()
    },
    onError: e => toast(errText(e), 'bad'),
  })
  const routes = q.data ?? {}
  return (
    <Card>
      <CardHeader icon={<Workflow />} title="Roles"
        sub="Which model does which job. A role without its own model uses the default. Person and project models still win." />
      {q.isPending ? <div className="flex justify-center py-8"><Spinner /></div>
        : q.isError ? <div className="p-4"><ErrorNote error={q.error} /></div>
        : <ul className="divide-y divide-line">
          {ROLES.map(r => (
            <RoleRow key={r.id} role={r} own={routes[r.id]} fallback={routes.company}
              onChange={() => onChange(r.id)} onReset={() => setConfirmReset(r.id)} />
          ))}
        </ul>}
      <Dialog open={!!confirmReset} onClose={() => setConfirmReset(null)}
        title={`Reset ${ROLES.find(r => r.id === confirmReset)?.label ?? ''}?`}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmReset(null)}>Cancel</Button>
          <Button variant="primary" loading={reset.isPending} onClick={() => confirmReset && reset.mutate(confirmReset)}>Use the default</Button>
        </>}>
        <p className="text-[13.5px]">This role’s own model and fallbacks are removed; it uses the Default / chat model from now on.</p>
      </Dialog>
    </Card>
  )
}

function RoleRow({ role, own, fallback, onChange, onReset }: {
  role: (typeof ROLES)[number]; own?: Route; fallback?: Route; onChange: () => void; onReset: () => void
}) {
  const passed = usePassed()
  const test = useModelTest()
  const effective = own ?? fallback
  const warn = !!role.tools && isLocal(effective) && !passed(effective)
  const fbs = (own?.fallbacks ?? []).filter(f => f?.provider)
  return (
    <li className="px-4 py-3.5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-semibold">{role.label}</span>
            {role.id !== 'company' && !own && <Badge tone="neutral">Uses the default</Badge>}
          </div>
          <p className="text-[12.5px] text-muted">{role.desc}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
            {effective?.provider
              ? <span className={own ? 'text-ink' : 'text-muted'}>
                {providerLabel(effective.provider)} · <span className="font-mono">{effective.model || 'tool default'}</span>
                {effective.base_url && effective.provider === 'openai' && <span className="font-mono text-faint"> @ {effective.base_url}</span>}
              </span>
              : <span className="text-muted">No model set</span>}
            {fbs.length > 0 && <span className="text-xs text-muted">then {fbs.map(f => `${providerLabel(f.provider)}${f.model ? ` · ${f.model}` : ''}`).join(', then ')}</span>}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" icon={<FlaskConical className="size-3.5" />} loading={test.isPending} disabled={!effective?.provider}
            onClick={() => effective && test.mutate(effective)}>{test.isPending ? 'Asking…' : 'Test'}</Button>
          <Button size="sm" variant="primary" icon={<Pencil className="size-3.5" />} onClick={onChange}>Change</Button>
          {role.id !== 'company' && own && <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={onReset}>Reset</Button>}
        </div>
      </div>
      {warn && (
        <div className="mt-2.5 flex gap-2 border border-warn/30 bg-warn-soft px-3 py-2 text-[12.5px] text-warn">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>Local model, not tested yet in this session. It must pass <b>Test</b> before it does {role.id === 'work' ? 'tasks' : 'research'} —
            small models often ignore the action format tools need.</span>
        </div>
      )}
      <TestResult reply={test.data} error={test.error} className="mt-2.5" />
    </li>
  )
}
