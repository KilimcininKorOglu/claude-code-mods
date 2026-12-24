import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallInput, ToolCallResult } from 'claude-code'
import { BUILTIN_RULES } from './builtin-rules'
import { withEnv, withFlags } from './command'
import { rulesOf, type Rule } from './dsl'
import { catFailure, correctionsOf, discoverText, finish, learnFile, learnText, scan, scannerOf, unreadText, type BashCall } from './history'
import { cutLine, type FilterResult } from './filters/common'
import { dayOf, gainFileName, gainReport, linesOfRecords, recordsOf, staleGainFiles, type GainRecord } from './gain'
import { failureOf, isAborted, isStopped, joined, persistedPathOf, planFor, replaces, runFilter, StoppedCall, type Plan } from './pipeline'
import { PLAYWRIGHT_TOOL, resultWithoutEcho } from './playwright'
import { costText } from './pricing'
import { fullOutputLine, hashOf, isCut, needsFile, sha256Of, staleFiles } from './recall'
import { AWARENESS, USAGE, bareError, filtersText, flagNote, isExcluded, patternError, sessionLine, sessionText, statusText, tokensOf } from './text'

const ENABLED_KEY = 'enabled'
const EXCLUDES_KEY = 'excludes'
/** The SHA-256 each trusted project rule file had when the person trusted it, by path. */
const TRUSTED_KEY = 'trusted'

/** The longest list of a rule file's mistakes, because a cloned repository's file may hold any number. */
const MISTAKES_SHOWN = 1000

/** Keys of a Bash record that point at the engine's own copy of the unfiltered output. */
const PERSISTED_KEYS = ['persistedOutputPath', 'persistedOutputSize', 'rawOutputPath'] as const

/** The session's gain, the settings, and the directory the full-output files go in. */
type State = {
  enabled: boolean
  excludes: string[]
  calls: number
  rawChars: number
  shownChars: number
  dir?: string
  /** The last failure line written for each step, so the same one is logged once. */
  lastErrors: Map<string, string>
  /** The person's rule files: the project's first, then the global one. */
  files: RuleFile[]
  trusted: Record<string, string>
  /** Where the saving records go, this session's id and project, and its records so far. */
  gain?: Gain
  records: GainRecord[]
  /** Whether this session's gain files were read, so a record may be written over them. */
  seeded: boolean
  /** The read of the gain files in flight, which a second caller waits for instead of reading again. */
  seeding?: Promise<void>
  places?: Places
  /** The read of the places in flight, which a second caller waits for instead of reading again. */
  locating?: Promise<Located>
  /** Moves on when another conversation begins, so a call started before it is not counted in the new one. */
  epoch: number
  /** Whether the transcript has the gain line of this conversation, written while the sidebar did not take it. */
  told: boolean
  /** True when this conversation started while the mod was off, so the model has not read the note yet. */
  noteOwed?: boolean
}

/**
 * One Bash call the mod filters: whether the person's Escape threw it away, and what it changed so far, so
 * a call cut after it wrote something takes back exactly its own share.
 */
type Call = {
  stopped: () => boolean
  /** The conversation the command was started in, as `State.epoch` counted it. */
  epoch: number
  /** The full-output file this call made; one that was there before stays. */
  full?: string
  record?: GainRecord
  counted?: { raw: number; shown: number }
}

/** The places the mod reads and writes: the repository the session runs in, and the config directory. */
type Places = { repo: string; config: string; home: string }

type Gain = { dir: string; sessionId: string; project: string }

/** The places and the saving records, both known once the project root, HOME and the session id were read. */
type Located = { places: Places; gain: Gain }

/** The line said while the project root, HOME or the session id cannot be read. */
const UNREAD_PLACES = 'the project, HOME or session id was not read, so only the built-in filters run and no saving is recorded'

/** One `filters.json` file as last read: its rules, and the hash trust is checked against. */
type RuleFile = {
  path: string
  shown: string
  source: 'project' | 'global'
  mtimeMs?: number
  hash?: string
  rules: Rule[]
  /** The hash of the content the untrusted notice was last written for. */
  told?: string
}

/** The output of one call as the model would read it, and where the engine kept it whole. */
type Output = { text: string; exitCode: number; isError: boolean; persisted?: string }

type BashRecord = { stdout: string; stderr: string; interrupted: boolean; isImage?: boolean; backgroundTaskId?: string; persistedOutputPath?: string }

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/**
 * One line the person reads: a yellow entry in the shared sidebar's stream while it is open, else the
 * transcript line. An off mod writes a line only beside the answer to the person's own command, so the
 * transcript that holds the answer holds it too.
 */
async function toPerson($: EngineInterface, state: State, key: string, title: string, text: string): Promise<void> {
  try {
    if (state.enabled && (await $.sidebar.set({ consumer: 'bash-diet', key, title, lines: [{ text, kind: 'warn' }], until: 'stream' }))) return
  } catch {
    // The sidebar mod is not installed; the transcript takes the line.
  }
  $.ui.log(text)
}

/**
 * Writes a step's line once until that step writes a different one, so a failure at every call writes one
 * line per step, also while two steps fail in the same call or in turn. Called itself, it writes while the
 * mod is off too: only for a step of the person's own command or of the `off` itself.
 */
async function sayOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (text === state.lastErrors.get(step)) return
  state.lastErrors.set(step, text)
  await toPerson($, state, 'failed', 'a step failed', text)
}

/** `sayOnce` for a step no command asked for, which an off mod keeps to itself. */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (state.enabled) await sayOnce($, state, step, text)
}

/** Writes a failure once until that step fails another way; the call's own result is never lost to it. */
async function report($: EngineInterface, state: State, what: string, err: unknown): Promise<void> {
  await logOnce($, state, what, `${what}: ${errorText(err)}`)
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
    await logOnce($, state, step, `the ${step} step failed, ${failureText(failure.error)}`)
    return replay()
  }
  const r = await replay()
  await logOnce($, state, step, `the ${step} step failed, ${failureText(failure.error)}`)
  return r
}

/**
 * Whether a failed `$` call was cut by the person's Escape: the call was thrown away, or the engine ended
 * the message with `: aborted`, also inside a write whose temporary file could not be removed after it.
 */
function wasCut(err: unknown, call?: Call): boolean {
  if (call?.stopped() === true || isAborted(errorText(err))) return true
  return err instanceof AggregateError && err.errors.some(e => isAborted(errorText(e)))
}

/** Whether the call's conversation was left, as when a background subagent's command ends after a `/clear`. */
const isLeft = (state: State, call: Call): boolean => call.epoch !== state.epoch

/** Throws StoppedCall when the person's Escape threw the call away, so nothing more is written for it. */
function goOnUnlessStopped(call: Call): void {
  if (call.stopped()) throw new StoppedCall()
}

/**
 * The session's gain in the shared sidebar while the mod is on. Where the pane does not take it, the
 * transcript gets the line once, at the first saving: the numbers grow with nearly every command, so a line
 * for each would bury the conversation. `/clear`, a resume, a fork and an off and on begin it again.
 */
async function showGain($: EngineInterface, state: State, call?: Call): Promise<void> {
  if (!state.enabled) return
  try {
    const taken = await $.sidebar.set({
      consumer: 'bash-diet',
      key: 'session',
      title: 'Bash output',
      lines: [sessionLine(state.calls, state.rawChars, state.shownChars)],
      until: 'session',
      order: 22,
    })
    if (taken) return
  } catch (err) {
    // A draw the person's Escape cut belongs to a call that is taken back; any other failure means the
    // sidebar mod is not installed, and the transcript carries the gain.
    if (call !== undefined && wasCut(err, call)) throw new StoppedCall()
  }
  if (state.told || state.calls === 0) return
  // A transcript line cannot be taken back, so a call the person threw away writes none.
  if (call !== undefined) goOnUnlessStopped(call)
  state.told = true
  $.ui.log(sessionText(state.calls, state.rawChars, state.shownChars))
}

/** Clears the section and forgets the transcript line, so the gain is written again once the mod is on. */
async function hideGain($: EngineInterface, state: State): Promise<void> {
  state.told = false
  try {
    await $.sidebar.clear({ consumer: 'bash-diet', key: 'session' })
  } catch (err) {
    // A missing `$.sidebar` (the sidebar mod is not installed) has no section to clear.
    if (err instanceof TypeError) return
    await sayOnce($, state, 'clear', `the saving section was not cleared: ${errorText(err)}`)
  }
}

/** Takes the on/off value; a change clears the section or draws it again, as `/bash-diet on` and `off` do. */
async function applyEnabled($: EngineInterface, state: State, enabled: boolean): Promise<void> {
  const was = state.enabled
  state.enabled = enabled
  if (was === enabled) return
  if (enabled) await showGain($, state)
  else await hideGain($, state)
}

/** Conversations that start with another session id, whose counts and records begin again. */
const NEW_CONVERSATION: readonly string[] = ['clear', 'resume', 'fork']

/**
 * How long after a new conversation's start its gain is drawn. A resume and a fork in the same window put
 * the new transcript on the screen after the start hooks, and drop a line written before that.
 */
const NEW_TRANSCRIPT_MS = 1000

/**
 * Begins the counts again for the conversation `sessionId`: the saving records are kept per session id, and a
 * count carried over would mix two conversations. A compaction keeps the id and its counts. The id is the
 * event's, because $.session.id() still answers the conversation left behind on a resume and a fork.
 */
async function followSession($: EngineInterface, state: State, sessionId: string): Promise<void> {
  state.epoch += 1
  // A read of the records of the conversation left behind ends first, so what it adds is dropped below.
  await state.seeding
  Object.assign(state, { calls: 0, rawChars: 0, shownChars: 0, records: [], seeded: false, told: false })
  if (state.gain !== undefined) state.gain = { ...state.gain, sessionId }
  if (!state.enabled) return
  await seedGain($, state)
  // Nothing awaits the draw, and it rejects only for a call the person cut, which this is not.
  $.clock.after(NEW_TRANSCRIPT_MS, () => void showGain($, state))
}

/** The directory the full-output files go in; the first write there makes it. */
async function recallDir($: EngineInterface, state: State): Promise<string> {
  if (state.dir !== undefined) return state.dir
  const dir = `${((await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/+$/, '')}/bash-diet`
  state.dir = dir
  return dir
}

/**
 * Removes each file. One that is gone when its removal rejects was removed first by another window
 * pruning the same directory; any other refusal rejects.
 */
async function removeAll($: EngineInterface, paths: string[]): Promise<void> {
  await Promise.all(paths.map(async path => {
    try {
      await $.fs.remove(path)
    } catch (err) {
      if (await $.fs.exists(path)) throw err
    }
  }))
}

/**
 * Writes a file whole: under a temporary name beside it, then renamed over it in one step, so another
 * window that reads it never finds it empty or part written.
 */
async function writeWhole($: EngineInterface, path: string, text: string): Promise<void> {
  const temp = `${path}.${crypto.randomUUID()}.tmp`
  await $.fs.write(temp, text)
  try {
    await $.fs.rename(temp, path)
  } catch (err) {
    await removeAll($, [temp]).catch((left: unknown) => { throw new AggregateError([err, left], `${path} was not renamed into place, and ${temp} stayed`) })
    throw err
  }
}

/** Deletes the full-output files past the age and count limits; a failure is logged once. */
async function pruneRecall($: EngineInterface, state: State): Promise<void> {
  try {
    const dir = await recallDir($, state)
    if (!(await $.fs.exists(dir))) return
    // The listing carries each regular file's time; any other kind reads 0 and is left out first.
    const files = (await $.fs.list(dir)).filter(f => f.kind === 'file').map(f => ({ name: f.name, mtimeMs: f.mtimeMs }))
    await removeAll($, staleFiles(files, await $.clock.now()).map(n => `${dir}/${n}`))
  } catch (err) {
    await report($, state, 'old full-output files were not pruned', err)
  }
}

/** The path for the call's full output: the engine's own file, else a new one; undefined when none can be made. */
async function fullPath($: EngineInterface, state: State, call: Call, command: string, out: Output): Promise<string | undefined> {
  if (out.persisted !== undefined) return out.persisted
  try {
    return `${await recallDir($, state)}/${await hashOf(command, out.text)}.log`
  } catch (err) {
    if (wasCut(err, call)) throw new StoppedCall()
    await report($, state, 'the full output was not kept', err)
    return undefined
  }
}

/**
 * Writes the call's full output to its path, unless the engine kept it there; false when writing failed.
 * A write the person's Escape cut throws StoppedCall, since the call is then thrown away. Only a file this
 * call made is noted as its own: an earlier call with the same command and output points at the same path.
 */
async function keepFull($: EngineInterface, state: State, call: Call, path: string, out: Output): Promise<boolean> {
  if (path === out.persisted) return true
  try {
    goOnUnlessStopped(call)
    const existed = await $.fs.exists(path)
    goOnUnlessStopped(call)
    await writeWhole($, path, out.text)
    if (!existed) call.full = path
    return true
  } catch (err) {
    if (err instanceof StoppedCall || wasCut(err, call)) throw new StoppedCall()
    await report($, state, 'the full output was not kept', err)
    return false
  }
}

/** Reads the engine's full-output file when it cut the result, else the text as it came. */
async function wholeText($: EngineInterface, text: string, persisted: string | undefined): Promise<string | undefined> {
  if (persisted === undefined) return text
  try {
    return await $.fs.read(persisted)
  } catch {
    // Over the read limit or gone: the engine's own preview stays, unfiltered.
    return undefined
  }
}

/**
 * The call's output, or undefined for one a filter must not touch: denied, backgrounded, interrupted,
 * stopped by the person, an image, or an error that is not a command's exit (a timeout, a refused input).
 */
async function outputOf($: EngineInterface, r: ToolCallResult<'Bash'>): Promise<Output | undefined> {
  if (r.deny !== undefined) return undefined
  if (r.isError === true) return failedOutput($, r.text ?? '')
  const rec = r.result as BashRecord | undefined
  if (rec === undefined || rec.interrupted || rec.isImage === true || rec.backgroundTaskId !== undefined) return undefined
  const text = await wholeText($, joined(rec.stdout, rec.stderr), rec.persistedOutputPath)
  return text === undefined ? undefined : { text, exitCode: 0, isError: false, persisted: rec.persistedOutputPath }
}

/**
 * A failed call's output from its error text, `Exit code N` and the output; undefined for a run the
 * person stopped and for another error.
 */
async function failedOutput($: EngineInterface, errorText: string): Promise<Output | undefined> {
  if (isStopped(errorText)) return undefined
  const failure = failureOf(errorText)
  if (failure === undefined) return undefined
  const persisted = persistedPathOf(failure.output)
  const text = await wholeText($, failure.output, persisted)
  return text === undefined ? undefined : { text, exitCode: failure.exitCode, isError: true, persisted }
}

/** The result the model reads: the filtered text in the tool's own shape, or its exit as an error. */
function shaped(r: ToolCallResult<'Bash'>, out: Output, text: string): ToolCallResult<'Bash'> {
  if (out.isError) return { deny: `Exit code ${out.exitCode}\n${text}` }
  const rec = { ...(r.result as BashRecord) } as Record<string, unknown>
  for (const key of PERSISTED_KEYS) delete rec[key]
  return { result: { ...rec, stdout: text, stderr: '' } as never, context: r.context }
}

/**
 * What the model reads without the mod: the engine's preview and path when it kept the output in a file,
 * else the output itself.
 */
function unfiltered(r: ToolCallResult<'Bash'>, out: Output): string {
  return out.persisted !== undefined && r.text !== undefined ? r.text : out.text
}

/**
 * The path of the call's full output when the filter left something out, else undefined; nothing is
 * written yet. A masked result gets none, because that file would hold the credential values the filter
 * masked.
 */
async function fullPathOf($: EngineInterface, state: State, call: Call, command: string, out: Output, filtered: FilterResult): Promise<string | undefined> {
  if (filtered.redacted === true || !needsFile(filtered.elided, out.exitCode, out.text.length)) return undefined
  return fullPath($, state, call, command, out)
}

/**
 * The text the model reads, with the line naming the full output file; undefined when that line eats the
 * saving, because it is part of what the model reads. The file is written only for a text that replaces.
 */
async function withFullLine($: EngineInterface, state: State, call: Call, command: string, out: Output, filtered: FilterResult, forced: boolean): Promise<string | undefined> {
  const path = await fullPathOf($, state, call, command, out, filtered)
  if (path === undefined) return filtered.text
  const text = `${filtered.text}\n${fullOutputLine(path, out.isError && isCut(out.text))}`
  if (!replaces(out.text, text, forced)) return undefined
  return (await keepFull($, state, call, path, out)) ? text : filtered.text
}

/**
 * Whether the engine's preview stays: it kept the output in a file, and the filtered text is no shorter
 * than that preview. A masked result stands anyway, because the preview holds the values it masked.
 */
const previewStays = (out: Output, filtered: FilterResult, text: string, before: string): boolean =>
  out.persisted !== undefined && filtered.redacted !== true && text.length >= before.length

/**
 * Counts one shrunk result and draws the gain. Each step first checks that the person's Escape did not
 * throw the call away, and notes in `call` what it changed, so a cut found later takes back exactly this
 * call's share. A call whose conversation was left is counted nowhere.
 */
async function count($: EngineInterface, state: State, call: Call, family: string, raw: number, shown: number): Promise<void> {
  await seedGain($, state)
  goOnUnlessStopped(call)
  await recordGain($, state, call, family, raw, shown)
  goOnUnlessStopped(call)
  if (isLeft(state, call)) return
  state.calls += 1
  state.rawChars += raw
  state.shownChars += shown
  call.counted = { raw, shown }
  await showGain($, state, call)
}

/** Filters one call's result, keeps its full output when something was left out, and counts the gain. */
async function shrink($: EngineInterface, state: State, call: Call, command: string, plan: Plan, flagged: boolean, r: ToolCallResult<'Bash'>): Promise<ToolCallResult<'Bash'>> {
  const out = await outputOf($, r)
  if (out === undefined) return r
  const filtered = runFilter(plan, out.text, out.exitCode, flagged)
  // A format flag makes git's own output unlike what the model asked for; a locale changes only its language.
  const forced = (flagged && plan.flags.length > 0) || filtered.redacted === true
  if (!replaces(out.text, filtered.text, forced)) return r
  goOnUnlessStopped(call)
  const text = await withFullLine($, state, call, command, out, filtered, forced)
  if (text === undefined) return r
  const before = unfiltered(r, out)
  if (previewStays(out, filtered, text, before)) return r
  await count($, state, call, plan.family, before.length, text.length)
  return shaped(r, out, text)
}

/** Removes this one record from the session's records, leaving any equal record of another call. */
function dropRecord(state: State, record: GainRecord): void {
  const at = state.records.indexOf(record)
  if (at >= 0) state.records.splice(at, 1)
}

/** The day file a record of this session goes in. */
const dayFileOf = (g: Gain, at: number): string => `${g.dir}/${gainFileName(at, g.sessionId)}`

/** Writes this session's records of the record's day to its file, or removes the file when none is left. */
async function writeDay($: EngineInterface, state: State, g: Gain, at: number): Promise<void> {
  const day = state.records.filter(r => dayOf(r.at) === dayOf(at))
  if (day.length === 0) await removeAll($, [dayFileOf(g, at)])
  else await writeWhole($, dayFileOf(g, at), linesOfRecords(day))
}

/**
 * Takes back what a call the person's Escape threw away changed: its counts and drawn line, its record and
 * the full-output file it made. A step that fails is reported, since the saving then shows a call nobody read.
 */
async function takeBack($: EngineInterface, state: State, call: Call): Promise<void> {
  try {
    const { record, counted, full } = call
    if (record !== undefined && state.gain !== undefined && !isLeft(state, call)) {
      dropRecord(state, record)
      await writeDay($, state, state.gain, record.at)
    }
    if (full !== undefined) await removeAll($, [full])
    if (counted === undefined || isLeft(state, call)) return
    state.calls -= 1
    state.rawChars -= counted.raw
    state.shownChars -= counted.shown
    await showGain($, state)
  } catch (err) {
    await report($, state, 'the saving of a stopped call was not taken back', err)
  }
}

/**
 * The command with the plan's flags and variables, when the permission check allows both it and the
 * command the model wrote without asking anyone. Auto mode's classifier judged the command the model wrote
 * and refuses a changed one, so a command that asks or is denied runs as written, and the filter reads
 * plain output.
 */
async function withPlanFlags($: EngineInterface, command: string, plan: Plan): Promise<string> {
  if (plan.target === undefined || (plan.flags.length === 0 && plan.env.length === 0)) return command
  const next = withEnv(withFlags(command, plan.target, plan.nameEnd, plan.flags), plan.target, plan.env)
  const [before, after] = await Promise.all([
    $.tool.check({ tool: 'Bash', input: { command } }),
    $.tool.check({ tool: 'Bash', input: { command: next } }),
  ])
  return before.decision === 'allow' && after.decision === 'allow' ? next : command
}

/** The repository the session started in (its root where git does not answer) and the config directory. */
async function locate($: EngineInterface, state: State): Promise<Places> {
  const root = await $.session.root()
  const home = await $.env.get('HOME')
  const configDir = await $.env.get('CLAUDE_CONFIG_DIR')
  if (configDir === undefined && home === undefined) throw new Error('neither CLAUDE_CONFIG_DIR nor HOME is set')
  const config = (configDir ?? `${home}/.claude`).replace(/\/+$/, '')
  return { repo: await topLevelOf($, state, root), config, home: home ?? '' }
}

/**
 * The places, read once they can be: until the project root, HOME and the session id all read, no rule file
 * is read and no file built from them is written, because a path built from the others points at the wrong
 * place. They are set together, so no hook sees the rule files without the saving records. A caller that
 * comes while a read is in flight waits for it, so the rule files are built once and keep what they said.
 */
function placesOf($: EngineInterface, state: State): Promise<Located> {
  if (state.places !== undefined && state.gain !== undefined) return Promise.resolve({ places: state.places, gain: state.gain })
  state.locating ??= readPlaces($, state).finally(() => { state.locating = undefined })
  return state.locating
}

/** Reads the session id before the places, so a session that cannot know its records runs no git for them. */
async function readPlaces($: EngineInterface, state: State): Promise<Located> {
  const sessionId = await $.session.id()
  const places = await locate($, state)
  const gain = { dir: `${places.config}/bash-diet/gain`, sessionId, project: places.repo.split('/').pop() ?? places.repo }
  Object.assign(state, { places, files: ruleFilesOf(places), gain })
  return { places, gain }
}

/** Whether the places are known; a read that fails is said once, and the next hook that needs them tries again. */
async function located($: EngineInterface, state: State): Promise<boolean> {
  try {
    await placesOf($, state)
    return true
  } catch (err) {
    await logOnce($, state, 'places', `${UNREAD_PLACES}: ${errorText(err)}`)
    return false
  }
}

/**
 * git's top level of `root`, or `root` itself where git fails or does not finish in time, so session.start
 * goes on; a git the engine cut is said once, since the project rules are then read from the session root.
 */
async function topLevelOf($: EngineInterface, state: State, root: string): Promise<string> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: root, timeoutMs: 5_000 })
    return top.exitCode === 0 ? top.stdout.trim() : root
  } catch (err) {
    await sayOnce($, state, 'git', `git did not name the repository root, so the session root stands for it: ${errorText(err)}`)
    return root
  }
}

/** The two rule files: `<repo>/.bash-diet/filters.json` and `<config>/bash-diet/filters.json`. */
function ruleFilesOf(p: Places): RuleFile[] {
  const global = `${p.config}/bash-diet/filters.json`
  return [
    { path: `${p.repo}/.bash-diet/filters.json`, shown: '.bash-diet/filters.json', source: 'project', rules: [] },
    { path: global, shown: p.home !== '' && global.startsWith(`${p.home}/`) ? `~${global.slice(p.home.length)}` : global, source: 'global', rules: [] },
  ]
}

/**
 * Writes this session's records of the day to its file; a failure is logged once. A write the person's
 * Escape cut takes its record back and throws StoppedCall, since the call is then thrown away.
 */
async function recordGain($: EngineInterface, state: State, call: Call, family: string, raw: number, shown: number): Promise<void> {
  const g = state.gain
  // Until the session's own records were read, writing the day file would put this record over them.
  if (g === undefined || !state.seeded) return
  let record: GainRecord | undefined
  try {
    const at = await $.clock.now()
    goOnUnlessStopped(call)
    if (isLeft(state, call)) return
    record = { at, project: g.project, family, raw, shown }
    state.records.push(record)
    await writeDay($, state, g, at)
    call.record = record
  } catch (err) {
    const cut = err instanceof StoppedCall || wasCut(err, call)
    if (!cut) return report($, state, 'the saving was not recorded', err)
    if (record !== undefined && call.record === undefined) dropRecord(state, record)
    throw new StoppedCall()
  }
}

/** The files in the directory; none when it does not exist yet. */
async function filesIn($: EngineInterface, dir: string): Promise<string[]> {
  if (!(await $.fs.exists(dir))) return []
  return (await $.fs.list(dir)).filter(f => f.kind === 'file').map(f => f.name)
}

/** The gain files in the directory, without a temporary file a write left behind. */
const gainFiles = async ($: EngineInterface, dir: string): Promise<string[]> => (await filesIn($, dir)).filter(n => n.endsWith('.jsonl'))

/**
 * Takes back this session's records and counts from its gain files, so a reloaded module (an edit, an
 * update, `/reload-plugins`) neither overwrites the records written before it nor restarts the count.
 * A read that fails is tried again before the next result is counted.
 */
async function seedGain($: EngineInterface, state: State): Promise<void> {
  if (state.gain === undefined || state.seeded) return
  state.seeding ??= readOwnGain($, state, state.gain).finally(() => { state.seeding = undefined })
  await state.seeding
}

/** Takes this session's records back and adds them to what was counted since the start. */
async function readOwnGain($: EngineInterface, state: State, g: NonNullable<State['gain']>): Promise<void> {
  try {
    const own = (await gainFiles($, g.dir)).filter(n => n.endsWith(`-${g.sessionId}.jsonl`))
    // Read into a list of its own: a later file that fails leaves nothing behind to be read twice.
    const old: GainRecord[] = []
    for (const name of own) old.push(...recordsOf(await $.fs.read(`${g.dir}/${name}`)).records)
    state.records.push(...old)
    state.calls += old.length
    state.rawChars += old.reduce((n, r) => n + r.raw, 0)
    state.shownChars += old.reduce((n, r) => n + r.shown, 0)
    state.seeded = true
  } catch (err) {
    // A read the person's Escape cut is no failure: the next result that is counted reads them again.
    if (wasCut(err)) return
    await report($, state, 'the saving records of this session were not read', err)
  }
}

/** Deletes the gain files past the retention; a failure is logged once. */
async function pruneGain($: EngineInterface, state: State): Promise<void> {
  if (state.gain === undefined) return
  const dir = state.gain.dir
  try {
    await removeAll($, staleGainFiles(await filesIn($, dir), await $.clock.now()).map(n => `${dir}/${n}`))
  } catch (err) {
    await report($, state, 'old saving records were not pruned', err)
  }
}

/** `/bash-diet gain [project | daily | graph | history]` over every kept record. */
async function gainCommand($: EngineInterface, state: State, view: string): Promise<string> {
  const { dir } = (await placesOf($, state)).gain
  let bad = 0
  const records: GainRecord[] = []
  for (const name of await gainFiles($, dir)) {
    const r = recordsOf(await $.fs.read(`${dir}/${name}`))
    records.push(...r.records)
    bad += r.bad
  }
  const text = gainReport(view, records, await $.clock.now())
  if (text === undefined) return 'gain expects nothing, project, daily, graph or history'
  return bad === 0 ? text : `${text}\n(${bad} unreadable line(s) in ${dir} left out)`
}

/** The transcript directories: the one holding this session's transcript, or every project's. */
async function transcriptDirs($: EngineInterface, { places, gain }: Located, all: boolean): Promise<string[]> {
  const root = `${places.config}/projects`
  if (!(await $.fs.exists(root))) return []
  const dirs = (await $.fs.list(root)).filter(f => f.kind === 'dir').map(f => `${root}/${f.name}`)
  if (all) return dirs
  for (const dir of dirs) if (await $.fs.exists(`${dir}/${gain.sessionId}.jsonl`)) return [dir]
  return []
}

/** The transcripts in the directories written in the last `days` days. */
async function transcriptsOf($: EngineInterface, dirs: string[], days: number): Promise<string[]> {
  const since = (await $.clock.now()) - days * 24 * 60 * 60 * 1000
  const files: string[] = []
  for (const dir of dirs) {
    for (const f of await $.fs.list(dir)) {
      if (f.kind === 'file' && f.name.endsWith('.jsonl') && f.mtimeMs >= since) files.push(`${dir}/${f.name}`)
    }
  }
  return files
}

/** The calls of the transcripts that were read, and how many `cat` stopped on, with the first reason. */
type Reading = { calls: BashCall[]; read: number; unread: number; firstError?: string }

/**
 * One transcript's Bash calls, streamed, because a transcript can pass the file read limit. A transcript
 * `cat` stops on (gone or unreadable since the listing) gives no calls, also of what it wrote before it
 * stopped. The path goes after `--`, so `cat` never reads it as an option.
 */
async function transcriptCalls($: EngineInterface, path: string): Promise<{ calls: BashCall[] } | { error: string }> {
  const s = scannerOf(path)
  let stderr = ''
  const stream = $.process.spawn({ argv: ['cat', '--', path] })
  for await (const chunk of stream) {
    if (chunk.stream === 'stdout') scan(s, chunk.text)
    else stderr += chunk.text
  }
  const error = catFailure(stderr, await stream.result)
  return error === undefined ? { calls: finish(s) } : { error }
}

/** Every Bash call of the transcripts `cat` reads to the end; the rest are counted and the first reason kept. */
async function callsIn($: EngineInterface, files: string[]): Promise<Reading> {
  const reading: Reading = { calls: [], read: 0, unread: 0 }
  for (const path of files) {
    const got = await transcriptCalls($, path)
    if ('error' in got) {
      reading.unread += 1
      reading.firstError ??= got.error
    } else {
      reading.read += 1
      reading.calls.push(...got.calls)
    }
  }
  return reading
}

/** A report over the transcripts, closed by the line on the ones left out, when any were. */
const withUnread = (text: string, reading: Reading): string =>
  reading.firstError === undefined ? text : `${text}\n${unreadText(reading.unread, reading.firstError)}`

/** `/bash-diet learn write`: the corrections as a rules file the model reads in later sessions. */
async function writeLearned($: EngineInterface, places: Places, calls: BashCall[]): Promise<string> {
  const corrections = correctionsOf(calls)
  if (corrections.length === 0) return 'no corrected command to write'
  const path = `${places.repo}/.claude/rules/cli-corrections.md`
  try {
    await writeWhole($, path, learnFile(corrections))
  } catch (err) {
    return `${path} was not written: ${errorText(err)}`
  }
  return `wrote ${corrections.length} correction(s) to .claude/rules/cli-corrections.md`
}

/** `/bash-diet discover [days] [all]` and `learn [days] [write]` over the transcripts. */
async function historyCommand($: EngineInterface, state: State, word: string, rest: string[]): Promise<string> {
  const days = Number(rest.find(w => /^\d+$/.test(w)) ?? 30)
  if (days < 1 || days > 365) return `${word} expects a number of days from 1 to 365`
  const located = await placesOf($, state)
  if (word === 'discover' && rest.includes('all')) return discoverAll($, located, days, state.enabled)
  const files = await transcriptsOf($, await transcriptDirs($, located, false), days)
  const reading = await callsIn($, files)
  if (word === 'discover') return withUnread(discoverText(reading.calls, reading.read, days), reading)
  if (rest.includes('write')) return withUnread(await writeLearned($, located.places, reading.calls), reading)
  return withUnread(learnText(correctionsOf(reading.calls), reading.read, days), reading)
}

/**
 * `/bash-diet discover all`: every project's transcripts are more than a command's own time allows (6.6 s
 * of parsing for 110k calls, measured), so the reading runs on after the command answers, and its report
 * comes in the log, one entry per line, because the terminal draws one log entry as one line cut at 2,000
 * characters. The reading runs on a timer, because an engine call still in flight when the command's
 * dispatch closes is aborted or left hanging. Its failure is logged at every run, because the command's
 * answer promised a report there. A run started while the mod was on and turned off before it ends writes
 * nothing; one the person started while it was off is the answer to that command and is written.
 */
async function discoverAll($: EngineInterface, located: Located, days: number, startedOn: boolean): Promise<string> {
  const files = await transcriptsOf($, await transcriptDirs($, located, true), days)
  $.clock.after(0, async () => {
    const lines = await discoverLines($, files, days)
    try {
      if (startedOn && (await $.store.get(ENABLED_KEY)) === false) return
      for (const line of lines) $.ui.log(line)
    } catch (err) {
      $.ui.log(`discover all did not finish: ${errorText(err)}`)
    }
  })
  return `reading ${files.length} transcript(s) of every project from the last ${days} days; the report follows in the log`
}

/** The `discover all` report as log lines, or the one line that says why the reading did not finish. */
async function discoverLines($: EngineInterface, files: string[], days: number): Promise<string[]> {
  try {
    const reading = await callsIn($, files)
    return withUnread(discoverText(reading.calls, reading.read, days), reading).split('\n')
  } catch (err) {
    return [`discover all did not finish: ${errorText(err)}`]
  }
}

/** `/bash-diet gain`, `discover` and `learn`: the reports over what earlier sessions left. */
function reportCommand($: EngineInterface, state: State, word: string, rest: string[]): Promise<string> {
  return word === 'gain' ? gainCommand($, state, rest.join(' ')) : historyCommand($, state, word, rest)
}

/** `/bash-diet cost`: the session's spend and what the tokens kept out would have cost. */
async function costCommand($: EngineInterface, state: State): Promise<string> {
  const [model, usage] = await Promise.all([$.session.model(), $.session.usage()])
  return costText(model, tokensOf(Math.max(0, state.rawChars - state.shownChars)), usage.cost?.usd)
}

/** Reads a rule file again when it changed; a file with errors keeps its good rules and says what is wrong. */
async function refreshFile($: EngineInterface, state: State, f: RuleFile): Promise<void> {
  if (!(await $.fs.exists(f.path))) {
    Object.assign(f, { mtimeMs: undefined, hash: undefined, rules: [] })
    return
  }
  const { mtimeMs } = await $.fs.stat(f.path)
  if (mtimeMs === f.mtimeMs) return
  const text = await $.fs.read(f.path)
  const compiled = rulesOf(text, f.source)
  Object.assign(f, { mtimeMs, hash: await sha256Of(text), rules: compiled.rules })
  if (compiled.errors.length > 0) await toPerson($, state, 'rules', 'filter rules', `${f.shown}: ${cutLine(compiled.errors.join('; '), MISTAKES_SHOWN)}`)
}

const isTrusted = (state: State, f: RuleFile): boolean => f.source === 'global' || (f.hash !== undefined && state.trusted[f.path] === f.hash)

/**
 * The person's rules that may run: a project file's only while its content is the trusted one. None run
 * while the places cannot be read, so the call gets the built-in filters alone.
 */
async function activeRules($: EngineInterface, state: State): Promise<Rule[]> {
  if (!(await located($, state))) return []
  try {
    for (const f of state.files) await refreshFile($, state, f)
  } catch (err) {
    await sayOnce($, state, 'rules', `the filter rules were not read: ${errorText(err)}`)
  }
  for (const f of state.files) {
    if (isTrusted(state, f) || f.rules.length === 0 || f.told === f.hash) continue
    f.told = f.hash
    await toPerson($, state, 'rules', 'filter rules', `${f.shown}: ${f.rules.length} filter rule(s) are not trusted and do not run; /bash-diet trust runs them`)
  }
  return state.files.filter(f => isTrusted(state, f)).flatMap(f => f.rules)
}

/**
 * Reads the on/off setting, the excludes and the trusted rule files from the store, which every window
 * shares: a change made in another window applies here at the next Bash call, and a change made here
 * starts from what the store holds, so it never writes this session's older copy over another window's.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const enabled = (await $.store.get(ENABLED_KEY)) !== false
  const stored = await $.store.get(EXCLUDES_KEY)
  state.excludes = Array.isArray(stored) ? stored.filter((p): p is string => typeof p === 'string') : []
  const trusted = await $.store.get(TRUSTED_KEY)
  // Only the shape trust writes (a path to a sha256 text) is kept, so trust and untrust never write back
  // a list or a value the mod does not understand.
  state.trusted = typeof trusted === 'object' && trusted !== null && !Array.isArray(trusted)
    ? Object.fromEntries(Object.entries(trusted).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {}
  // Applied last, so a read that fails half way changes nothing; an off set in another window clears here.
  await applyEnabled($, state, enabled)
}

// Each setter writes the store before the copy every hook reads, so a write the store refuses never reaches a
// hook still in the middle of its own read.
async function setTrusted($: EngineInterface, state: State, trusted: Record<string, string>): Promise<void> {
  await $.store.set(TRUSTED_KEY, trusted)
  state.trusted = trusted
}

/** `/bash-diet trust`, `untrust` and `filters`. */
async function ruleCommand($: EngineInterface, state: State, word: string): Promise<string> {
  await placesOf($, state)
  await activeRules($, state)
  const project = state.files.find(f => f.source === 'project')
  if (project === undefined) throw new Error('the rule files are not known')
  if (word === 'filters') {
    return filtersText(state.files.map(f => ({ shown: f.shown, source: f.source, exists: f.hash !== undefined, trusted: isTrusted(state, f), names: f.rules.map(r => r.name) })), BUILTIN_RULES.map(r => r.name))
  }
  const others = Object.fromEntries(Object.entries(state.trusted).filter(([path]) => path !== project.path))
  if (word === 'untrust') {
    await setTrusted($, state, others)
    return `untrusted: ${project.shown} does not run`
  }
  if (project.hash === undefined) return `there is no ${project.shown} in this repository`
  await setTrusted($, state, { ...others, [project.path]: project.hash })
  return `trusted: ${project.rules.length} rule(s) of ${project.shown} run until the file changes (sha256 ${project.hash.slice(0, 12)})`
}

async function setExcludes($: EngineInterface, state: State, excludes: string[]): Promise<void> {
  await $.store.set(EXCLUDES_KEY, excludes)
  state.excludes = excludes
}

/**
 * `/bash-diet exclude <p>`, `include <p>` and `excludes`. An include of a stored entry needs no valid
 * pattern, so an entry this version would refuse (a hand edit, another window) can still be taken back.
 * The command's words reach here joined by single spaces, so an entry is compared with its own spacing
 * collapsed the same way, and every spelling of the pattern goes.
 */
async function exclude($: EngineInterface, state: State, word: string, pattern: string): Promise<string> {
  if (word === 'excludes') return state.excludes.length === 0 ? 'no excludes' : state.excludes.join('\n')
  const kept = state.excludes.filter(p => p.trim().split(/\s+/).join(' ') !== pattern)
  if (word === 'include' && kept.length < state.excludes.length) {
    await setExcludes($, state, kept)
    return `included: ${pattern} is filtered again`
  }
  const error = patternError(pattern)
  if (error !== undefined) return `${word} ${error}`
  if (word === 'include') return `${pattern} is not excluded`
  if (!state.excludes.includes(pattern)) await setExcludes($, state, [...state.excludes, pattern])
  return `excluded: ${pattern} runs unfiltered`
}

async function setEnabled($: EngineInterface, state: State, enabled: boolean): Promise<string> {
  await $.store.set(ENABLED_KEY, enabled)
  await applyEnabled($, state, enabled)
  return enabled ? 'on: Bash results are filtered' : 'off: Bash results reach the model as they are'
}

/** The answer to a subcommand, or undefined for one the command does not know. */
function subcommand($: EngineInterface, state: State, word: string, rest: string[]): Promise<string> | undefined {
  const bare = rest.length === 0
  if (['on', 'off'].includes(word) && bare) return setEnabled($, state, word === 'on')
  if (['exclude', 'include', 'excludes'].includes(word)) return exclude($, state, word, rest.join(' '))
  if (['trust', 'untrust', 'filters'].includes(word) && bare) return ruleCommand($, state, word)
  if (['gain', 'discover', 'learn'].includes(word)) return reportCommand($, state, word, rest)
  if (word === 'cost' && bare) return costCommand($, state)
  return undefined
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  await readSettings($, state)
  const text = args.trim()
  if (text === '') return statusText(state.enabled, state.excludes, sessionText(state.calls, state.rawChars, state.shownChars))
  const [word = '', ...rest] = text.split(/\s+/)
  return (await subcommand($, state, word, rest)) ?? USAGE
}

/** The `next` of a tool call hook: its signal aborts when the person's Escape throws the call away. */
type Next = ((e: ToolCallInput) => Promise<ToolCallResult<'Bash'>>) & { readonly signal: AbortSignal }

/** Filters one Bash call; everything the plan leaves alone runs as the model wrote it. */
async function filterCall($: EngineInterface, state: State, e: ToolCallInput & { tool: 'Bash' }, next: Next): Promise<ToolCallResult<'Bash'>> {
  if (e.run_in_background === true) return next(e)
  await readSettings($, state)
  const plan = state.enabled ? planFor(e.command, await activeRules($, state)) : undefined
  if (plan === undefined || (plan.target !== undefined && isExcluded(state.excludes, plan.target.words))) return next(e)
  const command = await withPlanFlags($, e.command, plan)
  const { epoch } = state
  const r = await next(command === e.command ? e : { ...e, command })
  // An off that came while the command ran (the command is immediate) leaves its result alone.
  if (!state.enabled) return r
  return shrunk($, state, { stopped: () => next.signal.aborted, epoch }, e.command, plan, command !== e.command, r)
}

/**
 * The filtered result, or the result as the command printed it when the filter failed, with one line; a
 * run the mod added flags to also tells the model so, since the output it reads is not the one it asked for.
 * A call the person's Escape threw away comes back as the engine answered, with what it changed taken back
 * and no line: the engine hands the model its own refusal, so the filtered text reaches nobody.
 */
async function shrunk($: EngineInterface, state: State, call: Call, command: string, plan: Plan, flagged: boolean, r: ToolCallResult<'Bash'>): Promise<ToolCallResult<'Bash'>> {
  try {
    const result = await shrink($, state, call, command, plan, flagged, r)
    goOnUnlessStopped(call)
    return result
  } catch (err) {
    if (err instanceof StoppedCall || wasCut(err, call)) {
      await takeBack($, state, call)
      return r
    }
    await logOnce($, state, 'filter', `the filter step failed, ${errorText(err)}`)
    if (!flagged || r.deny !== undefined) return r
    return { ...r, context: [...(r.context ?? []), flagNote([...plan.env, ...plan.flags])] } as ToolCallResult<'Bash'>
  }
}

export const register: Register = on => {
  const state: State = { enabled: true, excludes: [], calls: 0, rawChars: 0, shownChars: 0, lastErrors: new Map(), files: [], trusted: {}, records: [], seeded: false, told: false, epoch: 0 }

  // The command is registered before the settings and the places are read, so a store that does not answer
  // does not keep it from being registered. A mod that is off reads nothing more: no git, no pruning, no
  // drawing. Places that cannot be read are said once and read again by the next hook.
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({
      name: 'bash-diet',
      description: 'Filters Bash results: status, on, off, exclude, include, filters, trust, gain, discover, learn, cost (bash-diet)',
      argumentHint: '[on | off | exclude <p> | include <p> | excludes | filters | trust | untrust | gain [project | daily | graph | history] | discover [days] [all] | learn [days] [write] | cost]',
      immediate: true,
    })
    await readSettings($, state)
    if (!state.enabled) return r
    await located($, state)
    await Promise.all([pruneRecall($, state), pruneGain($, state), seedGain($, state)])
    await showGain($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'startup', next, () => next(e)))

  // The note reaches the model at startup, resume, /clear and after a compaction, while the mod is on.
  // /clear, a resume and a fork arrive only here; a subagent's start leaves the main conversation's counts.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    await readSettings($, state)
    if (e.agent_id === undefined) {
      if (NEW_CONVERSATION.includes(e.source)) await followSession($, state, e.session_id)
      state.noteOwed = !state.enabled
    }
    return state.enabled ? { ...r, additionalContext: [...(r.additionalContext ?? []), AWARENESS] } : r
  }).catch(($, e, next) => goOn($, state, 'session start', next, () => next(e)))

  // A conversation that started while the mod was off never read the note; once the mod is on, the next
  // prompt carries it. While the mod stays off the note waits, so an off mod adds nothing to a prompt.
  on('prompt.submit', async ($, e, next) => {
    if (state.noteOwed !== true) return next(e)
    await readSettings($, state)
    if (!state.enabled) return next(e)
    const r = await next({ ...e, context: [...(e.context ?? []), AWARENESS] })
    // A prompt dropped or failed beneath never reached the model, so the note stays owed.
    if (r.drop === undefined) state.noteOwed = false
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt note', next, () => next(e)))

  on('command.run', { command: 'bash-diet' }, async ($, e) => {
    const text = await runCommand($, state, String(e.args ?? ''))
    await showGain($, state)
    return { text }
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => filterCall($, state, e, next as never))
    .catch(($, e, next) => goOn($, state, 'filter', next, () => next(e)))

  // Playwright MCP repeats the code of each call in its result; the model already holds that code. A mod
  // that is off when the result comes back leaves it as it is.
  on('tool.call', { tool: PLAYWRIGHT_TOOL }, async ($, e, next) => {
    await readSettings($, state)
    const r = await next(e)
    return state.enabled ? resultWithoutEcho(r) : r
  })
    .catch(($, e, next) => goOn($, state, 'Playwright result', next, () => next(e)))
}
