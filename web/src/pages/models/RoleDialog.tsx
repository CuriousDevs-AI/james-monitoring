// Change the model a role uses: provider + model, up to two fallbacks, and the required consent.
// POST /api/models/assign { ...primary, who: role, fallbacks }.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, FlaskConical } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, Dialog, Field, Input, Select } from '@/components/ui'
import { Checkbox, ResultLine, type Result } from '@/pages/settings/bits'
import { errText } from '@/pages/settings/text'
import { BASE_URL_PROVIDERS, isLocal, PROVIDERS, ROLES, usePassed, type CatalogItem, type RoleId, type Route } from './lib'
import { TestResult, useModelTest } from './TestResult'

export interface RoleDialogTarget { role: RoleId; chooseRole?: boolean; primary?: Route }

export function RoleDialog({ target, routes, catalog, onClose }:
  { target: RoleDialogTarget | null; routes: Partial<Record<RoleId, Route>>; catalog: CatalogItem[]; onClose: () => void }) {
  const [role, setRole] = useState<RoleId>('company')
  const [lastTarget, setLastTarget] = useState<RoleDialogTarget | null>(null)
  if (target !== lastTarget) { setLastTarget(target); if (target) setRole(target.role) }
  const current = routes[role]
  const title = target?.chooseRole ? 'Use this model for a role' : `Change model · ${ROLES.find(r => r.id === role)?.label ?? role}`
  return (
    <Dialog open={!!target} onClose={onClose} title={title} wide>
      {target && <>
        {target.chooseRole && (
          <div className="mb-4">
            <Field label="Role">
              <Select value={role} onChange={e => setRole(e.target.value as RoleId)} className="sm:max-w-xs">
                {ROLES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
              </Select>
            </Field>
          </div>
        )}
        <RoleForm key={role + JSON.stringify(current ?? {})} role={role} catalog={catalog}
          current={current} primary={target.primary ?? current ?? (role === 'company' ? undefined : routes.company)} onDone={onClose} />
      </>}
    </Dialog>
  )
}

interface PickerValue { provider: string; model: string; region: string; base_url: string; free_only: boolean; allow_free: boolean; api_key_env: string }
const fromRoute = (r: Route | undefined, optional: boolean): PickerValue => ({
  provider: r?.provider || (optional ? '' : 'claude-code'), model: r?.model || '', region: r?.region || 'us-east-1',
  base_url: r?.base_url || '', free_only: !!r?.free_only, allow_free: !!r?.allow_free, api_key_env: r?.api_key_env || '',
})
const toRoute = (v: PickerValue, base?: Route): Route | null => v.provider ? {
  ...(base ?? {}), provider: v.provider, model: v.model.trim(), base_url: v.base_url.trim(),
  api_key_env: v.api_key_env || undefined, region: v.region.trim(),
  free_only: v.provider === 'openrouter' && v.free_only, allow_free: v.provider === 'opencode' && v.allow_free, fallbacks: [],
} : null

function RoleForm({ role, current, primary: initial, catalog, onDone }:
  { role: RoleId; current?: Route; primary?: Route; catalog: CatalogItem[]; onDone: () => void }) {
  const qc = useQueryClient()
  const { refresh } = useSession()
  const { toast } = useUI()
  const passed = usePassed()
  const [primary, setPrimary] = useState(() => fromRoute(initial, false))
  const [fb1, setFb1] = useState(() => fromRoute(current?.fallbacks?.[0], true))
  const [fb2, setFb2] = useState(() => fromRoute(current?.fallbacks?.[1], true))
  const [consent, setConsent] = useState(false)
  const [result, setResult] = useState<Result>(null)
  const test = useModelTest()
  const def = ROLES.find(r => r.id === role)!
  const primaryRoute = toRoute(primary, initial)
  // Product rule (§11.9): a local / private model must pass Test before it holds a tool-using role.
  const needsCheck = !!def.tools && isLocal(primaryRoute) && !passed(primaryRoute)

  const save = useMutation({
    mutationFn: () => api.post('/api/models/assign', {
      ...primaryRoute, who: role,
      fallbacks: [toRoute(fb1, current?.fallbacks?.[0]), toRoute(fb2, current?.fallbacks?.[1])].filter(Boolean),
    }),
    onSuccess: async () => { toast(`${def.label} model saved`); await qc.invalidateQueries(); refresh(); onDone() },
    onError: e => { setResult({ tone: 'bad', text: errText(e) }); toast(errText(e), 'bad') },
  })
  const submit = () => {
    if (needsCheck) return setResult({ tone: 'warn', text: 'Test this local model first — it must answer in the expected format before it can do tasks or research.' })
    if (!consent) return setResult({ tone: 'warn', text: 'Tick the approval box first — it confirms the providers and their data / billing policies.' })
    save.mutate()
  }

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-muted">{def.desc}</p>
      <Picker label="Primary" v={primary} set={v => { setPrimary(v); test.reset() }} catalog={catalog} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={<FlaskConical className="size-3.5" />} loading={test.isPending}
          onClick={() => primaryRoute && test.mutate(primaryRoute)}>{test.isPending ? 'Asking the model…' : 'Test primary'}</Button>
        <span className="text-xs text-muted">Makes one real call and shows the reply.</span>
      </div>
      <TestResult reply={test.data} error={test.error} />
      {needsCheck && (
        <div className="flex gap-2 border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <p>This is a local or private model. For the {def.label} role it has to pass <b>Test</b> first — many small models
            don’t follow the action format the team uses for tools. Until it passes, use it for chat or drafting.</p>
        </div>
      )}
      <Picker label="Fallback 1" v={fb1} set={setFb1} optional catalog={catalog} />
      <Picker label="Fallback 2" v={fb2} set={setFb2} optional catalog={catalog} />
      <p className="text-xs leading-relaxed text-muted">
        Fallback is opt-in and only kicks in on quota / rate-limit or temporary service failures. Sign-in, permission and invalid-model
        errors stop instead. With fallback on, CLI calls use fresh sessions. Gemini, Groq and Mistral free access is limited and not
        enforced: billing, model availability and data use depend on your account — keep paid billing off for free use and check each
        provider’s data policy before sharing project context. Keys are kept in the Vault. Bedrock uses an API key, not IAM / SSO.
        Person and project models still take precedence over roles.
      </p>
      <Checkbox checked={consent} onChange={setConsent} className="border border-line bg-sunken px-3 py-2.5">
        <b>I approve these model destinations</b> and understand that provider charges and data policies apply. <span className="text-bad">*</span>
      </Checkbox>
      <ResultLine result={result} />
      <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
        <Button variant="primary" icon={<Check className="size-4" />} loading={save.isPending} onClick={submit}>Save</Button>
      </div>
    </div>
  )
}

function Picker({ label, v, set, optional, catalog }:
  { label: string; v: PickerValue; set: (v: PickerValue) => void; optional?: boolean; catalog: CatalogItem[] }) {
  const known = PROVIDERS.some(([p]) => p === v.provider)
  const upd = (p: Partial<PickerValue>) => set({ ...v, ...p })
  const item = catalog.find(c => c.id === v.provider)
  const suggestions = item?.id === 'opencode' ? (item.providers ?? []).flatMap(g => g.models) : item?.models ?? []
  const listId = `role-models-${label.replace(/\W/g, '')}-${v.provider}`
  return (
    <fieldset className="border border-line px-4 pt-2 pb-4">
      <legend className="px-1 text-[12.5px] font-medium text-muted">{label}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select aria-label={`${label} provider`} value={v.provider}
          onChange={e => set({ ...fromRoute(undefined, !!optional), provider: e.target.value })}>
          {optional && <option value="">Off</option>}
          {v.provider && !known && <option value={v.provider}>{v.provider} (current)</option>}
          {PROVIDERS.map(([p, t]) => <option key={p} value={p}>{t}</option>)}
        </Select>
        <Input aria-label={`${label} model`} value={v.model} disabled={!v.provider} onChange={e => upd({ model: e.target.value })}
          list={suggestions.length ? listId : undefined} className="font-mono"
          placeholder={v.provider === 'opencode' ? 'provider/model' : 'Exact model ID (CLI may use its default)'} />
        {suggestions.length > 0 && <datalist id={listId}>{suggestions.map(m => <option key={m} value={m} />)}</datalist>}
      </div>
      {v.provider === 'bedrock' && <div className="mt-3"><Field label="AWS region"><Input value={v.region} onChange={e => upd({ region: e.target.value })} /></Field></div>}
      {BASE_URL_PROVIDERS.includes(v.provider) && (
        <div className="mt-3"><Field label={v.provider === 'openai' ? 'Base URL — set it for LM Studio, vLLM or a company gateway' : 'Custom API base URL (optional)'}>
          <Input value={v.base_url} onChange={e => upd({ base_url: e.target.value })} className="font-mono"
            placeholder={v.provider === 'openai' ? 'Blank = api.openai.com · e.g. http://localhost:1234/v1' : 'Default provider endpoint'} />
        </Field></div>
      )}
      {v.provider === 'openrouter' && <Checkbox className="mt-3" checked={v.free_only} onChange={x => upd({ free_only: x })}>OpenRouter free only — openrouter/free or a :free model</Checkbox>}
      {v.provider === 'opencode' && <Checkbox className="mt-3" checked={v.allow_free} onChange={x => upd({ allow_free: x })}>Allow isolated OpenCode free models</Checkbox>}
    </fieldset>
  )
}
