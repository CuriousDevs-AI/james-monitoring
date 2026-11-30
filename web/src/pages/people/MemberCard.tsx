import { Hash } from 'lucide-react'
import type { ReactNode } from 'react'
import { useSession } from '@/lib/session'
import { Avatar, Badge, cx } from '@/components/ui'
import { LiveBadge, type Live } from './common'

export interface TeamMember {
  id: string; name: string; role: string; manager: boolean; persona_lines: number; skill_files: number
  projects: string[]; has_token: boolean; live?: Live
}

/** One person on the People list — human or AI. Only name, kind, role, live state (AI) and projects; the rest is in the profile. */
export interface PersonRow {
  key: string; kind: 'ai' | 'human'; name: string; role: string; projects: string[]
  live?: Live; tag?: string; onOpen?: () => void
}

export function MemberCard({ p }: { p: PersonRow }) {
  const { state } = useSession()
  const projectName = (pid: string) => state.projects?.find(x => x.id === pid)?.name ?? pid
  const inner: ReactNode = (
    <>
      <Avatar name={p.name} size={34} />
      <div className="min-w-0 flex-1 sm:grid sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)] sm:items-center sm:gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[13.5px] font-semibold">{p.name}</span>
            <Badge tone={p.kind === 'ai' ? 'info' : 'neutral'}>{p.kind === 'ai' ? 'AI' : 'Human'}</Badge>
            {p.tag && <Badge tone="accent">{p.tag}</Badge>}
          </div>
          <p className="mt-0.5 truncate text-[12.5px] text-muted">{p.role || '—'}</p>
        </div>
        <div className="mt-1.5 min-w-0 sm:mt-0">
          {p.kind === 'ai' ? (
            <>
              <LiveBadge live={p.live} />
              {p.live?.detail && <p className="mt-0.5 truncate text-[12px] text-muted">{p.live.detail}</p>}
            </>
          ) : <span className="text-[12px] text-faint">—</span>}
        </div>
        <div className="mt-1.5 flex min-w-0 flex-wrap gap-1 sm:mt-0">
          {p.projects.length
            ? p.projects.map(pid => (
              <span key={pid} className="inline-flex items-center gap-0.5 border border-line px-1.5 py-px text-[11.5px] text-muted">
                <Hash className="size-3" />{projectName(pid)}
              </span>
            ))
            : <span className="text-[12px] text-faint">Not on any project</span>}
        </div>
      </div>
    </>
  )
  const cls = 'flex w-full items-start gap-3 px-4 py-3 text-left sm:items-center'
  return p.onOpen ? (
    <button type="button" onClick={p.onOpen} aria-label={`Open ${p.name}'s profile`}
      className={cx(cls, 'transition hover:bg-raised focus-visible:bg-raised focus-visible:outline-none')}>
      {inner}
    </button>
  ) : <div className={cls}>{inner}</div>
}
