// GitHub: the task board as a GitHub Project, and code changes as pull requests.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, GitBranch, Link2, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Badge, Button, Card, CardHeader, ErrorNote, Field, Input, Spinner } from '@/components/ui'
import { Checkbox, CopyButton, ResultLine, type Result } from './bits'
import { errText } from './text'

interface GhState { enabled?: boolean; owner?: string; repo?: string; project?: number | string; prs?: boolean; last_sync?: string; url?: string; error?: string }
interface GhStatus { ok: boolean; login?: string; projects_ok?: boolean; fix?: string; error?: string }

export default function GithubTab() {
  const { state, refresh } = useSession()
  const qc = useQueryClient()
  const { toast } = useUI()
  const g = (state.github ?? {}) as GhState
  const git = (state.git ?? {}) as { name?: string }
  const status = useQuery({ queryKey: ['github', 'status'], queryFn: () => api.get<GhStatus>('/api/github/status') })
  const [owner, setOwner] = useState(g.owner || git.name || '')
  const [repo, setRepo] = useState(g.repo || '')
  const [project, setProject] = useState(g.project && String(g.project) !== '0' ? String(g.project) : '')
  const [prs, setPrs] = useState(!!g.prs)
  const [out, setOut] = useState<Result>(null)

  const connect = useMutation({
    mutationFn: () => api.post<{ project: number | string; url?: string }>('/api/github/connect', { owner, repo, project, prs }),
    onMutate: () => setOut({ tone: 'neutral', text: 'Connecting…' }),
    onSuccess: r => {
      setOut({ tone: 'ok', text: <>Project #{r.project} connected{r.url && <> · <a className="text-accent hover:underline" href={r.url} target="_blank" rel="noopener noreferrer">open it</a></>}</> })
      toast('GitHub connected'); refresh(); qc.invalidateQueries({ queryKey: ['connections'] })
    },
    onError: e => setOut({ tone: 'bad', text: errText(e) }),
  })
  const sync = useMutation({
    mutationFn: () => api.post<{ pulled?: number; pushed?: number; error?: string }>('/api/github/sync'),
    onMutate: () => setOut({ tone: 'neutral', text: 'Syncing…' }),
    onSuccess: r => { setOut(r.error ? { tone: 'bad', text: r.error } : { tone: 'ok', text: `↓ ${r.pulled ?? 0} from GitHub · ↑ ${r.pushed ?? 0} to GitHub` }); qc.invalidateQueries() },
    onError: e => setOut({ tone: 'bad', text: errText(e) }),
  })
  const s = status.data
  return (
    <Card>
      <CardHeader icon={<GitBranch />} title="GitHub" sub="Optional. Shared tasks become GitHub issues; code tasks can open real pull requests." />
      <div className="space-y-5 border-t border-line px-5 py-4">
        <p className="text-[13px] leading-relaxed text-muted">
          Private-assistant tasks are never sent. Board edits and comments from GitHub become review requests here, not automatic
          approvals — the board shows the local state until you approve. Everything runs through your signed-in <code className="font-mono">gh</code> account.
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {status.isPending ? <Badge><Spinner className="size-3" /> Checking gh…</Badge>
            : status.isError ? <Badge dot tone="bad">{errText(status.error)}</Badge>
            : s?.ok ? <>
              <Badge dot tone="ok">gh: @{s.login}</Badge>
              {!s.projects_ok && <Badge dot tone="warn">Needs Projects access</Badge>}
            </> : <Badge dot tone="bad">{s?.error || 'gh not signed in'}</Badge>}
          <Badge dot tone={g.enabled ? 'ok' : 'neutral'}>{g.enabled ? `Project #${g.project}` : 'Not connected'}</Badge>
          {g.last_sync && <Badge>Synced {new Date(g.last_sync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Badge>}
          {g.url && <a className="inline-flex items-center gap-1 text-[13px] text-accent hover:underline" href={g.url} target="_blank" rel="noopener noreferrer">Open board <ExternalLink className="size-3" /></a>}
        </div>
        {s?.ok && !s.projects_ok && s.fix && (
          <div className="rounded-lg border border-line bg-sunken px-3.5 py-3 text-[13px]">
            <div className="mb-1.5">Give <code className="font-mono">gh</code> Projects access — run this in a terminal:</div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded bg-surface px-2 py-1 font-mono text-[12px] break-all">{s.fix}</code>
              <CopyButton text={s.fix} />
            </div>
          </div>
        )}
        {g.error && <ErrorNote error={g.error} />}

        <form className="space-y-4" onSubmit={e => { e.preventDefault(); connect.mutate() }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Owner" hint="Your login or an organisation."><Input value={owner} onChange={e => setOwner(e.target.value)} placeholder="e.g. CuriousDevs-AI" /></Field>
            <Field label="Repo for task issues"><Input value={repo} onChange={e => setRepo(e.target.value)} placeholder="owner/repo" /></Field>
          </div>
          <Field label="Project number" hint="Leave blank to create a new GitHub Project.">
            <Input className="font-mono sm:max-w-[200px]" inputMode="numeric" value={project} onChange={e => setProject(e.target.value)} placeholder="blank = new" />
          </Field>
          <Checkbox checked={prs} onChange={setPrs}>Open code changes as pull requests (approve = merge the PR)</Checkbox>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" icon={<Link2 className="size-4" />} loading={connect.isPending}>{g.enabled ? 'Save' : 'Connect'}</Button>
            {g.enabled && <Button type="button" icon={<RefreshCw className="size-4" />} loading={sync.isPending} onClick={() => sync.mutate()}>Sync now</Button>}
          </div>
        </form>
        <ResultLine result={out} />
      </div>
    </Card>
  )
}
