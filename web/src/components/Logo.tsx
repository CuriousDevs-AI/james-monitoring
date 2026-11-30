/** Classic mark: a solid square in the ink colour with a single letter ("F" for Foundry by default). */
export function Logo({ className, letter = 'F' }: { className?: string; letter?: string }) {
  return (
    <span aria-hidden className={'inline-grid shrink-0 place-items-center bg-ink font-bold text-canvas ' + (className ?? 'size-6')}>
      <span className="text-[12px] leading-none">{(letter || 'F').slice(0, 1).toUpperCase()}</span>
    </span>
  )
}
