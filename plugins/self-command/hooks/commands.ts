/** The self-command tool: its name, what the model reads, the input it takes and the texts it answers. Pure code. */

export const TOOL_NAME = 'run'

/** The commands that clear, end, move or swap the session; the model may not run them. */
export const BLOCKED: ReadonlySet<string> = new Set(['clear', 'exit', 'quit', 'logout', 'login', 'resume', 'rewind', 'branch', 'teleport', 'restart', 'background', 'desktop'])

export const TOOL_DESCRIPTION = `Run a slash command in this session as if the person typed it, such as /reload-plugins.
It runs after your turn ends, and its output comes back as the next prompt, so call it last and end the turn.
${[...BLOCKED].map(c => `/${c}`).join(', ')} are refused.`

export const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'The name without the slash, such as reload-plugins.' },
    args: { type: 'string', description: 'The text after the name.' },
  },
  required: ['command'],
  additionalProperties: false,
}

export type Request = { command: string; args: string }

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/**
 * The command a tool call asks for, or why it is refused. A leading slash is dropped, and a name written
 * with its arguments (`sage-memory triage`) is split at the first space, in front of what `args` holds.
 */
export function requestOf(input: Record<string, unknown>, known: readonly string[]): Request | string {
  const [, name = '', rest = ''] = /^\/?(\S*)\s*(.*)$/s.exec(textOf(input.command)) ?? []
  if (name === '') return 'command is required: the command name without its slash'
  if (BLOCKED.has(name)) return `/${name} clears, ends, moves or swaps the session, so it is not run for the model`
  if (!known.includes(name)) return `/${name} is not a command of this session`
  const args = [rest, textOf(input.args)].filter(part => part !== '').join(' ')
  // A bare /model opens a picker that waits for a person, so the queue would stall behind it.
  if (name === 'model' && args === '') return '/model needs a model name in args: without one it opens a picker that waits for a person'
  return { command: name, args }
}

/** The fields of a PreModelSwitch event this mod reads. */
export type ModelSwitch = { source: string; requested_model: string | null }

/**
 * Whether a model switch is the one this mod's own /model run asked for, so its "Switch model?" screen,
 * which nobody is there to answer, can be passed. A switch the person starts is never matched.
 */
export function isOwnSwitch(running: Request | undefined, e: ModelSwitch): boolean {
  return running?.command === 'model' && e.source === 'command' && e.requested_model === running.args
}

export const shown = (r: Request): string => (r.args === '' ? `/${r.command}` : `/${r.command} ${r.args}`)

export const queuedText = (r: Request): string =>
  `queued: ${shown(r)} runs once this turn ends, and its output comes back as the next prompt. It has not run yet, so do not report its outcome before that output arrives.`

/** What the model reads with the next prompt after a stopped turn, or it would wait for an output that never comes. */
export const unrunText = (commands: string): string =>
  `[self-command] The person stopped the turn, so the commands it queued did not run and no output of them comes: ${commands}`

/**
 * What the model reads once the command ran: its output, or why it did not run. Most of Claude Code's own
 * commands hand a plugin no text and print into the conversation, where the model reads it. The report never
 * starts with the command's slash, because the engine refuses a plugin prompt that does.
 */
export function reportText(r: Request, outcome: { text?: string } | { error: string }): string {
  if ('error' in outcome) return `The command ${shown(r)}, which you ran with the self-command tool, did not run: ${outcome.error}`
  const output = outcome.text?.trim() ?? ''
  return `The command ${shown(r)}, which you ran with the self-command tool, ran. ${output === '' ? 'It handed back no text; anything it printed stands above this message.' : `Its output:\n${output}`}`
}
