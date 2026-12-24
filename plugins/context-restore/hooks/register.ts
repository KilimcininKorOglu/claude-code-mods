import type {} from '../types/sidebar'
import type { EngineInterface, Register, SkillPromptInput, ToolCallResult } from 'claude-code'
import { argumentNames, bareError, baseName, bodyOfFile, changedLog, changedNote, currentLog, isStale, rereadLog, rereadNote, rulePathsOf, sectionKey, skillDirOf, skillFilesIn, statusText, withCurrent, type Line } from './restore'

const ENABLED_KEY = 'enabled'
const CONSUMER = 'context-restore'
const USAGE = 'expects nothing (the status), on or off'

/**
 * The host's config directory (undefined until a hook could read it), every rules file the session read with
 * the time it was last written and its text, the rules files that could not be read then, the attachments
 * read before the config directory was known, the rules files the engine loaded on demand, whether the other
 * records wait to be read anew (`renewRules`), every file the main loop's Read tool read with the time it was
 * last written then, the last thing the mod did, and the last failure line of each step.
 */
type State = { isOff: boolean; config?: string; rules: Map<string, { at: number; text: string }>; pending: Set<string>; stashed: string[]; onDemand: Set<string>; renew: boolean; reads: Map<string, number>; last?: string; lastErrors: Map<string, string> }

const UNSEEN = 'the global rules are not checked'

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/**
 * The on/off setting for a hook that acts on it, read from the store again, which every window shares:
 * undefined when the store cannot be read, said once. A read or a rules file is then still recorded, so a
 * change after it is not lost, and a call or a prompt changes nothing until the setting reads. A mod that was
 * off at the last read stays off and says nothing.
 */
async function settingOf($: EngineInterface, state: State): Promise<boolean | undefined> {
  try {
    state.isOff = (await $.store.get(ENABLED_KEY)) === false
    return !state.isOff
  } catch (err) {
    if (state.isOff) return false
    await logOnce($, state, 'setting', `the on/off setting was not read, so a read or a rules file is still recorded, and a call or a prompt changes nothing until it reads: ${errorText(err)}`)
    return undefined
  }
}

/** One line the person reads: an entry in the sidebar's stream while it is open, else one transcript line. */
async function toStream($: EngineInterface, key: string, title: string, line: Line): Promise<void> {
  try {
    if (await $.sidebar.set({ consumer: CONSUMER, key, title, lines: [line], until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed; the transcript takes the line.
  }
  $.ui.log(line.text)
}

/**
 * Writes a step's line once until that step writes a different one, so a failure at every call writes one
 * line per step, also while two steps fail in turn.
 */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (text === state.lastErrors.get(step)) return
  state.lastErrors.set(step, text)
  await toStream($, 'failed', 'a step failed', { text, kind: 'warn' })
}

/** Says a step that failed, or that ran out of time when nothing was thrown; an off mod says nothing. */
async function tellFailure($: EngineInterface, state: State, step: string, error: { message?: string }): Promise<void> {
  if ((await settingOf($, state)) === false) return
  await logOnce($, state, step, `the ${step} step failed, ${error.message === undefined ? 'it took too long' : bareError(error.message)}`)
}

/**
 * The `.catch` of a hook: a step of the mod's own that failed lets the event go on as it would without the
 * mod, with one line; a failure beneath the mod reaches the caller as it came, with none, because the
 * replay rejects again before the line is written.
 */
async function goOn<R>($: EngineInterface, state: State, step: string, failure: { error: { message?: string }; called: boolean }, replay: () => Promise<R>): Promise<R> {
  if (!failure.called) {
    await tellFailure($, state, step, failure.error)
    return replay()
  }
  const r = await replay()
  await tellFailure($, state, step, failure.error)
  return r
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
    if (config === undefined) await logOnce($, state, 'config directory', `neither CLAUDE_CONFIG_DIR nor HOME is set, so ${UNSEEN}`)
    else state.config = config
  } catch (err) {
    await logOnce($, state, 'config directory', `the config directory was not read, so ${UNSEEN}: ${errorText(err)}`)
  }
  return state.config
}

/** What the mod did, told to the person and kept for the status. */
async function toPerson($: EngineInterface, state: State, line: Line): Promise<void> {
  state.last = line.text
  await toStream($, sectionKey(line.text), 'context restored', line)
}

/** The last write of a file, or undefined when it is not there. */
async function mtimeOf($: EngineInterface, path: string): Promise<number | undefined> {
  if (!(await $.fs.exists(path))) return undefined
  return (await $.fs.stat(path)).mtimeMs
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
 * The call's text with the current text of its file after it when the engine's own text of the call (`e.text`)
 * is an older copy, else the text as it came. The engine names the file; a built-in command has none. The
 * engine's text decides, because a plugin beneath adds to the call's text what no file holds.
 */
async function withFileText($: EngineInterface, state: State, e: SkillPromptInput, text: string): Promise<string> {
  if (e.path === undefined || !(await $.fs.exists(e.path))) return text
  const names = argumentNames(e.frontmatter['arguments'])
  const body = bodyOfFile(String(await $.fs.read(e.path)), e.text)
  if (!isStale(e.text, body, names)) return text
  await toPerson($, state, currentLog(e.skill))
  return withCurrent(text, body, e.path, names)
}

/**
 * Records a file the main loop's Read tool read, with the time it was last written. The model's own Edit or
 * Write of a file it read is no change it does not know of, so that takes the new time too (`isKnown`).
 */
async function recordRead($: EngineInterface, state: State, e: { file_path: string; agentId?: string }, r: ToolCallResult, isKnown: boolean): Promise<void> {
  // A subagent's reads live in its own context, so only the main loop's count.
  if (e.agentId !== undefined || r.deny !== undefined || r.isError === true) return
  if (isKnown && !state.reads.has(e.file_path)) return
  if ((await settingOf($, state)) === false) return
  try {
    const at = await mtimeOf($, e.file_path)
    if (at === undefined) state.reads.delete(e.file_path)
    else state.reads.set(e.file_path, at)
  } catch (err) {
    await logOnce($, state, `read ${e.file_path}`, `the write time of ${e.file_path} was not read, so a change to it is not noticed: ${errorText(err)}`)
  }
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
    await logOnce($, state, `rules ${path}`, `${path} was not read, so a change to it is noticed only once it reads: ${errorText(err)}`)
  }
}

/** Reads again the rules files the session read that could not be read then. */
async function recordPending($: EngineInterface, state: State): Promise<void> {
  for (const path of [...state.pending]) await recordRule($, state, path)
}

/**
 * Takes the files as they are now as what the model has, at the first prompt after a resume or a compaction,
 * because the engine itself sends each rules file that changed until then with that prompt. It does not send
 * one it loaded on demand again (measured), so that one's change stays owed.
 */
async function renewRules($: EngineInterface, state: State): Promise<void> {
  if (!state.renew) return
  state.renew = false
  for (const path of [...state.rules.keys()].filter(p => !state.onDemand.has(p))) await recordRule($, state, path)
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
      await logOnce($, state, `rules ${path}`, `${path} was not read, so the model keeps its earlier text of it: ${errorText(err)}`)
    }
  }
  return out
}

/** Records the new time and text of the rules files a prompt that entered carried. */
function recordChanges(state: State, changes: readonly Change[]): void {
  for (const c of changes) state.rules.set(c.path, { at: c.at, text: c.text })
}

/**
 * What a new conversation in the same process keeps. The reads and the last line belong to the one before,
 * so a `/clear`, a resume and a fork drop them; a compaction goes on with the same conversation. A fork keeps
 * every rule as it is, because the engine sends none with it (measured), so a change before it stays owed.
 */
function newConversation(state: State, source: string): void {
  state.renew = source === 'resume' || source === 'compact'
  if (source === 'compact') return
  state.reads.clear()
  state.last = undefined
  if (source !== 'fork') dropRules(state, source === 'clear')
}

/**
 * Drops the rules files the conversation before loaded on demand, which the one resumed may never have
 * loaded, or every rules file (`all`), because the engine sends every other one again after a `/clear`.
 */
function dropRules(state: State, all: boolean): void {
  for (const path of all ? [...state.rules.keys(), ...state.pending] : state.onDemand) {
    state.rules.delete(path)
    state.pending.delete(path)
  }
  state.onDemand.clear()
  if (all) state.stashed = []
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  await $.store.set(ENABLED_KEY, on)
  state.isOff = !on
  return on ? 'on: a call of a changed skill or command gets its current text, and a changed rules file reaches the model' : 'off: the engine\'s text stays as it is'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  if (word === 'on' || word === 'off') return setEnabled($, state, word === 'on')
  if (word !== '') return USAGE
  return statusText((await $.store.get(ENABLED_KEY)) !== false, state.rules.size, state.last)
}

export const register: Register = on => {
  const state: State = { isOff: false, rules: new Map(), pending: new Set(), stashed: [], onDemand: new Set(), renew: false, reads: new Map(), lastErrors: new Map() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'context-restore', description: 'The current text of a changed skill, command or rules file: status, on, off (context-restore)', argumentHint: '[on | off]', immediate: true })
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', next, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'context-restore' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  // The engine loads a changed file again by itself, a few seconds after the write; a call before that gets the old text.
  on('skill.prompt', async ($, e, next) => {
    const r = await next(e)
    if ((await settingOf($, state)) !== true) return r
    try {
      const text = await withRereadNote($, state, e.skill, await withFileText($, state, e, r.text))
      return text === r.text ? r : { ...r, text }
    } catch (err) {
      await logOnce($, state, `skill ${e.skill}`, `the file of ${e.skill} was not read, so the call keeps the engine's text: ${errorText(err)}`)
      return r
    }
  })

  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const r = await next(e)
    await recordRead($, state, e, r, false)
    return r
  }).catch(($, e, next) => goOn($, state, 'read', next, () => next(e)))

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const r = await next(e)
    await recordRead($, state, e, r, true)
    return r
  }).catch(($, e, next) => goOn($, state, 'edit', next, () => next(e)))

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const r = await next(e)
    await recordRead($, state, e, r, true)
    return r
  }).catch(($, e, next) => goOn($, state, 'write', next, () => next(e)))

  // `nested_memory` is a rules file with `paths:`, loaded once a file it names is read. A subagent's attachment
  // says nothing of what the main loop has, so it leaves the records alone.
  on('prompt.attachment', { type: /^(?:instructions|nested_memory)$/ }, async ($, e, next) => {
    if (e.agentId === undefined && (await settingOf($, state)) !== false) {
      // What the engine sent just now is what the model has, so a change after it counts again.
      if (e.type === 'instructions') state.renew = false
      else for (const path of rulePathsOf(e.text, '')) state.onDemand.add(path)
      await recordRules($, state, e.text)
    }
    return next(e)
  })

  // The notes go to the model alone; the person reads one line naming the files. Both count as sent only once
  // the prompt entered: a prompt that fails or is dropped beneath leaves them owed to the next one.
  on('prompt.submit', async ($, e, next) => {
    const setting = await settingOf($, state)
    // No rules file was recorded or waits to be, so there is nothing to compare.
    if (setting === false || (state.rules.size === 0 && state.pending.size === 0 && state.stashed.length === 0)) return next(e)
    await renewRules($, state)
    await recordPending($, state)
    await recordStashed($, state)
    if (setting !== true) return next(e)
    const changes = await changedRules($, state)
    if (changes.length === 0) return next(e)
    const r = await next({ ...e, context: [...(e.context ?? []), ...changes.map(c => changedNote(c.label, c.path, c.text))] })
    if (r.drop !== undefined) return r
    recordChanges(state, changes)
    await toPerson($, state, changedLog(changes.map(c => c.label)))
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', next, () => next(e)))

  // Nothing is read or logged here: on an in-process resume the transcript is replaced after this hook, so a
  // line written now would be lost.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.source !== 'startup') newConversation(state, e.source)
    return next(e)
  })
}
