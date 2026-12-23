import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import {
  addSplit, bareError, endFile, failedGit, gonePids, logKey, otherSessionOf, thinkingOf, usageOf, valueOf, NO_SPLIT, parseStatus, scanUsage, sentEffort, settingsEffort, lastEffortOf, lastSplitOf, sidebarLines, statusText, storedSplits, sumSplits, usageScannerOf, usageTotal, withSplit,
  type Effort, type GitState, type OtherSession, type Reading, type Split, type Usage, type UsageScanner,
} from './watch'

/** The totals of each session, counted from its transcripts on. */
const TOTALS_KEY = 'totals'
const TICK_MS = 10_000
const GIT_MS = 10_000
/** The most bytes one `$.fs.read` answers. */
const PIECE_BYTES = 4 * 1024 * 1024
/** An in-process resume or /branch puts its transcript on the screen after the hook; a line written before that is lost. */
const NEW_TRANSCRIPT_MS = 1000
/** A response's row reaches the transcript up to this long after its turn ended (measured: after 100 ms). */
const ROW_MS = 1000
/** A Bash command that may move the branch or the working tree. */
const GIT_COMMAND = /\bgit\b/

/**
 * What the hooks share: the repository the session started in, the session id, its transcript, the token totals, the main
 * loop's last effort setting and the effort that request went out with, the engine's version, the last git state, and the last line each failing step wrote.
 */
type State = { root: string; sid: string; path: string; split: Split; seeding: boolean; effort: Effort; sent?: Effort; last?: Split; version: string; git?: GitState; lastErrors: Map<string, string>; others?: OtherSession[]; follow?: Map<string, Follow>; following?: Promise<void>; logged?: string; started?: boolean; drawing: boolean; redrawAsked: boolean; screensDue: number; waiting: string[]; gen: number; begun: number }

/** A transcript and its size when the reading began. */
type Transcript = { path: string; size: number }

/**
 * A transcript followed past the reading: the bytes read so far, and its responses by message id, so a
 * response whose lines straddle two reads counts once. No hook's usage names the thinking tokens, so they
 * are read from what the transcripts gained since.
 */
type Follow = { offset: number; scan: UsageScanner }

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/**
 * Writes one event line into the sidebar's stream, or into the transcript while the sidebar does not take it
 * (AGENTS.md rule 2). While a new conversation's transcript is not on the screen yet the line waits for it.
 */
async function toPerson($: EngineInterface, state: State, text: string): Promise<void> {
  let shown = false
  try {
    shown = await $.sidebar.set({ consumer: 'session-watch', key: 'event', title: 'session', lines: [{ text }], until: 'stream' })
  } catch {
    // The sidebar mod is not installed.
  }
  if (shown) return
  if (state.screensDue > 0) state.waiting.push(text)
  else $.ui.log(text)
}

/**
 * Says a step's failure once in a conversation until that step fails another way. A step that works again
 * in between keeps its line: under load one can fail many times a day, and each time is no news.
 */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (text === state.lastErrors.get(step)) return
  state.lastErrors.set(step, text)
  await toPerson($, state, text)
}

/** Starts following each transcript at the size it has now; one that appears later is read whole. */
function startFollow(state: State, files: readonly Transcript[]): void {
  state.follow = new Map(files.map(f => [f.path, { offset: f.size, scan: usageScannerOf(state.begun) }]))
}

/** Reads what one transcript gained since the last read; a line still being written waits for the rest. */
async function followOne($: EngineInterface, follow: Map<string, Follow>, begun: number, f: Transcript): Promise<void> {
  const cur = follow.get(f.path) ?? { offset: 0, scan: usageScannerOf(begun) }
  follow.set(f.path, cur)
  while (cur.offset < f.size) {
    const length = Math.min(PIECE_BYTES, f.size - cur.offset)
    scanUsage(cur.scan, await $.fs.read(f.path, { offset: cur.offset, length }))
    cur.offset += length
  }
}

const followedThinking = (follow: Map<string, Follow>): number => [...follow.values()].reduce((a, f) => a + thinkingOf(f.scan), 0)

/** Adds the thinking tokens the transcripts gained since the last read. */
async function followThinking($: EngineInterface, state: State): Promise<void> {
  const { gen, follow, begun } = state
  // The transcripts of a conversation being taken over have no measured size yet; a later draw reads them.
  if (follow === undefined) return
  const before = followedThinking(follow)
  const files = await transcriptsOf($, state)
  try {
    for (const f of files) if (state.gen === gen) await followOne($, follow, begun, f)
  } finally {
    // A file that failed leaves the scanners that already read it advanced, so what they gained is added
    // even then and not lost; a conversation begun mid-read drops it, its tokens being the old one's.
    if (state.gen === gen) state.split = { ...state.split, thinking: state.split.thinking + followedThinking(follow) - before }
  }
  if (state.gen === gen && !state.seeding && followedThinking(follow) > before) await keepTotals($, state)
}

/**
 * Follows the transcripts, and says a failed read once. Two reads at a time would count what a transcript
 * gained twice, so the second one waits for the first.
 */
async function tryFollow($: EngineInterface, state: State): Promise<void> {
  state.following ??= followThinking($, state).finally(() => { state.following = undefined })
  try {
    await state.following
  } catch (err) {
    await logOnce($, state, 'follow', `the thinking tokens were not read: ${errorText(err)}`)
  }
}

async function configDirOf($: EngineInterface): Promise<string> {
  return (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await $.env.get('HOME')) ?? ''}/.claude`
}

/** The transcripts under a directory of subagents; a workflow's lie in directories of their own there. */
async function transcriptsUnder($: EngineInterface, dir: string): Promise<string[]> {
  const found: string[] = []
  for (const f of await $.fs.list(dir)) {
    if (f.kind === 'dir') found.push(...(await transcriptsUnder($, `${dir}/${f.name}`)))
    else if (f.kind === 'file' && f.name.endsWith('.jsonl')) found.push(`${dir}/${f.name}`)
  }
  return found
}

/**
 * The session's transcripts and their sizes now: the main loop's and each subagent's. The engine names the
 * main one, because the directory it lies in is cut and hashed for a long start directory; a session that
 * keeps none has the empty path.
 */
async function transcriptsOf($: EngineInterface, state: State): Promise<Transcript[]> {
  if (state.path === '') return []
  const subs = `${state.path.replace(/\.jsonl$/, '')}/subagents`
  const paths = (await $.fs.exists(state.path)) ? [state.path] : []
  if (await $.fs.exists(subs)) paths.push(...(await transcriptsUnder($, subs)))
  return Promise.all(paths.map(async path => ({ path, size: (await $.fs.stat(path)).size })))
}

/**
 * The transcripts' totals up to the sizes they had when the reading began; what is written after that is
 * counted request by request.
 */
async function readTotals($: EngineInterface, files: readonly Transcript[]): Promise<Split> {
  const s = usageScannerOf()
  for (const f of files) {
    for (let offset = 0; offset < f.size; offset += PIECE_BYTES) {
      scanUsage(s, await $.fs.read(f.path, { offset, length: Math.min(PIECE_BYTES, f.size - offset) }))
    }
    endFile(s)
  }
  return usageTotal(s)
}

/** How often the totals are written again when another write of the store came first. */
const KEEP_TRIES = 10

/**
 * Keeps the totals in the store, which every window writes: a write lands only on the value it read, so none
 * drops what another one kept. A store that fails is said once and costs no request its answer.
 */
async function keepTotals($: EngineInterface, state: State): Promise<void> {
  const { sid } = state
  let { split } = state
  try {
    for (let i = 0; i < KEEP_TRIES; i++) {
      const held = await $.store.get(TOTALS_KEY, { isVersioned: true })
      // A request that ended meanwhile is in the totals now, and its own write may have landed first.
      if (state.sid === sid) split = state.split
      const wrote = await $.store.set(TOTALS_KEY, withSplit(storedSplits(held.value), sid, split), { ifVersion: held.version })
      if (wrote.isSet) return
    }
    throw new Error(`another write came first ${KEEP_TRIES} times`)
  } catch (err) {
    await logOnce($, state, 'keep', `the token totals were not kept: ${errorText(err)}`)
  }
}

/** Adds the transcripts' totals under the requests counted while they were read, then keeps and draws them. */
async function seedTotals($: EngineInterface, state: State, files: readonly Transcript[], gen: number): Promise<void> {
  try {
    const seeded = await readTotals($, files)
    // A /clear, resume or fork begun while the reading ran left these the old conversation's totals.
    if (state.gen !== gen) return
    state.split = sumSplits(seeded, state.split)
  } catch (err) {
    if (state.gen !== gen) return
    await toPerson($, state, `the token totals count from the module's load, because the transcripts were not read: ${errorText(err)}`)
    // Writing the line took time a new conversation can have begun in.
    if (state.gen !== gen) return
  }
  state.seeding = false
  await keepTotals($, state)
  await draw($, state)
}

/**
 * The totals this session kept, or a reading of its transcripts started for a session with none. A fork
 * starts from zero, as its cost does, because the responses its transcript begins with are its parent's. The
 * sizes are read now, so a request that ends after this point is counted once, by `turn.step`.
 */
async function startTotals($: EngineInterface, state: State, isFork: boolean): Promise<void> {
  const { gen, sid } = state
  try {
    const kept = isFork ? NO_SPLIT : storedSplits(await $.store.get(TOTALS_KEY))[sid]
    if (kept !== undefined && state.gen === gen) {
      state.split = sumSplits(kept, state.split)
      state.seeding = false
    }
    // Kept at once, so a reload before the fork's first request does not read its parent's responses.
    if (isFork) await keepTotals($, state)
    const files = await transcriptsOf($, state)
    if (state.gen !== gen) return
    startFollow(state, files)
    // The reading outlives the session.start dispatch, so it runs from a timer; the generation it was
    // started in is passed so a conversation begun before it ends drops its result (AGENTS.md rule 3).
    if (kept === undefined) $.clock.after(0, () => void seedTotals($, state, files, gen))
  } catch (err) {
    if (state.gen !== gen) return
    state.seeding = false
    state.follow = new Map()
    await toPerson($, state, `the token totals count from the module's load, because the transcripts were not found: ${errorText(err)}`)
  }
}

/**
 * Switches to a new conversation. A /clear, resume or fork begins one with a new id, delivered only
 * through classic.SessionStart (AGENTS.md rule 13); the old conversation's totals are kept first, then
 * the conversation state is reset and the new one seeded under its id. git and the other sessions are not
 * conversation state, so a refresh re-reads them. A reload's second start names the same id and changes
 * nothing.
 */
async function beginConversation($: EngineInterface, state: State, sid: string, path: string, isFork: boolean): Promise<void> {
  if (state.sid === sid) return
  // Keep the old conversation's totals only when there is one and they are whole; a switch mid-seed would
  // store a partial count its own timer then drops on the generation check, leaving the id stuck with it.
  if (state.sid !== '' && !state.seeding) await keepTotals($, state)
  const begun = await $.clock.now()
  // All of it changes in one go, so a request or a draw that lands while the new conversation is taken over
  // never puts one conversation's tokens into the other; the totals count as partial until they are whole.
  state.sid = sid
  state.path = path
  state.begun = begun
  state.gen += 1
  state.split = NO_SPLIT
  state.seeding = true
  state.follow = undefined
  state.last = undefined
  state.sent = undefined
  state.effort = undefined
  state.logged = undefined
  state.lastErrors.clear()
  await startTotals($, state, isFork)
}

/**
 * How much of the transcript's end is read for the last recorded effort and split, each size tried after
 * the one before found no response. A resumed session writes large attachment lines after the last
 * response (measured: 294 KiB), and one `$.fs.read` answers at most 4 MiB.
 */
const TAIL_BYTES = [262_144, 1_048_576, 4_000_000]

/** What the main transcript's tail says before the session's next request: the last effort and the last split. */
type Tail = { effort?: string | number; last?: Split }

/**
 * The effort and the context split to show before the session's first request: what the transcript's last
 * response recorded (a resumed or reloaded session), and for the effort, else what the environment or the
 * settings name.
 */
async function readTail($: EngineInterface, state: State): Promise<Tail> {
  const tail = state.path !== '' && (await $.fs.exists(state.path)) ? await tailWithResponse($, state.path) : ''
  const recorded = lastEffortOf(tail)
  const env = await $.env.get('CLAUDE_CODE_EFFORT_LEVEL')
  const effort = recorded ?? (env !== undefined && env !== '' ? env : settingsEffort(await $.settings.read()))
  return { effort, last: lastSplitOf(tail) }
}

/** The shortest end of the transcript that holds a response, or its last 4 MB when none does. */
async function tailWithResponse($: EngineInterface, path: string): Promise<string> {
  const size = (await $.fs.stat(path)).size
  let tail = ''
  for (const bytes of TAIL_BYTES) {
    tail = await $.fs.read(path, { offset: Math.max(0, size - bytes), length: bytes })
    if (lastSplitOf(tail) !== undefined || bytes >= size) break
  }
  return tail
}

/** Seeds the effort and the context split unless a request has already set them, and says a failed read once. */
async function seedFromTail($: EngineInterface, state: State): Promise<void> {
  try {
    const found = await readTail($, state)
    if (state.effort === undefined && found.effort !== undefined) state.effort = found.effort
    if (state.last === undefined && found.last !== undefined) state.last = found.last
  } catch (err) {
    await logOnce($, state, 'tail', `the transcript's last response was not read before the first request: ${errorText(err)}`)
  }
}

/**
 * The git state of the session's directory, from one `git status` run. Git runs in the C locale, because
 * `failedGit` reads its English message and a localized git words it otherwise. It takes no optional lock:
 * a status that refreshes the index holds `index.lock`, and a `git add` or commit beside it then fails.
 */
async function readGit($: EngineInterface, state: State): Promise<GitState> {
  try {
    const r = await $.process.run(['git', 'status', '--porcelain=v2', '--branch'], { cwd: state.root, timeoutMs: GIT_MS, env: { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' } })
    return r.exitCode === 0 ? parseStatus(r.stdout) : failedGit(r.stderr)
  } catch (err) {
    return { kind: 'error', message: errorText(err) }
  }
}

/**
 * The pids of those that still run: a session that crashed leaves its registry file behind. Asked with
 * `kill -0`, which signals nothing, and not with `ps`: a `ps` on these pids hung for over ten seconds while
 * `kill -0` on the same pids, run beside it, took 0.02 s.
 */
async function livePids($: EngineInterface, pids: readonly number[]): Promise<Set<number>> {
  if (pids.length === 0) return new Set()
  const r = await $.process.run(['kill', '-0', ...pids.map(String)], { timeoutMs: GIT_MS, env: { LC_ALL: 'C' } })
  const gone = gonePids(r.stderr)
  return new Set(pids.filter(p => !gone.has(p)))
}

/** The text of a registry file; a session that ended after the directory was listed took its file with it. */
async function registryText($: EngineInterface, path: string): Promise<string> {
  try {
    return String(await $.fs.read(path))
  } catch (err) {
    if (await $.fs.exists(path)) throw err
    return ''
  }
}

/** The sessions Claude Code's registry names, this one left out; a crashed one can still be among them. */
async function registered($: EngineInterface, sid: string): Promise<OtherSession[]> {
  const dir = `${await configDirOf($)}/sessions`
  if (!(await $.fs.exists(dir))) return []
  const files = (await $.fs.list(dir)).filter(f => f.kind === 'file' && /^\d+\.json$/.test(f.name))
  const found: OtherSession[] = []
  for (const f of files) {
    const s = otherSessionOf(await registryText($, `${dir}/${f.name}`), sid)
    if (s !== undefined) found.push(s)
  }
  return found
}

/** The other live sessions of this machine; a read that fails leaves the last list. */
async function readOthers($: EngineInterface, state: State): Promise<OtherSession[]> {
  try {
    const found = await registered($, state.sid)
    const live = await livePids($, found.map(s => s.pid))
    state.others = found.filter(s => live.has(s.pid))
  } catch (err) {
    // A check that does not finish in time costs this line alone; the rest of the section is still drawn.
    await logOnce($, state, 'others', `the other sessions were not read, the last list stays: ${errorText(err)}`)
  }
  return state.others ?? []
}

/** Everything the section shows, read now. */
async function readNow($: EngineInterface, state: State): Promise<Reading> {
  const [usage, model, git, others] = await Promise.all([$.session.usage(), $.session.model(), readGit($, state), readOthers($, state)])
  state.git = git
  return { context: usage.context, costUsd: usage.cost?.usd, split: state.split, last: state.last, seeding: state.seeding, model, effort: state.effort, sent: state.sent, version: state.version, git, others }
}

/**
 * Writes the reading into the sidebar. While the sidebar does not take it, one transcript line is written
 * when the context's colour or the git state changed since the last one (AGENTS.md rule 2). A line written
 * while a new conversation's transcript is not on the screen yet is lost, so it waits for the draw after that.
 */
async function show($: EngineInterface, state: State, reading: Reading): Promise<void> {
  let shown = false
  try {
    shown = await $.sidebar.set({ consumer: 'session-watch', key: 'session', title: 'session', lines: sidebarLines(reading), until: 'session', order: 5 })
  } catch {
    // The sidebar mod is not installed.
  }
  const key = logKey(reading)
  if (shown || state.screensDue > 0 || key === state.logged) return
  state.logged = key
  $.ui.log(statusText(reading))
}

/** Reads and shows; a failed read is logged once instead of thrown, because a timer has no hook to fail. */
async function refresh($: EngineInterface, state: State): Promise<void> {
  // A resumed session's transcript is written after session.start, so its last split is read again until found.
  if (state.last === undefined) await seedFromTail($, state)
  await tryFollow($, state)
  try {
    await show($, state, await readNow($, state))
  } catch (err) {
    await logOnce($, state, 'read', `cannot read the session: ${errorText(err)}`)
  }
}

/**
 * Reads and shows, one at a time. What is asked while a reading runs shares one more reading after it, so a
 * git that hangs piles up no processes, and an old reading is never drawn over a newer one.
 */
async function draw($: EngineInterface, state: State): Promise<void> {
  state.redrawAsked = true
  if (state.drawing) return
  state.drawing = true
  try {
    while (state.redrawAsked) {
      state.redrawAsked = false
      await refresh($, state)
    }
  } finally {
    state.drawing = false
  }
}

/** Redraws from a timer, so no tool call, turn end or session start waits for git. */
function redrawLater($: EngineInterface, state: State): void {
  $.clock.after(0, () => void draw($, state))
}

/**
 * Adds one request's tokens and keeps the totals in the store, so a reloaded module goes on from them.
 * While the transcripts are read the totals are partial, so they are kept once the reading ends.
 */
async function countRequest($: EngineInterface, state: State, usage: Usage | undefined): Promise<void> {
  if (usage === undefined) return
  state.split = addSplit(state.split, usage)
  if (!state.seeding) await keepTotals($, state)
}

/**
 * Counts a model call or a compaction and redraws from a timer, so the caller (memory-save's fork at a
 * turn's end) does not wait for the git run of the redraw.
 */
async function countCall($: EngineInterface, state: State, usage: Usage | undefined): Promise<void> {
  if (usage === undefined) return
  await countRequest($, state, usage)
  redrawLater($, state)
}

/** The `/session-watch` answer: the reading as the section's lines. */
async function commandText($: EngineInterface, state: State): Promise<string> {
  await tryFollow($, state)
  const reading = await readNow($, state)
  await show($, state, reading)
  return sidebarLines(reading).map(l => l.text).join('\n')
}

export const register: Register = on => {
  const state: State = { root: '', sid: '', path: '', split: NO_SPLIT, seeding: false, effort: undefined, version: '', lastErrors: new Map(), drawing: false, redrawAsked: false, screensDue: 0, waiting: [], gen: 0, begun: 0 }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    state.root = await $.session.root()
    state.version = (await $.session.version()).version
    // A reload runs session.start again; beginConversation seeds only for a new id, so a reload of the
    // same conversation keeps the totals it holds and reads no transcript again.
    await beginConversation($, state, await $.session.id(), (await $.session.info()).transcriptPath, false)
    // The command and the timer are re-declared each start, as the other state mods do, so a reload that
    // dropped them restores them; `started` lets classic.SessionStart seed only after this ran.
    state.started = true
    await $.command.register({ name: 'session-watch', description: 'This session\'s context, tokens, cost, model, version and git state (session-watch)', immediate: true })
    // A -p run draws nothing, so only an interactive session refreshes on a timer.
    if (e.isInteractive) $.clock.every(TICK_MS, () => void draw($, state))
    redrawLater($, state)
    return r
  })

  // /clear, resume and fork begin a new conversation, delivered only here (AGENTS.md rule 13); on a new id
  // the totals switch to it. The id and the transcript come from the event, the authoritative new ones. It runs
  // only after session.start set the root, because the two settle in no fixed order.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (!state.started || state.sid === e.session_id) return r
    state.screensDue += 1
    $.clock.after(NEW_TRANSCRIPT_MS, () => {
      state.screensDue -= 1
      if (state.screensDue === 0) for (const text of state.waiting.splice(0)) $.ui.log(text)
      void draw($, state)
    })
    await beginConversation($, state, e.session_id, e.transcript_path, e.source === 'fork')
    return r
  })

  // Every loop's request counts toward the totals when it ends, in the conversation that is open then:
  // Claude Code writes a subagent's response that ends after a /clear into the new conversation's transcripts,
  // and /cost counts it there. Its turn's usage would bring what it asked before the /clear along.
  // The main loop's request says how hard it asks the model to think, and its usage is the window's own; a
  // subagent's request has its own setting and its own window.
  on('turn.step', async function* ($, e, next) {
    // The setting is read before the request; what it went out with is known only once it has run, so a
    // turn's first request shows the setting alone, not the last turn's.
    if (e.agentId === undefined) {
      state.effort = e.effort ?? null
      if (e.index === 0) state.sent = undefined
    }
    const gen = state.gen
    const r = yield* next(e)
    await countRequest($, state, r.usage ?? undefined)
    if (e.agentId !== undefined || state.gen !== gen) return r
    // A hook beneath this one may have sent the request at another effort; the chain's trace says which.
    state.sent = sentEffort(next.trace, e.effort)
    // The main loop's last request holds the context window, so its split is the window's own.
    if (r.usage) state.last = addSplit(NO_SPLIT, r.usage)
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    // A changed effort lasts one turn at most (effort-auto), so the line goes back to the session's setting.
    state.sent = undefined
    redrawLater($, state)
    $.clock.after(ROW_MS, () => void draw($, state))
    return r
  })

  // A plugin's own model calls and a compaction's summary are requests no transcript records, so they
  // count here, as /cost counts them. The engine's own side calls reach no hook and stay out.
  // A model call is an op event: its hooks resolve to `{ value }` or `{ deny }`, not the bare result.
  // The generation is read before the call, so a conversation begun while it ran drops its usage, which
  // belongs to the old one (AGENTS.md rule 3).
  on('model.fork', async ($, e, next) => {
    const gen = state.gen
    const r = await next(e)
    if (state.gen === gen) await countCall($, state, usageOf(valueOf(r)))
    return r
  })

  on('model.complete', async ($, e, next) => {
    const gen = state.gen
    const r = await next(e)
    if (state.gen === gen) await countCall($, state, usageOf(valueOf(r)))
    return r
  })

  on('session.compact', async ($, e, next) => {
    const gen = state.gen
    const r = await next(e)
    if (state.gen === gen) await countCall($, state, usageOf(r))
    return r
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const r = await next(e)
    if (GIT_COMMAND.test(e.command)) redrawLater($, state)
    return r
  })

  // The engine prints the plugin name in front of command text, so the text does not repeat it.
  on('command.run', { command: 'session-watch' }, async $ => ({ text: await commandText($, state) }))
}
