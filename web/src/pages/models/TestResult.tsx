// The real reply (or error) from POST /api/test_model, and a hook that runs one and remembers a pass.
import { useMutation } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { cx } from '@/components/ui'
import { errText } from '@/pages/settings/text'
import { markTested, testBody, type Route, type TestReply } from './lib'

export function useModelTest() {
  return useMutation({
    mutationFn: (r: Route) => api.post<TestReply>('/api/test_model', testBody(r)),
    onSuccess: (res, r) => markTested(r, !!res.ok),
    onError: (_, r) => markTested(r, false),
  })
}

export function TestResult({ reply, error, className }: { reply?: TestReply; error?: unknown; className?: string }) {
  const r: TestReply | undefined = error ? { ok: false, error: errText(error) } : reply
  if (!r) return null
  return (
    <div role="status" className={cx('border px-3.5 py-3 text-[13px]', r.ok ? 'border-ok/30 bg-ok-soft' : 'border-bad/30 bg-bad-soft', className)}>
      <div className={cx('font-medium', r.ok ? 'text-ok' : 'text-bad')}>
        {r.ok ? `It answered in the expected format${r.tokens != null ? ` · ${r.tokens} tokens` : ''}`
          : r.reply ? 'It answered, but not in the expected format' : 'The call failed'}
      </div>
      {r.reply && <pre className="mt-1.5 font-mono text-[12px] whitespace-pre-wrap break-words text-ink">{r.reply}</pre>}
      {r.error && <div className="mt-1 break-words text-bad">{r.error}</div>}
    </div>
  )
}
