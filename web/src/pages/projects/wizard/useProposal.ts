// Runs POST /api/project/propose_team with a real AbortController (api.post has no signal), plus an elapsed-seconds clock.
import { useEffect, useRef, useState } from 'react'
import { getKey } from '@/lib/api'
import { errMsg } from '../shared'
import type { Brief, Proposal } from '../newProject'

export interface ProposeBody { consent: true; brief: Brief; instructions: string }

export function useProposal(onDone: (p: Proposal) => void) {
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [started, setStarted] = useState(0)
  const [now, setNow] = useState(0)
  const ctrl = useRef<AbortController | null>(null)
  const done = useRef(onDone)
  useEffect(() => { done.current = onDone })

  useEffect(() => () => ctrl.current?.abort(), [])
  useEffect(() => {
    if (!running) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [running])

  const start = async (body: ProposeBody) => {
    ctrl.current?.abort()
    const c = new AbortController()
    ctrl.current = c
    const t0 = Date.now()
    setError(''); setRunning(true); setStarted(t0); setNow(t0)
    try {
      const res = await fetch('/api/project/propose_team', {
        method: 'POST', signal: c.signal,
        headers: { 'X-JM-Key': getKey(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const text = await res.text()
      let data: unknown = null
      try { data = text ? JSON.parse(text) : null } catch { data = { error: text } }
      const err = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : ''
      if (!res.ok || err) throw new Error(err || `The planner request failed (${res.status}).`)
      if (ctrl.current !== c) return
      const p = data as Proposal
      if (!p || !Array.isArray(p.roles)) throw new Error('The planner sent back something that isn’t a team proposal.')
      done.current(p)
    } catch (e) {
      if (c.signal.aborted) return
      setError(errMsg(e))
    } finally {
      if (ctrl.current === c) { ctrl.current = null; setRunning(false) }
    }
  }

  const cancel = () => {
    ctrl.current?.abort()
    ctrl.current = null
    setRunning(false)
  }

  const elapsed = running ? Math.max(0, Math.floor((now - started) / 1000)) : 0
  return { running, error, elapsed, start, cancel, clearError: () => setError('') }
}
