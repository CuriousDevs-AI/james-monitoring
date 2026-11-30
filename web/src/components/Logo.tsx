/** Classic mark: a solid square in the text colour with the initial. */
export function Logo({ className, letter = 'J' }: { className?: string; letter?: string }) {
  return (
    <span aria-hidden className={'inline-grid shrink-0 place-items-center bg-ink font-bold text-canvas ' + (className ?? 'size-6')}
      style={{ fontSize: '0.5em' }}>
      <span className="text-[12px] leading-none">{letter.slice(0, 1).toUpperCase()}</span>
    </span>
  )
}
