import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { bareError, commitDir, denyText, diffReads, doneLines, doneLog, doneTitle, failsClosed, fileReads, isCommit, isGuarded, listedNames, logText, modeOf, noteText, openNote, openReads, REFERENCE_FILES, sectionKey, sidebarLines, type Line, type Mode, type Open } from './env'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/**
 * The on/off setting and the mode as the store held them at the last read; the last commit error and the
 * last failure of each hook step, so the same one is said once. `open` holds the variables the last finding
 * named, so a commit that adds them all closes it, and in `deny` mode it also holds the gate shut. `owed` is
 * the reference file the model is owed a note against, set at the turn's end while the finding stands.
 */
type State = { enabled: boolean; mode: Mode; lastError?: string; lastErrors: Map<string, string>; open: Open[]; owed?: string }

/**
 * Reads the on/off setting and the mode from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.mode = modeOf(String(await $.store.get(MODE_KEY))) ?? 'note'
}

/** The repository and its HEAD before the commit; `head` is empty before the first commit. */
type Before = { root: string; head: string }

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Writes a failure line only when it differs from the last one of the same step, so a failure that repeats
 * at every turn's end is said once, and a new one is said at once.
 */
function logOnce($: EngineInterface, state: State, step: string, text: string): void {
  if (text !== state.lastErrors.get(step)) $.ui.log(text)
  state.lastErrors.set(step, text)
}

/** A failed hook's error as the person reads it; a hook cut at its time limit carries no message. */
function failureLine(error: { message?: string }): string {
  return bareError(error.message ?? 'it took too long')
}

/**
 * A failed hook's `.catch`: the event goes on as it would without the mod, and the person reads the line
 * once until the step fails another way. An event that failed beneath the mod rejects the replay again, and
 * that rejection reaches the caller as it came, with no line from the mod.
 */
async function goOn<R>($: EngineInterface, state: State, step: string, line: string, replay: () => Promise<R>): Promise<R> {
  const r = await replay()
  logOnce($, state, step, line)
  return r
}

/**
 * Writes an error once until a different one comes: a yellow entry in the sidebar's stream while it is
 * open, else the transcript line.
 */
async function report($: EngineInterface, state: State, err: unknown): Promise<void> {
  const text = errorText(err)
  if (text === state.lastError) return
  state.lastError = text
  const line = `the commit's env reads were not checked: ${text}`
  await toPerson($, 'unchecked', 'not checked', [{ text: line, kind: 'warn' }], line)
}

async function git($: EngineInterface, root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const r = await $.process.run(['git', ...args], { cwd: root, timeoutMs: 10_000 })
  return { ok: r.exitCode === 0, out: r.stdout }
}

/** The repository root and HEAD, or undefined outside a repository. */
async function beforeCommit($: EngineInterface, state: State, command: string): Promise<Before | undefined> {
  try {
    const top = await git($, commitDir(command, await $.session.cwd()), ['rev-parse', '--show-toplevel'])
    if (!top.ok) return undefined
    const root = top.out.trim()
    const head = await git($, root, ['rev-parse', 'HEAD'])
    return { root, head: head.ok ? head.out.trim() : '' }
  } catch (err) {
    await report($, state, err)
    return undefined
  }
}

/** The first reference file at the root, or undefined when the repository has none. */
async function referenceFile($: EngineInterface, root: string): Promise<string | undefined> {
  for (const name of REFERENCE_FILES) if (await $.fs.exists(`${root}/${name}`)) return name
  return undefined
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, reference: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({ consumer: 'env-sync', key: sectionKey(reference), title, lines, until: 'stream' })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the sidebar entries of one finding, so a variable that was added leaves no warning behind. */
async function dropEntry($: EngineInterface, reference: string): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: 'env-sync', key: sectionKey(reference) })
  } catch {
    // The sidebar mod is not installed.
  }
}

/**
 * Whether the file whose added lines read this variable still reads it. A file that is no longer there
 * reads nothing; one that is there and cannot be read counts as still reading, because it proves nothing.
 */
async function stillRead($: EngineInterface, root: string, open: Open): Promise<boolean> {
  const path = `${root}/${open.file}`
  try {
    if (!(await $.fs.exists(path))) return false
    return fileReads(String(await $.fs.read(path))).has(open.name)
  } catch {
    return true
  }
}

/**
 * Measures the open finding again and closes it when nothing it named stands: the reference file gained
 * the variable, or the code stopped reading it. Each measure reads the source again, so the finding is a
 * claim and never an answer.
 */
async function recheckOpen($: EngineInterface, state: State, root: string, reference: string, listed: ReadonlySet<string>): Promise<void> {
  if (state.open.length === 0) return
  const added: string[] = []
  const gone: string[] = []
  const left: Open[] = []
  for (const open of state.open) {
    if (listed.has(open.name)) added.push(open.name)
    else if (await stillRead($, root, open)) left.push(open)
    else gone.push(open.name)
  }
  state.open = left
  if (left.length > 0 || added.length + gone.length === 0) return
  await dropEntry($, reference)
  await toPerson($, reference, doneTitle(added, gone, reference), doneLines(added, gone), doneLog(added, gone, reference))
}

/**
 * Measures the open finding outside a commit: the repository root and its reference file are read again.
 * It answers the reference file while the finding still stands, and undefined when nothing is left, no
 * repository holds this directory, or the repository has no reference file.
 */
async function recheckNow($: EngineInterface, state: State): Promise<string | undefined> {
  try {
    const top = await git($, await $.session.cwd(), ['rev-parse', '--show-toplevel'])
    if (!top.ok) return undefined
    const root = top.out.trim()
    const reference = await referenceFile($, root)
    if (reference === undefined) return undefined
    await recheckOpen($, state, root, reference, listedNames(await $.fs.read(`${root}/${reference}`)))
    return state.open.length === 0 ? undefined : reference
  } catch (err) {
    await report($, state, err)
    return undefined
  }
}

/** The note for the commit that moved HEAD, or undefined when it reads no variable the reference file lacks. */
async function commitNote($: EngineInterface, state: State, before: Before): Promise<string | undefined> {
  const head = await git($, before.root, ['rev-parse', 'HEAD'])
  const reference = await referenceFile($, before.root)
  if (!head.ok || head.out.trim() === before.head || reference === undefined) return undefined
  const diff = await git($, before.root, ['show', '--format=', '--unified=0', '--no-color', '--no-ext-diff', 'HEAD'])
  if (!diff.ok) throw new Error('git show HEAD failed')
  const listed = listedNames(await $.fs.read(`${before.root}/${reference}`))
  await recheckOpen($, state, before.root, reference, listed)
  const missing = diffReads(diff.out).filter(r => !listed.has(r.name))
  if (missing.length === 0) return undefined
  state.open = openReads(state.open, missing)
  // The note goes to the model, the finding to the person: neither reads the other's channel.
  await toPerson($, reference, `env variables ${reference} lacks`, sidebarLines(missing), logText(missing, reference))
  return noteText(missing, reference)
}

async function afterCommit($: EngineInterface, state: State, before: Before, r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined || r.isError === true) return r
  try {
    const note = await commitNote($, state, before)
    state.lastError = undefined
    return note === undefined ? r : { ...r, context: [...(r.context ?? []), note] }
  } catch (err) {
    await report($, state, err)
    return r
  }
}

/**
 * The gate: in deny mode a commit, push or merge waits while the reference file still lacks a variable.
 * The reference file is read again first, so a commit that added the variables opens the gate itself. Which
 * files a commit holds is read from what the shell runs (`git add x && git commit`), so every commit stops alike.
 * A measure that fails throws, and the hook's `.catch` stops the command.
 */
async function gate($: EngineInterface, state: State, command: string): Promise<{ deny: string } | undefined> {
  if (!failsClosed(state.enabled, state.mode, state.open.length) || !isGuarded(command)) return undefined
  const before = await beforeCommit($, state, command)
  const reference = before === undefined ? undefined : await referenceFile($, before.root)
  if (before === undefined || reference === undefined) return undefined
  await recheckOpen($, state, before.root, reference, listedNames(await $.fs.read(`${before.root}/${reference}`)))
  return state.open.length === 0 ? undefined : { deny: denyText(state.open.map(o => o.name), reference) }
}

/**
 * A Bash step that failed before the command ran. In deny mode a guarded command stops while a finding is
 * open, because a gate that cannot measure does not open; anything else runs, and a commit is said unchecked.
 */
async function bashFailed($: EngineInterface, state: State, command: string, why: string, run: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
  if (isGuarded(command) && failsClosed(state.enabled, state.mode, state.open.length)) {
    return { deny: `stopped: the gate could not measure the open variables (${why}). Run the command again; there is no way around this gate.` }
  }
  if (isCommit(command)) await report($, state, new Error(why))
  else logOnce($, state, 'bash', `the Bash step failed, ${why}`)
  return run()
}

/**
 * The session start's steps, each run whatever another one does: a store that cannot be read leaves the
 * command in place. Every failure is thrown afterwards in one error for the hook's `.catch` to report.
 */
async function startSteps($: EngineInterface, state: State): Promise<void> {
  const settled = await Promise.allSettled([
    $.command.register({ name: 'env-sync', description: 'Env variables a commit reads that .env.example lacks: status, on, off, mode note | deny (env-sync)', argumentHint: '[on | off | mode note | mode deny]' }),
    readSettings($, state),
  ])
  const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(f => failureLine(f.reason as { message?: string })).join('; '))
}

async function setMode($: EngineInterface, state: State, arg: string): Promise<string> {
  const mode = modeOf(arg)
  if (mode === undefined) return 'mode expects note or deny'
  await $.store.set(MODE_KEY, mode)
  state.mode = mode
  return mode === 'deny'
    ? 'mode deny: git commit, push and merge stop while the reference file lacks a variable'
    : 'mode note: nothing is stopped, the finding reaches the model as a note'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  // Every word after `mode` is the mode, so `mode deny now` is no mode, and `modedeny` is no command.
  const [head = '', ...rest] = args.trim().split(/\s+/)
  if (head === 'mode') return setMode($, state, rest.join(' '))
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    return word === 'on' ? 'on: each commit is checked for env reads .env.example lacks' : 'off: commits are not checked'
  }
  if (word !== '') return USAGE
  await readSettings($, state)
  const open = state.open.length === 0 ? 'no variable is open' : `${state.open.map(o => o.name).join(' · ')} still missing`
  return `${state.enabled ? 'on' : 'off'} · mode ${state.mode} · ${open}`
}

export const register: Register = on => {
  const state: State = { enabled: true, mode: 'note', lastErrors: new Map(), open: [] }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await startSteps($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', `the session start step failed, ${failureLine(next.error)}`, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'env-sync' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  /*
   * The turn's end measures the open finding again and owes the model a note for what is left, because a
   * finding it did not close would otherwise stand in the pane and reach it never again.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || state.open.length === 0) return r
    await readSettings($, state)
    if (!state.enabled) return r
    state.owed = await recheckNow($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'turn end', `the turn end step failed, ${failureLine(next.error)}`, () => next(e)))

  // The note goes to the model alone; the person reads the pane, which carries the same finding.
  on('prompt.submit', async ($, e, next) => {
    const reference = state.owed
    if (reference === undefined || state.open.length === 0) return next(e)
    // Another window may have turned the mod off since the turn ended: an off mod owes nothing.
    await readSettings($, state)
    if (!state.enabled) {
      state.owed = undefined
      return next(e)
    }
    const r = await next({ ...e, context: [...(e.context ?? []), openNote(state.open, reference)] })
    // Only a prompt that went through carried the note: one that failed beneath leaves it owed.
    state.owed = undefined
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', `the prompt step failed, ${failureLine(next.error)}`, () => next(e)))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // Only a commit, or a guarded command while a finding is open, acts on a setting.
    if (!isCommit(e.command) && (state.open.length === 0 || !isGuarded(e.command))) return next(e)
    await readSettings($, state)
    const stopped = await gate($, state, e.command)
    if (stopped !== undefined) return stopped
    if (!state.enabled || !isCommit(e.command)) return next(e)
    const before = await beforeCommit($, state, e.command)
    const r = await next(e)
    return before === undefined ? r : afterCommit($, state, before, r)
  }).catch(($, e, next) => {
    // A failure after the command ran keeps its result.
    if (next.called) return next(e)
    return bashFailed($, state, e.command, failureLine(next.error), () => next(e))
  })
}
