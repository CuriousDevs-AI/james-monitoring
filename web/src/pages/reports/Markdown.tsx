import type { ReactNode } from 'react'
import { cx } from '@/components/ui'

/**
 * A small, safe markdown renderer: builds React elements (never innerHTML), so nothing in a report can inject markup.
 * Covers what reports use: headings, paragraphs, bullet/numbered lists, bold, italic, inline code, code blocks,
 * simple pipe tables, links (http/https only), quotes and rules.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={cx('space-y-3 text-[14px] leading-relaxed break-words', className)}>{blocks(text)}</div>
}

function inline(src: string, key = 0): ReactNode[] {
  const out: ReactNode[] = []
  // code, bold, italic, link — first match wins, scanned left to right
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/
  let rest = src
  let k = key
  while (rest) {
    const m = re.exec(rest)
    if (!m) { out.push(rest); break }
    if (m.index > 0) out.push(rest.slice(0, m.index))
    const tok = m[0]
    if (m[1]) out.push(<code key={k++} className="rounded bg-sunken px-1 py-px font-mono text-[12.5px]">{tok.slice(1, -1)}</code>)
    else if (m[2]) out.push(<strong key={k++} className="font-semibold">{inline(tok.slice(2, -2), k * 100)}</strong>)
    else if (m[3]) out.push(<em key={k++}>{inline(tok.slice(1, -1), k * 100)}</em>)
    else if (m[4]) {
      const label = tok.slice(1, tok.indexOf(']('))
      out.push(<a key={k++} href={m[5]} target="_blank" rel="noreferrer noopener" className="text-accent underline underline-offset-2">{label}</a>)
    }
    rest = rest.slice(m.index + tok.length)
  }
  return out
}

const isRow = (l: string) => /^\s*\|.*\|\s*$/.test(l)
const isSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l)
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())

function blocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: ReactNode[] = []
  let i = 0
  let key = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }

    // fenced code
    if (/^\s*```/.test(line)) {
      const body: string[] = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++])
      i++
      out.push(<pre key={key++} className="overflow-x-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-[12.5px] leading-snug whitespace-pre">{body.join('\n')}</pre>)
      continue
    }
    // heading
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) {
      const lvl = h[1].length
      const cls = lvl === 1 ? 'text-[19px] font-semibold tracking-tight' : lvl === 2 ? 'mt-5 text-[15px] font-semibold' : 'mt-3 text-[14px] font-semibold'
      const Tag = (`h${Math.min(lvl + 1, 6)}`) as 'h2'
      out.push(<Tag key={key++} className={cls}>{inline(h[2])}</Tag>)
      i++
      continue
    }
    // rule
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push(<hr key={key++} className="border-line" />); i++; continue }
    // table
    if (isRow(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
      const head = cells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && isRow(lines[i])) rows.push(cells(lines[i++]))
      out.push(
        <div key={key++} className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-sunken text-muted"><tr>{head.map((c, j) => <th key={j} className="px-3 py-1.5 font-medium">{inline(c)}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{rows.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j} className="px-3 py-1.5 align-top">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>)
      continue
    }
    // lists
    const bullet = /^\s*[-*+]\s+/
    const num = /^\s*\d+[.)]\s+/
    if (bullet.test(line) || num.test(line)) {
      const ordered = num.test(line)
      const re = ordered ? num : bullet
      const items: string[] = []
      while (i < lines.length && re.test(lines[i])) {
        let item = lines[i++].replace(re, '')
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !bullet.test(lines[i]) && !num.test(lines[i])) item += ' ' + lines[i++].trim()
        items.push(item)
      }
      const List = ordered ? 'ol' : 'ul'
      out.push(<List key={key++} className={cx('space-y-1 pl-5', ordered ? 'list-decimal' : 'list-disc marker:text-faint')}>
        {items.map((t, j) => <li key={j}>{inline(t)}</li>)}
      </List>)
      continue
    }
    // quote
    if (/^\s*>/.test(line)) {
      const q: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''))
      out.push(<blockquote key={key++} className="border-l-2 border-line-strong pl-3 text-muted">{inline(q.join(' '))}</blockquote>)
      continue
    }
    // paragraph
    const p: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```|\s*[-*+]\s|\s*\d+[.)]\s|\s*>)/.test(lines[i]) && !(isRow(lines[i]) && isSep(lines[i + 1] ?? ''))) p.push(lines[i++])
    if (!p.length) { p.push(lines[i++]) }
    out.push(<p key={key++}>{p.flatMap((l, j) => j ? [<br key={`b${j}`} />, ...inline(l, j * 1000)] : inline(l))}</p>)
  }
  return out
}
