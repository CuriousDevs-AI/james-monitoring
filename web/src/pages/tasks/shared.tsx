import { Fragment, type ReactNode } from 'react'
import type { State } from '@/lib/api'
import { humanize } from './lib'

/* ---------- Tiny safe markdown → React (no innerHTML) ---------- */

function inline(src: string, human: (s: string) => string, keyBase: string): ReactNode[] {
  // Split out code spans and URLs first; names are only humanised in plain text.
  const parts = src.split(/(`[^`]+`|https?:\/\/[^\s<)]+)/)
  const out: ReactNode[] = []
  parts.forEach((p, i) => {
    const k = `${keyBase}-${i}`
    if (!p) return
    if (i % 2) {
      if (p.startsWith('`')) out.push(<code key={k} className="rounded bg-sunken px-1 py-px font-mono text-[12px]">{p.slice(1, -1)}</code>)
      else out.push(<a key={k} href={p} target="_blank" rel="noopener noreferrer" className="break-all text-accent underline-offset-2 hover:underline">{p}</a>)
      return
    }
    // **bold** and *italic*
    const segs = human(p).split(/(\*\*[^*]+\*\*|(?:^|(?<=[\s(]))\*[^*\s][^*]*\*(?=[\s).,!?]|$))/)
    segs.forEach((s, j) => {
      if (!s) return
      const kk = `${k}-${j}`
      if (s.startsWith('**') && s.endsWith('**') && s.length > 4) out.push(<b key={kk} className="font-semibold">{s.slice(2, -2)}</b>)
      else if (s.startsWith('*') && s.endsWith('*') && s.length > 2) out.push(<i key={kk}>{s.slice(1, -1)}</i>)
      else out.push(<Fragment key={kk}>{s}</Fragment>)
    })
  })
  return out
}

export function Markdown({ src, state, small }: { src: string; state: State; small?: boolean }) {
  const human = (s: string) => humanize(s, state)
  const blocks: ReactNode[] = []
  let list: ReactNode[] | null = null
  let fence: string[] | null = null
  const flushList = () => {
    if (list) blocks.push(<ul key={`ul${blocks.length}`} className="ml-4 list-disc space-y-1 marker:text-faint">{list}</ul>)
    list = null
  }
  String(src || '').split('\n').forEach((l, n) => {
    if (/^\s*```/.test(l)) {
      if (fence === null) { flushList(); fence = [] }
      else { blocks.push(<pre key={`pre${n}`} className="overflow-x-auto rounded-lg bg-sunken p-3 font-mono text-[12px]">{fence.join('\n')}</pre>); fence = null }
      return
    }
    if (fence !== null) { fence.push(l); return }
    const li = l.match(/^\s*[-*]\s+(.*)/)
    if (li) {
      list ??= []
      const text = li[1].replace(/^\[ \]\s*/, '☐ ').replace(/^\[x\]\s*/i, '☑ ')
      list.push(<li key={n}>{inline(text, human, `l${n}`)}</li>)
      return
    }
    flushList()
    const h = l.match(/^(#{1,3})\s+(.*)/)
    if (h) blocks.push(<p key={n} className="font-semibold text-ink">{inline(h[2], human, `h${n}`)}</p>)
    else if (l.trim()) blocks.push(<p key={n}>{inline(l, human, `p${n}`)}</p>)
  })
  if (fence !== null) blocks.push(<pre key="pre-end" className="overflow-x-auto rounded-lg bg-sunken p-3 font-mono text-[12px]">{(fence as string[]).join('\n')}</pre>)
  flushList()
  return <div className={(small ? 'text-[12.5px] text-muted' : 'text-[13.5px]') + ' space-y-2 leading-relaxed break-words'}>{blocks}</div>
}
