import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import { bareError, baseName, bodyOfFile, changedLog, changedNote, currentLog, isStale, rereadLog, rereadNote, rulePathsOf, sectionKey, skillDirOf, skillFileOf, skillFilesIn, statusText, withCurrent, type Line } from './restore'

const ENABLED_KEY = 'enabled'
const CONSUMER = 'context-restore'
const USAGE = 'expects nothing (the status), on or off'

/**
 * The on/off setting, the directory the session started in, the host's config directory, when the session
 * started (each undefined until a hook could read it), every rules file it read with the time it was last
 * written and its text, the rules files the session read that could not be read then, every file the main
 * loop's Read tool read with the time it was last written then, the last thing the mod did, and the last
 * failure line of each step.
 */
type State = { enabled: boolean; root?: string; config?: string; startedAt?: number; rules: Map<string, { at: number; text: string }>; pending: Set<string>; stashed: string[]; reads: Map<string, number>; last?: string; lastErrors: Map<string, string> }

const UNSEEN = 'a personal or plugin command and the global rules are not checked'

/**
 * Reads the on/off setting from the store, which every window shares, so a change made in another
 * window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
}

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/**
 * The on/off setting for a hook that acts on it, read from the store again: undefined when the store
 * cannot be read, said once. A read or a rules file is then still recorded, so a change after it is not
 * lost, and a call or a prompt changes nothing until the setting reads.
 */
async function settingOf($: EngineInterface, state: State): Promise<boolean | undefined> {
  try {
    return (await $.store.get(ENABLED_KEY)) !== false
  } catch (err) {
    logOnce($, state, 'setting', `the on/off setting was not read, so a read or a rules file is still recorded, and a call or a prompt changes nothing until it reads: ${errorText(err)}`)
    return undefined
  }
}

/**
 * Logs a step's line once until that step writes a different one, so a failure at every call writes one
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

/**
 * The directory the session started in, read at the first hook that needs it. A reload after a Bash cd
 * starts the session in the shell's directory, which this does not follow.
 */
async function rootDir($: EngineInterface, state: State): Promise<string | undefined> {
  if (state.root !== undefined) return state.root
  try {
    state.root = await $.session.root()
  } catch (err) {
    logOnce($, state, 'start directory', `the directory the session started in was not read, so a project or personal command is not checked: ${errorText(err)}`)
  }
  return state.root
}

/** The host's config directory: CLAUDE_CONFIG_DIR, else `$HOME/.claude`; an empty value counts as unset. */
async function readConfig($: EngineInterface): Promise<string | undefined> {
  const dir = await $.env.get('CLAUDE_CONFIG_DIR')
  if (dir !== undefined && dir !== '') return dir
  const home = await $.env.get('HOME')
  return home !== undefined && home !== '' ? `${home}/.claude` : undefined
}

/** The host's config directory, read at the first hook that needs it; never guessed when neither variable is set. */
async function configDir($: EngineInterface, state: State): Promise<string | undefined> {
  if (state.config !== undefined) return state.config
  try {
    const config = await readConfig($)
    if (config === undefined) logOnce($, state, 'config directory', `neither CLAUDE_CONFIG_DIR nor HOME is set, so ${UNSEEN}`)
    else state.config = config
  } catch (err) {
    logOnce($, state, 'config directory', `the config directory was not read, so ${UNSEEN}: ${errorText(err)}`)
  }
  return state.config
}

/** When the session started: the first time a hook could read the clock. */
async function startTime($: EngineInterface, state: State): Promise<number | undefined> {
  if (state.startedAt !== undefined) return state.startedAt
  try {
    state.startedAt = await $.clock.now()
  } catch (err) {
    logOnce($, state, 'start time', `the session start time was not read, so the session counts as started when it first reads: ${errorText(err)}`)
  }
  return state.startedAt
}

/**
 * The session start read without a line, for an off mod: the clock is still read so the true start is kept
 * for a later turn-on (it decides staleness of a file with an opaque placeholder), but off writes nothing,
 * so a clock that cannot be read leaves the start unset and the first read after turn-on sets it.
 */
async function startTimeQuiet($: EngineInterface, state: State): Promise<void> {
  if (state.startedAt !== undefined) return
  try {
    state.startedAt = await $.clock.now()
  } catch {
    // Off writes no line; the session counts as started when a hook first reads the clock after turn-on.
  }
}

/**
 * The on/off setting at the session start, read without a line on failure: an unreadable store counts as on,
 * so the places are warmed up and the command works, and the setting is read again (and its failure said)
 * at each hook that acts on it.
 */
async function startEnabled($: EngineInterface, state: State): Promise<boolean> {
  try {
    state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  } catch {
    state.enabled = true
  }
  return state.enabled
}

/** What the mod did, told to the person: the sidebar while it is open, else one transcript line. */
async function toPerson($: EngineInterface, state: State, line: Line): Promise<void> {
  state.last = line.text
  try {
    if (await $.sidebar.set({ consumer: CONSUMER, key: sectionKey(line.text), title: 'context restored', lines: [line], until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line.text)
}

/** The last write of a file, or undefined when it is not there. */
async function mtimeOf($: EngineInterface, path: string): Promise<number | undefined> {
  if (!(await $.fs.exists(path))) return undefined
  return (await $.fs.stat(path)).mtimeMs
}

/** The directories a plugin is installed in, from the host's install record. */
async function pluginDirs($: EngineInterface, config: string, plugin: string): Promise<string[]> {
  const record = `${config}/plugins/installed_plugins.json`
  if (!(await $.fs.exists(record))) return []
  const all = (JSON.parse(String(await $.fs.read(record))) as { plugins?: Record<string, { installPath?: unknown }[]> }).plugins ?? {}
  return Object.entries(all)
    .filter(([id]) => id.startsWith(`${plugin}@`))
    .flatMap(([, rows]) => rows.map(r => r.installPath).filter((p): p is string => typeof p === 'string'))
}

/** The first of the paths that is on disk. */
async function firstThere($: EngineInterface, paths: string[]): Promise<string | undefined> {
  for (const path of paths) if (await $.fs.exists(path)) return path
  return undefined
}

/**
 * The file a command came from: a plugin's `commands/<name>.md` for `<plugin>:<name>`, else the project's
 * or the person's `commands/<name>.md`. A built-in command has none, and so has a command whose place was
 * not read: a project file wins over a personal one, so the personal one counts only once the project's
 * is known to be absent.
 */
async function commandFileOf($: EngineInterface, state: State, name: string): Promise<string | undefined> {
  const colon = name.indexOf(':')
  if (colon > 0) {
    const config = await configDir($, state)
    if (config === undefined) return undefined
    return firstThere($, (await pluginDirs($, config, name.slice(0, colon))).map(dir => `${dir}/commands/${name.slice(colon + 1)}.md`))
  }
  const root = await rootDir($, state)
  if (root === undefined) return undefined
  const project = await firstThere($, [`${root}/.claude/commands/${name}.md`])
  if (project !== undefined) return project
  const config = await configDir($, state)
  return config === undefined ? undefined : firstThere($, [`${config}/commands/${name}.md`])
}

/** A file's text as the engine hands it to the model. */
async function readBody($: EngineInterface, path: string): Promise<string> {
  const text = String(await $.fs.read(path))
  return path.endsWith('/SKILL.md') ? bodyOfFile(text, path.slice(0, -'/SKILL.md'.length)) : bodyOfFile(text)
}

/**
 * The file of a skill or command and its current text, when the engine's own text of the call is an older
 * copy it loaded at the start, else undefined. A skill names its directory, a command is looked up.
 */
async function staleFile($: EngineInterface, state: State, name: string, engineText: string): Promise<{ path: string; body: string } | undefined> {
  const path = skillFileOf(engineText) ?? (await commandFileOf($, state, name))
  if (path === undefined) return undefined
  const at = await mtimeOf($, path)
  if (at === undefined) return undefined
  // A file read back from a placeholder the engine filled counts as changed only after a known start.
  const startedAt = await startTime($, state)
  const body = await readBody($, path)
  return isStale(engineText, body, startedAt !== undefined && at > startedAt) ? { path, body } : undefined
}

/**
 * The files of a skill's directory the main loop read and that were written since, relative to the directory.
 * A file read again takes a new time, so it is named until the model reads it again.
 */
async function changedSinceRead($: EngineInterface, state: State, dir: string): Promise<string[]> {
  const out: string[] = []
  for (const file of skillFilesIn(state.reads.keys(), dir)) {
    const at = await mtimeOf($, `${dir}/${file}`)
    if (at !== undefined && at !== state.reads.get(`${dir}/${file}`)) out.push(file)
  }
  return out
}

/** A skill's text with the note to read its changed files again, or the text unchanged when none changed. */
async function withRereadNote($: EngineInterface, state: State, skill: string, text: string): Promise<string> {
  const dir = skillDirOf(text)
  const files = dir === undefined ? [] : await changedSinceRead($, state, dir)
  if (files.length === 0) return text
  await toPerson($, state, rereadLog(skill, files))
  return `${text.trimEnd()}\n\n${rereadNote(files)}`
}

/**
 * The text one skill or command call should carry: the call's text as the hooks beneath left it, the file's
 * current text after it when the engine's own text (`engineText`) is older, then the note on changed files
 * the model read. The engine's text decides, because a plugin beneath adds to the call's text what no file holds.
 */
async function callText($: EngineInterface, state: State, skill: string, engineText: string, text: string): Promise<string> {
  const stale = await staleFile($, state, skill, engineText)
  if (stale !== undefined) await toPerson($, state, currentLog(skill))
  return withRereadNote($, state, skill, stale === undefined ? text : withCurrent(text, stale.body, stale.path))
}

/** Records a file the main loop's Read tool read, with the time it was last written. */
async function recordRead($: EngineInterface, state: State, path: string): Promise<void> {
  const at = await mtimeOf($, path)
  if (at === undefined) state.reads.delete(path)
  else state.reads.set(path, at)
}

/**
 * Records the rules files, the global CLAUDE.md and the files it links that the session read, with the
 * time each was last written and its text.
 */
async function recordRules($: EngineInterface, state: State, text: string): Promise<void> {
  const config = await configDir($, state)
  // Without the config directory only the rules files are known; the text waits for the global ones.
  if (config === undefined) state.stashed.push(text)
  for (const path of rulePathsOf(text, config ?? '')) await recordRule($, state, path)
}

/**
 * Records the global files of the attachments read before the config directory was known, once it is. A file
 * recorded or waiting already keeps what it has. The texts are dropped once read, also when a file fails,
 * because a failed file waits on its own.
 */
async function recordStashed($: EngineInterface, state: State): Promise<void> {
  if (state.stashed.length === 0) return
  const config = await configDir($, state)
  if (config === undefined) return
  const texts = state.stashed
  state.stashed = []
  for (const text of texts) {
    for (const path of rulePathsOf(text, config)) {
      if (!state.rules.has(path) && !state.pending.has(path)) await recordRule($, state, path)
    }
  }
}

/**
 * Records one rules file with its last write and its text. One that cannot be read waits and is read at the
 * next prompt, with the text it has then; one that is gone is not watched. Each file's failure is said once.
 * A file already recorded keeps its record: each prompt reads it again (`changedRules`), so its change since
 * that record still reaches the model, and its failure is said there.
 */
async function recordRule($: EngineInterface, state: State, path: string): Promise<void> {
  try {
    const at = await mtimeOf($, path)
    state.pending.delete(path)
    if (at !== undefined) state.rules.set(path, { at, text: String(await $.fs.read(path)) })
  } catch (err) {
    if (state.rules.has(path)) return
    state.pending.add(path)
    logOnce($, state, `rules ${path}`, `${path} was not read, so a change to it is noticed only once it reads: ${errorText(err)}`)
  }
}

/** Reads again the rules files the session read that could not be read then. */
async function recordPending($: EngineInterface, state: State): Promise<void> {
  for (const path of [...state.pending]) await recordRule($, state, path)
}

/** One rules file that changed on disk: its label, its path, the time it was last written and its new text. */
type Change = { label: string; path: string; at: number; text: string }

/**
 * One rules file's change since the session read it. Its record keeps the old time and text until the prompt
 * that carries it entered (`recordChanges`), so a prompt that fails or is dropped leaves it owed. A file
 * written again with the same text (an editor's save, a checkout) takes its new time at once and sends
 * nothing, because its whole text would reach the model for no change (measured: a touched CLAUDE.md sent
 * 21 KB).
 */
async function changedRule($: EngineInterface, state: State, path: string, seen: { at: number; text: string }): Promise<Change | undefined> {
  const at = await mtimeOf($, path)
  if (at === undefined || at === seen.at) return undefined
  const text = String(await $.fs.read(path))
  if (text !== seen.text) return { label: baseName(path), path, at, text }
  state.rules.set(path, { at, text })
  return undefined
}

/**
 * The rules files whose text changed on disk. Each file is read on its own: one that cannot be read keeps
 * its old record, so the next prompt tries it again, and the others still go. Each file's failure is said
 * once.
 */
async function changedRules($: EngineInterface, state: State): Promise<Change[]> {
  const out: Change[] = []
  for (const [path, seen] of state.rules) {
    try {
      const change = await changedRule($, state, path, seen)
      if (change !== undefined) out.push(change)
    } catch (err) {
      logOnce($, state, `rules ${path}`, `${path} was not read, so the model keeps its earlier text of it: ${errorText(err)}`)
    }
  }
  return out
}

/** Records the new time and text of the rules files a prompt that entered carried. */
function recordChanges(state: State, changes: readonly Change[]): void {
  for (const c of changes) state.rules.set(c.path, { at: c.at, text: c.text })
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  state.enabled = on
  await $.store.set(ENABLED_KEY, on)
  return on ? 'on: a call of a changed skill or command gets its current text, and a changed rules file reaches the model' : 'off: the engine\'s text stays as it is'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  if (word === 'on' || word === 'off') return setEnabled($, state, word === 'on')
  if (word !== '') return USAGE
  await readSettings($, state)
  return statusText(state.enabled, state.rules.size, state.last)
}

export const register: Register = on => {
  const state: State = { enabled: true, rules: new Map(), pending: new Set(), stashed: [], reads: new Map(), lastErrors: new Map() }

  // The command comes first, so a place read that fails or runs out of time leaves it registered; each place
  // is read here and again at the first hook that needs it, and the setting at each hook that acts on it. Off
  // reads only the clock, silently, so it keeps the true session start for a later turn-on and writes nothing.
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'context-restore', description: 'The current text of a changed skill, command or rules file: status, on, off (context-restore)', argumentHint: '[on | off]', immediate: true })
    if (await startEnabled($, state)) {
      await startTime($, state)
      await rootDir($, state)
      await configDir($, state)
    } else {
      await startTimeQuiet($, state)
    }
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', next, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'context-restore' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  // The engine loads each skill and command once and hands that copy at every call, also after its file changed.
  on('skill.prompt', async ($, e, next) => {
    const r = await next(e)
    if ((await settingOf($, state)) !== true) return r
    await startTime($, state)
    try {
      const text = await callText($, state, e.skill, e.text, r.text)
      return text === r.text ? r : { ...r, text }
    } catch (err) {
      logOnce($, state, `skill ${e.skill}`, `the file of ${e.skill} was not read, so the call keeps the engine's text: ${errorText(err)}`)
      return r
    }
  })

  // A subagent's reads live in its own context, so only the main loop's count.
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || r.deny !== undefined || r.isError === true) return r
    if ((await settingOf($, state)) === false) return r
    await startTime($, state)
    try {
      await recordRead($, state, e.file_path)
    } catch (err) {
      logOnce($, state, `read ${e.file_path}`, `the write time of ${e.file_path} was not read, so a change to it is not noticed: ${errorText(err)}`)
    }
    return r
  }).catch(($, e, next) => goOn($, state, 'read', next, () => next(e)))

  on('prompt.attachment', { type: 'instructions' }, async ($, e, next) => {
    if ((await settingOf($, state)) !== false) {
      await startTime($, state)
      await recordRules($, state, e.text)
    }
    return next(e)
  })

  // The notes go to the model alone; the person reads one line naming the files. Both count as sent only once
  // the prompt entered: a prompt that fails or is dropped beneath leaves them owed to the next one.
  on('prompt.submit', async ($, e, next) => {
    const setting = await settingOf($, state)
    // Off anchors nothing; on (or an unread setting) anchors the session start, also on a prompt with nothing recorded.
    if (setting !== false) await startTime($, state)
    // No rules file was recorded or waits to be, so there is nothing to compare.
    if (state.rules.size === 0 && state.pending.size === 0 && state.stashed.length === 0) return next(e)
    if (setting !== false) {
      await recordPending($, state)
      await recordStashed($, state)
    }
    if (setting !== true) return next(e)
    const changes = await changedRules($, state)
    if (changes.length === 0) return next(e)
    const r = await next({ ...e, context: [...(e.context ?? []), ...changes.map(c => changedNote(c.label, c.path, c.text))] })
    if (r.drop !== undefined) return r
    recordChanges(state, changes)
    await toPerson($, state, changedLog(changes.map(c => c.label)))
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', next, () => next(e)))

  // A /clear, a resume and a fork each begin a new conversation in the same process, so the reads of the one
  // before no longer sit in the model's context and its last line belongs to it: both are dropped, whatever
  // the setting says, so an off-then-on across the boundary cannot bring them back. The rules it watches stay,
  // because the engine re-attaches the instructions, which re-baselines them. A compaction continues the same
  // conversation, so it keeps everything. The reset cannot throw, so a failure beneath goes on as it came.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.source === 'clear' || e.source === 'resume' || e.source === 'fork') {
      state.reads.clear()
      state.last = undefined
    }
    return next(e)
  })
}
