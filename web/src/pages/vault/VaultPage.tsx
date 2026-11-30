// Vault (owner): the credentials the team may use — stored only in the secret store (macOS Keychain or .env), never
// in git, never shown again after saving. Phase 1 reuses the credential store screen; per-project access, browser
// sessions and usage audit are described as coming, with no controls.
import { Eye, History, KeyRound, Lock, MonitorSmartphone, ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { useSession } from '@/lib/session'
import { Badge, Card, CardHeader, Empty, PageHeader } from '@/components/ui'
import SecretsTab from './SecretsTab'

export default function VaultPage() {
  const { can } = useSession()
  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Vault"
        sub="Credentials for the platforms the team may use. Kept only in the secret store — never in git, never shown again after saving." />
      {!can('owner') ? (
        <Empty icon={<Lock />} title="Only the owner can open the Vault">Ask the owner if a credential needs replacing.</Empty>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Fact icon={<Lock />} title="Stored safely">Values go to macOS Keychain or a private .env file — never into the repo or its backups.</Fact>
            <Fact icon={<Eye />} title="Never shown again">You can replace a value; nobody can read one back here, not even you.</Fact>
            <Fact icon={<ShieldCheck />} title="Stored ≠ working">“Configured” only means a value exists. Test the model or integration that uses it.</Fact>
          </div>
          <SecretsTab />
          <PhaseThree />
        </div>
      )}
    </div>
  )
}

function Fact({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-2.5 border border-line bg-surface px-3.5 py-3">
      <span className="mt-0.5 text-muted [&>svg]:size-3.5">{icon}</span>
      <div className="min-w-0">
        <div className="text-[13px] font-semibold">{title}</div>
        <p className="text-[12.5px] text-muted">{children}</p>
      </div>
    </div>
  )
}

/* Text only: nothing below works yet, so there is nothing to click. */
function PhaseThree() {
  return (
    <Card>
      <CardHeader icon={<KeyRound />} title="Coming in phase 3" sub="Planned, not available yet — nothing here can be turned on today."
        action={<Badge tone="neutral">Not available yet</Badge>} />
      <ul className="divide-y divide-line">
        <Planned icon={<KeyRound />} title="Per-project platform access">
          Each entry names a platform and its kind (API key, username and password, OAuth token or browser session), which projects and
          which teammates may use it, whether they may only read or also act, and when your approval is needed first.
        </Planned>
        <Planned icon={<MonitorSmartphone />} title="Browser sessions">
          An isolated browser profile you sign in to once. The team uses that session for a site instead of your own browser or password.
        </Planned>
        <Planned icon={<History />} title="Usage audit">
          Every use is recorded — who used which entry, on which project, for what. Revoking an entry stops it immediately.
        </Planned>
      </ul>
    </Card>
  )
}

function Planned({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 px-4 py-3.5">
      <span className="mt-0.5 text-faint [&>svg]:size-3.5">{icon}</span>
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium">{title}</div>
        <p className="mt-0.5 text-[13px] text-muted">{children}</p>
      </div>
    </li>
  )
}
