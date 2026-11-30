// CLI sign-in (Claude, Codex, OpenCode…) streamed from /api/model_login. The CLI's own login runs in a terminal on
// the company machine; here you see its screen, open the link and paste the code or key it asks for.
import { ArrowDown, ArrowUp, CheckCircle2, CornerDownLeft, ExternalLink, Space, TerminalSquare, XCircle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import { Button, Dialog, ErrorNote, Input, Spinner } from '@/components/ui'
import { Checkbox, CopyButton } from './bits'
import { errText } from './text'

interface LoginState {
  started?: boolean; error?: string; confirm?: boolean
  output?: string; url?: string; device_code?: string; wants?: 'key' | 'code' | ''; running?: boolean; exit?: number | null
}

const LABELS: Record<string, string> = {
  'claude-code': 'Claude subscription', 'codex-cli': 'ChatGPT / Codex subscription', opencode: 'OpenCode',
}

/** CLI sign-in (Claude, Codex, OpenCode…) streamed from /api/model_login. Used by Settings → Models and first-run setup. */
export function ModelLoginDialog({ provider, target, onClose }: { provider: string | null; target?: string; onClose: (ok: boolean) => void }) {
  const open = !!provider
  const label = provider ? (LABELS[provider] ?? provider) + (target ? ` · ${target}` : '') : ''
  const dismissRef = useRef<(() => void) | null>(null)
  return (
    <Dialog open={open} onClose={() => { if (!provider) return; if (dismissRef.current) dismissRef.current(); else onClose(false) }} title={`Sign in · ${label}`} wide>
      {provider && <LoginBody key={`${provider}|${target ?? ''}`} provider={provider} target={target ?? ''} onClose={onClose} dismissRef={dismissRef} />}
    </Dialog>
  )
}

function LoginBody({ provider, target, onClose, dismissRef }:
  { provider: string; target: string; onClose: (ok: boolean) => void; dismissRef: { current: (() => void) | null } }) {
  const [phase, setPhase] = useState<'starting' | 'confirm' | 'running' | 'failed' | 'done'>('starting')
  const [st, setSt] = useState<LoginState | null>(null)
  const [startError, setStartError] = useState('')
  const [text, setText] = useState('')
  const [reveal, setReveal] = useState(false)
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null)
  const finished = useRef(false)
  const closed = useRef(false)
  const screen = useRef<HTMLPreElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const close = useCallback((ok: boolean) => { if (!closed.current) { closed.current = true; onClose(ok) } }, [onClose])

  const apply = useCallback((s: LoginState | null) => {
    if (!s) return
    setSt(s)
    if (!s.running && !finished.current && s.exit !== undefined) {
      finished.current = true
      if (s.exit === 0) { setPhase('done'); setTimeout(() => close(true), 900) }
      else setPhase('failed')
    }
  }, [close])

  const start = useCallback(async (force: boolean) => {
    setPhase('starting'); setStartError('')
    let r: LoginState
    try { r = await api.post<LoginState>('/api/model_login', { provider, target, force }) }
    catch (e) { r = { started: false, error: errText(e) } }
    if (!r.started && r.confirm && !force) { setStartError(r.error || ''); setPhase('confirm'); return }
    if (!r.started) { setStartError(r.error || "Sign-in couldn't start."); setPhase('failed'); return }
    setPhase('running')
    apply(r)
    setTimeout(() => inputRef.current?.focus(), 50)
  }, [provider, target, apply])

  const begun = useRef(false)
  useEffect(() => { if (!begun.current) { begun.current = true; start(false) } }, [start])

  // Poll every 1.2s while the sign-in is running.
  useEffect(() => {
    if (phase !== 'running') return
    const t = window.setInterval(async () => {
      if (finished.current) return
      try { apply(await api.get<LoginState>('/api/model_login', { provider })) } catch { /* next tick */ }
    }, 1200)
    return () => window.clearInterval(t)
  }, [phase, provider, apply])

  useEffect(() => { const el = screen.current; if (el) el.scrollTop = el.scrollHeight }, [st?.output])


  const send = async (payload: { text: string } | { key: string }) => {
    try { apply(await api.post<LoginState>('/api/model_login/input', { provider, ...payload })) }
    catch (e) { setNote({ bad: true, text: errText(e) }) }
  }
  const sendText = () => {
    const v = text.trim()
    if (!v) { inputRef.current?.focus(); return }
    setText(''); setNote({ bad: false, text: 'Sent — checking…' })
    send({ text: v })
  }
  const cancel = async () => {
    finished.current = true
    await api.post('/api/model_login/cancel', { provider }).catch(() => {})
    close(false)
  }

  // Closing the dialog (Esc, ✕) while the sign-in still runs stops it, so no half-finished login is left behind.
  useEffect(() => {
    dismissRef.current = () => {
      if (phase === 'running' && !finished.current) { cancel(); return }
      close(phase === 'done')
    }
    return () => { dismissRef.current = null }
  })

  if (phase === 'confirm') return (
    <div className="space-y-4">
      <p className="text-[13.5px]">{startError || 'This is already signed in.'}</p>
      <p className="text-[13px] text-muted">Continue only if you want to switch to a different account.</p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => { finished.current = true; close(false) }}>Keep current account</Button>
        <Button variant="primary" onClick={() => start(true)}>Sign in again</Button>
      </div>
    </div>
  )

  if (phase === 'starting') return (
    <div className="flex items-center gap-2 py-6 text-[13px] text-muted"><Spinner /> Starting the sign-in on this machine…</div>
  )

  const placeholder = st?.wants === 'key' ? 'Paste your API key here' : st?.wants === 'code' ? 'Paste the code from the sign-in page here' : 'Paste the code or key here'

  return (
    <div className="space-y-4">
      {phase === 'failed' && startError && <ErrorNote error={startError} />}

      {phase !== 'failed' || !startError ? <>
        <ol className="list-decimal space-y-1 pl-5 text-[13px] text-muted">
          <li>Open the sign-in page (your browser may already have opened it) and sign in.</li>
          <li>If it shows a code, paste it below and press Send. For an API key, paste the key.</li>
          <li>Wait for “Signed in”.</li>
        </ol>

        {st?.url && (
          <a href={st.url} target="_blank" rel="noopener noreferrer"
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent px-5 text-[15px] font-medium text-accent-ink shadow-card transition hover:brightness-110">
            Open the sign-in page <ExternalLink className="size-4" />
          </a>
        )}

        {st?.device_code && (
          <div className="rounded-xl border border-line bg-sunken px-4 py-3 text-center">
            <div className="text-xs text-muted">Enter this code on the sign-in page</div>
            <div className="my-1 font-mono text-2xl font-semibold tracking-[.08em]">{st.device_code}</div>
            <CopyButton text={st.device_code} label="Copy code" />
          </div>
        )}

        {phase === 'running' && <>
          <form className="space-y-1.5" onSubmit={e => { e.preventDefault(); sendText() }}>
            <label htmlFor="login-input" className="text-[13px] font-medium">Code or key</label>
            <div className="flex gap-2">
              <Input id="login-input" ref={inputRef} type={reveal ? 'text' : 'password'} autoComplete="off" spellCheck={false}
                value={text} onChange={e => setText(e.target.value)} placeholder={placeholder} className="font-mono" />
              <Button type="submit" variant="primary">Send</Button>
            </div>
            <Checkbox checked={reveal} onChange={setReveal} className="text-xs text-muted">Show what I paste</Checkbox>
          </form>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-muted">Menu keys:</span>
            <Button size="sm" aria-label="Arrow up" icon={<ArrowUp className="size-3.5" />} onClick={() => send({ key: 'up' })} />
            <Button size="sm" aria-label="Arrow down" icon={<ArrowDown className="size-3.5" />} onClick={() => send({ key: 'down' })} />
            <Button size="sm" icon={<CornerDownLeft className="size-3.5" />} onClick={() => send({ key: 'enter' })}>Enter</Button>
            <Button size="sm" icon={<Space className="size-3.5" />} onClick={() => send({ key: 'space' })}>Space</Button>
          </div>
        </>}

        {note && phase === 'running' && <div role="status" className={note.bad ? 'text-[13px] text-bad' : 'text-[13px] text-muted'}>{note.text}</div>}
        {phase === 'done' && <div role="status" className="flex items-center gap-2 text-[13.5px] font-medium text-ok"><CheckCircle2 className="size-4" /> Signed in</div>}
        {phase === 'failed' && !startError && (
          <div role="status" className="flex items-center gap-2 text-[13.5px] font-medium text-bad">
            <XCircle className="size-4" /> Sign-in stopped{st?.exit != null ? ` (exit ${st.exit})` : ''} — see the output below.
          </div>
        )}

        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-xs text-muted"><TerminalSquare className="size-3.5" /> What the sign-in shows (live)</div>
          <pre ref={screen} className="max-h-60 overflow-auto rounded-lg border border-line bg-sunken p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all text-ink">
            {st?.output || '…'}
          </pre>
        </div>
      </> : null}

      <div className="flex justify-end gap-2 border-t border-line pt-3">
        {phase === 'running'
          ? <Button variant="ghost" onClick={cancel}>Cancel sign-in</Button>
          : <Button onClick={() => close(phase === 'done')}>Close</Button>}
        {phase === 'failed' && <Button variant="primary" onClick={() => { finished.current = false; start(false) }}>Try again</Button>}
      </div>
    </div>
  )
}
