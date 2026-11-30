// Waiting state while the planner drafts a team: skeleton org chart, rotating status line, elapsed time, Cancel.
import { X } from 'lucide-react'
import { Button, Spinner } from '@/components/ui'

/** What the single planner call is doing, roughly in order. Time-based: the server sends no progress events. */
const STAGES: [number, string][] = [
  [0, 'Reading the brief…'],
  [6, 'Matching your current teammates…'],
  [15, 'Drafting roles for missing skills…'],
  [30, 'Choosing a lead and noting open questions…'],
  [55, 'Still working — local models can take a minute or two…'],
]

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

export function ProposalProgress({ elapsed, onCancel }: { elapsed: number; onCancel: () => void }) {
  const stage = [...STAGES].reverse().find(([t]) => elapsed >= t)?.[1] ?? STAGES[0][1]
  return (
    <div className="border border-accent/40 bg-surface">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-3.5 py-3">
        <Spinner className="size-4 text-accent" />
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium" aria-live="polite">{stage}</p>
          <p className="text-[12px] text-muted">The planner is building your team. Nothing is created or hired.</p>
        </div>
        <span className="font-mono text-[12.5px] tabular-nums text-muted" aria-label={`${elapsed} seconds`}>{clock(elapsed)}</span>
        <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={onCancel}
          title="Stop waiting for this proposal">Cancel</Button>
      </div>
      <div className="space-y-3 px-3.5 py-3.5" aria-hidden>
        <SkeletonCard lead />
        <div className="ml-4 space-y-3 border-l border-line-strong pl-4 sm:ml-6">
          {[0, 1, 2].map(i => (
            <div key={i} className="relative before:absolute before:top-6 before:-left-4 before:w-4 before:border-t before:border-line-strong">
              <SkeletonCard delay={i * 150} />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function SkeletonCard({ lead, delay = 0 }: { lead?: boolean; delay?: number }) {
  return (
    <div className={`animate-pulse border bg-surface px-3.5 py-3 ${lead ? 'border-accent/40' : 'border-line'}`}
      style={{ animationDelay: `${delay}ms` }}>
      <div className="flex items-center gap-2">
        <span className="h-3.5 w-12 bg-sunken" />
        <span className="h-3.5 w-16 bg-sunken" />
      </div>
      <div className="mt-2 h-4 w-2/5 bg-sunken" />
      <div className="mt-1.5 h-3 w-4/5 bg-sunken" />
      <div className="mt-3 flex items-center gap-3">
        <span className="size-8 rounded-full bg-sunken" />
        <div className="flex-1 space-y-1.5">
          <div className="h-3 w-1/3 bg-sunken" />
          <div className="h-3 w-1/2 bg-sunken" />
        </div>
      </div>
    </div>
  )
}
