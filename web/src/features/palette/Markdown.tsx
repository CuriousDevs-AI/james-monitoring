import { Fragment, type ReactNode } from 'react'
import { cx } from '@/components/ui'

/**
 * Small, safe markdown renderer: builds React elements (never raw HTML), so nothing in the text can inject markup.
 * Covers what reports and docs use: # headings, - lists (with [ ] / [x]), ``` fences, `code`, **bold**, *italic*, links.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const out: ReactNode[] = []
  let list: string[] | null = null
  let fence: string[] | null = null
  let para: string[] = []
  const flushPara = () => {
    if (para.length) out.push(<p key={out.length} className="my-2 leading-relaxed">{inline(para.join(' '))}</p>)
    para = []
  }
  const flushList = () => {
    if (list) out.push(
      <ul key={out.length} className="my-2 list-disc space-y-1 pl-5 marker:text-faint">
        {list.map((li, i) => <li key={i} className="leading-relaxed">{inline(li)}</li>)}
      </ul>)
    list = null
  }
  for (const line of String(text || '').split('\n')) {
    if (/^\s*```/.test(line)) {
      if (fence === null) { flushPara(); flushList(); fence = [] }
      else {
        out.push(<pre key={out.length} className="my-2 overflow-x-auto rounded-lg bg-sunken px-3 py-2 font-mono text-[12px] leading-relaxed">{fence.join('\n')}</pre>)
        fence = null
      }
      continue
    }
    if (fence !== null) { fence.push(line); continue }
    const li = line.match(/^\s*[-*]\s+(.*)/)
    if (li) {
      flushPara()
      list ??= []
      list.push(li[1].replace(/^\[ \]\s*/, '☐ ').replace(/^\[x\]\s*/i, '☑ '))
      continue
    }
    flushList()
    const h = line.match(/^(#{1,4})\s+(.*)/)
    if (h) {
      flushPara()
      const lvl = h[1].length
      out.push(
        <div key={out.length} role="heading" aria-level={lvl + 1}
          className={cx('font-semibold tracking-tight', lvl === 1 ? 'mt-4 mb-2 text-[16px]' : lvl === 2 ? 'mt-4 mb-1.5 text-[14.5px]' : 'mt-3 mb-1 text-[13.5px]')}>
          {inline(h[2])}
        </div>)
      continue
    }
    if (!line.trim()) { flushPara(); continue }
    para.push(line.trim())
  }
  if (fence !== null) out.push(<pre key={out.length} className="my-2 overflow-x-auto rounded-lg bg-sunken px-3 py-2 font-mono text-[12px]">{(fence as string[]).join('\n')}</pre>)
  flushPara(); flushList()
  return <div className={cx('text-[13.5px] break-words text-ink [&>*:first-child]:mt-0', className)}>{out}</div>
}

const TOKEN = /(`[^`]+`|\*\*[^*]+\*\*|(?<![\w*])\*[^*\s][^*]*\*(?![\w*])|https?:\/\/[^\s<)]+)/g

function inline(s: string): ReactNode {
  const parts = s.split(TOKEN)
  return parts.map((p, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{p}</Fragment>
    if (p.startsWith('`')) return <code key={i} className="rounded bg-sunken px-1 font-mono text-[12px]">{p.slice(1, -1)}</code>
    if (p.startsWith('**')) return <strong key={i} className="font-semibold">{p.slice(2, -2)}</strong>
    if (p.startsWith('*')) return <em key={i}>{p.slice(1, -1)}</em>
    return <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 break-all">{p}</a>
  })
}
