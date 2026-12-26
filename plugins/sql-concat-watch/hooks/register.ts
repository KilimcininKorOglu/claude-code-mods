import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { bareError, denyText, doneLines, doneLog, failsClosed, findingOf, isGuarded, isNoRepository, isSource, joinedIn, logText, measured, modeOf, namesText, noteText, openNote, sectionKey, shownPath, shownPlaces, sidebarLines, stillIn, withAdded, type Edited, type Finding, type Line, type Mode } from './sql'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/**
 * The on/off setting and the mode as the store held them at the last read, the open findings by shown path,
 * whether the model is owed a note for them, the last failure line of each step (`logOnce`), and
 * the root read once at the session's start from the directory it started in
 * (`shownRootOf`). A path is shown against that root, not against `$.session.cwd()`, because a Bash `cd`
 * moves the session's directory and would then leave every path outside it written in full.
 */
type State = { enabled: boolean; mode: Mode; open: Map<string, Finding>; owed: boolean; lastErrors: Map<string, string>; root?: string }

/**
 * Writes a step's failure line once, and again only when the step fails another way. A mod that is off, as the
 * last read left it, writes none.
 */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (!state.enabled || text === state.lastErrors.get(step)) return
  state.lastErrors.set(step, text)
  await toPerson($, 'failed', 'a step failed', [{ text, kind: 'warn' }], text)
}

/**
 * Reads the on/off setting and the mode from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.mode = (await $.store.get(MODE_KEY)) === 'deny' ? 'deny' : 'note'
}

/**
 * The git repository the session started in, so a file in a sibling directory of a session opened in a
 * subdirectory still reads short; the directory the session started in where git names no repository. A git
 * that did not run (missing, or cut at its time limit) also falls back, and says why in `failed`. A reload
 * runs the session start again at the shell's directory, which a Bash `cd` moved, so git is asked from
 * `$.session.root()`, never from `$.session.cwd()`.
 */
async function shownRootOf($: EngineInterface): Promise<{ root: string; failed?: string }> {
  const start = await $.session.root()
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start, timeoutMs: 10_000 })
    const root = top.stdout.trim()
    return { root: top.exitCode === 0 && root !== '' ? root : start }
  } catch (err) {
    return { root: start, failed: `git did not run, so files are shown against ${start}: ${errorText(err)}` }
  }
}

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/** Whether the file is no longer there, so a finding of it closes instead of standing for good. */
async function isGone($: EngineInterface, path: string): Promise<boolean> {
  try {
    return !(await $.fs.exists(path))
  } catch {
    // The path was not measured: the finding is left as it stands.
    return false
  }
}

/** The file's text after the edit, or undefined when it cannot be read; the failure is said once per file. */
async function fileText($: EngineInterface, state: State, path: string): Promise<string | undefined> {
  try {
    return await $.fs.read(path)
  } catch (err) {
    await logOnce($, state, `read ${path}`, `the edited file ${path} was not read: ${errorText(err)}`)
    return undefined
  }
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, key: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({ consumer: 'sql-concat-watch', key: sectionKey(key), title, lines, until: 'stream' })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the sidebar entries of one finding, so a file that no longer builds SQL leaves no warning behind. */
async function dropEntry($: EngineInterface, key: string): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: 'sql-concat-watch', key: sectionKey(key) })
  } catch {
    // The sidebar mod is not installed.
  }
}

/**
 * Reads each open file again. A finding whose lines are all gone closes; one that keeps some of them is
 * replaced by what the file holds now, never joined with what it held before. An unreadable file stays
 * as it stands. `skip` is the file this edit just measured, so the mod does not read it a second time. A mod
 * turned off while a file is read stops there and closes nothing. A finding another edit (a subagent's) replaced
 * during the read is left to that newer measure.
 */
async function closeResolved($: EngineInterface, state: State, skip?: string): Promise<void> {
  for (const [shown, found] of [...state.open]) {
    if (shown === skip) continue
    // A file that is gone holds no line any more; one that is there and unreadable proves nothing.
    const text = (await isGone($, found.path)) ? '' : await fileText($, state, found.path)
    if (!state.enabled) return
    if (text === undefined || state.open.get(shown) !== found) continue
    const left = stillIn(joinedIn(text, found.path).values, found)
    if (left.length > 0) {
      state.open.set(shown, findingOf(found.path, shown, left))
      continue
    }
    state.open.delete(shown)
    await dropEntry($, shown)
    await toPerson($, shown, 'SQL parameters used', doneLines(shown, found.places), doneLog(shown, found.places))
  }
}

/**
 * Where an edited file lands: its directory resolved, with the name the tool gave. `/tmp/x/a.ts` and
 * `/private/tmp/x/a.ts` are then one file, shown against the root git answers with its real path. The path as
 * given when the directory cannot be resolved. The Edit and Write tools take absolute paths only, so the name
 * follows a `/`, and the directory keeps it, so a file at `/` asks for `/`.
 */
async function landedPath($: EngineInterface, path: string): Promise<string> {
  const cut = path.lastIndexOf('/')
  try {
    const dir = await $.fs.stat(path.slice(0, cut + 1), { resolve: true })
    return dir.realPath === undefined ? path : `${dir.realPath.replace(/\/+$/, '')}/${path.slice(cut + 1)}`
  } catch {
    // The directory was not resolved: the path is used as the tool gave it.
    return path
  }
}

/**
 * The file's text before an edit, empty for a file the edit creates. Read here, because the tool's result leaves
 * the old text of a large file out. Undefined for a file that was not read, whose edit is measured by its own text.
 */
async function textBefore($: EngineInterface, state: State, path: string): Promise<string | undefined> {
  if (!state.enabled || !isSource(path)) return undefined
  try {
    return await $.fs.read(path)
  } catch {
    // The edit tool reports a file it cannot read; one that is not there yet held nothing.
    return (await isGone($, path)) ? '' : undefined
  }
}

/** The notes of one edit, and the file whose finding it measured; undefined when the edit joins nothing into SQL. */
async function notesFor($: EngineInterface, state: State, edit: Edited): Promise<{ notes: string[]; shown?: string } | undefined> {
  const path = await landedPath($, edit.path)
  const fileAfter = edit.fileAfter ?? (await fileText($, state, path))
  const shown = shownPath(path, state.root ?? (await $.session.root()))
  // A mod turned off while the file was read writes nothing about it.
  if (!state.enabled) return undefined
  const { file, added } = measured({ ...edit, path, fileAfter })
  const names = shownPlaces(shown, added.names, file !== undefined)
  const notes = names.length > 0 ? [namesText(names)] : []
  if (added.values.length === 0) return { notes }
  state.open.set(shown, withAdded(state.open.get(shown), path, shown, file, added.values))
  const places = shownPlaces(shown, added.values, file !== undefined)
  // The note goes to the model, the line to the person: neither reads the other's channel.
  await toPerson($, shown, 'SQL built from strings', sidebarLines(places), logText(places))
  return { notes: [noteText(places), ...notes], shown }
}

/** Whether the tool held the edit for the machine's owner to review instead of writing it: the file is unchanged. */
const isStaged = (r: ToolCallResult): boolean => (r.result as { staged?: boolean } | undefined)?.staged === true

/** Adds the note to an edit whose new lines build SQL from strings, and closes what a later edit fixed. */
async function afterEdit($: EngineInterface, state: State, edit: Edited, r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined || r.isError === true || isStaged(r)) return r
  await readSettings($, state)
  if (!state.enabled) return r
  const found = isSource(edit.path) ? await notesFor($, state, edit) : undefined
  await closeResolved($, state, found?.shown)
  return found === undefined || found.notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...found.notes] }
}

/**
 * Whether a commit can hold the file: false only when git says its directory lies in no repository, such as a
 * scratch file under `/tmp`. Asked at the gate, because a `git init` can come after the edit. A git that did not
 * answer proves nothing, so the file counts.
 */
async function isCommittable($: EngineInterface, state: State, path: string): Promise<boolean> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: path.slice(0, path.lastIndexOf('/') + 1), env: { LC_ALL: 'C' }, timeoutMs: 10_000 })
    return top.exitCode === 0 || !isNoRepository(top.stderr)
  } catch (err) {
    await logOnce($, state, `repository of ${path}`, `git did not say whether a repository holds ${path}: ${errorText(err)}`)
    return true
  }
}

/** The places of the open findings a commit can hold. */
async function heldPlaces($: EngineInterface, state: State): Promise<string[]> {
  const found = await Promise.all([...state.open.values()].map(async f => ((await isCommittable($, state, f.path)) ? f.places : [])))
  return found.flat()
}

/**
 * The gate of the `deny` mode: it reads each open file again, so a file the model fixed without a new
 * finding opens the gate too. While a file still builds SQL from strings, every commit, push and merge
 * stops, whatever files it holds: a command can stage a file after any read of the index the gate makes
 * (`git add a.ts && git commit`). A file in no repository can be in no commit and stops none. There is no
 * bypass.
 */
async function gate($: EngineInterface, state: State, command: string): Promise<string | undefined> {
  if (state.open.size === 0 || !isGuarded(command)) return undefined
  await readSettings($, state)
  if (!state.enabled || state.mode !== 'deny') return undefined
  await closeResolved($, state)
  const places = await heldPlaces($, state)
  return state.enabled && places.length > 0 ? denyText(places) : undefined
}

/**
 * The failure as the person reads it. The engine hands the same failure to the Edit hook bare and to the
 * Write hook behind a `HooksError: ` prefix; dropping it lets one failure read as one.
 */
function failureText(error: { message?: string }): string {
  return bareError(error.message ?? 'it took too long')
}

/**
 * The turn end's measure. Whatever it meets, an on mod with an open file owes the model a note and an off
 * mod owes none: a measure that fails leaves the open files as they stood, and they are still owed.
 */
async function recheckNow($: EngineInterface, state: State): Promise<void> {
  try {
    await readSettings($, state)
    if (state.enabled) await closeResolved($, state)
  } finally {
    state.owed = state.enabled && state.open.size > 0
  }
}

/**
 * The session start's steps, each run whatever another one does: a store that cannot be read leaves the
 * command and the root in place. Every failure is thrown afterwards in one error for the hook's `.catch` to
 * report.
 */
async function startSteps($: EngineInterface, state: State): Promise<void> {
  let gitFailed: string | undefined
  const settled = await Promise.allSettled([
    $.command.register({ name: 'sql-concat-watch', description: 'SQL an edit builds from strings: status, on, off, mode (sql-concat-watch)', argumentHint: '[on | off | mode note | mode deny]' }),
    readSettings($, state),
    shownRootOf($).then(shown => {
      state.root = shown.root
      gitFailed = shown.failed
    }),
  ])
  // Said after the settings were read, so a mod that is off says nothing.
  if (gitFailed !== undefined) await logOnce($, state, 'repository root', gitFailed)
  const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(f => failureText(f.reason as { message?: string })).join('; '))
}

/**
 * A failed hook's `.catch`: the event goes on as it would without the mod, and the person reads the line
 * once until the step fails another way. Every hook here but the gate calls `next` before a step of its own,
 * so an event that failed beneath the mod rejects the replay again, and that rejection reaches the caller as
 * it came, with no line from the mod.
 */
async function goOn<R>($: EngineInterface, state: State, step: string, line: string, replay: () => Promise<R>): Promise<R> {
  const r = await replay()
  await logOnce($, state, step, line)
  return r
}

async function setMode($: EngineInterface, state: State, word: string): Promise<string> {
  const mode = modeOf(word)
  if (mode === undefined) return 'mode expects note or deny'
  await $.store.set(MODE_KEY, mode)
  state.mode = mode
  return mode === 'deny' ? 'mode deny: git commit, push and merge stop while a file builds SQL from strings' : 'mode note: the places are only reported'
}

function statusText(state: State): string {
  const open = state.open.size === 0 ? 'no file is open' : `${state.open.size} file(s) still build SQL from strings`
  return `${state.enabled ? 'on' : 'off'} · mode ${state.mode} · ${open}`
}

const NOT_YOURS_TEXT = 'ignored: only an off or a mode you run yourself works, not one from another plugin or an automated caller'

/**
 * Whether a run of the command would switch the gate off or change its mode without the person: the model runs
 * commands through other plugins, and the gate holds the model.
 */
function isRefused(args: string, originKind: string): boolean {
  return /^(?:off|mode(?:\s.*)?)$/s.test(args.trim()) && originKind !== 'composer' && originKind !== 'bridge'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    return word === 'on' ? 'on: each edit is checked for SQL built from strings' : 'off: edits are not checked'
  }
  // `mode` is a word of its own: a prefix test would read `modedeny` as `mode deny`.
  const [head = '', ...rest] = word.split(/\s+/)
  if (head === 'mode') return setMode($, state, rest.join(' '))
  if (word !== '') return USAGE
  await readSettings($, state)
  return statusText(state)
}

export const register: Register = on => {
  const state: State = { enabled: true, mode: 'note', open: new Map(), owed: false, lastErrors: new Map() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await startSteps($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', `the session start step failed, ${failureText(next.error)}`, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'sql-concat-watch' }, async ($, e) => {
    const args = String(e.args ?? '')
    return { text: isRefused(args, e.origin.kind) ? NOT_YOURS_TEXT : await runCommand($, state, args) }
  })

  /*
   * The turn's end reads every open file again and owes the model a note for what is left, because a
   * finding it did not close would otherwise stand in the pane and reach it never again.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    await recheckNow($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'turn end', `the turn end step failed, ${failureText(next.error)}`, () => next(e)))

  // The note goes to the model alone; the person reads the pane, which carries the same finding.
  on('prompt.submit', async ($, e, next) => {
    if (!state.owed || state.open.size === 0) return next(e)
    // Another window may have turned the mod off since the turn ended: an off mod owes nothing.
    await readSettings($, state)
    if (!state.enabled) {
      state.owed = false
      return next(e)
    }
    const note = openNote([...state.open.values()].flatMap(f => f.places))
    const r = await next({ ...e, context: [...(e.context ?? []), note] })
    // Only a prompt that went through carried the note: one that failed or was dropped beneath leaves it owed.
    if (r.drop !== undefined) return r
    state.owed = false
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', `the prompt step failed, ${failureText(next.error)}`, () => next(e)))

  /*
   * The engine skips a failed hook and runs the command, so a failed gate answers in its `.catch`: closed in
   * deny mode.
   */
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const stop = await gate($, state, e.command)
    return stop === undefined ? next(e) : { deny: stop }
  }).catch((_, e, next) => {
    // A guarded command fails the gate before `next`; one it does not guard goes on at once.
    if (next.called || !failsClosed(state.enabled, state.mode, state.open.size)) return next(e)
    return { deny: `stopped: the gate could not measure the open files (${failureText(next.error)}). Run the command again; there is no way around this gate.` }
  })

  // The edit already ran when its check fails: it stands, and the person reads once that it went unchecked.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const fileBefore = await textBefore($, state, e.file_path)
    return afterEdit($, state, { path: e.file_path, before: e.old_string, after: e.new_string, fileBefore }, await next(e))
  }).catch(($, e, next) => goOn($, state, 'edit', `the edit was not checked: ${failureText(next.error)}`, () => next(e)))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const fileBefore = await textBefore($, state, e.file_path)
    return afterEdit($, state, { path: e.file_path, before: '', after: e.content, fileBefore, fileAfter: e.content }, await next(e))
  }).catch(($, e, next) => goOn($, state, 'edit', `the edit was not checked: ${failureText(next.error)}`, () => next(e)))
}
