import { Fragment } from 'react'

/** Marks every case-insensitive occurrence of `q` in `text`. */
export function Highlight({ text, q }: { text: string; q: string }) {
  const needle = q.trim()
  if (needle.length < 1) return <>{text}</>
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = text.split(new RegExp(`(${esc})`, 'gi'))
  return (
    <>
      {parts.map((p, i) => i % 2
        ? <mark key={i} className="rounded-sm bg-accent-soft px-0.5 font-medium text-accent">{p}</mark>
        : <Fragment key={i}>{p}</Fragment>)}
    </>
  )
}
