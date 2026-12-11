import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { fingerprintOf, type TreeState } from './fingerprint'
import { doneLines, doneLog, emptyHistory, findingsFor, isFlaky, listText, logText, noteText, readHistory, record, entryKey, sidebarLines, type History, type Line } from './history'
import { isStopped, isTestCommand, parseOutput } from './parse'

const ENABLED_KEY = 'enabled'

const USAGE = 'expects nothing (the flaky tests), reset, reset <test id>, on or off'

const CONSUMER = 'flaky-memory'

/** The repository a run belongs to, and its fingerprint before the run. */
type Tree = { project: string; fp: string }

/** Per repository, the tests reported to the person and not yet closed, so each closing is written once. */
type State = { open: Map<string, Set<string>>; lastErrors: Map<string, string> }

/**
 * Writes a failure line only when it differs from the last one of the same step, so a failure that repeats
 * at every test run is said once, and a new one is said at once.
 */
function logOnce($: EngineInterface, state: State, step: string, text: string): void {
  if (text !== state.lastErrors.get(step)) $.ui.log(text)
  state.lastErrors.set(step, text)
}

function openOf(state: State, project: string): Set<string> {
  let ids = state.open.get(project)
  if (ids === undefined) state.open.set(project, ids = new Set())
  return ids
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function isEnabled($: EngineInterface): Promise<boolean> {
  return (await $.store.get(ENABLED_KEY)) !== false
}

/** Runs git read-only by argv; another exit code answers undefined. */
async function git($: EngineInterface, cwd: string, args: string[]): Promise<string | undefined> {
  const r = await $.process.run(['git', ...args], { cwd, timeoutMs: 10_000 })
  return r.exitCode === 0 ? r.stdout : undefined
}

/** The repository's common git dir (shared by its worktrees), or undefined outside git. */
async function projectOf($: EngineInterface, cwd: string): Promise<string | undefined> {
  return (await git($, cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim()
}

/** The repository and the fingerprint of its working tree, or undefined outside git or for a diff too large. */
async function treeOf($: EngineInterface, cwd: string): Promise<Tree | undefined> {
  const project = await projectOf($, cwd)
  if (project === undefined) return undefined
  const head = (await git($, cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])) ?? ''
  const diffArgs = head === '' ? ['diff', '--no-ext-diff', '--no-color'] : ['diff', '--no-ext-diff', '--no-color', 'HEAD']
  const state: TreeState = { head, diff: (await git($, cwd, diffArgs)) ?? '', untracked: (await git($, cwd, ['ls-files', '--others', '--exclude-standard'])) ?? '' }
  const fp = fingerprintOf(state)
  return fp === undefined ? undefined : { project, fp }
}

/** The project's stored history; a value of another shape is reported and started over. */
async function loadHistory($: EngineInterface, project: string): Promise<History> {
  const h = readHistory(await $.store.get(`runs:${project}`))
  if (h !== undefined) return h
  $.ui.log(`the stored runs of ${project} have an unknown shape; starting over`)
  return emptyHistory()
}

/** A run that finished in the foreground; a stopped, interrupted or backgrounded one printed only part of its output. */
function finished(r: ToolCallResult<'Bash'>): boolean {
  if (r.deny !== undefined) return false
  if (r.isError === true) return !isStopped(r.text ?? '')
  return !r.result.interrupted && r.result.backgroundTaskId === undefined
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line. The model's note is another channel and carries the instruction the person does not read.
 */
async function toPerson($: EngineInterface, key: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    if (await $.sidebar.set({ consumer: CONSUMER, key, title, lines, until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the sidebar entries of one test, so a closed finding leaves no warning behind. */
async function dropEntry($: EngineInterface, key: string): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: CONSUMER, key })
  } catch {
    // The sidebar mod is not installed.
  }
}

/** Closes each test of this repository the window no longer holds: its runs aged out, or they were forgotten. */
async function closeResolved($: EngineInterface, state: State, project: string, h: History, now: number): Promise<void> {
  const open = openOf(state, project)
  for (const id of [...open]) {
    if (isFlaky(h, id, now)) continue
    open.delete(id)
    await dropEntry($, entryKey(project, id))
    await toPerson($, entryKey(project, id), 'no longer flaky', doneLines(id), doneLog(id))
  }
}

/** Reports the flaky tests this run failed to the person, and answers the notes for the model. */
async function tell($: EngineInterface, state: State, project: string, h: History, failed: readonly string[], now: number): Promise<string[]> {
  const findings = findingsFor(h, failed, now)
  for (const f of findings) {
    openOf(state, project).add(f.id)
    // The note goes to the model, the entry to the person: neither reads the other's channel.
    await toPerson($, entryKey(project, f.id), 'flaky test', sidebarLines(f.id, f.v), logText(f.id, f.v))
  }
  await closeResolved($, state, project, h, now)
  return findings.map(f => noteText(f.id, f.v))
}

/** Records the run and answers the notes for its flaky failures. */
async function learn($: EngineInterface, state: State, tree: Tree, command: string, r: ToolCallResult<'Bash'>): Promise<string[]> {
  const outcome = parseOutput(r.text ?? '')
  const exitedOk = r.isError !== true
  const before = await loadHistory($, tree.project)
  if (outcome.failed.length === 0 && outcome.passed.length === 0 && !(exitedOk && command in before.failedBy)) return []
  const now = await $.clock.now()
  const after = record(before, { now, fp: tree.fp, command, outcome, exitedOk })
  await $.store.set(`runs:${tree.project}`, after)
  return tell($, state, tree.project, after, outcome.failed, now)
}

function withNotes(r: ToolCallResult<'Bash'>, notes: string[]): ToolCallResult<'Bash'> {
  if (notes.length === 0 || r.deny !== undefined) return r
  return { ...r, context: [...(r.context ?? []), notes.join('\n')] }
}

/** Takes the entries of the forgotten tests down; a forgotten test writes no closing line. */
async function forgetEntries($: EngineInterface, state: State, project: string, id: string): Promise<void> {
  const ids = openOf(state, project)
  for (const open of [...ids]) {
    if (id !== '' && open !== id) continue
    ids.delete(open)
    await dropEntry($, entryKey(project, open))
  }
}

/** Forgets the runs of one test, or of the whole repository when `id` is empty. */
async function forget($: EngineInterface, state: State, project: string, id: string): Promise<string> {
  if (id === '') {
    await $.store.delete(`runs:${project}`)
    await forgetEntries($, state, project, '')
    return 'the runs of this repository are forgotten'
  }
  const h = await loadHistory($, project)
  if (h.tests[id] === undefined) return `no runs of ${id}`
  delete h.tests[id]
  await $.store.set(`runs:${project}`, h)
  await forgetEntries($, state, project, id)
  return `the runs of ${id} are forgotten`
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const [word = '', ...rest] = args.trim().split(/\s+/).filter(Boolean)
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    return word === 'on' ? 'on: test runs are recorded' : 'off: test runs are not recorded; the stored runs stay'
  }
  const project = await projectOf($, await $.session.cwd())
  if (project === undefined) return 'not in a git repository: no runs are recorded here'
  if (word === '') return `${(await isEnabled($)) ? 'on' : 'off'} · ${listText(await loadHistory($, project), await $.clock.now())}`
  return word === 'reset' ? forget($, state, project, rest.join(' ')) : USAGE
}

export const register: Register = on => {
  const state: State = { open: new Map(), lastErrors: new Map() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({
      name: 'flaky-memory',
      description: 'Flaky tests of this repository: the list, reset [test id], on, off (flaky-memory)',
      argumentHint: '[reset [test id] | on | off]',
    })
    return r
  })

  on('command.run', { command: 'flaky-memory' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (!isTestCommand(e.command) || !(await isEnabled($))) return next(e)
    let tree: Tree | undefined
    try {
      tree = await treeOf($, await $.session.cwd())
    } catch (err) {
      logOnce($, state, 'tree', `this test run is not recorded: ${errorText(err)}`)
    }
    const r = await next(e)
    if (tree === undefined || !finished(r)) return r
    try {
      // A run that ended after the mod was turned off, here or in another window, records nothing.
      if (!(await isEnabled($))) return r
      return withNotes(r, await learn($, state, tree, e.command, r))
    } catch (err) {
      logOnce($, state, 'record', `this test run is not recorded: ${errorText(err)}`)
      return r
    }
  })
}
