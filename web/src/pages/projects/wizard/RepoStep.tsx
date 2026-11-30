// Repository step of the New project wizard. A repo is mandatory: Foundry keeps the brief, plan and tasks in .foundry/ inside it.
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, ExternalLink, FolderGit2, GitBranch, RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Button, cx, Field, Input, Spinner } from '@/components/ui'
import { errMsg } from '../shared'
import { repoProblem, slugify, type RepoChoice, type RepoMode, type WizardDraft } from '../newProject'

export interface GhStatus { ok: boolean; login?: string; error?: string; fix?: string }

/** Who `gh` is signed in as on this machine (admin-only endpoint; the wizard is admin-only too). */
export function useGithubStatus(enabled = true) {
  return useQuery({
    queryKey: ['github-status'],
    queryFn: () => api.get<GhStatus>('/api/github/status'),
    enabled, staleTime: 60_000, retry: false,
  })
}

/** The configured GitHub owner (Integrations → GitHub), if any. */
export function useGithubOwner(): string {
  const { state } = useSession()
  const gh = state.github as { owner?: string } | undefined
  return typeof gh?.owner === 'string' ? gh.owner.trim() : ''
}

/** Blocking problem for the repo step, including the gh sign-in check for "create". */
export function repoStepProblem(r: RepoChoice, gh: ReturnType<typeof useGithubStatus>): string {
  const p = repoProblem(r)
  if (p || r.mode !== 'create') return p
  if (gh.isPending) return 'Checking the GitHub sign-in on this machine…'
  if (gh.isError) return `Couldn't check GitHub: ${errMsg(gh.error)}`
  if (!gh.data?.ok) return 'GitHub (gh) isn’t signed in on this machine — sign in, or use an existing repo.'
  return ''
}

export function RepoStep({ d, setRepo, showErrors }: {
  d: WizardDraft; setRepo: (p: Partial<RepoChoice>) => void; showErrors: boolean
}) {
  const gh = useGithubStatus()
  const owner = useGithubOwner()
  const slug = slugify(d.brief.name)
  const name = d.repo.name.trim() || slug || 'project'
  const account = owner || gh.data?.login || ''
  const fieldError = showErrors ? repoProblem(d.repo) || undefined : undefined

  return (
    <div className="space-y-3" role="radiogroup" aria-label="Repository">
      <p className="border border-line bg-sunken/50 px-3.5 py-2.5 text-[13px] leading-relaxed">
        Every project needs a git repository. Foundry keeps the project’s brief, plan and tasks in{' '}
        <code className="font-mono text-[12px]">.foundry/</code> inside it and commits as work happens.
      </p>

      <RepoOption mode="create" current={d.repo.mode} onPick={m => setRepo({ mode: m, name: d.repo.name || slug })}
        icon={<FolderGit2 />} title="Create a new private GitHub repo" sub="Made with the gh command line on this machine when you approve the start.">
        <div className="space-y-3">
          <Field label="Repository name" error={fieldError} hint={`Leave blank to use “${slug || 'the project id'}”.`}>
            <Input value={d.repo.name} onChange={e => setRepo({ name: e.target.value })} placeholder={slug} spellCheck={false} />
          </Field>
          <GhAccount gh={gh} owner={owner} account={account} name={name} />
        </div>
      </RepoOption>

      <RepoOption mode="existing" current={d.repo.mode} onPick={m => setRepo({ mode: m })}
        icon={<GitBranch />} title="Use an existing repo" sub="Cloned to this machine when the project starts.">
        <div className="space-y-2">
          <Field label="Repository URL" error={fieldError} hint="https://github.com/acme/site or git@github.com:acme/site.git">
            <Input value={d.repo.url} onChange={e => setRepo({ url: e.target.value })} placeholder="https://github.com/…" spellCheck={false} />
          </Field>
          <p className="text-[12.5px] text-muted">
            This machine’s <code className="font-mono">git</code> (or <code className="font-mono">gh</code>) must already be able to clone
            and push to it — Foundry commits <code className="font-mono">.foundry/</code> there.
          </p>
        </div>
      </RepoOption>

      <p className="text-[12.5px] text-muted">Nothing is created or cloned until you approve the start.</p>
    </div>
  )
}

function GhAccount({ gh, owner, account, name }: {
  gh: ReturnType<typeof useGithubStatus>; owner: string; account: string; name: string
}) {
  if (gh.isPending) {
    return <p className="flex items-center gap-2 text-[12.5px] text-muted"><Spinner className="size-3.5" /> Checking the GitHub sign-in on this machine…</p>
  }
  if (gh.isError || !gh.data?.ok) {
    const why = gh.isError ? errMsg(gh.error) : gh.data?.error
    return (
      <div className="border border-warn/40 bg-warn-soft px-3 py-2.5 text-[13px]">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
          <div className="min-w-0 flex-1 space-y-1.5">
            <b className="block text-warn">GitHub isn’t signed in on this machine</b>
            <p>
              Foundry creates the repo with the <code className="font-mono">gh</code> command line. In a terminal on this machine run{' '}
              <code className="border border-line bg-surface px-1 font-mono text-[12px]">gh auth login</code>, then check again — or
              choose <i>Use an existing repo</i>.
            </p>
            {why && <p className="text-[12px] break-words text-muted">GitHub said: {why}</p>}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={gh.isFetching} onClick={() => gh.refetch()}>Check again</Button>
              <Link to="/integrations/github" className="inline-flex items-center gap-1 text-[12.5px] text-accent hover:underline">
                Open GitHub settings <ExternalLink className="size-3" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-2 text-[12.5px]">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
      <p className="min-w-0">
        Will be created as <b className="font-mono break-all text-ink">{account}/{name}</b> (private)
        {owner && gh.data.login && owner !== gh.data.login
          ? <> — under <b>{owner}</b>, the owner set on Integrations, using the gh login <b>{gh.data.login}</b>.</>
          : <> — signed in to gh as <b>{gh.data.login}</b>.</>}
      </p>
    </div>
  )
}

function RepoOption({ mode, current, onPick, icon, title, sub, children }: {
  mode: RepoMode; current: RepoMode; onPick: (m: RepoMode) => void; icon: ReactNode; title: string; sub: string; children?: ReactNode
}) {
  const on = mode === current
  return (
    <div className={cx('border bg-surface transition', on ? 'border-accent' : 'border-line hover:border-line-strong')}>
      <label className="flex cursor-pointer items-start gap-3 px-3.5 py-3">
        <input type="radio" name="repo-mode" className="mt-1 accent-accent" checked={on} onChange={() => onPick(mode)} />
        <span className="mt-0.5 text-muted [&>svg]:size-4">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium">{title}</span>
          <span className="block text-[12.5px] text-muted">{sub}</span>
        </span>
      </label>
      {on && children && <div className="border-t border-line px-3.5 py-3 sm:pl-[60px]">{children}</div>}
    </div>
  )
}
