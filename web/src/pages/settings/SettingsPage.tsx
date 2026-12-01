// Settings (admin). Company (incl. schedule & budget) and Approvals policy share one draft saved with one Save; edits
// survive switching tabs. Access is owner-only. Models, channels, GitHub and secrets moved to their own pages
// (/models, /integrations, /vault) — the old /settings/<tab> links redirect there.
import { Building2, Lock, ShieldCheck, type LucideIcon } from 'lucide-react'
import { useRef, useState, type KeyboardEvent } from 'react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useSession } from '@/lib/session'
import { cx, Empty, ErrorNote, PageHeader, Spinner } from '@/components/ui'
import { CompanyTab, PermissionsTab } from './GeneralTabs'
import AccessTab from './AccessTab'
import { DraftBar, useSettingsDraft } from './useDraft'

type TabId = 'company' | 'permissions' | 'access'
interface TabDef { id: TabId; label: string; icon: LucideIcon; desc: string; owner?: boolean; draft?: boolean }
const TABS: TabDef[] = [
  { id: 'company', label: 'Company', icon: Building2, desc: 'Name, timezone, your git identity, the daily rhythm, the token budget, alerts and the coding tool.', draft: true },
  { id: 'permissions', label: 'Approvals policy', icon: ShieldCheck, desc: 'The company’s defaults for what people may do on their own, and what needs your approval first.', draft: true },
  { id: 'access', label: 'Access', icon: Lock, desc: 'Who else can open this console, and what they may do. Saves as you go.', owner: true },
]
/** Tabs that moved out of Settings. */
const MOVED: Record<string, string> = {
  models: '/models', channels: '/integrations/channels', github: '/integrations/github', secrets: '/vault',
}

export default function SettingsPage() {
  const { can } = useSession()
  const { tab } = useParams()
  if (tab && MOVED[tab]) return <Navigate to={MOVED[tab]} replace />
  if (!can('admin')) return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Settings" />
      <Empty icon={<Lock />} title="Only admins can change settings">Ask the owner if you need something changed.</Empty>
    </div>
  )
  return <Settings />
}

function Settings() {
  const { can } = useSession()
  const nav = useNavigate()
  const { tab: tabParam } = useParams()
  const [params] = useSearchParams()
  const tabs = TABS.filter(t => !t.owner || can('owner'))
  const wanted = (params.get('add') ? 'access' : tabParam) as TabId | undefined
  const tab: TabId = tabs.some(t => t.id === wanted) ? wanted! : 'company'
  const def = tabs.find(t => t.id === tab)!

  const d = useSettingsDraft('/settings')
  const { q, draft, set, dirty } = d

  /* ---- tabs: visited tabs stay mounted (hidden) so their own unsaved inputs survive ---- */
  const [visited, setVisited] = useState<Set<TabId>>(() => new Set([tab]))
  if (!visited.has(tab)) setVisited(new Set(visited).add(tab))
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
      case 'company': return <CompanyTab draft={draft!} set={set} customCommand={q.data?.executor?.command ?? []} alertChannels={q.data?.alert_channels} />
      case 'permissions': return <PermissionsTab draft={draft!} set={set} />
      case 'access': return <AccessTab />
    }
  }

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Settings" sub="Company-wide settings. Models, integrations and the vault have their own pages; projects and people have their own settings." />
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
                  '-mb-px h-10 border-b-2 px-2.5 xl:mb-0 xl:h-9 xl:border-b-0',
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

      <DraftBar d={d} />
    </div>
  )
}
