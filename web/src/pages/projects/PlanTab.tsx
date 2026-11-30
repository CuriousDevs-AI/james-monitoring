import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ExternalLink, Hash, Plus, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useUI } from '@/layout/ui-state'
import { Avatar, Badge, Button, Card, Empty, ErrorNote, Field, Spinner, Textarea } from '@/components/ui'
import { Banner, errMsg, fmtMin, modelLabel } from './shared'

interface Draft {
  draft_id: string; title: string; priority: string; owner: string; description: string
  done_means: string[]; depends_on: string[]; created_task?: string; estimate_min?: number
}
interface PlanResp {
  planner: string; model: string; signature: string
  plan: { id: string; stale: boolean; tasks: Draft[] } | null
}

export function PlanTab({ id }: { id: string }) {
  const { name } = useSession()
  const ui = useUI()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [instructions, setInstructions] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState('')
  const q = useQuery({ queryKey: ['project-plan', id], queryFn: () => api.get<PlanResp>('/api/project/plan', { id }) })

  const generate = useMutation({
    mutationFn: () => api.post('/api/project/plan/generate', { id, instructions, consent: true, signature: q.data?.signature }),
    onSuccess: () => { ui.toast('Task drafts ready to review'); setConsent(false); qc.invalidateQueries({ queryKey: ['project-plan', id] }) },
    onError: e => setError(errMsg(e)),
  })

  if (q.isPending) return <div className="flex justify-center py-12"><Spinner className="size-5" /></div>
  if (q.isError) return <ErrorNote error={q.error} />
  const d = q.data
  const plan = d.plan

  const run = () => {
    setError('')
    if (!consent) { setError('Confirm the model may read this project\'s context first.'); return }
    generate.mutate()
  }

  return (
    <div className="space-y-6">
      <Card>
        <div className="space-y-4 px-5 py-5">
          <div>
            <h2 className="flex items-center gap-2 text-[15px] font-semibold"><Sparkles className="size-4 text-accent" />Plan first. Create after review.</h2>
            <p className="mt-1 max-w-3xl text-[13px] text-muted">
              Reads the project brief, instructions, assigned team, existing task summaries and included resource excerpts.
              Produces up to 12 short drafts. No tasks, messages or coding runs are started.
            </p>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
            <span><span className="text-muted">Planner:</span> {d.planner ? name(d.planner) : <span className="text-bad">Not assigned</span>}</span>
            <span><span className="text-muted">Model:</span> <span className="font-medium">{modelLabel(d.model)}</span> <span className="font-mono text-[11.5px] text-faint">{d.model}</span></span>
          </div>
          <Field label="Instructions (optional)">
            <Textarea rows={3} maxLength={2000} value={instructions} onChange={e => setInstructions(e.target.value)}
              placeholder="Scope, constraints, timeline or focus for this plan" />
          </Field>
          <label className="flex items-start gap-2.5 rounded-lg border border-line bg-sunken/50 px-3 py-2.5 text-[13px]">
            <input type="checkbox" required className="mt-0.5 accent-accent" checked={consent} onChange={e => { setConsent(e.target.checked); setError('') }} />
            <span>
              Allow <b>{modelLabel(d.model)}</b> (and any configured fallback models) to read this project's context.
              <span className="text-muted"> The provider's billing and data policies apply.</span>
            </span>
          </label>
          {error && <ErrorNote error={error} />}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon={<Sparkles className="size-4" />} disabled={!d.planner || !consent} loading={generate.isPending} onClick={run}>
              {generate.isPending ? 'Drafting…' : plan ? 'Generate new draft' : 'Draft tasks with AI'}
            </Button>
            <Button icon={<Plus className="size-4" />} onClick={() => ui.newTask({ project: id })}>Add task manually</Button>
          </div>
          {!d.planner && <p className="text-[12.5px] text-muted">Set a project lead or manager so someone can plan.</p>}
        </div>
      </Card>

      {plan ? (
        <section className="space-y-3">
          {plan.stale && <Banner tone="bad" icon={<AlertTriangle />}>Project context changed. Generate a fresh plan before creating more tasks.</Banner>}
          <p className="text-[12.5px] text-muted">
            Drafts are saved here. Review them in dependency order. A new generation replaces drafts not yet created; tasks already created stay on the board.
          </p>
          {plan.tasks.length === 0 && <Card><Empty title="The planner returned no drafts" /></Card>}
          {plan.tasks.map(t => (
            <Card key={t.draft_id}>
              <div className="space-y-2.5 px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>{t.draft_id}</Badge>
                  <h3 className="min-w-0 flex-1 text-[14px] font-semibold">{t.title}</h3>
                  {Number(t.estimate_min) > 0 && <span className="font-mono text-[12px] tabular-nums text-muted" title="Estimated agent run time">≈ {fmtMin(Number(t.estimate_min))}</span>}
                  <Badge tone={t.priority === 'P0' ? 'bad' : t.priority === 'P1' ? 'warn' : 'neutral'}>{t.priority}</Badge>
                  {t.owner && <span className="inline-flex items-center gap-1.5 text-[12.5px] text-muted"><Avatar name={name(t.owner)} size={20} />{name(t.owner)}</span>}
                </div>
                {t.description && <p className="text-[13px] leading-relaxed whitespace-pre-wrap">{t.description}</p>}
                {t.done_means.length > 0 && (
                  <div>
                    <p className="text-[12px] font-medium text-muted">Done means</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px]">{t.done_means.map((x, i) => <li key={i}>{x}</li>)}</ul>
                  </div>
                )}
                {t.depends_on.length > 0 && <p className="text-[12px] text-muted">Requires: {t.depends_on.join(', ')}</p>}
                <div className="pt-1">
                  {t.created_task ? (
                    <Button size="sm" icon={<ExternalLink className="size-3.5" />} onClick={() => ui.openTask(t.created_task!)}>
                      {t.created_task} · View created task
                    </Button>
                  ) : (
                    <Button size="sm" variant="primary" disabled={plan.stale}
                      onClick={() => ui.newTask({
                        project: id, plan_id: plan.id, draft_id: t.draft_id, title: t.title, owner: t.owner, priority: t.priority,
                        description: t.description, done_means: t.done_means, depends_on: t.depends_on,
                      })}>
                      Review & create
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </section>
      ) : (
        <Card>
          <Empty icon={<Sparkles />} title="No drafts yet"
            action={<Button size="sm" icon={<Hash className="size-3.5" />} onClick={() => nav(`/projects/${id}/chat`)}>Open the room</Button>}>
            When a project starts, the planner drafts the first tasks on its own and posts in the project room when it's done
            (or if it couldn't). You can also generate a plan above, or add tasks by hand.
          </Empty>
        </Card>
      )}
    </div>
  )
}
