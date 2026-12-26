import type {} from '../types/sidebar'
import type { EngineInterface, HookFailure, ModelForkResult, Register, TurnUsage } from 'claude-code'
import { responseUsd, writeUsd, type Usage } from './pricing'
import {
  AUTO_WARM_MS,
  KEEP_WARM_TEXT,
  PING_AFTER_MS,
  bareError,
  card,
  coldPingText,
  coldWriteShort,
  eventShort,
  fmtDuration,
  fmtTok,
  fmtUsd,
  freshState,
  HALT_KEEP_MS,
  hasWindow,
  idleText,
  isAhead,
  isCold,
  isDroppedRecord,
  isOver,
  isPingPeriod,
  isShortLived,
  isWarmPing,
  keepWarmLine,
  lastReadAt,
  noReplyText,
  NO_WINDOW,
  parseWarmArgs,
  pingLine,
  pingRecordOf,
  priceNow,
  resetForClear,
  scoreRequest,
  seedFromResume,
  stateText,
  statusText,
  tooLateText,
  TTL_MS,
  unsentText,
  wantsKeepWarm,
  windowLine,
  type Line,
  type PingOutcome,
  type PingRecord,
  type ResumeFields,
  type State,
  type WarmCommand,
} from './warm'

const PING_PROMPT = 'Reply with the single word: warm'
/** How long after a resume the keep-warm message waits, so the session is idle and a quick prompt of the person's goes first. */
const KEEP_WARM_AFTER_MS = 3000
/** How long a transcript line of an in-process /resume or /branch waits for that transcript to be on the screen. */
const NEW_TRANSCRIPT_MS = 1000
const KEY_ALWAYS = 'always'
/** Holds false while the mod is off; absent means on, so a fresh install is on. */
const KEY_ENABLED = 'enabled'
/** The answer of /cache-warm off, and of every command but one that turns it on while it is off. */
const OFF_TEXT = 'off in every session: no ping, no measuring and no line until /cache-warm, a window such as 90m, or always turns it on'
const DEADLINE = 'deadline:'
const EVERY = 'every:'
const WINDOW = 'window:'
const REQUEST = 'request:'
const LAST = 'last:'
const HALTED = 'halted:'

/** How often a running window's line is drawn again, so its minutes count down between turns and pings. */
const REDRAW_MS = 60_000

// The window and its ping period belong to the session that armed them, so a
// second session never inherits them and cannot turn them off. The always
// and enabled switches are global.
function deadlineKey(s: State): string {
  return DEADLINE + s.sid
}

function everyKey(s: State): string {
  return EVERY + s.sid
}

/** The running window's length, kept so a reloaded module arms it again as long when it runs out. */
function windowKey(s: State): string {
  return WINDOW + s.sid
}

/** The session's last main-loop request, kept for a module loaded into the running conversation. */
function requestKey(s: State): string {
  return REQUEST + s.sid
}

/** The session's last ping or turn read, kept so a reloaded module draws it again. */
function lastKey(s: State): string {
  return LAST + s.sid
}

/** When /cache-warm stop ended the always loop in this conversation, kept so a reloaded module keeps it ended. */
function haltedKey(s: State): string {
  return HALTED + s.sid
}

/** Records the last request that read the cache, in memory and in the store. */
async function keepLastRead($: EngineInterface, s: State, record: PingRecord): Promise<void> {
  s.lastRead = record
  await $.store.set(lastKey(s), record)
}

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/** Why a hook failed, as its `.catch` handler reads it. */
function hookFailureText(error: HookFailure): string {
  return error.message === undefined ? 'it took too long' : bareError(error.message)
}

/**
 * A failed hook's `.catch`: the event goes on either way, and a failure of the mod's own step gets one line,
 * because the engine reports it only in its debug log. An event that fails beneath the hook fails the hook
 * too, and its replay rejects again: that rejection is the caller's as it came, with no line from the mod.
 * Every hook here calls `next` first, so the replay always returns what that call settled to.
 */
async function reportHookFailure<R>($: EngineInterface, s: State, step: string, error: HookFailure, replay: () => Promise<R>): Promise<R> {
  const r = await replay()
  await logOnce($, s, step, `the ${step} step failed, ${hookFailureText(error)}`)
  return r
}

/**
 * Writes one transcript line. An in-process /resume or /branch puts its transcript on the screen after the
 * hook that takes it in, and a line written before that is lost with the transcript it stood in (measured).
 */
function toTranscript($: EngineInterface, s: State, text: string): void {
  if (!s.moving) $.ui.log(text)
  else $.clock.after(NEW_TRANSCRIPT_MS, () => { if (s.enabled) $.ui.log(text) })
}

/** One line about a step that failed: a yellow stream entry, or the transcript line while the sidebar does not take it; nothing while off. */
async function sayFailed($: EngineInterface, s: State, text: string): Promise<void> {
  if (s.enabled && !(await streamEntry($, 'failed', { text, kind: 'warn' }, 'a step failed'))) toTranscript($, s, text)
}

/**
 * Writes a failure line once per step: the same failure again says nothing new, so a store that stays down
 * does not write a line at every message, and a failure of another kind is said at once.
 */
async function logOnce($: EngineInterface, s: State, step: string, text: string): Promise<void> {
  if (!s.enabled || text === s.lastErrors.get(step)) return
  s.lastErrors.set(step, text)
  await sayFailed($, s, text)
}

function disarm(s: State): void {
  s.pending?.cancel()
  s.pending = null
}

/** The section this mod owns in the shared sidebar. */
const SECTION = { consumer: 'cache-warm', key: 'window' }

/** Writes one entry into the sidebar's stream under `key`, and answers whether the sidebar took it. */
async function streamEntry($: EngineInterface, key: string, line: Line, title = key): Promise<boolean> {
  try {
    return await $.sidebar.set({ ...SECTION, key, title, lines: [line], until: 'stream' })
  } catch {
    // The sidebar mod is not installed; the caller writes the transcript line.
    return false
  }
}

/**
 * Writes one event line; nothing while the mod is off. While a window or always runs it goes to the
 * transcript; with no window the sidebar's stream takes it, and the transcript does while the sidebar does
 * not. The short form stands under the section either way.
 */
async function logEvent($: EngineInterface, s: State, text: string, short: Line): Promise<void> {
  if (!s.enabled) return
  s.event = short
  if (hasWindow(s) || (await readAlways($, s)) || !(await streamEntry($, 'event', { text }))) toTranscript($, s, text)
}

/**
 * One entry in the sidebar's stream, which the sidebar keeps in its log file, so every ping attempt can be
 * read back later; the transcript line while the sidebar does not take it, and nothing while the mod is off.
 */
async function toStream($: EngineInterface, s: State, line: Line): Promise<void> {
  if (s.enabled && !(await streamEntry($, 'ping', line))) $.ui.log(line.text)
}

/**
 * Writes the window's state into the shared sidebar and answers whether it took it. The section also
 * carries the last transcript line under the state, faint: the first line says how long the window
 * holds, the second what the mod last did. A closed sidebar, and a sidebar mod that is not installed,
 * both answer false, so the transcript takes the state instead.
 */
async function toSidebar($: EngineInterface, s: State, line: Line): Promise<boolean> {
  try {
    const lines = [line, ...(s.event === undefined ? [] : [s.event])]
    return await $.sidebar.set({ ...SECTION, title: 'cache window', lines, until: 'session', order: 20 })
  } catch {
    // The sidebar mod is not installed.
    return false
  }
}

/**
 * Draws the window's state; nothing while the mod is off. The sidebar keeps a line either way: the window's
 * own line, or the faint idle line while none runs, so the section is never a snapshot of a window that
 * ended. While the sidebar does not take it, the transcript gets the state with clock times and no
 * countdown, and only when it changed since the last line written there, so a minute's redraw adds nothing.
 */
async function showStatusAt($: EngineInterface, s: State, now: number): Promise<void> {
  if (!s.enabled || (await toSidebar($, s, windowLine(s, now)))) return
  const text = stateText(s, now)
  if (text === s.shown) return
  s.shown = text
  toTranscript($, s, text)
}

async function showStatus($: EngineInterface, s: State): Promise<void> {
  await showStatusAt($, s, await $.clock.now())
}

/**
 * Deletes every session's ended window. A resumed session reads an ended window
 * as no window (`restore`), so keeping one only grows the store; a window still
 * running is left alone.
 */
async function prune($: EngineInterface, now: number): Promise<void> {
  for (const key of await $.store.keys()) {
    if (!key.startsWith(DEADLINE)) continue
    const deadline = await $.store.get(key)
    if (typeof deadline === 'number' && deadline > now) continue
    await $.store.delete(key)
    await $.store.delete(EVERY + key.slice(DEADLINE.length))
    await $.store.delete(WINDOW + key.slice(DEADLINE.length))
  }
}

/** The time a stored request or read record was made, or undefined for a value of another shape. */
function storedAt(key: string, value: unknown): number | undefined {
  if (key.startsWith(REQUEST) || key.startsWith(HALTED)) return typeof value === 'number' ? value : undefined
  return pingRecordOf(value)?.at
}

/**
 * Deletes every last request time, last read and stop of the always loop that `isDroppedRecord` names, this
 * session's own included. A stop is kept as long as a conversation may sit idle, the others as long as the cache.
 */
async function pruneRequests($: EngineInterface, s: State): Promise<void> {
  for (const key of await $.store.keys()) {
    const halt = key.startsWith(HALTED)
    if (!(halt || key.startsWith(REQUEST) || key.startsWith(LAST))) continue
    const at = storedAt(key, await $.store.get(key))
    // The clock is read after the record, so a record another window kept while this loop read is not ahead.
    const now = await $.clock.now()
    const own = key === requestKey(s) || key === lastKey(s) || key === haltedKey(s)
    if (isDroppedRecord(at, now, own, halt ? HALT_KEEP_MS : undefined)) await $.store.delete(key)
  }
}

/**
 * Reads the always switch from the store and answers it. Every session of every project shares the
 * switch, so it is read where it acts, and /cache-warm always or off in another session applies here.
 */
async function readAlways($: EngineInterface, s: State): Promise<boolean> {
  s.always = (await $.store.get(KEY_ALWAYS)) === true
  return s.always
}

async function restore($: EngineInterface, s: State, now: number): Promise<void> {
  const deadline = await $.store.get(deadlineKey(s))
  const every = await $.store.get(everyKey(s))
  const length = await $.store.get(windowKey(s))
  s.deadline = typeof deadline === 'number' && deadline > now ? deadline : 0
  // A period belongs to the window it was armed with: one left behind by a window that is gone (a delete
  // the store refused) would otherwise set the period of the next window a cold write arms.
  s.every = s.deadline > 0 && isPingPeriod(every) ? every : PING_AFTER_MS
  // A window stored without its length (0.9.0 kept none) runs out without coming back.
  s.window = s.deadline > 0 && typeof length === 'number' && length > 0 ? length : 0
  await readAlways($, s)
  s.lastRead = pingRecordOf(await $.store.get(lastKey(s)))
  s.halted = typeof (await $.store.get(haltedKey(s))) === 'number'
}

/** Ends the window in this session only: no ping goes out from here on. */
function endWindow(s: State, why: string | null): void {
  s.epoch++
  s.deadline = 0
  s.endless = false
  s.every = PING_AFTER_MS
  s.stopped = why
  disarm(s)
}

/**
 * Deletes this session's window from the store, its end last: a store that refuses part way still holds
 * the end, so the window it reads is one that runs, never a length or a period with no window to own them.
 */
async function forgetWindow($: EngineInterface, s: State): Promise<void> {
  await $.store.delete(everyKey(s))
  await $.store.delete(windowKey(s))
  await $.store.delete(deadlineKey(s))
}

/**
 * Stops the window from a timer or a hook: here at once, whatever the store does, so a ping the window no
 * longer wants is never paid. A store that keeps the window is said once, because a reload reads it back.
 */
async function stop($: EngineInterface, s: State, why: string | null): Promise<void> {
  endWindow(s, why)
  try {
    await forgetWindow($, s)
  } catch (err) {
    await logOnce($, s, 'stop', `the window stopped here, but the store did not delete it, so a reload brings it back and pings it, ${errorText(err)}`)
  }
  await showStatus($, s)
}

/**
 * Falls silent in this window: the window and its ping end and the section is cleared, and from here on
 * the mod measures, draws and writes nothing until a command turns it on.
 */
async function silence($: EngineInterface, s: State): Promise<void> {
  s.enabled = false
  s.renew = null
  s.halted = false
  s.event = undefined
  s.shown = NO_WINDOW
  endWindow(s, null)
  try {
    await $.sidebar.clear(SECTION)
  } catch {
    // The sidebar mod is not installed, so there is no section to clear.
  }
}

/**
 * Deletes this session's stored window once the mod is off, so turning it on again never brings back a
 * window the off ended. An off mod writes nothing, so a store that refuses is not said.
 */
async function forgetQuietly($: EngineInterface, s: State): Promise<void> {
  try {
    await forgetWindow($, s)
  } catch {
    // Off writes no line; the next start while off, or the next on, deletes it again.
  }
}

/**
 * Reads the on switch where it acts, so another window's /cache-warm off or on applies here at the next
 * hook. A change to off does here what the command does there.
 */
async function isOn($: EngineInterface, s: State): Promise<boolean> {
  const on = (await $.store.get(KEY_ENABLED)) !== false
  if (!on && s.enabled) {
    await silence($, s)
    if (s.sid) await forgetQuietly($, s)
  }
  s.enabled = on
  return on
}

/** Turns the mod on for a command that arms a window or always; the key is cleared only when it holds off. */
async function turnOn($: EngineInterface, s: State): Promise<void> {
  if ((await $.store.get(KEY_ENABLED)) === false) await $.store.delete(KEY_ENABLED)
  s.enabled = true
}

/** Lets the always loop run in this conversation again, after a window or always command. */
async function unhalt($: EngineInterface, s: State): Promise<void> {
  if (s.halted) await $.store.delete(haltedKey(s))
  s.halted = false
}

/**
 * Turns the mod off in every session until a command turns it on. The switch goes first, so a store that
 * refuses a delete after it still leaves every session silent, and a start while off deletes the window again.
 */
async function turnOff($: EngineInterface, s: State): Promise<string> {
  await $.store.set(KEY_ENABLED, false)
  await silence($, s)
  s.always = false
  await $.store.delete(KEY_ALWAYS)
  await forgetWindow($, s)
  await $.store.delete(haltedKey(s))
  return OFF_TEXT
}

/**
 * Ends the running window in this session, the store first, and keeps the mod on: it still measures, and a
 * cold write arms a window again. Under always the loop ends in this conversation alone, until /clear; the
 * stop is stored, so a reloaded module keeps it.
 */
async function stopHere($: EngineInterface, s: State): Promise<string> {
  const ran = hasWindow(s)
  await forgetWindow($, s)
  const halt = await readAlways($, s)
  if (halt) await $.store.set(haltedKey(s), await $.clock.now())
  s.halted = halt
  s.renew = null
  endWindow(s, null)
  await showStatus($, s)
  if (s.halted) return 'the always loop is stopped in this conversation until /clear; other sessions keep it'
  return ran ? 'stopped; a cold write arms a window again' : 'no window runs'
}

/**
 * Ends this session's endless loop once another session turned always off, before it pays for another
 * ping; answers whether nothing runs any more. A window this session armed itself is its own, and runs on.
 */
async function endedElsewhere($: EngineInterface, s: State): Promise<boolean> {
  if (!s.endless || (await readAlways($, s))) return false
  s.endless = false
  if (hasWindow(s)) return false
  await stop($, s, null)
  return true
}

/**
 * Follows the always switch as the store holds it now: another session's /cache-warm off ends this
 * session's endless loop, and its /cache-warm always starts one here, unless a window this session armed
 * itself runs.
 */
async function followAlways($: EngineInterface, s: State): Promise<void> {
  if (await endedElsewhere($, s)) return
  if ((await readAlways($, s)) && !hasWindow(s) && !s.halted) await startEndless($, s)
}

/**
 * Runs a timer's work and reports a throw. The engine takes nothing back from a timer's function, so a
 * rejection there would reach no one (measured: the test engine called it a rejection nothing handled).
 */
async function guarded($: EngineInterface, s: State, failure: string, work: () => Promise<void>): Promise<void> {
  try {
    await work()
  } catch (err) {
    await sayFailed($, s, `${failure}, ${errorText(err)}`)
  }
}

/** The minute's redraw of a running window, which first ends a loop another session turned off, or the mod. */
async function redraw($: EngineInterface, s: State): Promise<void> {
  if ((await isOn($, s)) && !(await endedElsewhere($, s))) await showStatus($, s)
}

/**
 * Reports a failure once per streak: a store that stays unreadable fails the redraw every minute, and a line
 * per minute would bury the transcript. A failure of another kind is said at once, and a redraw that runs
 * through ends the streak.
 */
async function redrawEachMinute($: EngineInterface, s: State): Promise<void> {
  try {
    await redraw($, s)
    s.lastErrors.delete('redraw')
  } catch (err) {
    await logOnce($, s, 'redraw', `the minute's redraw failed, ${errorText(err)}`)
  }
}

/** Schedules the next ping one period after the last request. */
async function arm($: EngineInterface, s: State): Promise<void> {
  disarm(s)
  const now = await $.clock.now()
  if (isOver(s, now)) {
    // Under always, a window that ran out gives way to the endless loop, its test period forgotten.
    if ((await readAlways($, s)) && !s.halted) return startEndless($, s)
    // A window that ran out of time is armed again by the next message, as long as this one was. A
    // window the ping stopped is not: the cache is gone there, and the cold write of the next message
    // arms its own window. The endless loop never reaches this.
    const again = s.window > 0 ? { window: s.window, every: s.every } : null
    await stop($, s, null)
    s.renew = again
    return showStatusAt($, s, now)
  }
  if (hasWindow(s) && s.lastRequestAt && !s.compacted && !isShortLived(s)) {
    const delay = Math.max(1000, s.lastRequestAt + s.every - now)
    s.pending = $.clock.after(delay, () => { void guarded($, s, 'the ping step failed', () => runPing($, s)) })
  }
  // A session with no window draws too, so the pane follows the state instead of holding the last one.
  await showStatusAt($, s, now)
}

/**
 * Records the ping's answer and schedules the next one. A ping that found the cache gone stops the window
 * and the endless loop of `always` alike: its write is gone long before the next ping (measured), which
 * would only pay for the whole context again. The next turn's write lasts the hour, and that turn starts
 * the loop again.
 */
async function settlePing($: EngineInterface, s: State, o: Scored, now: number): Promise<void> {
  const { usage, usd } = o
  await keepLastRead($, s, { kind: 'ping', read: usage.cache_read_input_tokens, write: usage.cache_creation_input_tokens, usd, at: now })
  if (o.kind === 'cold') {
    // The write this ping paid is a cold write of the session.
    s.coldWrites.push({ tokens: usage.cache_creation_input_tokens, usd })
    return stop($, s, coldPingText(usage, usd))
  }
  s.lastRequestAt = now
  await arm($, s)
}

/** Sends the ping's fork while the line reads `pinging…`; a throw comes back as its Error. */
async function forkPing($: EngineInterface, s: State): Promise<ModelForkResult | Error> {
  s.pinging = true
  await showStatus($, s)
  try {
    return await $.model.fork({ prompt: PING_PROMPT })
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err))
  } finally {
    s.pinging = false
  }
}

/** A ping whose reply read the cache: warm, or a write of the context the cache no longer held. */
type Scored = Extract<PingOutcome, { usage: Usage }>

/**
 * What the fork answered, as its stream entry says it: a ping, no reply to fork (a resume, or a module
 * loaded into one), or a failure. A reply without text still read the cache, so it is scored as a ping.
 */
function outcomeOf(s: State, reply: ModelForkResult | Error, now: number): PingOutcome {
  if (reply instanceof Error) return { kind: 'failed', reason: `the ping failed, ${errorText(reply)}` }
  if (!reply.isAnswered && reply.reason === 'nothing-to-fork') return { kind: 'unsent', reason: noReplyText(s, now) }
  if (!reply.isAnswered && reply.reason !== 'empty-reply') return { kind: 'failed', reason: unsentText(reply) }
  const price = priceNow(s)
  return { kind: isWarmPing(reply.usage) ? 'sent' : 'cold', usage: reply.usage, usd: price ? responseUsd(reply.usage, price) : null }
}

/**
 * Leaves out a ping whose cache is gone already, as after the computer slept: it would pay for the whole
 * context, and the next message would pay for it again. That message's request sets the next ping.
 */
async function skipPing($: EngineInterface, s: State, now: number): Promise<void> {
  await toStream($, s, pingLine({ kind: 'unsent', reason: tooLateText(s, now) }))
  await showStatusAt($, s, now)
}

async function ping($: EngineInterface, s: State): Promise<void> {
  s.pending = null
  if (!(await isOn($, s)) || !hasWindow(s) || (await endedElsewhere($, s))) return
  const now = await $.clock.now()
  // The window ended, or a request since the timer was set moved the ping later.
  if (isOver(s, now) || now - s.lastRequestAt < s.every - 1000) return arm($, s)
  // Known before any fork: a resumed process has no reply to fork (measured: `nothing-to-fork`).
  if (s.waitingReply) return showStatusAt($, s, now)
  if (isCold(s, now)) return skipPing($, s, now)
  const epoch = s.epoch
  const reply = await forkPing($, s)
  // The fork takes seconds: its answer is dated when it came, which is when the cache was last read.
  const at = await $.clock.now()
  // An off here or in another window while the fork was out leaves the answer with no line at all.
  if (!(await isOn($, s))) return
  const outcome = outcomeOf(s, reply, at)
  await toStream($, s, pingLine(outcome))
  // A window armed or stopped, the endless loop started, a compaction or a /clear while the fork was out:
  // the answer belongs to what was there before, so it only keeps its stream entry.
  if (s.epoch !== epoch) return showStatusAt($, s, at)
  await settleReply($, s, outcome, at)
}

/**
 * Acts on a ping's answer: a ping is scored; no reply to fork waits for the next reply, whose turn arms the
 * ping again; a failure stops the window with its reason.
 */
async function settleReply($: EngineInterface, s: State, o: PingOutcome, now: number): Promise<void> {
  if (!('reason' in o)) return settlePing($, s, o, now)
  if (o.kind === 'failed') return stop($, s, o.reason)
  s.waitingReply = true
  await showStatusAt($, s, now)
}

async function runPing($: EngineInterface, s: State): Promise<void> {
  try {
    await ping($, s)
  } catch (err) {
    await stop($, s, `the ping step failed, ${errorText(err)}`)
  }
}

/**
 * Writes a window to the store, its end last: a new window the store refuses part way has no end, so no
 * reload reads it as a window, and this session opens nothing.
 */
async function writeWindow($: EngineInterface, s: State, windowMs: number, every: number, deadline: number): Promise<void> {
  if (every === PING_AFTER_MS) await $.store.delete(everyKey(s))
  else await $.store.set(everyKey(s), every)
  await $.store.set(windowKey(s), windowMs)
  await $.store.set(deadlineKey(s), deadline)
}

/** Stores a window that begins now and answers its end. */
async function storeWindow($: EngineInterface, s: State, windowMs: number, every: number): Promise<number> {
  const deadline = await $.clock.now() + windowMs
  await writeWindow($, s, windowMs, every, deadline)
  return deadline
}

/** Opens in this session the window the store now holds, and arms its ping. */
async function openWindow($: EngineInterface, s: State, windowMs: number, every: number, deadline: number): Promise<void> {
  s.epoch++
  // A window armed under always replaces the endless loop until it runs out, so it has an end.
  s.endless = false
  s.every = every
  s.window = windowMs
  s.renew = null
  s.deadline = deadline
  s.stopped = null
  await arm($, s)
}

async function startWindow($: EngineInterface, s: State, windowMs: number, every: number): Promise<void> {
  await openWindow($, s, windowMs, every, await storeWindow($, s, windowMs, every))
}

/**
 * Deletes the window this session had before the endless loop took over, its end first: a reload reads a
 * window by its end alone, so a length or a period the store keeps without it is never read again. Answers
 * what the store kept, or null; the loop runs either way, because the switch is already stored.
 */
async function forgetOldWindow($: EngineInterface, s: State): Promise<string | null> {
  try {
    await $.store.delete(deadlineKey(s))
  } catch (err) {
    return `the store did not delete the window this session had, so a reload after another session turns always off brings it back and pings it, ${errorText(err)}`
  }
  try {
    await $.store.delete(everyKey(s))
    await $.store.delete(windowKey(s))
  } catch (err) {
    return `the store did not delete the length and the period of the window this session had, which no window reads any more, ${errorText(err)}`
  }
  return null
}

/**
 * Starts the endless loop of `always`: a ping every period until `/cache-warm off`, with no end time.
 * It writes no per-session deadline, so the switch stays one global key that every session of every
 * project reads at its start. Answers what the store kept of the old window, or null.
 */
async function openEndless($: EngineInterface, s: State): Promise<string | null> {
  s.epoch++
  s.every = PING_AFTER_MS
  s.window = 0
  s.renew = null
  s.deadline = 0
  s.endless = true
  s.stopped = null
  const kept = await forgetOldWindow($, s)
  await arm($, s)
  return kept
}

/** Starts the endless loop from a hook, and says once what the store kept of the old window. */
async function startEndless($: EngineInterface, s: State): Promise<void> {
  const kept = await openEndless($, s)
  if (kept !== null) await logOnce($, s, 'always', kept)
}

async function registerCommands($: EngineInterface): Promise<void> {
  await $.command.register({
    name: 'cache-warm',
    description: 'Keep the prompt cache warm: bare for 6h, a window such as 90m, always, stop, off, or status (cache-warm)',
    argumentHint: '[6h | 90m [every 2m] | always | stop | off | status]',
    immediate: true,
  })
  await $.command.register({
    name: 'cache-status',
    description: 'Prompt cache state, cold price and this session\'s cold writes (cache-warm)',
    immediate: true,
  })
}

/**
 * Answers whether the command acts: off always does, a window or always turns the mod on first, and any
 * other command only answers that the mod is off while it is.
 */
async function mayAct($: EngineInterface, s: State, kind: WarmCommand['kind']): Promise<boolean> {
  if (kind === 'off') return true
  if (kind === 'arm' || kind === 'always') {
    await turnOn($, s)
    return true
  }
  return isOn($, s)
}

async function warmCommand($: EngineInterface, s: State, args: string): Promise<string> {
  const command = parseWarmArgs(args)
  if (command.kind === 'error') return command.text
  if (!(await mayAct($, s, command.kind))) return OFF_TEXT
  await loadStored($, s)
  switch (command.kind) {
    case 'status':
      await followAlways($, s)
      return statusText(s, await $.clock.now()) ?? idleText(s)
    case 'stop':
      return stopHere($, s)
    case 'off':
      return turnOff($, s)
    case 'always': {
      await $.store.set(KEY_ALWAYS, true)
      s.always = true
      await unhalt($, s)
      // The switch is stored, so always is on whatever the steps after it do: the answer says both.
      const on = `always on: a ping every ${fmtDuration(PING_AFTER_MS)} with no end, in this session and in every later session of every project; /cache-warm off turns it off for good`
      const kept = await openEndless($, s).catch((err: unknown) => `the ping was not set in this session, so the first one goes a period after the next turn, ${errorText(err)}`)
      return kept === null ? on : `${on}; ${kept}`
    }
    case 'arm':
      await unhalt($, s)
      await startWindow($, s, command.window, command.every)
      return `on for ${fmtDuration(command.window)}, a ping ${fmtDuration(command.every)} after each idle stretch keeps the cache read, not re-written`
  }
}

/**
 * Starts the conversation /clear opens under `sid`. The old window is ended in any case, also when its keys
 * cannot be deleted, so nothing of the old session's id or window carries into the new one, which has nothing
 * stored to read.
 */
async function clearSession($: EngineInterface, s: State, sid: string): Promise<void> {
  // An off mod ended the old window when it fell silent, and reads the new conversation once it is on again.
  let on = false
  try {
    // A switch that cannot be read still drops the old id below, so the next conversation writes under its own.
    on = await isOn($, s)
    // Also when the start could not read the old window: its keys are this id's, and they end here.
    if (on) await stop($, s, null)
    // A stop of the always loop holds until /clear, so the old conversation's stop ends with it.
    if (on && s.halted) await $.store.delete(haltedKey(s))
  } finally {
    resetForClear(s)
    s.sid = sid
    s.loaded = false
  }
  if (!on) return
  s.loaded = true
  // stop drew the state before the reset; the pane shows the cleared one either way.
  if (await readAlways($, s)) await startEndless($, s)
  else await showStatus($, s)
}

/** What a resume or a fork says about the conversation it opens. */
type SessionEntry = ResumeFields & { session_id: string }

/**
 * Leaves the conversation this module held for the one an in-process /resume or /branch opens. The one left
 * keeps its stored window, so a return within it reads it again, and gets no ping from here on. A branch
 * holds the same context and so the same cache, which is why the running window goes on in it with the time
 * it has left, and a stop of the always loop holds there too.
 */
async function moveSession($: EngineInterface, s: State, e: SessionEntry): Promise<void> {
  // A read of the left conversation still under way would otherwise land in the new one.
  await isLoaded($, s)
  const { deadline, window, every, halted } = s
  endWindow(s, null)
  resetForClear(s)
  s.sid = e.session_id
  s.loaded = false
  // Off ends every window, so one stored for this conversation must not come back when the mod is on again.
  if (!s.enabled) return forgetQuietly($, s)
  // The event dates the last request, so the read that follows never asks the transcript for it: the engine
  // can still name the left conversation's file here, as it does its id.
  const now = await $.clock.now()
  seedFromResume(s, e, now)
  if (e.source !== 'fork') return
  if (deadline > 0) await writeWindow($, s, window, every, deadline)
  if (halted) await $.store.set(haltedKey(s), now)
}

/**
 * Takes in the conversation a session start names. The id is the event's: $.session.id() still answers the
 * conversation left behind while the start of an in-process resume or fork runs.
 */
async function enterSession($: EngineInterface, s: State, e: SessionEntry): Promise<void> {
  const moved = s.sid !== '' && s.sid !== e.session_id
  s.moving = moved
  if (moved) await moveSession($, s, e)
  s.sid = e.session_id
  // The conditions are read when the timer fires, which scheduleKeepWarm starts after session.start too.
  // A fork has no reply of its own to fork either, so it waits like a resume.
  if (e.source === 'resume' || e.source === 'fork') s.keepWarmDue = true
  // The last ping this session kept, also when this seam runs before session.start read it.
  const ready = await isLoaded($, s)
  // An off mod measures nothing, the resumed cache included.
  const line = s.enabled ? seedFromResume(s, e, await $.clock.now()) : null
  if (line && ready) await logEvent($, s, line, eventShort(line))
  // No session.start follows a move, so the pane is drawn here.
  if (moved) await showStatus($, s)
  scheduleKeepWarm($, s)
}

/** The origins of a message the person sent themselves, which is what arms a window again. */
const USER_ORIGINS: readonly string[] = ['composer', 'bridge', 'sdk']

/**
 * Arms the window again with the person's next message, as long as the one that ran out of time was and
 * with the same ping period. A message whose origin the engine does not name arms nothing, so a plugin's
 * own prompt never renews a window the person let end.
 */
async function renewWindow($: EngineInterface, s: State, kind: string | undefined): Promise<void> {
  const again = s.renew
  if (again === null || s.deadline || kind === undefined || !USER_ORIGINS.includes(kind)) return
  const deadline = await storeWindow($, s, again.window, again.every)
  // The line is written once the store holds the window and before it opens, so the sidebar's redraw
  // already carries it, and a window the store refused writes none.
  const text = `the ${fmtDuration(again.window)} window ran out; this message arms another one. /cache-warm stop stops it.`
  await logEvent($, s, text, eventShort(`window armed again for ${fmtDuration(again.window)}`))
  await openWindow($, s, again.window, again.every, deadline)
}

/** Keeps what the turn read and cost, and the context it left. */
async function measure($: EngineInterface, s: State, u: TurnUsage, now: number): Promise<void> {
  if (u.model) s.model = u.model
  // A turn's usage sums its requests, so this is what the whole turn read and cost.
  const price = priceNow(s)
  // The engine's live window figure is the context; without it the last request's prompt stands.
  const live = (await $.session.usage()).context.tokens
  if (live && live > 0) s.ctx = live
  // The context is one request's prompt, which decides a long-prompt rate; the summed usage is not.
  await keepLastRead($, s, { kind: 'turn', read: u.cache_read_input_tokens, write: u.cache_creation_input_tokens, usd: price ? responseUsd(u, price, s.ctx) : null, at: now })
}

/** Counts the turn's requests that re-wrote the context as cold writes, and keeps the cache warm after them. */
async function scoreColdWrites($: EngineInterface, s: State, writes: readonly number[], now: number): Promise<void> {
  if (writes.length === 0) return
  for (const tokens of writes) s.coldWrites.push({ tokens, usd: writeUsd(tokens, priceNow(s), s.ctx) })
  const write = writes.reduce((sum, tokens) => sum + tokens, 0)
  const usd = writeUsd(write, priceNow(s), s.ctx)
  // The endless loop already keeps this cache; a window with an end would only shorten it. A cache that
  // lives no longer than the ping period is one no window keeps.
  if (s.endless || isShortLived(s) || s.deadline >= now + AUTO_WARM_MS) return
  const deadline = await storeWindow($, s, AUTO_WARM_MS, s.every)
  // The line is written once the store holds the window and before it opens, so the sidebar's redraw
  // already carries it, and a window the store refused promises nothing.
  await logEvent($, s, `cold write of ${fmtTok(write)} tokens paid (${fmtUsd(usd)}). Keeping the cache warm for ${fmtDuration(AUTO_WARM_MS)}; /cache-warm stop stops it.`, coldWriteShort(write, usd))
  await openWindow($, s, AUTO_WARM_MS, s.every, deadline)
}

/**
 * Whether the session bills fast mode rates, as far as the settings say: `/fast` writes `fastMode`, and
 * `fastModePerSessionOptIn` starts every session with fast mode off whatever `fastMode` holds. Read at
 * each turn, because `/fast` can change it mid-session.
 */
async function readFast($: EngineInterface, s: State): Promise<void> {
  const settings = await $.settings.read() as { fastMode?: unknown; fastModePerSessionOptIn?: unknown }
  s.fast = settings.fastMode === true && settings.fastModePerSessionOptIn !== true
}

async function afterTurn($: EngineInterface, s: State, durationMs: number, usage: TurnUsage | undefined): Promise<void> {
  const now = await $.clock.now()
  await readFast($, s)
  // turn.step stamps each request; when no step of this turn did, the turn's end is the floor.
  if (now - s.lastRequestAt > durationMs) s.lastRequestAt = now
  await $.store.set(requestKey(s), s.lastRequestAt)
  s.compacted = false
  s.waitingReply = false
  // The stop reason and the line under it belong to the window that ended: one turn later the pane
  // carries the idle line instead, and the reason stays in the transcript.
  if (s.stopped) {
    s.stopped = null
    s.event = undefined
  }
  // `always` runs until /cache-warm off, so a ping that failed or found the cache gone stopped the loop until this turn only:
  // the next turn starts it again. Without this the session keeps `always` stored while running no
  // loop, and the next cold write arms a 6h window in its place. A window the person armed by hand
  // holds, because it is a window of its own. The switch is read from the store, so another session's
  // /cache-warm always or off applies here too.
  await followAlways($, s)
  const cold = s.turnCold
  s.turnCold = []
  if (usage) await measure($, s, usage, now)
  await scoreColdWrites($, s, cold, now)
  await arm($, s)
}

/**
 * Stamps a main-loop request. The request writes the cache a compaction dropped, and it sets the ping
 * when none is pending: a turn's end sets it otherwise, so the first turn of a session, or the first
 * after /clear or a compaction, would run one long tool call past the hour with no ping. A pending ping
 * reads the newest request when it fires and moves itself later, so a later step sets nothing.
 */
async function stampRequest($: EngineInterface, s: State): Promise<void> {
  s.lastRequestAt = await $.clock.now()
  s.compacted = false
  // This request's reply is one the engine can fork, and the ping it arms comes long after it.
  s.waitingReply = false
  if (s.pending === null && hasWindow(s)) await arm($, s)
}

/**
 * The time of the last request of a conversation this module did not see: a reloaded module starts with
 * no request time, and `always` would wait for the first turn to arm its ping. Each turn's end keeps that
 * time in the store, and each ping keeps its own read (`restore` put it in `s.lastRead`); the later of the
 * two counts, because a session kept warm by pings alone has a last turn older than the cache it holds.
 * Only a session with neither kept (one that ran an older version) reads the last write of its
 * transcript, which a reload's own line moves to the reload. Only a cache that is still warm is taken, so
 * a reload never pays for a cold ping the next message would pay anyway. A ping that found the cache gone
 * read none, so it moves nothing here.
 */
async function seedLastRequest($: EngineInterface, s: State, now: number): Promise<void> {
  const kept = await $.store.get(requestKey(s))
  const latest = Math.max(typeof kept === 'number' ? kept : 0, lastReadAt(s))
  if (latest === 0) return seedFromTranscript($, s)
  if (now - latest < TTL_MS) s.lastRequestAt = latest
}

/**
 * Starts what the store holds for a loaded conversation: it seeds the last request, then runs the endless
 * loop of `always`, which every session of every project starts whatever window this one left, or else
 * this session's own window, whose ping goes one period after that request like any window's.
 */
async function startStored($: EngineInterface, s: State, now: number): Promise<void> {
  const live = (await $.session.usage()).context.tokens
  if (live) s.ctx = live
  // A loaded conversation this module has not seen a request of: a reload, or an update mid-session.
  if (live && !s.lastRequestAt) await seedLastRequest($, s, now)
  if (s.always && !s.halted) await startEndless($, s)
  else if (hasWindow(s)) await arm($, s)
}

/**
 * Reads the session id and what the store holds for it, once. Every hook and command that acts on the
 * window waits for this first, so one that comes while the session start still reads waits for that same
 * read instead of acting on a window that is not there yet; a read that failed is tried again by the next.
 */
async function loadStored($: EngineInterface, s: State): Promise<void> {
  if (s.loaded) return
  s.loading ??= readStored($, s).finally(() => { s.loading = undefined })
  await s.loading
}

async function readStored($: EngineInterface, s: State): Promise<void> {
  s.sid ||= await $.session.id()
  // An off mod prunes, seeds and arms nothing; it only deletes the window this session kept, and stays
  // unread, so the first hook after it is on again reads everything.
  if (!(await isOn($, s))) return forgetQuietly($, s)
  const now = await $.clock.now()
  await prune($, now)
  await pruneRequests($, s)
  await restore($, s, now)
  await readFast($, s)
  // A reload gets no classic.SessionStart, and a ping can come before the first turn names the model.
  s.model ??= await $.session.model()
  await startStored($, s, now)
  s.loaded = true
}

/**
 * Whether the mod is on and the stored state is read; a read that fails is said once, and the hook acts on
 * nothing. The switch is read here, at every hook that acts, so another window's off applies at once.
 */
async function isLoaded($: EngineInterface, s: State): Promise<boolean> {
  try {
    // The id comes first, so a /clear after a switch that could not be read still ends this id's window.
    s.sid ||= await $.session.id()
    return (await isOn($, s)) && (await isRead($, s))
  } catch (err) {
    await logOnce($, s, 'load', `the stored window of this session was not read, ${errorText(err)}; the next message, turn or command reads it again`)
    return false
  }
}

/** Whether the stored state is read, from the copy of the switch the last hook left; for turn.step. */
async function isRead($: EngineInterface, s: State): Promise<boolean> {
  try {
    await loadStored($, s)
    return s.loaded
  } catch (err) {
    await logOnce($, s, 'load', `the stored window of this session was not read, ${errorText(err)}; the next message, turn or command reads it again`)
    return false
  }
}

/**
 * Sends the keep-warm message after a resume. The resumed process has no reply to fork, so no ping can
 * go before one comes, and the cache would lapse an hour after the last request while the person wrote
 * nothing. The message is a real turn: it reads the cache, and its end arms the ping again. It runs from
 * a timer as the person's own words (`asUser`), so the model reads it without the plugin frame; a dropped
 * or failed submit is reported.
 */
async function keepWarmAfterResume($: EngineInterface, s: State): Promise<void> {
  if (!(await isLoaded($, s))) return
  await followAlways($, s)
  const now = await $.clock.now()
  if (!wantsKeepWarm(s, now)) return
  await toStream($, s, keepWarmLine(s, now))
  try {
    const res = await $.prompt.submit({ text: KEEP_WARM_TEXT, asUser: true })
    if (res.drop !== undefined) await toStream($, s, pingLine({ kind: 'failed', reason: `the keep-warm message was dropped: ${res.drop}` }))
  } catch (err) {
    await toStream($, s, pingLine({ kind: 'failed', reason: `the keep-warm message was not sent: ${errorText(err)}` }))
  }
}

/**
 * Starts the keep-warm wait once both start hooks ran: classic.SessionStart names the resume, and
 * session.start reads the switch, the window and whether the session is interactive. The two settle in no
 * fixed order: with every mod of the marketplace loaded, session.start settled four seconds after
 * classic.SessionStart (measured on 2.1.285), so a wait started by classic.SessionStart alone read a session
 * that had not started and sent nothing.
 */
function scheduleKeepWarm($: EngineInterface, s: State): void {
  if (!s.started || !s.keepWarmDue) return
  s.keepWarmDue = false
  $.clock.after(KEEP_WARM_AFTER_MS, () => { void guarded($, s, 'the keep-warm message was not sent', () => keepWarmAfterResume($, s)) })
}

/**
 * The engine names the transcript, so a shell `cd` or a config directory of its own does not move the
 * file this reads (measured on 2.1.339: the path stayed the same after `cd alt`). A last write ahead of the
 * clock is no request: a clock set back leaves it there.
 */
async function seedFromTranscript($: EngineInterface, s: State): Promise<void> {
  const { transcriptPath: path } = await $.session.info()
  if (path === '') {
    await sayFailed($, s, 'the last request time of this session was not read: the session keeps no transcript on this machine')
    return
  }
  try {
    if (!(await $.fs.exists(path))) {
      await sayFailed($, s, `the last request time of this session was not read: ${path} does not exist`)
      return
    }
    const { mtimeMs } = await $.fs.stat(path)
    // The clock is read after the file, so the line a reload writes while this reads is not ahead.
    const now = await $.clock.now()
    if (!isAhead(mtimeMs, now) && now - mtimeMs < TTL_MS) s.lastRequestAt = mtimeMs
  } catch (err) {
    await sayFailed($, s, `the last request time of this session was not read from ${path}: ${errorText(err)}`)
  }
}

export const register: Register = on => {
  const s = freshState()

  // The steps that cannot fail come first, and the command registration last, so a store or a registration
  // that fails leaves the timers and the stored window running.
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    s.interactive = e.isInteractive
    s.started = true
    scheduleKeepWarm($, s)
    // A -p run draws nothing, so only an interactive session redraws on a timer, and only while a window runs.
    if (e.isInteractive) $.clock.every(REDRAW_MS, () => { if (hasWindow(s)) void redrawEachMinute($, s) })
    if (await isLoaded($, s)) await showStatus($, s)
    await registerCommands($)
    return r
  }).catch(($, e, next) => reportHookFailure($, s, 'session start', next.error, () => next(e)))

  // /clear arrives only through the classic seam, and a resume brings the
  // fields Claude Code computes for settings hooks.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined) return r
    if (e.source === 'clear') await clearSession($, s, e.session_id)
    else await enterSession($, s, e)
    s.moving = false
    return r
  }).catch(($, e, next) => reportHookFailure($, s, 'session start', next.error, () => next(e)).finally(() => { s.moving = false }))

  // Only the origin is read; the prompt text passes through untouched.
  on('prompt.submit', async ($, e, next) => {
    const r = await next(e)
    if (await isLoaded($, s)) await renewWindow($, s, (e.origin as { kind?: string } | undefined)?.kind)
    return r
  }).catch(($, e, next) => reportHookFailure($, s, 'prompt', next.error, () => next(e)))

  on('command.run', { command: 'cache-warm' }, async ($, e) => ({ text: await warmCommand($, s, String(e.args ?? '')) }))

  on('command.run', { command: 'cache-status' }, async $ => {
    if (!(await isOn($, s))) return { text: OFF_TEXT }
    await loadStored($, s)
    await followAlways($, s)
    return { text: card(s, await $.clock.now()) }
  })

  on('turn.step', async function* ($, e, next) {
    // A .catch here would replay next and send the request twice, so the step
    // catches its own failure and the request goes out once either way.
    // The switch is the copy the last hook read: a request step reads no setting.
    const main = !e.agentId && s.enabled && (await isRead($, s))
    if (main) {
      try {
        await stampRequest($, s)
      } catch (err) {
        await logOnce($, s, 'request', `the request step failed, ${errorText(err)}`)
      }
    }
    const r = yield* next(e)
    // Each request is scored on its own: a turn's summed usage counts a warm turn of many steps as a re-write.
    if (main && r.usage) scoreRequest(s, r.usage)
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId && (await isLoaded($, s))) await afterTurn($, s, e.durationMs, e.usage)
    return r
  }).catch(($, e, next) => reportHookFailure($, s, 'turn end', next.error, () => next(e)))

  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId || !(await isOn($, s))) return r
    s.epoch++
    s.compacted = true
    s.ctx = 0
    disarm(s)
    await showStatus($, s)
    return r
  }).catch(($, e, next) => reportHookFailure($, s, 'compaction', next.error, () => next(e)))
}
