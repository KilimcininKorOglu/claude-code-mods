/** A chain of slash commands joined with `&&`, and the texts this mod writes. */

/** One command of the chain: its name without the slash, and its arguments as typed. */
export type Step = { command: string; args: string }

/** The command typed first keeps its own arguments (`head`); every `&& /<name>` after them starts a step. */
export type Chain = { head: string; rest: Step[] }

/**
 * `&&`, then a slash and a command name, as a word of its own. A `&&` that no `/<name>` follows is left in
 * the arguments, so `/commit a && b` keeps its text.
 */
const SEPARATOR = /(?:^|\s)&&\s*\/([A-Za-z0-9_:.-]+)(?=\s|$)/g

/** The arguments the engine handed the first command, split at each `&& /<name>`. */
export function parseChain(args: string): Chain {
  const marks = [...args.matchAll(SEPARATOR)]
  const first = marks[0]
  if (first === undefined) return { head: args, rest: [] }
  const rest = marks.map((m, i) => ({
    command: m[1] ?? '',
    args: args.slice(m.index + m[0].length, marks[i + 1]?.index ?? args.length).trim(),
  }))
  return { head: args.slice(0, first.index).trim(), rest }
}

/** The result fields that name work a tool left running: a shell, a monitor or a workflow, a subagent started or resumed. */
const WORK_FIELDS = ['backgroundTaskId', 'taskId', 'agentId', 'resumedAgentId'] as const

/** The ids by which a tool's result names background work, as the engine's list of running tasks names it. */
export function workIds(result: unknown): string[] {
  if (typeof result !== 'object' || result === null) return []
  const fields = result as Record<string, unknown>
  return WORK_FIELDS.map(name => fields[name]).filter((id): id is string => typeof id === 'string')
}

/** The most characters of a text from outside that a line quotes. */
const QUOTE_LIMIT = 300

/** A text from outside as one line of bounded length: arguments can be a pasted file, a reason a whole log. */
function quoted(text: string): string {
  const line = text.replace(/[\p{Cc}\s]+/gu, ' ').trim()
  const chars = [...line]
  return chars.length <= QUOTE_LIMIT ? line : `${chars.slice(0, QUOTE_LIMIT).join('')}…`
}

/** How a step reads in the transcript: `/name args`. */
export function stepName(step: Step): string {
  return step.args === '' ? `/${step.command}` : `/${step.command} ${quoted(step.args)}`
}

/** `; not run: /b, /c`, or nothing after the last step. */
function notRun(steps: readonly Step[]): string {
  return steps.length === 0 ? '' : `; not run: ${steps.map(s => `/${s.command}`).join(', ')}`
}

/** The line before a step runs: `2/3: /test2`. The engine adds the mod name. */
export function stepText(index: number, total: number, step: Step): string {
  return `${index}/${total}: ${stepName(step)}`
}

/** The line once a step's turn ended and left work running; a server never ends, so it names the way out. */
export function workText(index: number, total: number, step: Step, work: readonly string[]): string {
  return `${index}/${total}: /${step.command} left background work, the next step waits for it: ${quoted(work.join(', '))} (/slash-chain stop ends the chain)`
}

export function doneText(total: number): string {
  return `all ${total} command(s) ran`
}

/** Why a step stopped the chain: a command that threw, or a turn that ended without an answer. */
export function thrownWhy(err: unknown): string {
  // The engine names the calling plugin in front of its error, and it names the plugin in front of the line again.
  const message = (err instanceof Error ? err.message : String(err)).replace(/^slash-chain: /, '')
  return `it failed: ${quoted(message)}`
}

export function turnWhy(reason: string): string {
  return `its turn ended with ${reason}`
}

export function droppedWhy(reason: string): string {
  return `its prompt was dropped: ${quoted(reason)}`
}

export function failedWhy(reason: string): string {
  return `the model reported it failed: ${quoted(reason)}`
}

/**
 * The tool the model calls when a step it was handed failed. The engine gives a turn no exit code, so a model
 * that says it failed and ends its turn normally would run the next step (measured: `/fail && /exit` exited).
 */
export const FAIL_TOOL = 'fail'
export const FAIL_TOOL_ID = `mcp__slash-chain__${FAIL_TOOL}` as const

export const FAIL_DESCRIPTION = 'Stop the running slash-chain (/a && /b) so the steps after this one do not run. Call it only when you could not do what the step you were handed asked.'

export const FAIL_SCHEMA = {
  type: 'object',
  properties: {
    reason: { type: 'string', description: 'Why the step failed, in one sentence.' },
  },
  required: ['reason'],
}

/** The line the model reads after a chained step's text: how to stop the steps after it. */
export function failNote(index: number, total: number, left: readonly Step[]): string {
  const after = left.length === 0 ? 'none' : left.map(s => `/${s.command}`).join(', ')
  return `[slash-chain] This is step ${index}/${total} of a chain; after it: ${after}. The next step runs by itself once this one is done and the background work it left has ended. Only if you could not do what this step asks, call the ${FAIL_TOOL_ID} tool with the reason before you end your turn, and the steps after it do not run; never call it for a step that succeeded.`
}

/** The reason a fail call carries, or undefined when it holds none. */
export function reasonOf(input: Record<string, unknown>): string | undefined {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  return reason === '' ? undefined : reason
}

export function stoppedText(step: Step, why: string, left: readonly Step[]): string {
  return `stopped after /${step.command}: ${why}${notRun(left)}`
}

/** `after` is the step that runs on, because a command the engine has cannot be taken back. */
export function cancelledText(left: readonly Step[], after?: Step): string {
  return `cancelled${after === undefined ? '' : ` after /${after.command}`}${notRun(left)}`
}

/** What the chain waits for after its running step. */
export type Wait = 'run' | 'turn' | 'pane' | 'work'

const WAITING: Record<Wait, string> = { run: 'running', turn: 'waiting for its turn', pane: 'waiting for its pane to close', work: 'waiting for its background work' }

/** The answer to a chain that another plugin starts while one runs. */
export function busyText(running: { step: Step; index: number; total: number }): string {
  return `a chain already runs (${running.index}/${running.total} ${stepName(running.step)}), so nothing of this one ran`
}

/** The `/slash-chain` answer. */
export function statusText(enabled: boolean, running: { step: Step; index: number; total: number; wait: Wait } | undefined): string {
  const head = enabled ? 'on' : 'off'
  if (running === undefined) return `${head} · no chain runs`
  return `${head} · ${running.index}/${running.total} ${stepName(running.step)}, ${WAITING[running.wait]}`
}
