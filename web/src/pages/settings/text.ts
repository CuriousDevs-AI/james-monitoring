// Plain helpers and copy shared by the Settings tabs.

export const errText = (e: unknown) => String((e as Error)?.message ?? e)

/** Room id → readable name, as the old console showed it. */
export function roomName(id: string, name: (id: string) => string, projects: { id: string; name: string }[] = []) {
  if (id === 'team') return 'All hands'
  if (id === 'backchannel') return 'Team backchannel'
  if (id.startsWith('p-')) return '# ' + (projects.find(p => p.id === id.slice(2))?.name ?? id.slice(2))
  return name(id)
}

export const LEVEL_TXT: Record<string, string> = { green: 'Just do it', yellow: 'Do it, then tell me', red: 'Ask me first' }
export const ACTION_TXT: Record<string, string> = {
  create_task: 'Create tasks', update_task: 'Update tasks (status, dates)', write_file: 'Save documents (docs/)',
  message_agent: 'Message a teammate', post_group: 'Post in All hands', post_room: 'Post in a project room',
  run_code: 'Run the coding agent (branch only)',
}
export const ACTION_DESC: Record<string, string> = {
  create_task: 'Add new tasks to the board for themselves or others.',
  update_task: 'Change a task’s status, due date or owner notes.',
  write_file: 'Write or change documents in the team repo’s docs folder.',
  message_agent: 'Send a direct message to another teammate.',
  post_group: 'Post to the whole company in All hands.',
  post_room: 'Post in a project’s chat room.',
  run_code: 'Start the coding tool on a separate branch — merging still needs you.',
}
