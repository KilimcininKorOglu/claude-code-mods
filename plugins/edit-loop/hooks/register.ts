import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { countEdit, logText, noteText, sectionKey, shownPath, sidebarLines, THRESHOLD, WARN_THRESHOLD, type Counts, type Line } from './loop'

const ENABLED_KEY = 'enabled'

const USAGE = 'expects nothing (the status), on or off'

/**
 * The edit counts of the running turn, the on/off setting, and the directory paths are shown against,
 * read once at the session's start from the directory it started in (`shownRootOf`), not from
 * `$.session.cwd()`, because a Bash `cd` moves the session's directory and would then leave every path
 * outside it written in full.
 */
type State = { counts: Counts; enabled: boolean; root?: string }

/**
 * Reads the on/off setting from the store, which every window shares, so a change made in another
 * window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
}

/**
 * The git repository the session started in, so a file in a sibling directory of a session opened in a
 * subdirectory still reads short; the directory the session started in where git does not answer. A reload runs
 * the session start again at the shell's directory, which a Bash `cd` moved, so git is asked from
 * `$.session.root()`, never from `$.session.cwd()`.
 */
async function shownRootOf($: EngineInterface): Promise<string> {
  const start = await $.session.root()
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start })
    const root = top.stdout.trim()
    return top.exitCode === 0 && root !== '' ? root : start
  } catch {
    // No git here, or the command did not run: paths are shown against the session's directory.
    return start
  }
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, key: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({
      consumer: 'edit-loop',
      key: sectionKey(key),
      title,
      lines,
      until: 'stream',
    })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/**
 * Counts a finished edit. The third edit of one file warns the person in yellow, the fifth turns the
 * finding red and is the one the model reads; every other edit passes without a word.
 */
async function afterEdit($: EngineInterface, state: State, agentId: string | undefined, path: string, r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined || r.isError === true) return r
  await readSettings($, state)
  if (!state.enabled) return r
  const count = countEdit(state.counts, agentId, path)
  if (count !== WARN_THRESHOLD && count !== THRESHOLD) return r
  const shown = shownPath(path, state.root ?? (await $.session.root()))
  if (count === WARN_THRESHOLD) {
    await toPerson($, shown, 'edits piling up', sidebarLines(shown, count), logText(shown, count))
    return r
  }
  // The note goes to the model, the line to the person: neither reads the other's channel.
  await toPerson($, shown, 'edit loop', sidebarLines(shown), logText(shown))
  return { ...r, context: [...(r.context ?? []), noteText(shown)] }
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    return word === 'on' ? 'on: the fifth edit of one file in a turn gets a note' : 'off: edits are not counted'
  }
  if (word !== '') return USAGE
  await readSettings($, state)
  return state.enabled ? 'on' : 'off'
}

export const register: Register = on => {
  const state: State = { counts: new Map(), enabled: true }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'edit-loop', description: 'A note at the fifth edit of one file in a turn: status, on, off (edit-loop)', argumentHint: '[on | off]' })
    await readSettings($, state)
    state.root = await shownRootOf($)
    return r
  })

  // The engine prints the plugin name in front of command text, so the texts do not repeat it.
  on('command.run', { command: 'edit-loop' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  on('turn.start', async (_, e, next) => {
    state.counts.clear()
    return next(e)
  })

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => afterEdit($, state, e.agentId, e.file_path, await next(e)))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => afterEdit($, state, e.agentId, e.file_path, await next(e)))
  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => afterEdit($, state, e.agentId, e.notebook_path, await next(e)))
}
