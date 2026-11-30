// Models (admin): which model does each job (roles), every model option with its real status, and who uses what.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Info, Lock } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Empty, PageHeader } from '@/components/ui'
import { ModelLoginDialog } from '@/pages/settings/ModelLogin'
import type { CatalogItem, Route, Routes } from './lib'
import { RolesCard } from './RolesCard'
import { RoleDialog, type RoleDialogTarget } from './RoleDialog'
import { AvailableModels } from './Catalog'
import { TeamCard } from './TeamCard'

export default function ModelsPage() {
  const { can } = useSession()
  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Models" sub="Which model does which job, what’s available on this machine and in the cloud, and who uses what." />
      {can('admin') ? <Models />
        : <Empty icon={<Lock />} title="Only admins can change models">Ask the owner if a model needs changing.</Empty>}
    </div>
  )
}

function Models() {
  const qc = useQueryClient()
  const routes = useQuery({ queryKey: ['models', 'routes'], queryFn: () => api.get<Routes>('/api/models/routes') })
  const catalog = useQuery({ queryKey: ['models', 'catalog'], queryFn: () => api.get<CatalogItem[]>('/api/models/catalog') })
  const [login, setLogin] = useState<{ provider: string; target?: string } | null>(null)
  const [dialog, setDialog] = useState<RoleDialogTarget | null>(null)
  return (
    <div className="space-y-4">
      <div className="flex gap-3 border border-info/30 bg-info-soft px-4 py-3 text-[13px] text-info">
        <Info className="mt-0.5 size-4 shrink-0" />
        <p><b>A green status isn’t proof a model answers.</b> “Ready” only means the tool is installed and signed in, or a key is
          stored. Use <b>Test</b> — it makes a real call and shows the model’s actual reply or error.</p>
      </div>
      <RolesCard q={routes} onChange={role => setDialog({ role })} />
      <AvailableModels q={catalog} routes={routes.data ?? {}} onLogin={(provider, target) => setLogin({ provider, target })}
        onUseFor={(primary: Route) => setDialog({ role: 'company', chooseRole: true, primary })} />
      <TeamCard />
      <RoleDialog target={dialog} routes={routes.data ?? {}} catalog={catalog.data ?? []} onClose={() => setDialog(null)} />
      <ModelLoginDialog provider={login?.provider ?? null} target={login?.target}
        onClose={() => { setLogin(null); qc.invalidateQueries({ queryKey: ['models'] }) }} />
    </div>
  )
}
