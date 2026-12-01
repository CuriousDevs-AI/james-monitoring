import { ExternalLink } from 'lucide-react'
import { Badge, Card, CardHeader } from '@/components/ui'
import { MODE_GROUP, MODE_LABEL, MODE_ORDER, MODE_TONE, PLATFORM_RULES, type OppData } from './types'

/** Every platform Foundry knows, how it works there, and the one rule it keeps (docs/PLATFORMS.md). */
export function PlatformsTab({ data }: { data: OppData }) {
  const rows = Object.entries(data.platforms)
    .sort(([, a], [, b]) => MODE_ORDER.indexOf(a.mode) - MODE_ORDER.indexOf(b.mode))
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="How Foundry works on each platform"
          sub="Only official channels. Every proposal, message or money action is a draft you approve. No AI where the platform forbids it." />
        <dl className="grid gap-x-6 gap-y-2 px-4 py-3 text-[12.5px] sm:grid-cols-2">
          {MODE_ORDER.map(m => (
            <div key={m} className="flex gap-2">
              <dt><Badge tone={MODE_TONE[m]}>{MODE_LABEL[m]}</Badge></dt>
              <dd className="text-muted">{MODE_GROUP[m].note}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card>
        {/* Table on wide screens, stacked rows on phones. */}
        <div className="hidden grid-cols-[200px_90px_1fr_1.3fr] gap-4 border-b border-line bg-sunken px-4 py-2 text-[11px] font-medium tracking-[.04em] text-muted uppercase md:grid">
          <span>Platform</span><span>Mode</span><span>What Foundry does</span><span>The rule</span>
        </div>
        <ul className="divide-y divide-line">
          {rows.map(([id, p]) => {
            const r = PLATFORM_RULES[id]
            const on = data.profile.sources.includes(id)
            return (
              <li key={id} className="grid gap-1 px-4 py-2.5 text-[13px] md:grid-cols-[200px_90px_1fr_1.3fr] md:gap-4">
                <span className="flex min-w-0 items-center gap-1.5 font-medium">
                  <span className="truncate">{p.label}</span>
                  {p.url && <a href={p.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${p.label}`} className="text-faint hover:text-accent"><ExternalLink className="size-3" /></a>}
                  {on && <Badge tone="ok" className="text-[10px]">On</Badge>}
                  <span className="ml-auto md:hidden"><Badge tone={MODE_TONE[p.mode]}>{MODE_LABEL[p.mode]}</Badge></span>
                </span>
                <span className="hidden md:block"><Badge tone={MODE_TONE[p.mode]}>{MODE_LABEL[p.mode]}</Badge></span>
                <span className="text-ink">{r?.does ?? '—'}</span>
                <span className="text-muted">{r?.rule ?? '—'}</span>
              </li>
            )
          })}
        </ul>
      </Card>
      <p className="text-[12px] text-faint">Platform terms change often — these were checked on 1 Dec 2026 and are re-checked quarterly.</p>
    </div>
  )
}
