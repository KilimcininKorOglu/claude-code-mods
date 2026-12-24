import type {} from '../types/sidebar'
import type { EngineInterface, ProcessRunResult, Register, ToolCallResult } from 'claude-code'
import { allowsTrailingComma, bareError, chartFiles, denyText, doneLines, doneLog, envError, failsClosed, goneLines, goneLog, isGuarded, isJsonc, isMissingTool, isNoRepository, isSpawnMissing, isUnparsed, jsoncText, jsonError, kindOf, logText, modeOf, noteText, openNote, pythonCode, pythonError, sectionKey, shownPath, sidebarLines, templateLines, templateLog, type Kind, type Line, type Mode } from './parse'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const CONSUMER = 'config-parse'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/**
 * The on/off setting, the mode, the files whose finding still stands (by the path shown, each with the
 * path it lands at (`landedPath`) and its kind), whether the model is owed a note for them, the kinds this
 * machine cannot parse, the last failure line of each step (`logOnce`), and the root read once at the
 * session's start from the directory the session started in (`shownRootOf`). A path is shown against that root,
 * not against `$.session.cwd()`, because a Bash `cd` moves the session's directory.
 */
type State = { enabled: boolean; mode: Mode; open: Map<string, Found>; owed: boolean; skipped: Set<Kind>; lastErrors: Map<string, string>; root?: string }

/**
 * Whether a line differs from the last one of the same step, so one that repeats at every edit and every
 * turn's end is said once, and a new one is said at once. Each file is its own step, so one file's line
 * never hides another's. A mod that is off, as the last read left it, writes none.
 */
function isNew(state: State, step: string, text: string): boolean {
  if (!state.enabled || text === state.lastErrors.get(step)) return false
  state.lastErrors.set(step, text)
  return true
}

/** Writes the line of a step that failed: a yellow stream entry, or the transcript line. */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (isNew(state, step, text)) await toPerson($, 'failed', 'a step failed', [{ text, kind: 'warn' }], text)
}

/** Says that a file was skipped, in the transcript alone: a skip is no finding, so the sidebar does not name it. */
function noteSkip($: EngineInterface, state: State, step: string, text: string): void {
  if (isNew(state, step, text)) $.ui.log(text)
}

/**
 * The git repository the session started in, so a file in a sibling directory of a session opened in a
 * subdirectory still reads short; the directory the session started in where git names no repository. A git
 * that did not run (missing, or cut at its time limit) also falls back, and says why in `failed`.
 */
async function shownRootOf($: EngineInterface, start: string): Promise<{ root: string; failed?: string }> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start })
    const root = top.stdout.trim()
    return { root: top.exitCode === 0 && root !== '' ? root : start }
  } catch (err) {
    return { root: start, failed: `git did not run, so files are shown against ${start}: ${errorText(err)}` }
  }
}

/**
 * Reads the on/off setting and the mode from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.mode = modeOf(String(await $.store.get(MODE_KEY))) ?? 'note'
}

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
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

/** Leaves a kind this machine cannot parse unchecked for the session, and says why once. */
function skipKind($: EngineInterface, state: State, kind: 'yaml' | 'toml', reason: string): string {
  state.skipped.add(kind)
  noteSkip($, state, `skip ${kind}`, `${kind.toUpperCase()} files are not checked on this machine: ${reason}`)
  return UNREAD
}

/** A python run that parsed nothing is no parse result: the file reads as unread, so the edit and the gate go on. */
function notChecked($: EngineInterface, state: State, kind: 'yaml' | 'toml', path: string, reason: string): string {
  noteSkip($, state, `python ${path}`, `${kind.toUpperCase()} file ${path} was not checked: ${reason}`)
  return UNREAD
}

/**
 * The parse error python found, undefined when the file parses, or `UNREAD` when python did not parse it.
 * python runs in `/`, which always exists, so a spawn that finds nothing (ENOENT) means python3 is missing,
 * never that the session's directory went away; the edited path is absolute, so the directory changes
 * nothing python reads.
 */
async function pythonCheck($: EngineInterface, state: State, kind: 'yaml' | 'toml', path: string): Promise<string | undefined> {
  let r: ProcessRunResult
  try {
    r = await $.process.run(['python3', '-c', pythonCode(kind), path], { cwd: '/', timeoutMs: 10_000 })
  } catch (err) {
    return isSpawnMissing(errorText(err)) ? skipKind($, state, kind, errorText(err)) : notChecked($, state, kind, path, errorText(err))
  }
  if (r.exitCode === 0) return undefined
  const error = pythonError(r.stderr)
  if (isMissingTool(r.stderr)) return skipKind($, state, kind, error)
  return isUnparsed(r.stderr) ? notChecked($, state, kind, path, error) : error
}

/** Whether the file is no longer on disk; a path that could not be measured is not gone. */
async function isGone($: EngineInterface, path: string): Promise<boolean> {
  try {
    return !(await $.fs.exists(path))
  } catch {
    // The path was not measured: the finding is left as it stands.
    return false
  }
}

/** A file that could not be read: it proves nothing, so an open finding on it stays open. */
const UNREAD = 'unread'

/** The parse error of one file, undefined when it parses, or `UNREAD` when its text could not be read. */
async function checkFile($: EngineInterface, state: State, kind: Kind, path: string): Promise<string | undefined> {
  if (kind === 'yaml' || kind === 'toml') return pythonCheck($, state, kind, path)
  const text = await fileText($, state, path)
  if (text === undefined) return UNREAD
  if (kind === 'env') return envError(text)
  return jsonError(isJsonc(path) ? jsoncText(text, allowsTrailingComma(path)) : text)
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, shown: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({ consumer: CONSUMER, key: sectionKey(shown), title, lines, until: 'stream' })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Whether the file is a Helm chart's template, which Helm renders before anything reads it as configuration. */
async function isTemplate($: EngineInterface, path: string): Promise<boolean> {
  for (const chart of chartFiles(path)) if (await $.fs.exists(chart)) return true
  return false
}

/** Why a finding closed: the file parses, it is gone, or it turned out to be a Helm template. */
type Closing = 'parses' | 'gone' | 'template'

/** Says, once, why the finding closed, and drops it. */
async function closeOne($: EngineInterface, state: State, kind: Kind, shown: string, why: Closing): Promise<void> {
  state.open.delete(shown)
  try {
    await $.sidebar.clear({ consumer: CONSUMER, key: sectionKey(shown) })
  } catch {
    // The sidebar mod is not installed.
  }
  if (why === 'gone') await toPerson($, shown, 'config is gone', goneLines(shown), goneLog(shown))
  else if (why === 'template') await toPerson($, shown, 'config is a template', templateLines(shown), templateLog(shown))
  else await toPerson($, shown, 'config parses again', doneLines(shown), doneLog(kind, shown))
}

/**
 * Where an edited file lands: its directory resolved, with the name the tool gave. `/tmp/x/a.json` and
 * `/private/tmp/x/a.json` are then one file, shown against the root git answers with its real path, and a
 * link named `tsconfig.json` keeps the name its kind is read from. The path as given when the directory
 * cannot be resolved. The Edit and Write tools take absolute paths only, so the name follows a `/`, and
 * the directory keeps it, so a file at `/` asks for `/`, whose real path is the one that ends in `/`.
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

/** An open finding: the file that does not parse. Each opening writes a new object, which tells a later one apart. */
type Found = { path: string; kind: Kind }

/** A configuration file an edit touched: where it landed, its kind and the path it is shown by. */
type Edited = Found & { shown: string }

/** The file to check after an edit, or undefined when it is no configuration, a template, the mod is off or its kind is skipped. */
async function editedFile($: EngineInterface, state: State, given: string): Promise<Edited | undefined> {
  const kind = kindOf(given)
  if (kind === undefined) return undefined
  await readSettings($, state)
  if (!state.enabled) return undefined
  const path = await landedPath($, given)
  if (await isTemplate($, path)) return undefined
  const shown = shownPath(path, state.root ?? (await $.session.root()))
  // An open finding is measured again also while its kind is skipped: a python that is back can close it.
  return state.skipped.has(kind) && !state.open.has(shown) ? undefined : { path, kind, shown }
}

/** Checks the file an edit touched, and adds the note when it no longer parses. */
async function afterEdit($: EngineInterface, state: State, given: string, r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined || r.isError === true) return r
  const file = await editedFile($, state, given)
  if (file === undefined) return r
  const before = state.open.get(file.shown)
  const note = await recordCheck($, state, file, before, await checkFile($, state, file.kind, file.path))
  return note === undefined ? r : { ...r, context: [...(r.context ?? []), note] }
}

/**
 * Opens or closes the finding of the file an edit touched, by what its check said; the note for the model, when
 * one opened. It closes only the finding that stood before the check: a subagent's edit runs beside it, and what
 * that edit broke meanwhile is newer than this answer.
 */
async function recordCheck($: EngineInterface, state: State, { path, kind, shown }: Edited, before: Found | undefined, error: string | undefined): Promise<string | undefined> {
  // A mod turned off while python ran writes nothing about what it found.
  if (!state.enabled || error === UNREAD) return undefined
  if (error === undefined) {
    if (before !== undefined && state.open.get(shown) === before) await closeOne($, state, kind, shown, 'parses')
    return undefined
  }
  state.open.set(shown, { path, kind })
  // The note goes to the model, the line to the person: neither reads the other's channel.
  await toPerson($, shown, 'config does not parse', sidebarLines(shown, error), logText(kind, shown, error))
  return noteText(kind, shown, error)
}

/** Why the finding on this file closes now, or undefined when it stands. */
async function closingOf($: EngineInterface, state: State, kind: Kind, path: string): Promise<Closing | undefined> {
  if (await isGone($, path)) return 'gone'
  // The model may write a chart's templates before its Chart.yaml.
  if (await isTemplate($, path)) return 'template'
  return (await checkFile($, state, kind, path)) === undefined ? 'parses' : undefined
}

/**
 * Parses every open file again and closes the ones an edit fixed or a delete removed, so the gate never
 * holds a stale finding. A file that is there and cannot be read keeps its finding. A mod turned off while a
 * file is parsed stops there and closes nothing. A finding another edit wrote or closed meanwhile is left to it.
 */
async function recheckOpen($: EngineInterface, state: State): Promise<void> {
  for (const [shown, found] of [...state.open]) {
    const why = await closingOf($, state, found.kind, found.path)
    if (!state.enabled) return
    if (why !== undefined && state.open.get(shown) === found) await closeOne($, state, found.kind, shown, why)
  }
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

/** The open files a commit can hold, as they are shown. */
async function heldFiles($: EngineInterface, state: State): Promise<string[]> {
  const found = await Promise.all([...state.open].map(async ([shown, f]) => ((await isCommittable($, state, f.path)) ? [shown] : [])))
  return found.flat()
}

/**
 * The gate of the `deny` mode: every commit, push and merge waits until every open file parses again, whatever
 * files it holds. A file in no repository can be in no commit and stops none. There is no bypass.
 */
async function gate($: EngineInterface, state: State, command: string): Promise<string | undefined> {
  if (state.open.size === 0 || !isGuarded(command)) return undefined
  await readSettings($, state)
  if (!state.enabled || state.mode !== 'deny') return undefined
  await recheckOpen($, state)
  const files = await heldFiles($, state)
  // A mod turned off while the gate measured denies nothing.
  return state.enabled && files.length > 0 ? denyText(files) : undefined
}

/**
 * Measures the open files at a turn's end and owes the model a note for what is left. A store that cannot be
 * read leaves the files unmeasured, yet they stay open, so their note is still owed. A turn that ends while
 * the mod is off owes nothing.
 */
async function recheckNow($: EngineInterface, state: State): Promise<void> {
  try {
    await readSettings($, state)
    if (state.enabled) await recheckOpen($, state)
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
    $.command.register({ name: 'config-parse', description: 'JSON, YAML, TOML and .env files an edit broke: status, on, off, mode note | deny (config-parse)', argumentHint: '[on | off | mode note | mode deny]' }),
    readSettings($, state),
    // The directory the session started in: a reload runs the start again at the shell's directory, which a Bash
    // `cd` moved, in `e.cwd` and in `$.session.cwd()` alike.
    $.session.root().then(async start => {
      const shown = await shownRootOf($, start)
      state.root = shown.root
      gitFailed = shown.failed
    }),
  ])
  // A git that did not run is said once on its own line after the settings were read, so a mod that is off
  // says nothing (rule 1).
  if (gitFailed !== undefined) await logOnce($, state, 'repository root', gitFailed)
  const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(f => failureText(f.reason as { message?: string })).join('; '))
}

/**
 * The failure as the person reads it. The engine hands the same failure to the Edit hook bare and to the
 * Write hook behind a `HooksError: ` prefix; dropping it lets `logOnce` see one failure, not two.
 */
function failureText(error: { message?: string }): string {
  return bareError(error.message ?? 'it took too long')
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

async function setMode($: EngineInterface, state: State, arg: string): Promise<string> {
  const mode = modeOf(arg)
  if (mode === undefined) return 'mode expects note or deny'
  await $.store.set(MODE_KEY, mode)
  state.mode = mode
  return mode === 'deny'
    ? 'mode deny: git commit, push and merge stop while a file does not parse'
    : 'mode note: nothing is stopped, the finding reaches the model as a note'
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
  // Every word after `mode` is the mode, so `mode deny now` is no mode rather than deny.
  const [head = '', ...rest] = args.trim().split(/\s+/)
  if (head === 'mode') return setMode($, state, rest.join(' '))
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    return word === 'on' ? 'on: each edited JSON, YAML, TOML and .env file is parsed' : 'off: edited files are not parsed'
  }
  if (word !== '') return USAGE
  await readSettings($, state)
  const open = state.open.size === 0 ? 'no file is open' : `${[...state.open.keys()].join(' · ')} does not parse`
  return `${state.enabled ? 'on' : 'off'} · mode ${state.mode} · ${open}`
}

export const register: Register = on => {
  const state: State = { enabled: true, mode: 'note', open: new Map(), owed: false, skipped: new Set(), lastErrors: new Map() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await startSteps($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', `the session start step failed, ${failureText(next.error)}`, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'config-parse' }, async ($, e) => {
    const args = String(e.args ?? '')
    return { text: isRefused(args, e.origin.kind) ? NOT_YOURS_TEXT : await runCommand($, state, args) }
  })

  // An edit the tool made stands when its check fails; the person reads that it was not checked.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => afterEdit($, state, e.file_path, await next(e)))
    .catch(($, e, next) => goOn($, state, 'edit', `the edit was not checked: ${failureText(next.error)}`, () => next(e)))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => afterEdit($, state, e.file_path, await next(e)))
    .catch(($, e, next) => goOn($, state, 'edit', `the edit was not checked: ${failureText(next.error)}`, () => next(e)))

  /*
   * The turn's end parses every open file again and owes the model a note for what is left, because a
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
    const r = await next({ ...e, context: [...(e.context ?? []), openNote([...state.open.keys()])] })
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
}
