// A small, safe markdown renderer: builds React elements only (React escapes all text), no raw HTML.
// Supports paragraphs, headings, bold/italic, inline code, fenced code blocks, bullet/numbered lists,
// http(s) links and [text](url) links. Task ids (T-123) become buttons when onTask is given.
import type { ReactNode } from 'react'
import { cx } from '@/components/ui'

interface Opts { human?: (s: string) => string; onTask?: (id: string) => void }

const INLINE = /(`[^`\n]+`)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,!?;:'"])|\*\*([^*\n]+)\*\*|__([^_\n]+)__|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|(?<![\w_])_([^_\s][^_\n]*?)_(?![\w_])|\b(T-\d{3,})\b/g

function inline(text: string, o: Opts, key = 'i'): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0, n = 0
  const plain = (s: string) => { if (s) out.push(o.human ? o.human(s) : s) }
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0
    plain(text.slice(last, at))
    const k = `${key}-${n++}`
    if (m[1]) out.push(<code key={k} className="rounded bg-sunken px-1 py-px font-mono text-[0.88em]">{m[1].slice(1, -1)}</code>)
    else if (m[2] && m[3]) out.push(<a key={k} href={m[3]} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:brightness-110">{m[2]}</a>)
    else if (m[4]) out.push(<a key={k} href={m[4]} target="_blank" rel="noopener noreferrer" className="break-all text-accent underline underline-offset-2 hover:brightness-110">{m[4]}</a>)
    else if (m[5] ?? m[6]) out.push(<strong key={k} className="font-semibold">{inline((m[5] ?? m[6])!, o, k)}</strong>)
    else if (m[7] ?? m[8]) out.push(<em key={k}>{inline((m[7] ?? m[8])!, o, k)}</em>)
    else if (m[9]) out.push(o.onTask
      ? <button key={k} type="button" onClick={() => o.onTask!(m[9])} className="font-mono text-[0.92em] text-accent hover:underline">{m[9]}</button>
      : m[9])
    last = at + m[0].length
  }
  plain(text.slice(last))
  return out
}

type Block =
  | { t: 'p'; lines: string[] }
  | { t: 'h'; level: number; text: string }
  | { t: 'ul' | 'ol'; items: string[]; start?: number }
  | { t: 'code'; text: string }

function parse(src: string): Block[] {
  const blocks: Block[] = []
  let fence: string[] | null = null
  const top = () => blocks[blocks.length - 1]
  for (const l of String(src ?? '').split('\n')) {
    if (/^\s*```/.test(l)) {
      if (fence === null) fence = []
      else { blocks.push({ t: 'code', text: fence.join('\n') }); fence = null }
      continue
    }
    if (fence !== null) { fence.push(l); continue }
    const h = /^(#{1,4})\s+(.*)$/.exec(l)
    const ul = /^\s*[-*•]\s+(.*)$/.exec(l)
    const ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(l)
    if (h) blocks.push({ t: 'h', level: h[1].length, text: h[2] })
    else if (ul) {
      const item = ul[1].replace(/^\[ \]\s*/, '☐ ').replace(/^\[x\]\s*/i, '☑ ')
      const b = top(); if (b?.t === 'ul') b.items.push(item); else blocks.push({ t: 'ul', items: [item] })
    } else if (ol) {
      const b = top(); if (b?.t === 'ol') b.items.push(ol[2]); else blocks.push({ t: 'ol', items: [ol[2]], start: Number(ol[1]) })
    } else if (!l.trim()) blocks.push({ t: 'p', lines: [] })
    else { const b = top(); if (b?.t === 'p' && b.lines.length) b.lines.push(l); else blocks.push({ t: 'p', lines: [l] }) }
  }
  if (fence !== null) blocks.push({ t: 'code', text: fence.join('\n') })
  return blocks.filter(b => b.t !== 'p' || b.lines.length)
}

export function Markdown({ text, human, onTask, className }: { text: string; className?: string } & Opts) {
  const o = { human, onTask }
  return (
    <div className={cx('space-y-1.5 break-words [overflow-wrap:anywhere]', className)}>
      {parse(text).map((b, n) => {
        const k = 'b' + n
        switch (b.t) {
          case 'code': return <pre key={n} className="overflow-x-auto rounded-lg bg-sunken px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre">{b.text}</pre>
          case 'h': return <p key={n} className={cx('font-semibold tracking-tight', b.level <= 1 ? 'text-[15px]' : 'text-[14px]', n > 0 && 'pt-1.5')}>{inline(b.text, o, k)}</p>
          case 'ul': return <ul key={n} className="list-disc space-y-0.5 pl-5 marker:text-faint">{b.items.map((it, j) => <li key={j}>{inline(it, o, `${k}-${j}`)}</li>)}</ul>
          case 'ol': return <ol key={n} start={b.start} className="list-decimal space-y-0.5 pl-5 marker:text-faint">{b.items.map((it, j) => <li key={j}>{inline(it, o, `${k}-${j}`)}</li>)}</ol>
          default: return <p key={n}>{b.lines.map((l, j) => <span key={j}>{j > 0 && <br />}{inline(l, o, `${k}-${j}`)}</span>)}</p>
        }
      })}
    </div>
  )
}

/** First line of a message as plain text (room previews, reply quotes). */
export function plainLine(text: string): string {
  const first = String(text ?? '').split('\n').find(l => l.trim() && !/^\s*```/.test(l)) ?? ''
  return first.replace(/^#{1,4}\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim()
}
