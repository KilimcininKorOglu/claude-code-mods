import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import {
  BACKUP,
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
  skippedText,
  topicFiles,
  unansweredText,
  type Part,
  type Reply,
  type TopicAppend,
} from './memory'

/**
 * What the hooks share: the project and its memory directory, the promise that
 * resolves them, why they could not be resolved, and the save queue: one save
 * runs at a time, and a turn that ends during it asks for one more.
 */
type State = {
  project?: string
  dir?: string
  error?: string
  located?: Promise<void>
  running: boolean
  pending: boolean
  /** The lines the last save skipped, named to the next fork so it copies them exactly. */
  skipped: string[]
  /** The ops the last save refused, named to the next fork so it writes them in the documented shape. */
  refused: string[]
  /** The short form of the last transcript line, drawn faint under the state in the sidebar. */
  event?: string
  /** Whether the person sent a prompt since the last save was asked for. */
  personSpoke: boolean
  /** Whether a main-loop tool ran since the last save was asked for; a subagent's tools do not count. */
  toolRan: boolean
  /** The state the transcript last got while the sidebar did not take it; '' when none since the pane took one or the transcript began. */
  logged: string
}

/** The transcript begins again at every start but a compaction. */
const SAME_TRANSCRIPT = 'compact'

/** The person's own input: Enter at the prompt (typed or queued) or the bridge. */
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge'])

/**
 * Whether the turn that just ended gave the fork anything to read: a prompt the person sent, or a
 * main-loop tool. A turn a plugin or a background task's notification started, where the model only
 * answered in words, is skipped: the next save reads the whole conversation, that turn included.
 */
function worthSaving(state: State): boolean {
  const worth = state.personSpoke || state.toolRan
  state.personSpoke = false
  state.toolRan = false
  return worth
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Returns git's stdout in `cwd`, or "" when git fails, because a directory outside a repository is a normal case. */
async function git($: EngineInterface, cwd: string, args: string[]): Promise<string> {
  try {
    const r = await $.process.run(['git', ...args], { cwd, timeoutMs: 3000 })
    return r.exitCode === 0 ? r.stdout : ''
  } catch (err) {
    $.ui.log(`git ${args.join(' ')} did not run: ${message(err)}`, { to: 'debug' })
    return ''
  }
}

/**
 * Resolves the project name and its memory directory once per session. Git is asked from
 * `$.session.root()`, never from the shell's directory: a Bash `cd` moves the shell, and a reload
 * runs the session start again there, which would name another project's memory.
 */
async function locate($: EngineInterface, state: State): Promise<void> {
  const home = await $.env.get('HOME')
  if (home === undefined || home === '') {
    state.error = 'HOME is not set'
    return
  }
  const root = await $.session.root()
  const commonDir = await git($, root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const topLevel = commonDir === '' ? await git($, root, ['rev-parse', '--show-toplevel']) : ''
  const project = projectNameFrom(commonDir, topLevel, root)
  if (!isProjectName(project)) {
    state.error = `project name ${JSON.stringify(project)} is not a safe directory name`
    return
  }
  state.project = project
  state.dir = `${home}/.cli-tweaks/memory/${project}`
}

/**
 * Starts the project lookup once. `classic.SessionStart` runs inside the
 * `next(e)` of `session.start`, so both hooks share the one lookup.
 */
function ensureLocated($: EngineInterface, state: State): Promise<void> {
  state.located ??= locate($, state)
  return state.located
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
 * Returns MEMORY.md, first put into the template when it is not: the old file
 * is kept as the backup and one line in the transcript says so. Undefined when
 * the file does not exist.
 */
async function templated($: EngineInterface, state: State, project: string, dir: string): Promise<string | undefined> {
  const file = `${dir}/MEMORY.md`
  const current = await readFile($, file)
  if (current === undefined || inspect(current).inFormat) return current
  const repaired = repairSections(project, current)
  await $.fs.write(`${dir}/${BACKUP}`, current)
  await $.fs.write(file, repaired)
  logEvent($, state, `MEMORY.md: put into the four sections (old copy: ${BACKUP})`)
  return repaired
}

async function writeTopics($: EngineInterface, project: string, dir: string, topics: TopicAppend[]): Promise<void> {
  for (const t of topics) {
    const path = `${dir}/${t.file}`
    await $.fs.write(path, appendTopic(project, t.file, await readFile($, path), t.append))
  }
}

/** The section this mod owns in the shared sidebar. */
const SECTION = { consumer: 'memory-save', key: 'save' }

/** Writes one transcript line and keeps its short form for the sidebar's second line. */
function logEvent($: EngineInterface, state: State, text: string): void {
  $.ui.log(text)
  state.event = eventShort(text)
}

/**
 * The save's state, on the shared sidebar while it is open, else in the transcript. The sidebar also
 * gets the last transcript line under the state, faint, because the state says where the save stands
 * and the event says what it did. The state comes in parts, each in its own colour, and the clock after
 * them is faint. A sidebar mod that is not installed answers the same as a closed one.
 *
 * `key` names the state (undefined for one that passes, like a save running); `hasEvent` says the
 * transcript already got this state's own event line.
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
 * Asks the fork what to remember and reads its answer. A reply that cannot be
 * read is written to FAILED_REPLY, and the error names its output tokens.
 */
async function ask($: EngineInterface, state: State, project: string, dir: string, current: string | undefined): Promise<Reply | undefined> {
  const reply = await $.model.fork({ prompt: buildPrompt(project, dir, current, state.skipped, state.refused) })
  if (!reply.isAnswered) throw new Error(unansweredText(reply))
  const u = reply.usage
  $.ui.log(`fork usage: in ${u.input_tokens}, cache read ${u.cache_read_input_tokens}, out ${u.output_tokens}`, { to: 'debug' })
  const parsed = parseReply(reply.text)
  if (parsed.ok) return parsed.reply
  // A reply the parser cannot read is left to the next turn: the evidence is kept and the person reads
  // one transcript line, because a save the fork repeats every turn is no reason for an error state.
  await $.fs.write(`${dir}/${FAILED_REPLY}`, reply.text)
  logEvent($, state, `MEMORY.md: this turn's reply was not read (${parsed.error}); ${u.output_tokens} output tokens, kept in ${FAILED_REPLY}`)
  return undefined
}

/** Reports a save that changed no file, naming the lines it skipped and the ops it refused. */
async function reportNoChange($: EngineInterface, state: State, skipped: string[], refused: string[]): Promise<void> {
  const parts = [skipped.length > 0 ? skippedText(skipped) : '', refused.length > 0 ? `refused: ${refused.join('; ')}` : ''].filter(p => p !== '')
  if (parts.length > 0) logEvent($, state, `MEMORY.md: no change; ${parts.join('; ')}`)
  return report($, state, noChangeParts(skipped.length, refused.length), 'no change', parts.length > 0)
}

/** Asks the fork what to remember, then writes MEMORY.md and its topic files. */
async function save($: EngineInterface, state: State): Promise<void> {
  await state.located
  const { project, dir } = state
  if (project === undefined || dir === undefined) throw new Error(state.error ?? 'the project is not resolved yet')
  const file = `${dir}/MEMORY.md`
  const current = await templated($, state, project, dir)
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
  await $.fs.write(file, result.text)
  logEvent($, state, changeText(result.changes, result.topics))
  await report($, state, changeParts(result.changes, result.topics), 'changed', true)
}

/** Returns the session's memory context, or undefined when the project has no MEMORY.md. */
async function memoryContext($: EngineInterface, state: State): Promise<string | undefined> {
  const { project, dir } = state
  if (project === undefined || dir === undefined) throw new Error(state.error ?? 'the project is not resolved')
  const memory = await templated($, state, project, dir)
  if (memory === undefined) return undefined
  const files = (await $.fs.list(dir)).filter(f => f.kind === 'file').map(f => f.name)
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
    await reportError($, state, `memory not loaded: ${message(err)}`)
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
  const state: State = { running: false, pending: false, skipped: [], refused: [], personSpoke: false, toolRan: false, logged: '' }

  on('session.start', async ($, e, next) => {
    // A new start (a reload, an enable) looks the project up again.
    state.located = locate($, state)
    const r = await next(e)
    await state.located
    return r
  })

  // The memory enters the context at startup, resume, /clear and compaction.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined) return r
    // A new transcript has none of the states the old one got.
    if (e.source !== SAME_TRANSCRIPT) state.logged = ''
    await ensureLocated($, state)
    return withMemory($, state, r)
  })

  // Only the origin is read, never the prompt's text.
  on('prompt.submit', async (_, e, next) => {
    const kind = (e.origin as { kind?: string } | undefined)?.kind
    if (kind !== undefined && PERSON.has(kind)) state.personSpoke = true
    return next(e)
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
    // The save runs on a timer, not in the turn's dispatch: since 2.1.288 an engine call still in
    // flight when the dispatch closes is aborted. A timer outlives the dispatch and still holds the
    // next prompt for nothing.
    $.clock.after(0, () => void drain($, state))
    return r
  })
}
