import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import {
  BACKUP,
  NO_WORK_TREE,
  appendTopic,
  buildPrompt,
  changeParts,
  changeText,
  clockText,
  contextText,
  errorParts,
  eventShort,
  fit,
  inspect,
  isProjectName,
  noChangeParts,
  parseReply,
  projectNameFrom,
  repairSections,
  repositoryName,
  skippedText,
  topicFiles,
  unansweredText,
  withoutTitle,
  type Part,
  type Reply,
  type TopicAppend,
} from './memory'

type Place = { project: string; dir: string }

/**
 * What the hooks share: the project and its memory directory once git named them, and the save queue:
 * one save runs at a time, and a turn that ends during it asks for one more.
 */
type State = {
  place?: Place
  running: boolean
  pending: boolean
  /** The lines the last save skipped, named to the next fork so it copies them exactly. */
  skipped: string[]
  /** The ops the last save refused, named to the next fork so it writes them in the documented shape. */
  refused: string[]
  /** The short form of the last event line, drawn faint under the state in the sidebar. */
  event?: string
  /** Whether the person sent a prompt since the last save was asked for. */
  personSpoke: boolean
  /** How many prompts the person typed over a running turn and no later turn was counted for yet. */
  queued: number
  /** Whether a main-loop tool ran since the last save was asked for; a subagent's tools do not count. */
  toolRan: boolean
  /** The state the transcript last got while the sidebar did not take it; '' when none since the pane took one or the transcript began. */
  logged: string
}

/** The state a conversation begins with; what the last save skipped or refused is about the file and stays. */
const NEW_CONVERSATION = { pending: false, personSpoke: false, queued: 0, toolRan: false, logged: '' }

/** The transcript begins again at every start but a compaction. */
const SAME_TRANSCRIPT = 'compact'

/**
 * The person's own input: Enter at the prompt (typed or queued), the bridge, an app that drives the
 * session through the SDK, or a Slack ping.
 */
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk', 'slack-ping'])

/**
 * Whether the turn that just ended gave the fork anything to read: a prompt the person sent, or a
 * main-loop tool. A turn a plugin or a background task's notification started, where the model only
 * answered in words, is skipped: the next save reads the whole conversation, that turn included.
 */
function worthSaving(state: State): boolean {
  const worth = state.personSpoke || state.toolRan
  // A prompt typed over a running turn is announced once, during that turn, and then mostly starts a turn
  // of its own, so the turn after this one counts as the person's too.
  state.personSpoke = state.queued > 0
  state.queued = Math.max(0, state.queued - 1)
  state.toolRan = false
  return worth
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Git's stdout in `cwd`, or "" when git says there is no work tree there or is not installed. A git that
 * gave no answer (cut at its limit on a busy machine) rejects: the folder's own name would then open
 * another project's memory.
 */
async function git($: EngineInterface, cwd: string, args: string[]): Promise<string> {
  const r = await $.process.run(['git', ...args], { cwd, timeoutMs: 10_000, env: { LC_ALL: 'C' } }).catch((err: unknown) => {
    if (message(err).includes('Executable not found')) return undefined
    throw err
  })
  if (r === undefined || NO_WORK_TREE.test(r.stderr)) return ''
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`)
  return r.stdout
}

/**
 * Names the project and its memory directory. Git is asked from `$.session.root()`, never from the
 * shell's directory: a Bash `cd` moves the shell, which would name another project's memory.
 */
async function locate($: EngineInterface): Promise<Place> {
  const home = await $.env.get('HOME')
  if (home === undefined || home === '') throw new Error('HOME is not set')
  const root = await $.session.root()
  const commonDir = await git($, root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  // A submodule's common dir names no repository, so its own top level does.
  const topLevel = repositoryName(commonDir) === '' ? await git($, root, ['rev-parse', '--show-toplevel']) : ''
  const project = projectNameFrom(commonDir, topLevel, root)
  if (!isProjectName(project)) throw new Error(`project name ${JSON.stringify(project)} is not a safe directory name`)
  return { project, dir: `${home}/.cli-tweaks/memory/${project}` }
}

/** The project, looked up once per session; a lookup that failed is tried again at the next load or save. */
async function placeOf($: EngineInterface, state: State): Promise<Place> {
  state.place ??= await locate($)
  return state.place
}

/** Returns the file's text, undefined when it does not exist; a read error rejects. */
async function readFile($: EngineInterface, path: string): Promise<string | undefined> {
  if (!(await $.fs.exists(path))) return undefined
  try {
    return await $.fs.read(path)
  } catch (err) {
    throw new Error(`cannot read ${path}: ${message(err)}`)
  }
}

/**
 * Writes a file whole: under a temporary name beside it, then renamed over it in one step, so a write that
 * fails leaves the old file, and another window never reads it empty or part written.
 */
async function writeWhole($: EngineInterface, path: string, text: string): Promise<void> {
  // The engine renames nothing over a link; a file the person keeps elsewhere is written through its link.
  if ((await $.fs.exists(path)) && (await $.fs.stat(path)).isLink) return $.fs.write(path, text)
  const temp = `${path}.${crypto.randomUUID()}.tmp`
  await $.fs.write(temp, text)
  try {
    await $.fs.rename(temp, path)
  } catch (err) {
    await $.fs.remove(temp).catch((left: unknown) => { throw new Error(`${message(err)}; ${temp} stayed: ${message(left)}`) })
    throw err
  }
}

const REPAIRED = `MEMORY.md: put into the four sections (old copy: ${BACKUP})`

/**
 * Returns MEMORY.md, first put into the template when it is not: the old file is kept as the backup, and
 * the caller says so with REPAIRED. The text is undefined when the file does not exist.
 */
async function templated($: EngineInterface, { project, dir }: Place): Promise<{ text?: string; isRepaired: boolean }> {
  const file = `${dir}/MEMORY.md`
  const current = await readFile($, file)
  if (current === undefined || inspect(current).inFormat) return { text: current, isRepaired: false }
  const text = repairSections(project, current)
  await writeWhole($, `${dir}/${BACKUP}`, current)
  await writeWhole($, file, text)
  return { text, isRepaired: true }
}

async function writeTopics($: EngineInterface, project: string, dir: string, topics: TopicAppend[]): Promise<void> {
  for (const t of topics) {
    const path = `${dir}/${t.file}`
    await writeWhole($, path, appendTopic(project, t.file, await readFile($, path), t.append))
  }
}

/** The section this mod owns in the shared sidebar. */
const SECTION = { consumer: 'memory-save', key: 'save' }

/**
 * How long a line of `classic.SessionStart` waits: a /resume or a /branch in the same window puts the new
 * transcript on the screen after that hook, and a line written before is gone.
 */
const NEW_TRANSCRIPT_MS = 1000

/**
 * Runs `work` on a timer, not in the hook's dispatch: an engine call still in flight when the dispatch
 * closes is aborted, and a timer holds the next prompt for nothing. Nobody awaits it, so it writes its
 * own failure.
 */
function later($: EngineInterface, ms: number, work: () => Promise<void>): void {
  $.clock.after(ms, () => void work().catch((err: unknown) => sayFailed($, `error: ${message(err)}`)))
}

/** The line of timed work that failed: a yellow stream entry, or the transcript line while the sidebar does not take it. */
async function sayFailed($: EngineInterface, text: string): Promise<void> {
  if (!(await toStream($, text, 'warn'))) $.ui.log(text)
}

/** Writes one line into the sidebar's stream; false while the pane is closed or its mod is not installed. */
async function toStream($: EngineInterface, text: string, kind?: 'warn'): Promise<boolean> {
  try {
    return await $.sidebar.set({ consumer: 'memory-save', key: 'event', title: 'MEMORY.md', lines: [{ text, kind }], until: 'stream' })
  } catch {
    return false
  }
}

/** Writes one event line, on the sidebar else in the transcript, and keeps its short form for the section's second line. */
async function logEvent($: EngineInterface, state: State, text: string): Promise<void> {
  state.event = eventShort(text)
  if (!(await toStream($, withoutTitle(text)))) $.ui.log(text)
}

/**
 * The save's state, on the shared sidebar while it is open, else in the transcript. The sidebar also
 * gets the last event line under the state, faint, because the state says where the save stands
 * and the event says what it did. The state comes in parts, each in its own colour, and the clock after
 * them is faint. A sidebar mod that is not installed answers the same as a closed one.
 *
 * `key` names the state (undefined for one that passes, like a save running); `hasEvent` says this
 * state's own event line is already written.
 */
async function report($: EngineInterface, state: State, head: Part[], key?: string, hasEvent = false): Promise<void> {
  const clock: Part = { text: ` · ${clockText(await $.clock.now())}`, kind: 'dim' }
  const parts = [...head, clock]
  const line = parts.map(p => p.text).join('')
  const lines = [{ text: line, parts }, ...(state.event === undefined ? [] : [{ text: state.event, kind: 'dim' as const }])]
  try {
    if (await $.sidebar.set({ ...SECTION, title: 'MEMORY.md', lines, until: 'session', order: 20 })) {
      state.logged = ''
      return
    }
  } catch {
    // The sidebar mod is not installed.
  }
  logChange($, state, line, key, hasEvent)
}

/** Writes the state into the transcript only when it differs from the state written there last. */
function logChange($: EngineInterface, state: State, line: string, key: string | undefined, hasEvent: boolean): void {
  if (key === undefined || key === state.logged) return
  state.logged = key
  if (!hasEvent) $.ui.log(line)
}

/** Takes the state down from the sidebar, because a save that is left to the next turn shows nothing. */
async function clearReport($: EngineInterface, state: State): Promise<void> {
  state.logged = ''
  try {
    await $.sidebar.clear(SECTION)
  } catch {
    // The sidebar mod is not installed.
  }
}

/** Where a reply that could not be read is kept, the last one only, so its cause can be seen. */
const FAILED_REPLY = 'memory-save.failed-reply.txt'

/**
 * Asks the fork what to remember and reads its answer. A reply that cannot be read is written to
 * FAILED_REPLY, and the error names its output tokens. Undefined when this save is left to a later turn.
 */
async function ask($: EngineInterface, state: State, project: string, dir: string, current: string | undefined): Promise<Reply | undefined> {
  const reply = await $.model.fork({ prompt: buildPrompt(project, dir, current, state.skipped, state.refused) })
  if (!reply.isAnswered) {
    if (reply.reason !== 'nothing-to-fork') throw new Error(unansweredText(reply))
    // No request was made: `claude -p` is already exiting, or a /clear left no conversation to read.
    $.ui.log('nothing to fork, so nothing was saved', { to: 'debug' })
    return undefined
  }
  const u = reply.usage
  $.ui.log(`fork usage: in ${u.input_tokens}, cache read ${u.cache_read_input_tokens}, out ${u.output_tokens}`, { to: 'debug' })
  const parsed = parseReply(reply.text)
  if (parsed.ok) return parsed.reply
  // A reply the parser cannot read is left to the next turn: the evidence is kept and the person reads
  // one transcript line, because a save the fork repeats every turn is no reason for an error state.
  await writeWhole($, `${dir}/${FAILED_REPLY}`, reply.text)
  await logEvent($, state, `MEMORY.md: this turn's reply was not read (${parsed.error}); ${u.output_tokens} output tokens, kept in ${FAILED_REPLY}`)
  return undefined
}

/** Reports a save that changed no file, naming the lines it skipped and the ops it refused. */
async function reportNoChange($: EngineInterface, state: State, skipped: string[], refused: string[]): Promise<void> {
  const parts = [skipped.length > 0 ? skippedText(skipped) : '', refused.length > 0 ? `refused: ${refused.join('; ')}` : ''].filter(p => p !== '')
  if (parts.length > 0) await logEvent($, state, `MEMORY.md: no change; ${parts.join('; ')}`)
  return report($, state, noChangeParts(skipped.length, refused.length), 'no change', parts.length > 0)
}

/** Asks the fork what to remember, then writes MEMORY.md and its topic files. */
async function save($: EngineInterface, state: State): Promise<void> {
  const place = await placeOf($, state)
  const { project, dir } = place
  const file = `${dir}/MEMORY.md`
  const { text: current, isRepaired } = await templated($, place)
  if (isRepaired) await logEvent($, state, REPAIRED)
  const reply = await ask($, state, project, dir, current)
  if (reply === undefined) return clearReport($, state)
  const result = fit(project, current, reply)
  if (!result.ok) throw new Error(result.error)
  if (!result.changed) {
    state.skipped = result.skipped
    state.refused = result.refused
    return reportNoChange($, state, result.skipped, result.refused)
  }
  state.skipped = result.changes.skipped
  state.refused = result.changes.refused
  if ((await readFile($, file)) !== current) throw new Error('not written: MEMORY.md changed during the save')
  await writeTopics($, project, dir, result.topics)
  await writeWhole($, file, result.text)
  await logEvent($, state, changeText(result.changes, result.topics))
  await report($, state, changeParts(result.changes, result.topics), 'changed', true)
}

/** Returns the session's memory context, or undefined when the project has no MEMORY.md. */
async function memoryContext($: EngineInterface, state: State): Promise<string | undefined> {
  const place = await placeOf($, state)
  const { project, dir } = place
  const { text: memory, isRepaired } = await templated($, place)
  if (isRepaired) later($, NEW_TRANSCRIPT_MS, () => logEvent($, state, REPAIRED))
  if (memory === undefined) return undefined
  // The list gives a link no kind of its own, so a topic file the person keeps elsewhere is told by isLink.
  const files = (await $.fs.list(dir)).filter(f => f.kind === 'file' || f.isLink).map(f => f.name)
  return contextText(project, dir, memory, topicFiles(files))
}

/** Reports an error as a state of its own, so a different error is written again. */
function reportError($: EngineInterface, state: State, text: string): Promise<void> {
  return report($, state, errorParts(text), `error ${text}`)
}

/** Adds the memory context to the classic SessionStart result; a failure is reported and adds nothing. */
async function withMemory<R extends { additionalContext?: string[] }>($: EngineInterface, state: State, r: R): Promise<R> {
  try {
    const text = await memoryContext($, state)
    return text === undefined ? r : { ...r, additionalContext: [...(r.additionalContext ?? []), text] }
  } catch (err) {
    later($, NEW_TRANSCRIPT_MS, () => reportError($, state, `memory not loaded: ${message(err)}`))
    return r
  }
}

/** Runs saves one at a time; a failed save reports its error and the queue goes on. */
async function drain($: EngineInterface, state: State): Promise<void> {
  if (state.running) {
    state.pending = true
    return
  }
  state.running = true
  try {
    do {
      state.pending = false
      // The fork runs in the background; the line says so until the result replaces it.
      await report($, state, [{ text: 'saving…', kind: 'dim' }])
      await save($, state).catch((err: unknown) => reportError($, state, message(err)))
    } while (state.pending)
  } finally {
    state.running = false
  }
}

export const register: Register = on => {
  const state: State = { running: false, skipped: [], refused: [], ...NEW_CONVERSATION }

  // The memory enters the context at startup, resume, /clear and compaction.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined) return r
    // A new transcript has none of the states the old one got, and none of the turns the old one still
    // had to save.
    if (e.source !== SAME_TRANSCRIPT) Object.assign(state, NEW_CONVERSATION)
    return withMemory($, state, r)
  })

  // Only the origin is read, never the prompt's text.
  on('prompt.submit', async (_, e, next) => {
    const r = await next(e)
    if (r.drop !== undefined || !PERSON.has(e.origin.kind)) return r
    state.personSpoke = true
    if (e.turnId !== undefined) state.queued++
    return r
  })

  // Only whether a main-loop tool ran is read, never its input or result.
  on('tool.call', async (_, e, next) => {
    if (e.agentId === undefined) state.toolRan = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || e.reason === 'error' || e.reason === 'refusal') return r
    if (!worthSaving(state)) return r
    later($, 0, () => drain($, state))
    return r
  })
}
