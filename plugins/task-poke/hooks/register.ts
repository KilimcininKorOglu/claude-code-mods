import type {} from '../types/sidebar'
import type { EngineInterface, Register, Timer } from 'claude-code'
import { counted, countLine, countTone, isPersonOrigin, namesList, readTurn, signatureOf, streamLine, workOf, type Count, type Tasks, type Work } from './tasks'

/** Pokes sent for one stretch of unfinished tasks, until the person sets another limit. */
export const DEFAULT_MAX_POKES = 99

/**
 * Pokes in a row that moved nothing before the mod stops: no task changed status and no file was edited,
 * though tools ran. A model that checks a blocked task again each time runs a tool at every poke (measured:
 * three more pokes went out after it had said both tasks were blocked). A poke answered with words alone
 * stops the mod at once, because the poke asks the model to say so and stop when a task is blocked.
 */
const MAX_UNMOVED = 3

/** The band `/task-poke limit <n>` takes; a value outside it is refused, never clamped. */
const MIN_LIMIT = 1
const MAX_LIMIT = 999

const ENABLED_KEY = 'enabled'
const LIMIT_KEY = 'limit'
const USAGE = 'expects nothing (the status), on, off or limit <n>'
const POKE_TEXT =
  'The task list still has unfinished tasks. Continue with the next pending or in-progress task. ' +
  'If a task is blocked or needs a decision from me, say so and stop.'

/** The section this mod owns in the shared sidebar: the count of the running stretch. */
const SECTION = { consumer: 'task-poke', key: 'pokes' }

/** Background work whose end wakes the session for certain, so the pokes wait for it with no limit. */
const AGENTS: readonly string[] = ['subagent', 'workflow']

/** How long the pokes wait for any other background work, counted from the first turn's end that lists it. */
const SHELL_WAIT_MS = 10 * 60_000

/** What the engine says of a tool the session does not offer: with TodoWrite in use there is no TaskList. */
const NO_TOOL = /\bno tool named\b/

/**
 * The on/off setting, the count of the running stretch, the last error logged, and the task list of the
 * last reading. The list is kept for a turn the engine's list cannot be read after, because
 * `$.session.messages()` answers the newest messages of a long transcript alone: a task created before that
 * window and never updated inside it is in no later replay of the transcript.
 */
type State = Count & {
  enabled: boolean
  /** Whether the person sent a prompt into this conversation; no poke goes out before one. */
  armed: boolean
  /** The tone of the last count line the transcript got, while the sidebar did not take it. */
  logged?: ReturnType<typeof countTone>
  lastError?: string
  /** Why the engine's list could not be read last time, so the same failure is said once. */
  listError?: string
  tasks: Tasks | null
  /** The pokes sent when something last moved, whether the last poke got words alone, and the list as last read. */
  movedAt: number
  onlyWords: boolean
  signature: string
  /** Background tasks in flight when the main loop last stopped, from `classic.Stop` just before `turn.complete`. */
  background: readonly { id: string; type: string }[]
  /** When a turn's end first listed each of them. */
  seen: Map<string, number>
  /** The work a turn's end left on a timer. */
  pending?: Timer
  /** Counts what ended a turn's end: a reading still in flight then belongs to a state that is over. */
  epoch: number
}

/** The limit a `/task-poke limit <word>` argument names, or undefined when it is not one. */
export function limitOf(arg: string): number | undefined {
  if (!/^\d{1,3}$/.test(arg)) return undefined
  const n = Number(arg)
  return n >= MIN_LIMIT && n <= MAX_LIMIT ? n : undefined
}

/** The answer of `/task-poke limit <n>`, or of an argument it cannot read. */
function limitText(limit: number | undefined): string {
  if (limit === undefined) return `limit expects a whole number from ${MIN_LIMIT} to ${MAX_LIMIT}`
  return `limit ${limit}: at most ${counted(limit, 'poke')} for one stretch of unfinished tasks`
}

/**
 * The count the person watches: a section of the shared sidebar, rewritten at each turn. With the sidebar
 * closed, and without that mod installed, the transcript gets the line when its colour changed since the
 * last one there, because a line per poke would fill it.
 */
async function toCount($: EngineInterface, state: State, open: number): Promise<void> {
  const line = countLine(open, state)
  try {
    if (await $.sidebar.set({ ...SECTION, title: 'task list', lines: [line], until: 'session', order: 20 })) return
  } catch {
    // The sidebar mod is not installed.
  }
  const tone = countTone(state)
  if (tone === state.logged) return
  state.logged = tone
  $.ui.log(line.text)
}

/** Takes the count down, because a finished list has nothing to show. */
async function clearCount($: EngineInterface, state: State): Promise<void> {
  state.logged = undefined
  try {
    await $.sidebar.clear(SECTION)
  } catch {
    // The sidebar mod is not installed.
  }
}

/** A finding the next count must not overwrite: an entry in the sidebar's stream, else the transcript line. */
async function toStream($: EngineInterface, key: string, title: string, text: string): Promise<void> {
  try {
    if (await $.sidebar.set({ consumer: 'task-poke', key, title, lines: [streamLine(text)], until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(text)
}

/** Takes back what the last turn's end decided or still reads, because what it was decided on no longer holds. */
function cancelPending(state: State): void {
  state.epoch += 1
  state.pending?.cancel()
  state.pending = undefined
}

/**
 * Runs the work a turn's end decided on from a timer, once the `turn.complete` hook the turn waits on has
 * returned. One piece waits at a time. Its failure is reported here, never retried.
 */
function later($: EngineInterface, state: State, ms: number, run: () => Promise<void>): void {
  cancelPending(state)
  state.pending = $.clock.after(ms, () => {
    state.pending = undefined
    void run().catch(async (err: unknown) => {
      if (state.enabled) await toStream($, 'failed', 'poke not sent', `the poke was not submitted: ${String(err)}`)
    })
  })
}

/**
 * Sends the poke as the person's own words (`asUser`), so the model reads the text alone, without the
 * `The task-poke plugin sent a message:` frame. A dropped one is reported, never retried; a mod turned off
 * since then says nothing.
 */
async function sendPoke($: EngineInterface, state: State, open: number): Promise<void> {
  state.pokes += 1
  state.stopped = false
  // Together, because the person can speak while the count is drawn, and the poke must not follow that prompt.
  const [sent] = await Promise.all([$.prompt.submit({ text: POKE_TEXT, asUser: true }), toCount($, state, open)])
  if (sent.drop !== undefined && state.enabled) await toStream($, 'dropped', 'poke dropped', `the poke was dropped: ${sent.drop}`)
}

/**
 * Why no poke goes out for this list, as the key and the text of the entry that says so, or undefined
 * while one may.
 */
function stopReason(state: State): [key: string, text: string] | undefined {
  if (state.onlyWords) {
    return ['stall', 'stopped after a poke that moved nothing: no task changed status and no tool ran. Send a prompt to start again.']
  }
  if (state.pokes - state.movedAt >= MAX_UNMOVED) {
    return ['stall', `stopped after ${MAX_UNMOVED} pokes that moved nothing: no task changed status and no file was edited. Send a prompt to start again.`]
  }
  if (state.pokes < state.max) return undefined
  return ['limit', `stopped after ${counted(state.pokes, 'poke')} with unfinished tasks. Send a prompt to reset the count.`]
}

/** The pokes stop here: the count turns red, and one entry says why. The next poke that goes out ends the stop. */
async function stop($: EngineInterface, state: State, open: number, [key, text]: [string, string]): Promise<void> {
  const isNew = !state.stopped
  state.stopped = true
  await toCount($, state, open)
  if (isNew) await toStream($, key, 'pokes stopped', text)
}

/**
 * Notes whether the turn moved something: a task changed status, or a file was edited. The answer to the
 * person's own prompt is no answer to a poke, so words alone there still get one.
 */
function trackStall(state: State, signature: string, work: Work): void {
  const moved = signature !== state.signature || work === 'edit'
  if (moved) state.movedAt = state.pokes
  state.onlyWords = !moved && work === 'words' && state.pokes > 0
  state.signature = signature
}

/** Writes the limit the person set; it holds across sessions, because it lives in $.store. */
async function setLimit($: EngineInterface, state: State, arg: string): Promise<string> {
  const limit = limitOf(arg)
  if (limit === undefined) return limitText(undefined)
  await $.store.set(LIMIT_KEY, limit)
  state.max = limit
  return limitText(limit)
}

/** The stored limit, or the default when nothing is stored and when the stored value is not one. */
async function readLimit($: EngineInterface): Promise<number> {
  const stored = await $.store.get(LIMIT_KEY)
  return typeof stored === 'number' && limitOf(String(stored)) !== undefined ? stored : DEFAULT_MAX_POKES
}

/** Starts the count of a new stretch: the person spoke, the conversation changed, or the mod was turned on or off. */
function resetCount(state: State): void {
  cancelPending(state)
  state.pokes = 0
  state.stopped = false
  state.movedAt = 0
  state.onlyWords = false
}

/** What turning the mod on or off does: the count starts again, and off takes it down. */
async function followSwitch($: EngineInterface, state: State): Promise<void> {
  resetCount(state)
  if (!state.enabled) await clearCount($, state)
}

/**
 * Reads the on/off setting and the limit from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it. A switch flipped there does here what
 * `on` and `off` do.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const was = state.enabled
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.max = await readLimit($)
  if (state.enabled !== was) await followSwitch($, state)
}

/**
 * The engine's own answer to TaskList, or undefined when it gives no list and the transcript has to
 * answer. The call carries no message into the conversation: it leaves no tool row and the model never
 * sees it (measured). A session that uses TodoWrite has no TaskList, so that failure is no finding; any
 * other is said once.
 */
async function engineList($: EngineInterface, state: State): Promise<unknown> {
  let error: string
  try {
    const answer = await $.tool.call({ tool: 'TaskList' })
    if (namesList(answer.result)) {
      state.listError = undefined
      return answer.result
    }
    error = answer.deny ?? 'the answer holds no list'
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  if (error !== state.listError && !NO_TOOL.test(error)) {
    await toStream($, 'unseeded', 'task list', `cannot read the engine's task list, the count is what the transcript holds: ${error}`)
  }
  state.listError = error
  return undefined
}

/**
 * A /clear, a resume or a branch puts another conversation under the running process, and only
 * classic.SessionStart names it. The list and the count of the old conversation no longer apply. The new
 * list is read at the first turn's end, never here: during the start of a resume or a branch the engine
 * still answers the list of the conversation left behind (measured).
 */
async function followNewConversation($: EngineInterface, state: State): Promise<void> {
  state.tasks = null
  state.signature = ''
  state.lastError = undefined
  state.listError = undefined
  state.background = []
  state.seen.clear()
  resetCount(state)
  if (state.enabled) await clearCount($, state)
}

/**
 * How long the pokes still wait for the background work in flight, 0 when they do not. Its notification
 * wakes the session, and a poke before that only buys a "waiting" reply (measured: three in a row while two
 * agents ran). A shell can run for the whole session, as a dev server does, so its wait has an end.
 */
function waitLeft(state: State, now: number): number {
  let left = 0
  for (const { id, type } of state.background) {
    const since = state.seen.get(id) ?? now
    state.seen.set(id, since)
    left = Math.max(left, AGENTS.includes(type) ? Infinity : since + SHELL_WAIT_MS - now)
  }
  return left
}

/** Draws the count while background work runs, and comes back when the wait for it ends. */
async function waitForWork($: EngineInterface, state: State, open: number, left: number): Promise<void> {
  if (left !== Infinity) {
    later($, state, left, async () => {
      await readSettings($, state)
      if (state.enabled) await afterTurn($, state)
    })
  }
  await toCount($, state, open)
}

/** A list the parser cannot read: each distinct error is reported once. */
async function unreadable($: EngineInterface, state: State, error: string): Promise<void> {
  if (error !== state.lastError) await toStream($, 'unreadable', 'task list', `cannot read the task list, no poke is sent: ${error}`)
  state.lastError = error
}

/**
 * Reads the task list after a main-loop turn and acts on it. The engine's list is asked at every turn's
 * end, because a subagent can finish a task the main loop's transcript says nothing of (measured). A bad
 * record in it, or in the transcript window, fails every later turn too, and no poke is sent while the
 * list is unreadable.
 */
async function afterTurn($: EngineInterface, state: State): Promise<void> {
  const epoch = state.epoch
  const messages = await $.session.messages()
  const engine = await engineList($, state)
  const now = await $.clock.now()
  if (epoch !== state.epoch) return
  const reading = readTurn(messages, state.tasks, engine)
  if (!reading.ok) return unreadable($, state, reading.error)
  state.lastError = undefined
  state.tasks = reading.tasks
  // A turn that only waits counts as no stall, so this comes before the stall is tracked.
  const left = waitLeft(state, now)
  if (left > 0 && reading.open > 0) return waitForWork($, state, reading.open, left)
  trackStall(state, signatureOf(reading.tasks), workOf(messages))
  if (reading.open === 0) return clearCount($, state)
  // A turn the person did not start, such as cache-warm's after a resume, must not set the tasks going.
  if (!state.armed || reading.askedUser) return toCount($, state, reading.open)
  const reason = stopReason(state)
  if (reason !== undefined) return stop($, state, reading.open, reason)
  later($, state, 0, () => sendPoke($, state, reading.open))
}

export const register: Register = on => {
  // Armed from the start, because a hooks reload in the middle of a conversation gets no SessionStart.
  const state: State = {
    enabled: true, armed: true, max: DEFAULT_MAX_POKES, pokes: 0, stopped: false, tasks: null,
    movedAt: 0, onlyWords: false, signature: '', background: [], seen: new Map(), epoch: 0,
  }

  on('session.start', async ($, e, next) => {
    await readSettings($, state)
    // Claude Code offers TaskCreate and TodoWrite on some models only, and without them there is nothing
    // to count. Turn them on unless the user set the variable. It must be set before next(e).
    if (state.enabled && (await $.env.get('CLAUDE_CODE_ENABLE_TODO_TOOLS')) === undefined) {
      await $.env.set('CLAUDE_CODE_ENABLE_TODO_TOOLS', '1')
    }
    const r = await next(e)
    // A reload runs this hook again over the same conversation, so the count stands: only the person, the
    // switch and a new conversation start it again. A first start begins at zero anyway.
    await $.command.register({
      name: 'task-poke',
      description: 'Continue automatically while the task list has unfinished tasks: status, on, off, limit (task-poke)',
      argumentHint: '[on | off | limit <n>]',
      immediate: true,
    })
    return r
  })

  on('command.run', { command: 'task-poke' }, async ($, e) => {
    const arg = String(e.args ?? '').trim()
    await readSettings($, state)
    if (arg === 'on' || arg === 'off') {
      // The store first: a write it refuses must leave this window on the setting the store holds.
      await $.store.set(ENABLED_KEY, arg === 'on')
      state.enabled = arg === 'on'
      await followSwitch($, state)
    } else if (arg.startsWith('limit')) {
      return { text: await setLimit($, state, arg.slice(5).trim()) }
    } else if (arg !== '' && arg !== 'status') {
      return { text: USAGE }
    }
    return { text: `${state.enabled ? 'on' : 'off'} · ${state.pokes}/${state.max} pokes since your last prompt` }
  })

  // Only the origin is read. The prompt text passes through untouched. This hook never sees its own pokes.
  // The count starts again before the prompt goes on, so a poke that waits on the timer cannot overtake it.
  on('prompt.submit', async (_, e, next) => {
    if (isPersonOrigin(e.origin)) {
      state.armed = true
      resetCount(state)
    }
    return next(e)
  })

  // The session is already at work: what the last turn's end decided is decided again at this turn's end.
  on('turn.start', async (_, e, next) => {
    if (e.agentId === undefined) cancelPending(state)
    return next(e)
  })

  // A compaction keeps the conversation and its tasks, and a subagent's start belongs to its own run.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.agent_id !== undefined || e.source === 'compact') return next(e)
    // Before next(e), so a prompt the person sends while the start still runs arms it again.
    state.armed = false
    const r = await next(e)
    // A new process holds no list and no count yet, and another window's count is not its own to take down.
    if (e.source === 'startup') return r
    await readSettings($, state)
    await followNewConversation($, state)
    return r
  })

  // The main loop's stop comes just before its turn.complete (measured: 3 ms), and carries the
  // background work still in flight. A subagent's stop is SubagentStop, so it never lands here.
  on('classic.Stop', async (_, e, next) => {
    state.background = e.background_tasks ?? []
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || e.reason !== 'answer') return r
    await readSettings($, state)
    if (!state.enabled) return r
    await afterTurn($, state)
    return r
  })
}
