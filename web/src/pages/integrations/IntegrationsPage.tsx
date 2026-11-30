// Integrations (admin): Channels (Telegram, Slack, where conversations live), GitHub, Web tools, and what's coming next.
// The channel fields are part of the shared settings draft (POST /api/settings), so this page has its own Save bar
// built on the same draft helpers as Settings.
import { FileSpreadsheet, Lock, MonitorSmartphone, Rocket } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useSession } from '@/lib/session'
import { Badge, Card, Empty, ErrorNote, PageHeader, Spinner, Tabs } from '@/components/ui'
import { DraftBar, useSettingsDraft } from '@/pages/settings/useDraft'
import ChannelsTab from './ChannelsTab'
import GithubTab from './GithubTab'
import ToolsTab from './ToolsTab'

type TabId = 'channels' | 'github' | 'tools' | 'next'
const TABS: { value: TabId; label: string }[] = [
  { value: 'channels', label: 'Channels' },
  { value: 'github', label: 'GitHub' },
  { value: 'tools', label: 'Web tools' },
  { value: 'next', label: 'Coming next' },
]

export default function IntegrationsPage() {
  const { can } = useSession()
  if (!can('admin')) return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Integrations" />
      <Empty icon={<Lock />} title="Only admins can manage integrations">Ask the owner if you need something connected.</Empty>
    </div>
  )
  return <Integrations />
}

function Integrations() {
  const nav = useNavigate()
  const { tab: param } = useParams()
  const tab: TabId = TABS.some(t => t.value === param) ? param as TabId : 'channels'
  const d = useSettingsDraft('/integrations')
  // Channels stays mounted once opened so unsaved channel edits survive a look at GitHub.
  const [seen, setSeen] = useState<Set<TabId>>(() => new Set([tab]))
  if (!seen.has(tab)) setSeen(new Set(seen).add(tab))

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 pb-24 sm:px-8">
      <PageHeader title="Integrations"
        sub="Where the team talks to you, where code goes, and the outside tools the team may use. Credentials live in the Vault." />
      <div className="mb-5">
        <Tabs value={tab} onChange={v => nav(`/integrations/${v}`, { replace: true })} items={TABS} />
      </div>

      {seen.has('channels') && (
        <div hidden={tab !== 'channels'}>
          {d.q.isError ? <ErrorNote error={d.q.error} />
            : !d.draft ? <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
            : <ChannelsTab draft={d.draft} set={d.set} />}
        </div>
      )}
      {tab === 'github' && <GithubTab />}
      {tab === 'tools' && <ToolsTab />}
      {tab === 'next' && <ComingNext />}

      <DraftBar d={d} />
    </div>
  )
}

/* ---------------- Coming next (text only — nothing here can be connected yet) ---------------- */
function ComingNext() {
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted">
        These are planned and <b className="text-ink">not available yet</b>. Nothing on this tab connects anything. Web search, reading
        pages, platform APIs, Vercel/Netlify deploys and the isolated browser are on the <b className="text-ink">Web tools</b> tab.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Soon icon={<FileSpreadsheet />} title="Sign in with Google">
          A one-click Google sign-in for Sheets and Docs. Today they work through a Google access token you get yourself and store in
          the Vault with an API base URL (see Web tools → Platform APIs).
        </Soon>
        <Soon icon={<Rocket />} title="GitHub Pages deploys">
          Publishing to GitHub Pages. Vercel and Netlify deploys already work (Web tools → Deploy).
        </Soon>
        <Soon icon={<MonitorSmartphone />} title="Watch the isolated browser live">
          A live view of what an agent's browser is doing. Today every step is recorded with a screenshot.
        </Soon>
      </div>
    </div>
  )
}

function Soon({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <Card className="flex gap-3 px-4 py-3.5">
      <span className="mt-0.5 text-faint [&>svg]:size-4">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[13.5px] font-semibold">{title}</h3>
          <Badge tone="neutral">Not available yet</Badge>
        </div>
        <p className="mt-1 text-[13px] text-muted">{children}</p>
      </div>
    </Card>
  )
}
