import type {} from '../types/sidebar'
import type { EngineInterface, ProcessRunResult, Register, ToolCallResult } from 'claude-code'
import { denyText, doneLines, doneLog, envError, goneLines, goneLog, isCommit, isGuarded, isJsonc, isMissingTool, isNarrowable, isSpawnMissing, jsoncText, jsonError, kindOf, logText, modeOf, noteText, openNote, pythonCode, pythonError, sectionKey, shownPath, sidebarLines, type Kind, type Line, type Mode } from './parse'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const CONSUMER = 'config-parse'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/**
 * The on/off setting, the mode, the files whose finding still stands (by the path shown, each with the
 * path it lands at (`landedPath`) and its kind), whether the model is owed a note for them, the kinds this
 * machine cannot parse, the last failure line of each step (`logOnce`), and the root read once at the
 * session's start (`shownRootOf`). A path is shown against that root, not against `$.session.cwd()`,
 * because a Bash `cd` moves the session's directory.
 */
type State = { enabled: boolean; mode: Mode; open: Map<string, { path: string; kind: Kind }>; owed: boolean; skipped: Set<Kind>; lastErrors: Map<string, string>; root?: string }

/**
 * Writes a failure line only when it differs from the last one of the same step, so a failure that repeats
 * at every edit and every turn's end is said once, and a new one is said at once. Each file is its own
 * step, so one file's failure never hides another's.
 */
function logOnce($: EngineInterface, state: State, step: string, text: string): void {
  if (text !== state.lastErrors.get(step)) $.ui.log(text)
  state.lastErrors.set(step, text)
}

/**
 * The git repository the session started in, so a file in a sibling directory of a session opened in a
 * subdirectory still reads short; the session's own directory where git does not answer.
 */
async function shownRootOf($: EngineInterface, cwd: string): Promise<string> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd })
    const root = top.stdout.trim()
    return top.exitCode === 0 && root !== '' ? root : cwd
  } catch {
    // No git here, or the command did not run: paths are shown against the session's directory.
    return cwd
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
  return err instanceof Error ? err.message : String(err)
}

/** The file's text after the edit, or undefined when it cannot be read; the failure is said once per file. */
async function fileText($: EngineInterface, state: State, path: string): Promise<string | undefined> {
  try {
    return await $.fs.read(path)
  } catch (err) {
    logOnce($, state, `read ${path}`, `the edited file ${path} was not read: ${errorText(err)}`)
    return undefined
  }
}

/** Leaves a kind this machine cannot parse unchecked for the session, and says why once. */
function skipKind($: EngineInterface, state: State, kind: 'yaml' | 'toml', reason: string): undefined {
  state.skipped.add(kind)
  $.ui.log(`${kind.toUpperCase()} files are not checked on this machine: ${reason}`)
  return undefined
}

/**
 * The parse error python found, or undefined when the file parses or this machine cannot parse the kind.
 * python runs in `/`, which always exists, so a spawn that finds nothing (ENOENT) means python3 is missing,
 * never that the session's directory went away; the edited path is absolute, so the directory changes
 * nothing python reads.
 */
async function pythonCheck($: EngineInterface, state: State, kind: 'yaml' | 'toml', path: string): Promise<string | undefined> {
  if (state.skipped.has(kind)) return undefined
  let r: ProcessRunResult
  try {
    r = await $.process.run(['python3', '-c', pythonCode(kind), path], { cwd: '/', timeoutMs: 10_000 })
  } catch (err) {
    if (isSpawnMissing(errorText(err))) return skipKind($, state, kind, errorText(err))
    // python3 that did not finish in time is no parse result: the file reads as unread, so the edit and the gate go on.
    logOnce($, state, `python ${path}`, `${kind.toUpperCase()} file ${path} was not checked: ${errorText(err)}`)
    return UNREAD
  }
  if (r.exitCode === 0) return undefined
  if (!isMissingTool(r.stderr)) return pythonError(r.stderr)
  return skipKind($, state, kind, pythonError(r.stderr))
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
  return jsonError(isJsonc(path) ? jsoncText(text) : text)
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

/** Says, once, why the finding closed (the file parses, or it is gone), and drops it. */
async function closeOne($: EngineInterface, state: State, kind: Kind, shown: string, gone = false): Promise<void> {
  state.open.delete(shown)
  try {
    await $.sidebar.clear({ consumer: CONSUMER, key: sectionKey(shown) })
  } catch {
    // The sidebar mod is not installed.
  }
  if (gone) await toPerson($, shown, 'config is gone', goneLines(shown), goneLog(shown))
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

/** Checks the file an edit touched, and adds the note when it no longer parses. */
async function afterEdit($: EngineInterface, state: State, given: string, r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined || r.isError === true) return r
  const kind = kindOf(given)
  if (kind === undefined) return r
  await readSettings($, state)
  if (!state.enabled) return r
  const path = await landedPath($, given)
  const shown = shownPath(path, state.root ?? (await $.session.cwd()))
  const error = await checkFile($, state, kind, path)
  if (error === UNREAD) return r
  if (error === undefined) {
    if (state.open.has(shown)) await closeOne($, state, kind, shown)
    return r
  }
  state.open.set(shown, { path, kind })
  // The note goes to the model, the line to the person: neither reads the other's channel.
  await toPerson($, shown, 'config does not parse', sidebarLines(shown, error), logText(kind, shown, error))
  return { ...r, context: [...(r.context ?? []), noteText(kind, shown, error)] }
}

/**
 * Parses every open file again and closes the ones an edit fixed or a delete removed, so the gate never
 * holds a stale finding. A file that is there and cannot be read keeps its finding.
 */
async function recheckOpen($: EngineInterface, state: State): Promise<void> {
  for (const [shown, { path, kind }] of [...state.open]) {
    if (await isGone($, path)) {
      await closeOne($, state, kind, shown, true)
      continue
    }
    const error = await checkFile($, state, kind, path)
    if (error === undefined) await closeOne($, state, kind, shown)
  }
}

/** git's answer to a path outside the repository, with exit 128 as every fatal error; `LC_ALL=C` keeps it in English. */
const OUTSIDE = " is outside repository at '"

/**
 * Whether the index of the repository at `cwd` holds `path`, or undefined when git did not say. git resolves
 * the path itself, so a link such as `/tmp` to `/private/tmp` still matches; `--literal-pathspecs` keeps a
 * `[`, `*` or `?` in the name from matching another file. A path outside the repository is not in its index.
 */
async function isStaged($: EngineInterface, cwd: string, path: string): Promise<boolean | undefined> {
  const r = await $.process.run(['git', '--literal-pathspecs', 'diff', '--cached', '--name-only', '-z', '--', path], { cwd, env: { LC_ALL: 'C' } })
  if (r.exitCode === 0) return r.stdout !== ''
  return r.stderr.includes(OUTSIDE) ? false : undefined
}

/**
 * The open files this commit holds, by absolute path, or undefined when git did not answer. Read before the
 * command runs and where the session is now, because the commit records the index of the repository a Bash
 * `cd` moved it to.
 */
async function stagedPaths($: EngineInterface, state: State): Promise<Set<string> | undefined> {
  try {
    const cwd = await $.session.cwd()
    const staged = new Set<string>()
    for (const { path } of state.open.values()) {
      const held = await isStaged($, cwd, path)
      if (held === undefined) return undefined
      if (held) staged.add(path)
    }
    return staged
  } catch {
    // The directory is gone, or git did not run: the findings are not narrowed.
    return undefined
  }
}

/**
 * The findings this command answers for. A `git commit` answers for its own files alone, so a finding of
 * a file the commit does not hold lets it run. A `push` or a `merge` holds no index to read, so every
 * finding stands there.
 */
async function scopeOf($: EngineInterface, state: State, command: string): Promise<string[]> {
  const all = [...state.open]
  if (!isCommit(command) || !isNarrowable(command)) return all.map(([shown]) => shown)
  const staged = await stagedPaths($, state)
  if (staged === undefined) return all.map(([shown]) => shown)
  return all.filter(([, open]) => staged.has(open.path)).map(([shown]) => shown)
}

/**
 * Whether a guarded command waits when the gate itself failed: by the settings the last read left,
 * because the failure may be the store, and an unmeasured gate must not let the command run. The catch
 * is reached only with `next` uncalled, so the command is guarded and a finding is open: the gate passes
 * every other command on through `next`, and every step after a finding closes either is caught or is
 * `$.ui.log`, which never throws into the hook.
 */
function failsClosed(state: State): boolean {
  return state.enabled && state.mode === 'deny'
}

/**
 * The failure as the person reads it. The engine hands the same failure to the Edit hook bare and to the
 * Write hook behind a `HooksError: ` prefix; dropping it lets `logOnce` see one failure, not two.
 */
function failureText(error: { message?: string }): string {
  return (error.message ?? 'it took too long').replace(/^HooksError: /, '')
}

/**
 * A failed Edit or Write hook's `.catch`: the edit stands and the person reads that it was not checked, once
 * until the check fails another way. Both hooks call `next` first, so a tool that failed on its own rejects
 * the replay again, and that rejection reaches the caller as it came, with no line from the mod.
 */
async function uncheckedEdit<R>($: EngineInterface, state: State, error: { message?: string }, replay: () => Promise<R>): Promise<R> {
  const r = await replay()
  logOnce($, state, 'edit', `the edit was not checked: ${failureText(error)}`)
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

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const [first = '', second = ''] = args.trim().split(/\s+/)
  if (first === 'mode') return setMode($, state, second)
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
    await $.command.register({ name: 'config-parse', description: 'JSON, YAML, TOML and .env files an edit broke: status, on, off, mode note | deny (config-parse)', argumentHint: '[on | off | mode note | mode deny]' })
    await readSettings($, state)
    state.root = await shownRootOf($, await $.session.cwd())
    return r
  })

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'config-parse' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  // An edit the tool made stands when its check fails; the person reads that it was not checked.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => afterEdit($, state, e.file_path, await next(e)))
    .catch(($, e, next) => uncheckedEdit($, state, next.error, () => next(e)))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => afterEdit($, state, e.file_path, await next(e)))
    .catch(($, e, next) => uncheckedEdit($, state, next.error, () => next(e)))

  /*
   * The turn's end parses every open file again and owes the model a note for what is left, because a
   * finding it did not close would otherwise stand in the pane and reach it never again.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    await readSettings($, state)
    if (!state.enabled) return r
    await recheckOpen($, state)
    state.owed = state.open.size > 0
    return r
  })

  // The note goes to the model alone; the person reads the pane, which carries the same finding.
  on('prompt.submit', async (_, e, next) => {
    if (!state.owed || state.open.size === 0) return next(e)
    state.owed = false
    return next({ ...e, context: [...(e.context ?? []), openNote([...state.open.keys()])] })
  })

  /*
   * The gate: in deny mode a commit, push or merge waits until every open file parses again. A commit
   * answers for its own files alone, so an unrelated file's finding does not stop it. The engine skips a
   * failed hook and runs the command, so a failed gate answers in its `.catch`: closed in deny mode.
   */
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (state.open.size === 0 || !isGuarded(e.command)) return next(e)
    await readSettings($, state)
    if (!state.enabled || state.mode !== 'deny') return next(e)
    await recheckOpen($, state)
    if (state.open.size === 0) return next(e)
    const scoped = await scopeOf($, state, e.command)
    if (scoped.length === 0) {
      $.ui.log(`${state.open.size} file(s) still do not parse, and this command holds none of them`)
      return next(e)
    }
    return { deny: denyText(scoped) }
  }).catch((_, e, next) => {
    if (next.called || !failsClosed(state)) return next(e)
    return { deny: `stopped: the gate could not measure the open files (${failureText(next.error)}). Run the command again; there is no way around this gate.` }
  })
}
