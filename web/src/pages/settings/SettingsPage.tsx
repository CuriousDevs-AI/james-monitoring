// Settings (admin). One shared draft (Company, Permissions, Channels fields) saved with one Save; edits survive switching
// tabs. Owner-only tabs: Secrets and Access.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Building2, GitBranch, KeyRound, Lock, Radio, ShieldCheck, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useBlocker, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, cx, Dialog, Empty, ErrorNote, PageHeader, Spinner } from '@/components/ui'
import { errText } from './text'
import { same, toBody, toDraft, type Draft, type SetDraft, type SettingsData } from './draft'
import { CompanyTab, PermissionsTab } from './GeneralTabs'
import ModelsTab from './ModelsTab'
import ChannelsTab from './ChannelsTab'
import GithubTab from './GithubTab'
import SecretsTab from './SecretsTab'
import AccessTab from './AccessTab'

type TabId = 'company' | 'models' | 'permissions' | 'channels' | 'github' | 'secrets' | 'access'
interface TabDef { id: TabId; label: string; icon: LucideIcon; desc: string; owner?: boolean; draft?: boolean }
const TABS: TabDef[] = [
  { id: 'company', label: 'Company', icon: Building2, desc: 'Name, timezone, your git identity, the daily rhythm and the coding tool.', draft: true },
  { id: 'models', label: 'AI models', icon: Bot, desc: 'CLI and API models, planning / work routing and optional fallbacks. These save as you go.' },
  { id: 'permissions', label: 'Permissions', icon: ShieldCheck, desc: 'The company’s defaults for what people may do on their own.', draft: true },
  { id: 'channels', label: 'Channels', icon: Radio, desc: 'Where the team talks to you: the console always; Telegram and Slack if you want them on your phone.', draft: true },
  { id: 'github', label: 'GitHub', icon: GitBranch, desc: 'Optional: the task board as a GitHub Project, and code changes as pull requests.' },
  { id: 'secrets', label: 'Secrets', icon: KeyRound, desc: 'Replace stored credentials without ever showing their values.', owner: true },
  { id: 'access', label: 'Access', icon: Lock, desc: 'Who else can open this console, and what they may do. Saves as you go.', owner: true },
]

export default function SettingsPage() {
  const { can } = useSession()
  if (!can('admin')) return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Settings" />
      <Empty icon={<Lock />} title="Only admins can change settings">Ask the owner if you need something changed.</Empty>
    </div>
  )
  return <Settings />
}

function Settings() {
  const { can, state, refresh } = useSession()
  const { toast } = useUI()
  const qc = useQueryClient()
  const nav = useNavigate()
  const { tab: tabParam } = useParams()
  const [params] = useSearchParams()
  const tabs = TABS.filter(t => !t.owner || can('owner'))
  const wanted = (params.get('add') ? 'access' : tabParam) as TabId | undefined
  const tab: TabId = tabs.some(t => t.id === wanted) ? wanted! : 'company'
  const def = tabs.find(t => t.id === tab)!

  /* ---- shared draft ---- */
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
  const set: SetDraft = useCallback(patch => setDraftState(d => d && ({ ...d, ...(typeof patch === 'function' ? patch(d) : patch) })), [setDraftState])

  const save = useMutation({
    mutationFn: (d: Draft) => api.post('/api/settings', toBody(d)),
    onSuccess: (_, d) => {
      baseRef.current = d
      setBase(d)
      toast('Settings saved — the team reloads in the background')
      qc.invalidateQueries(); refresh()
    },
    onError: e => toast(errText(e), 'bad'),
  })
  const discard = () => setDraftState(base)

  /* ---- leaving with unsaved changes ---- */
  const blocker = useBlocker(({ nextLocation }) => dirty && !nextLocation.pathname.startsWith('/settings'))
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  /* ---- tabs: visited tabs stay mounted (hidden) so their own unsaved inputs survive; Secrets is never kept ---- */
  const [visited, setVisited] = useState<Set<TabId>>(() => new Set([tab]))
  if (!visited.has(tab) || (tab !== 'secrets' && visited.has('secrets'))) {
    const n = new Set(visited); n.add(tab)
    if (tab !== 'secrets') n.delete('secrets')
    setVisited(n)
  }
  const go = (id: TabId) => nav(`/settings/${id}`, { replace: true })
  const navRef = useRef<HTMLDivElement>(null)
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
    let next = i
    if (step) next = (i + step + tabs.length) % tabs.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = tabs.length - 1
    else return
    e.preventDefault(); go(tabs[next].id)
    navRef.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
  }

  const renderTab = (id: TabId) => {
    const needsDraft = TABS.find(t => t.id === id)?.draft
    if (needsDraft) {
      if (q.isError) return <ErrorNote error={q.error} />
      if (!draft) return <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
    }
    switch (id) {
      case 'company': return <CompanyTab draft={draft!} set={set} customCommand={q.data?.executor?.command ?? []} />
      case 'permissions': return <PermissionsTab draft={draft!} set={set} />
      case 'channels': return <ChannelsTab draft={draft!} set={set} />
      case 'models': return <ModelsTab />
      case 'github': return <GithubTab />
      case 'secrets': return <SecretsTab />
      case 'access': return <AccessTab />
    }
  }

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Settings" sub="Company-wide settings. Projects and people have their own settings on their pages." />
      <div className="flex flex-col gap-6 xl:flex-row xl:items-start">
        <nav ref={navRef} role="tablist" aria-label="Settings sections" aria-orientation="vertical"
          className="-mx-4 flex shrink-0 gap-1 overflow-x-auto border-b border-line px-4 xl:sticky xl:top-6 xl:mx-0 xl:w-52 xl:flex-col xl:overflow-visible xl:border-b-0 xl:px-0">
          {tabs.map((t, i) => {
            const on = t.id === tab
            const Icon = t.icon
            return (
              <button key={t.id} id={`settings-tab-${t.id}`} role="tab" aria-selected={on} aria-controls="settings-panel" tabIndex={on ? 0 : -1}
                onClick={() => go(t.id)} onKeyDown={e => onKey(e, i)}
                className={cx('flex shrink-0 items-center gap-2.5 text-[13.5px] whitespace-nowrap transition',
                  '-mb-px h-10 border-b-2 px-2.5 xl:mb-0 xl:h-9 xl:rounded-lg xl:border-b-0',
                  on ? 'border-accent font-medium text-ink xl:bg-sunken' : 'border-transparent text-muted hover:text-ink xl:hover:bg-sunken/60')}>
                <Icon className={cx('size-4', on ? 'text-accent' : 'text-faint')} />
                {t.label}
                {t.draft && dirty && on && <span className="sr-only">(unsaved changes)</span>}
                {t.owner && <span className="ml-auto hidden text-[10.5px] text-faint xl:inline">Owner</span>}
              </button>
            )
          })}
        </nav>

        <div id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="min-w-0 flex-1 pb-24">
          <div className="mb-4">
            <h2 className="text-[17px] font-semibold tracking-tight">{def.label}</h2>
            <p className="text-[13px] text-muted">{def.desc}</p>
          </div>
          {tabs.filter(t => visited.has(t.id) || t.id === tab).map(t => (
            <div key={t.id} hidden={t.id !== tab}>{renderTab(t.id)}</div>
          ))}
        </div>
      </div>

      {dirty && (
        <div role="region" aria-label="Unsaved changes" className="fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
          <div className="flex w-full max-w-xl flex-wrap items-center gap-3 rounded-2xl border border-line bg-raised px-4 py-3 shadow-pop">
            <span className="size-2 shrink-0 rounded-full bg-warn" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-medium">Unsaved changes</div>
              <div className="text-xs text-muted">Saving reloads the team in the background — work in progress keeps going.</div>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={discard} disabled={save.isPending}>Discard</Button>
              <Button variant="primary" loading={save.isPending} onClick={() => draft && save.mutate(draft)}>Save</Button>
            </div>
          </div>
        </div>
      )}

      <Dialog open={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title="Leave without saving?"
        footer={<>
          <Button variant="ghost" onClick={() => blocker.reset?.()}>Stay</Button>
          <Button variant="danger" onClick={() => { setDraftState(base); blocker.proceed?.() }}>Discard and leave</Button>
        </>}>
        <p className="text-[13.5px]">You have settings changes that aren’t saved yet. Leaving now throws them away.</p>
      </Dialog>
    </div>
  )
}
