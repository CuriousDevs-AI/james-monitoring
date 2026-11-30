import { useQuery } from '@tanstack/react-query'
import { GitCommitHorizontal } from 'lucide-react'
import { api } from '@/lib/api'
import { Drawer, ErrorNote, Spinner } from '@/components/ui'
import { Markdown } from './Markdown'

interface Doc { text: string; history: { hash: string; subject: string; at: string }[] }

/** A team document opened from search: its text and its git history. */
export function DocDrawer({ path, onClose }: { path: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['doc', path], enabled: !!path,
    queryFn: () => api.get<Doc>('/api/doc', { path: path! }),
  })
  return (
    <Drawer open={!!path} onClose={onClose} width={680}
      title={<span className="font-mono text-[14px] break-all">{path}</span>} sub="Team document">
      {q.isPending ? <div className="flex justify-center py-16"><Spinner className="size-5" /></div>
        : q.isError ? <ErrorNote error={q.error} />
        : (
          <div className="space-y-6">
            {q.data.text?.trim()
              ? <Markdown text={q.data.text} />
              : <p className="text-[13px] text-muted">This document is empty.</p>}
            {q.data.history?.length > 0 && (
              <section>
                <h3 className="mb-2 text-[13px] font-semibold tracking-tight">History</h3>
                <ul className="divide-y divide-line rounded-xl border border-line">
                  {q.data.history.map(c => (
                    <li key={c.hash} className="flex items-center gap-3 px-3 py-2 text-[12.5px]">
                      <GitCommitHorizontal className="size-3.5 shrink-0 text-faint" />
                      <span className="font-mono text-[11.5px] text-muted">{c.hash}</span>
                      <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                      <span className="hidden font-mono text-[11.5px] text-faint sm:inline">{c.at.slice(0, 16).replace('T', ' ')}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
    </Drawer>
  )
}
