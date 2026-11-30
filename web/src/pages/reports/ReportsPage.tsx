import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, FileText, History, Target } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Button, Card, CardHeader, cx, Empty, ErrorNote, PageHeader, Select, Spinner, Textarea } from '@/components/ui'
import { Markdown } from './Markdown'

const label = (n: string) => n.replace(/\.md$/, '')

export default function ReportsPage() {
  const { can } = useSession()
  const ui = useUI()
  const qc = useQueryClient()
  const admin = can('admin')

  const listQ = useQuery({ queryKey: ['reports'], queryFn: () => api.get<string[]>('/api/reports') })
  const list = useMemo(() => [...(listQ.data ?? [])].sort((a, b) => b.localeCompare(a)), [listQ.data])
  const [picked, setPicked] = useState<string | null>(null)
  const current = picked && list.includes(picked) ? picked : list[0] ?? null
  const reportQ = useQuery({
    queryKey: ['report', current], enabled: !!current,
    queryFn: () => api.get<{ text: string }>('/api/report', { name: current! }),
  })

  const run = useMutation({
    mutationFn: () => api.post('/api/report/run'),
    onSuccess: () => { ui.toast('Report written and posted'); setPicked(null); qc.invalidateQueries({ queryKey: ['reports'] }); qc.invalidateQueries({ queryKey: ['report'] }) },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })

  const writeBtn = admin && (
    <Button variant="primary" icon={<FileText className="size-4" />} loading={run.isPending} onClick={() => run.mutate()}>
      {run.isPending ? 'Writing report…' : 'Write report now'}
    </Button>
  )

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-7 sm:px-8">
      <PageHeader title="Reports & decisions" sub="Daily reports are written from the team's files — they can't invent progress." actions={writeBtn} />

      {listQ.isError && <div className="mb-4"><ErrorNote error={listQ.error} /></div>}

      {/* Mobile: the report list collapses to a select */}
      {list.length > 1 && (
        <div className="mb-4 lg:hidden">
          <Select aria-label="Choose a report" value={current ?? ''} onChange={e => setPicked(e.target.value)}>
            {list.map(n => <option key={n} value={n}>{label(n)}</option>)}
          </Select>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)_300px]">
        <Card className="hidden self-start lg:block">
          <CardHeader icon={<History />} title="All reports" sub={list.length ? `${list.length} written` : undefined} />
          {listQ.isPending ? <div className="flex justify-center py-6"><Spinner /></div>
            : list.length ? (
              <ul className="max-h-[60vh] overflow-y-auto border-t border-line p-1.5">
                {list.map(n => (
                  <li key={n}>
                    <button onClick={() => setPicked(n)} aria-current={n === current}
                      className={cx('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[13px] transition',
                        n === current ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-sunken hover:text-ink')}>
                      <FileText className="size-3.5 shrink-0" />{label(n)}
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="border-t border-line px-5 py-4 text-[13px] text-muted">None yet.</p>}
        </Card>

        <Card className="min-w-0">
          <CardHeader icon={<FileText />} title={current ? `Report · ${label(current)}` : 'Report'} />
          <div className="border-t border-line px-5 py-5">
            {listQ.isPending || (current && reportQ.isPending) ? <div className="flex justify-center py-10"><Spinner className="size-5" /></div>
              : !current ? (
                <Empty icon={<FileText />} title="No reports yet" action={writeBtn}>
                  Reports are written daily at the time set in Settings{admin ? ' — or write one now.' : '.'}
                </Empty>
              ) : reportQ.isError ? <ErrorNote error={reportQ.error} />
                : reportQ.data?.text?.trim() ? <Markdown text={reportQ.data.text} />
                  : <p className="text-[13px] text-muted">This report is empty.</p>}
          </div>
        </Card>

        <Decisions admin={admin} />
      </div>
    </div>
  )
}

function Decisions({ admin }: { admin: boolean }) {
  const ui = useUI()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['decisions'], queryFn: () => api.get<{ text: string }>('/api/decisions') })
  const [text, setText] = useState('')
  const [dirty, setDirty] = useState(false)
  useEffect(() => { if (!dirty && q.data) setText(q.data.text ?? '') }, [q.data, dirty])
  const save = useMutation({
    mutationFn: () => api.post('/api/decisions', { text }),
    onSuccess: () => { ui.toast('Decisions saved'); setDirty(false); qc.invalidateQueries({ queryKey: ['decisions'] }) },
    onError: e => ui.toast((e as Error).message, 'bad'),
  })
  return (
    <Card className="self-start lg:col-start-2 xl:col-start-auto">
      <CardHeader icon={<Target />} title="Open decisions" sub={admin ? undefined : 'Read only'} />
      <div className="border-t border-line px-5 py-4">
        <p className="mb-2 text-xs text-muted">Numbered lines appear in every report under “Needs you”. Remove a line when it's decided.</p>
        {q.isPending ? <div className="flex justify-center py-6"><Spinner /></div>
          : q.isError ? <ErrorNote error={q.error} />
            : <Textarea aria-label="Open decisions" className="min-h-[200px] font-mono text-[12.5px]" value={text} readOnly={!admin}
              onChange={e => { setText(e.target.value); setDirty(true) }} />}
        {admin && (
          <div className="mt-2 flex justify-end">
            <Button size="sm" icon={<Check className="size-3.5" />} loading={save.isPending} disabled={!dirty || q.isPending} onClick={() => save.mutate()}>Save</Button>
          </div>
        )}
      </div>
    </Card>
  )
}
