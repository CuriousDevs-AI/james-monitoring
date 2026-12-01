// "Help me write it": James interviews the founder one question at a time in a side drawer and suggests text for
// brief fields. Every suggestion waits for Accept / Edit / Skip — nothing the founder typed is overwritten silently.
// Nothing is saved on the server (POST /api/project/interview); the wizard's own draft holds the brief.
import { useMutation } from '@tanstack/react-query'
import { Check, PenLine, Send, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { Badge, Button, cx, Drawer, ErrorNote, Textarea } from '@/components/ui'
import { errMsg } from '../shared'
import { BRIEF_FIELDS, briefPayload, type Brief } from '../newProject'

type FieldKey = keyof Brief
interface Msg { role: 'user' | 'assistant'; content: string }
interface Reply { reply: string; brief_patch: Partial<Record<FieldKey, string>>; done: boolean; missing: string[]; model?: string }
interface Suggestion { key: FieldKey; text: string; editing: boolean }

const LABELS: Record<string, string> = { name: 'Project name', ...Object.fromEntries(BRIEF_FIELDS.map(f => [f.key, f.label])) }
const KEYS = new Set(Object.keys(LABELS))

export function BriefInterview({ open, onClose, brief, setBrief }: {
  open: boolean; onClose: () => void; brief: Brief; setBrief: (k: FieldKey, v: string) => void
}) {
  const [consent, setConsent] = useState(false)
  const [history, setHistory] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [missing, setMissing] = useState<string[] | null>(null)
  const [done, setDone] = useState(false)
  const end = useRef<HTMLDivElement>(null)

  const ask = useMutation({
    mutationFn: (message: string) => api.post<Reply>('/api/project/interview', {
      consent: true, brief: briefPayload(brief), history: history.slice(-20), message,
    }),
    onSuccess: (r, message) => {
      setHistory(h => [...h, ...(message ? [{ role: 'user' as const, content: message }] : []), { role: 'assistant', content: r.reply }])
      const fresh = Object.entries(r.brief_patch ?? {})
        .filter(([k, v]) => KEYS.has(k) && typeof v === 'string' && v.trim())
        .map(([k, v]) => ({ key: k as FieldKey, text: v as string, editing: false }))
      // a newer suggestion for the same field replaces the older one that's still waiting
      setSuggestions(s => [...s.filter(x => !fresh.some(f => f.key === x.key)), ...fresh])
      setMissing(r.missing ?? [])
      setDone(!!r.done)
      setInput('')
    },
  })

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [history.length, suggestions.length, ask.isPending])

  const send = () => {
    const text = input.trim()
    if (!text || ask.isPending) return
    ask.mutate(text)
  }
  const start = () => ask.mutate('')
  const resolve = (key: FieldKey) => setSuggestions(s => s.filter(x => x.key !== key))
  const accept = (sg: Suggestion) => { setBrief(sg.key, sg.text); resolve(sg.key) }
  const patch = (key: FieldKey, p: Partial<Suggestion>) => setSuggestions(s => s.map(x => x.key === key ? { ...x, ...p } : x))

  const started = history.length > 0
  const pendingQuestion = ask.isPending && ask.variables ? ask.variables : ''

  return (
    <Drawer open={open} onClose={onClose} width={480} title="Help me write it"
      sub="James asks one question at a time and suggests text for the brief. You decide what goes in."
      footer={started ? (
        <div className="flex w-full items-end gap-2">
          <Textarea rows={2} value={input} maxLength={2000} placeholder="Your answer…" aria-label="Your answer"
            className="min-h-0 flex-1"
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
          <Button variant="primary" icon={<Send className="size-4" />} loading={ask.isPending} disabled={!input.trim()} onClick={send}
            aria-label="Send">Send</Button>
        </div>
      ) : undefined}>
      <div className="space-y-3">
        {missing && (
          <div className={cx('border px-3 py-2 text-[12.5px]', done ? 'border-ok/40 bg-ok-soft' : 'border-line bg-sunken/50')}>
            {done || !missing.length
              ? <span className="text-ok">The brief covers everything James asks about. Review it and continue.</span>
              : <>Still to cover: <span className="inline-flex flex-wrap gap-1 align-middle">
                {missing.map(k => <Badge key={k}>{LABELS[k] ?? k}</Badge>)}</span></>}
          </div>
        )}

        {!started && (
          <div className="space-y-3">
            <label className="flex items-start gap-2.5 border border-line bg-sunken/50 px-3 py-2.5 text-[13px]">
              <input type="checkbox" className="mt-0.5 accent-accent" checked={consent} onChange={e => setConsent(e.target.checked)} />
              <span>The planner model reads this brief and your answers.
                <span className="text-muted"> The provider’s billing and data policies apply. Nothing is saved until you accept a suggestion.</span></span>
            </label>
            <Button variant="primary" disabled={!consent} loading={ask.isPending} onClick={start}>Start the interview</Button>
          </div>
        )}

        {history.map((m, i) => (
          <div key={i} className={cx('max-w-[88%] px-3 py-2 text-[13px] leading-relaxed whitespace-pre-wrap break-words',
            m.role === 'user' ? 'ml-auto bg-accent-soft' : 'border border-line bg-surface')}>
            {m.role === 'assistant' && <div className="mb-0.5 text-[11px] font-medium text-muted">James</div>}
            {m.content}
          </div>
        ))}
        {pendingQuestion && (
          <div className="ml-auto max-w-[88%] bg-accent-soft px-3 py-2 text-[13px] whitespace-pre-wrap break-words opacity-70">{pendingQuestion}</div>
        )}

        {suggestions.map(sg => {
          const current = (brief[sg.key] ?? '').trim()
          return (
            <div key={sg.key} className="space-y-2 border border-accent/40 bg-surface px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-semibold">Suggested: {LABELS[sg.key]}</span>
                {current && <Badge tone="warn">Replaces what you wrote</Badge>}
              </div>
              {sg.editing ? (
                <Textarea rows={4} maxLength={sg.key === 'name' ? 120 : 6000} value={sg.text} aria-label={`Edit ${LABELS[sg.key]}`}
                  onChange={e => patch(sg.key, { text: e.target.value })} />
              ) : (
                <p className="text-[13px] leading-relaxed whitespace-pre-wrap break-words">{sg.text}</p>
              )}
              {current && !sg.editing && (
                <details className="text-[12px] text-muted">
                  <summary className="cursor-pointer">What you have now</summary>
                  <p className="mt-1 whitespace-pre-wrap break-words">{current}</p>
                </details>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} disabled={!sg.text.trim()} onClick={() => accept(sg)}>
                  {sg.editing ? 'Save to brief' : 'Accept'}
                </Button>
                {!sg.editing && <Button size="sm" icon={<PenLine className="size-3.5" />} onClick={() => patch(sg.key, { editing: true })}>Edit</Button>}
                <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => resolve(sg.key)}>Skip</Button>
              </div>
            </div>
          )
        })}

        {ask.error && <ErrorNote error={`James couldn’t answer: ${errMsg(ask.error)}`} />}
        <div ref={end} />
      </div>
    </Drawer>
  )
}
