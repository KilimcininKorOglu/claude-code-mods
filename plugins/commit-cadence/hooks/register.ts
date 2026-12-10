import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import { bareError, doneLines, doneText, logText, noteText, openKey, openOf, pathsOf, sectionKey, sidebarLines, statusText } from './cadence'

const ENABLED_KEY = 'enabled'

const USAGE = 'expects nothing (the status), on or off'

/** The consumer this mod writes into the shared sidebar as. */
const CONSUMER = 'commit-cadence'

/**
 * The on/off setting, the directory the session started in, the paths last reported, whether the model
 * still owes a note for them, the sidebar keys of the red entries written since the tree was last clean,
 * the last failure line written for each step, whether the start directory and its stored finding are
 * read, and the read in flight.
 */
type State = {
  enabled: boolean; root: string; open: string[]; owed: boolean; keys: Set<string>; lastErrors: Map<string, string>
  loaded: boolean; loading?: Promise<void>
}

/**
 * Logs a step's line once until that step writes a different one, so a failure at every turn writes one
 * line per step, also while two steps fail in turn.
 */
function logOnce($: EngineInterface, state: State, step: string, text: string): void {
  if (text !== state.lastErrors.get(step)) $.ui.log(text)
  state.lastErrors.set(step, text)
}

/** A hook failure as one line: what was thrown, or the time limit when nothing was. */
function failureText(error: { message?: string }): string {
  return error.message === undefined ? 'it took too long' : bareError(error.message)
}

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/**
 * The `.catch` of a hook: a step of the mod's own that failed lets the event go on as it would without the
 * mod, with one line; a failure beneath the mod reaches the caller as it came, with none, because the
 * replay rejects again before the line is written.
 */
async function goOn<R>($: EngineInterface, state: State, step: string, failure: { error: { message?: string }; called: boolean }, replay: () => Promise<R>): Promise<R> {
  if (!failure.called) {
    logOnce($, state, step, `the ${step} step failed, ${failureText(failure.error)}`)
    return replay()
  }
  const r = await replay()
  logOnce($, state, step, `the ${step} step failed, ${failureText(failure.error)}`)
  return r
}

/** Forgets the reported paths and the note they owe, so a tree measured after `on` is reported again. */
function forgetOpen(state: State): void {
  state.open = []
  state.owed = false
}

/**
 * Reads the on/off setting from the store, which every window shares, so a change made in another
 * window applies here at the next hook that acts on it. A mod turned off there forgets its paths here
 * too, as `off` does, in the store as well, so a module loaded later does not take them back. The store
 * forgets them first and the setting changes here only then, so a write the store refuses is tried again
 * at the next hook.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const enabled = (await $.store.get(ENABLED_KEY)) !== false
  if (enabled || !state.enabled || state.open.length === 0) {
    state.enabled = enabled
    return
  }
  await mergeStoredKeys($, state)
  await saveOpen($, state.root, [], state.keys)
  forgetOpen(state)
  state.enabled = false
}

/** The finding the person reads: the sidebar while it is open, else one transcript line. */
async function toPerson($: EngineInterface, key: string, lines: { text: string; kind: 'error' | 'ok' }[], line: string): Promise<void> {
  try {
    if (await $.sidebar.set({ consumer: CONSUMER, key, title: 'uncommitted work', lines, until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the red entries of a tree that went clean, so a pane restore does not bring them back. */
async function dropEntries($: EngineInterface, state: State): Promise<void> {
  for (const key of state.keys) {
    try {
      await $.sidebar.clear({ consumer: CONSUMER, key })
    } catch {
      // The sidebar mod is not installed.
    }
  }
  state.keys.clear()
}

/**
 * Adds the keys of the red entries the store holds now to this window's, so a write keeps the keys another
 * window of the same repository drew after this one read the finding. The paths stay this window's: every
 * window measures the same tree. Each writer calls it before it changes anything, so a read that fails
 * leaves the window as it was.
 */
async function mergeStoredKeys($: EngineInterface, state: State): Promise<void> {
  const open = openOf(await $.store.get(openKey(state.root)))
  for (const key of open?.keys ?? []) state.keys.add(key)
}

/**
 * Keeps the open finding in `$.store`, so a module loaded again (`/reload-plugins`, an update, a restart)
 * still closes the red entries the one before it wrote. After `off` the paths are gone but the keys stay,
 * so the first clean tree after `on` still clears what was drawn. Every writer runs `mergeStoredKeys` first,
 * so the write keeps the keys another window stored. It takes the values it writes, so a caller can write
 * before it changes the window and a write the store refuses leaves the window as it was.
 */
async function saveOpen($: EngineInterface, root: string, paths: string[], keys: Iterable<string>): Promise<void> {
  const list = [...new Set(keys)]
  if (paths.length === 0 && list.length === 0) await $.store.delete(openKey(root))
  else await $.store.set(openKey(root), { paths, keys: list })
}

/**
 * Reads the start directory and the open finding an earlier module or session of this repository left,
 * once. A hook that comes while the read is in flight waits for that same read, so a later read cannot put
 * back a finding a turn measured in between; a read that failed is tried again by the next hook. The note
 * of a stored finding was already owed once.
 */
async function loadStored($: EngineInterface, state: State): Promise<void> {
  if (state.loaded) return
  state.loading ??= readStored($, state).finally(() => { state.loading = undefined })
  await state.loading
}

async function readStored($: EngineInterface, state: State): Promise<void> {
  const root = await $.session.root()
  const open = openOf(await $.store.get(openKey(root)))
  state.root = root
  if (open !== undefined) {
    state.open = open.paths
    for (const key of open.keys) state.keys.add(key)
  }
  state.loaded = true
}

/**
 * Whether the start directory and its stored finding are read. Until they are, a hook measures nothing and
 * writes nothing, so a store key is never named after an unread root and a finding is never written over
 * one that was not read; the failure is said once.
 */
async function isLoaded($: EngineInterface, state: State): Promise<boolean> {
  try {
    await loadStored($, state)
    return true
  } catch (err) {
    logOnce($, state, 'load', `the start directory or its stored finding was not read, ${errorText(err)}; the next turn or command reads them again`)
    return false
  }
}

/** The uncommitted paths of the session's repository, or undefined when it is not one. */
async function readTree($: EngineInterface, state: State): Promise<string[] | undefined> {
  try {
    const r = await $.process.run(['git', 'status', '--porcelain=v1', '-z'], { cwd: state.root })
    return r.exitCode === 0 ? pathsOf(r.stdout) : undefined
  } catch {
    // git is missing, or the directory is not a repository.
    return undefined
  }
}

/** Whether two lists of paths name the same files, so an unchanged tree is reported once. */
function isSame(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((p, i) => p === b[i])
}

/**
 * Measures the tree at the turn's end. A tree that is dirty is reported once per set of paths, so a
 * long stretch of edits does not repeat the line; a tree that went clean closes the finding.
 */
async function afterTurn($: EngineInterface, state: State): Promise<void> {
  const paths = await readTree($, state)
  if (paths === undefined) return
  await mergeStoredKeys($, state)
  if (paths.length === 0) {
    // Red entries an `off` left behind are cleared too, although no paths stand.
    if (state.open.length === 0 && state.keys.size === 0) return
    state.open = []
    state.owed = false
    await dropEntries($, state)
    await saveOpen($, state.root, state.open, state.keys)
    await toPerson($, sectionKey('clean'), doneLines(), doneText())
    return
  }
  if (isSame(state.open, paths)) return
  const key = sectionKey(`dirty-${paths.length}`)
  // The store is written first: a write it refuses leaves the window as it was, so the next turn measures
  // the same tree as new and reports it, and no note or red entry goes out for a finding the store lacks.
  await saveOpen($, state.root, paths, [...state.keys, key])
  state.open = paths
  state.owed = true
  state.keys.add(key)
  await toPerson($, key, sidebarLines(paths), logText(paths))
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  if (!on) await mergeStoredKeys($, state)
  // The finding is forgotten before the setting is stored: a forget the store refuses leaves the mod on with
  // its finding, and a setting it refuses leaves the mod on with nothing reported, so the next turn reports again.
  // The window takes the setting only once the store holds it, so an off in another window still forgets here.
  if (!on) {
    await saveOpen($, state.root, [], state.keys)
    forgetOpen(state)
  }
  await $.store.set(ENABLED_KEY, on)
  state.enabled = on
  return on ? 'on: the tree is measured at the end of each turn' : 'off: the tree is not measured'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const arg = args.trim()
  if (arg !== '' && arg !== 'status' && arg !== 'on' && arg !== 'off') return USAGE
  // A command reaches the person, so a read that fails fails the command, and nothing is written.
  await loadStored($, state)
  if (arg === 'on' || arg === 'off') return setEnabled($, state, arg === 'on')
  await readSettings($, state)
  return statusText(state.enabled, await readTree($, state))
}

export const register: Register = on => {
  const state: State = { enabled: true, root: '', open: [], owed: false, keys: new Set(), lastErrors: new Map(), loaded: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    // The command comes before every read, so a start directory or a store that cannot be read leaves it in place.
    await $.command.register({
      name: 'commit-cadence',
      description: 'What the working tree holds uncommitted: status, on, off (commit-cadence)',
      argumentHint: '[on | off]',
      immediate: true,
    })
    // The stored finding comes before the setting, so a mod that is off forgets its paths and keeps the keys
    // of its red entries; a setting read before it would leave paths read later unforgotten.
    if (await isLoaded($, state)) await readSettings($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', next, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'commit-cadence' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    // A subagent's turn is its own loop's; only the main loop's end is the person's moment to commit.
    if (e.agentId !== undefined) return r
    if (!(await isLoaded($, state))) return r
    await readSettings($, state)
    if (state.enabled) await afterTurn($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'turn end', next, () => next(e)))

  // The note rides the next prompt, so the model reads it before it starts the next piece of work.
  on('prompt.submit', async ($, e, next) => {
    if (!state.owed || state.open.length === 0) return next(e)
    await readSettings($, state)
    if (!state.enabled) return next(e)
    const r = await next({ ...e, context: [...(e.context ?? []), noteText(state.open)] })
    // Only a prompt that went through carried the note: one that failed beneath leaves it owed.
    state.owed = false
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', next, () => next(e)))
}
