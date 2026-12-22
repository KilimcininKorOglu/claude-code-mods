import { breakEvenPings, hasFastRate, priceOf, readUsd, writeUsd, type Price, type Usage } from './pricing'

const MIN = 60 * 1000
const HOUR = 60 * MIN

/** The 1-hour cache tier the main conversation uses. */
export const TTL_MS = HOUR
/** The tier the main conversation falls to while Claude Code asks for no hour. */
const SHORT_TTL_MS = 5 * MIN
/** How long another session's stop of the always loop is kept: a conversation idle this long is taken as gone. */
export const HALT_KEEP_MS = 7 * 24 * HOUR
/** The ping lands this long after the last request, well inside the hour. */
export const PING_AFTER_MS = 50 * MIN
/** The floor of the `every` test setting. */
export const MIN_PING_MS = MIN
/** The ceiling of the `every` test setting: a later ping would come after the one-hour cache is gone. */
export const MAX_PING_MS = 55 * MIN
/** The window armed after a paid cold write. */
export const AUTO_WARM_MS = 6 * HOUR
/** The window of a bare /cache-warm; `always` runs with no window. */
export const DEFAULT_WINDOW_MS = 6 * HOUR
/** Below this context a cold resume is not worth a line. */
export const BIG_TOKENS = 50_000
/** A request is a cold write only when the prompt before it was larger than this. */
const COLD_WRITE_MIN_CONTEXT = 20_000
/** A warm ping writes only its own message; a write of this share of the read or more means the prefix broke. */
const WARM_WRITE_RATIO = 0.1

/** The last request that read the cache: a ping, or a main-loop turn, whichever came last. */
export interface PingRecord {
  kind: 'ping' | 'turn'
  read: number
  write: number
  usd: number | null
  /** When the answer came, in ms since the epoch. */
  at: number
}

/**
 * An engine failure's text without the error class and the mod's name the engine puts in front of it,
 * which the engine already prints in front of every line the mod logs.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^cache-warm: /, '')
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** A record kept in the store, or null when the stored value is of another shape. */
export function pingRecordOf(value: unknown): PingRecord | null {
  if (typeof value !== 'object' || value === null) return null
  const r = value as Record<string, unknown>
  if (r.kind !== 'ping' && r.kind !== 'turn') return null
  if (!isCount(r.read) || !isCount(r.write) || !isCount(r.at)) return null
  if (r.usd !== null && !isCount(r.usd)) return null
  return { kind: r.kind, read: r.read, write: r.write, usd: r.usd, at: r.at }
}

/** Whether a time is ahead of the clock: the mod never writes one, but a clock set back leaves its own ahead. */
export const isAhead = (at: number, now: number): boolean => at > now

/**
 * Whether a session start deletes a stored request or read record: one of any session ahead of the clock,
 * and of another session one of no time or older than the cache, which is gone by then. This session's own
 * record otherwise stays: its age tells the seed the cache is gone, and the next turn rewrites it.
 */
export function isDroppedRecord(at: number | undefined, now: number, own: boolean, keep: number = TTL_MS): boolean {
  if (at !== undefined && isAhead(at, now)) return true
  if (own) return false
  return at === undefined || now - at >= keep
}

/** How much of a request's cache write lives five minutes and how much an hour; absent where the API names neither. */
export type Lifetimes = { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }

export interface ColdWrite {
  tokens: number
  usd: number | null
}

export interface State {
  sid: string
  /** When the keep-warm window ends; 0 means off. `endless` runs with no deadline at all. */
  deadline: number
  /** The `always` loop: a ping every period until /cache-warm stop or off, with no end time. */
  endless: boolean
  /** The mod is on: false after /cache-warm off, here or in another window, until a command turns it on. */
  enabled: boolean
  /** /cache-warm stop ended the `always` loop in this conversation, so the switch starts no loop here until /clear. */
  halted: boolean
  /** The last window state written to the transcript while the sidebar did not take it. */
  shown: string
  /** How long the running window was armed for, so one that runs out can start again as long. */
  window: number
  /** The window the next message of the person starts again; null when none ran out. */
  renew: { window: number; every: number } | null
  every: number
  always: boolean
  lastRequestAt: number
  /** How long the cache holds after a request: what the API gave the main loop's last write. */
  ttl: number
  model: string | null
  /** The `fastMode` setting is on and not reset per session, so a model with fast rates bills them. */
  fast: boolean
  ctx: number
  compacted: boolean
  coldWrites: ColdWrite[]
  /** The writes of this turn's requests that re-wrote the context, scored when the turn ends. */
  turnCold: number[]
  /**
   * Counts every change of what a ping is sent for: a window armed or stopped, the endless loop started,
   * a compaction, a /clear. A ping whose fork comes back under another count only writes its stream entry.
   */
  epoch: number
  pending: { cancel: () => void } | null
  lastRead: PingRecord | null
  stopped: string | null
  /** The short form of the last transcript line, drawn faint under the window line in the sidebar. */
  event?: Line
  /** A ping's fork is out; the line says so until its answer comes. */
  pinging: boolean
  /**
   * The engine has no reply of this process to fork, as after a resume (measured: `nothing-to-fork`
   * until the first reply), so no ping can go before the next reply.
   */
  waitingReply: boolean
  /** Only an interactive session sends the keep-warm message after a resume. */
  interactive: boolean
  /** When this process resumed the conversation; 0 when it did not. */
  resumedAt: number
  /** session.start has read the switch, the window and whether the session is interactive. */
  started: boolean
  /** A resume waits to send the keep-warm message until session.start has run too. */
  keepWarmDue: boolean
  /** The last failure line written per step, so the same failure again says nothing new. */
  lastErrors: Map<string, string>
  /**
   * The session id and what the store holds for it were read. Until then no hook writes a key, because
   * a key written with no id, or a window written over the one stored, would lose the stored state.
   */
  loaded: boolean
  /** The read of the stored state in flight, which every hook that needs it waits for instead of starting another. */
  loading?: Promise<void>
  /** An in-process /resume or /branch is being taken in, and its transcript is not on the screen yet. */
  moving: boolean
}

/** The rates the session bills now: its model, at fast mode rates while the setting says so. */
export function priceNow(s: State): Price | null {
  return priceOf(s.model, s.fast)
}

export function freshState(): State {
  return {
    sid: '', deadline: 0, endless: false, enabled: true, halted: false, shown: NO_WINDOW, window: 0, renew: null, every: PING_AFTER_MS, always: false, lastRequestAt: 0, ttl: TTL_MS, model: null, fast: false, ctx: 0,
    compacted: false, coldWrites: [], turnCold: [], epoch: 0, pending: null, lastRead: null, stopped: null, pinging: false, waitingReply: false, interactive: false, resumedAt: 0,
    started: false, keepWarmDue: false, lastErrors: new Map(), loaded: false, moving: false,
  }
}

/** A duration such as `6h`, `90m` or `2h30m` in ms; null for any other text and for one no clock can add exactly. */
export function parseDuration(text: string): number | null {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(text.trim())
  if (!m || (m[1] === undefined && m[2] === undefined)) return null
  const ms = (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * MIN
  return Number.isSafeInteger(ms) ? ms : null
}

export function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / MIN))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h >= 48) return `${Math.floor(h / 24)}d ${h % 24}h`
  if (h === 0) return `${m}m`
  return m > 0 ? `${h}h ${m}m` : `${h}h`
}

export function fmtUsd(usd: number | null): string {
  if (usd == null) return 'n/a'
  return '$' + (usd >= 100 ? usd.toFixed(0) : usd.toFixed(2))
}

/** A token count as `830`, `245k` or `1.2M`; one that rounds to a thousand thousands is a million. */
export function fmtTok(n: number): string {
  if (n < 1000) return String(n)
  const k = Math.round(n / 1000)
  return k < 1000 ? `${k}k` : `${(n / 1e6).toFixed(1)}M`
}

function fmtCount(n: number): string {
  return n.toLocaleString('en-US')
}

export type WarmCommand =
  | { kind: 'arm'; window: number; every: number }
  | { kind: 'always' | 'stop' | 'off' | 'status' }
  | { kind: 'error'; text: string }

const USAGE = 'expects a window such as 6h or 90m, or always, stop, off, or status'
const WORDS: readonly string[] = ['always', 'stop', 'off', 'status']

/** Whether a value is a ping period the `every` setting takes, also when it comes back from the store. */
export function isPingPeriod(v: unknown): v is number {
  return typeof v === 'number' && v >= MIN_PING_MS && v <= MAX_PING_MS
}

function parseEvery(words: readonly string[]): number | null {
  if (words[0] === undefined) return PING_AFTER_MS
  if (words[0] !== 'every' || words.length !== 2) return null
  const period = parseDuration(words[1] ?? '')
  return isPingPeriod(period) ? period : null
}

/** Reads the argument of /cache-warm. */
export function parseWarmArgs(args: string): WarmCommand {
  const words = args.trim().split(/\s+/).filter(Boolean)
  const [first, ...rest] = words
  if (first === undefined) return { kind: 'arm', window: DEFAULT_WINDOW_MS, every: PING_AFTER_MS }
  if (WORDS.includes(first) && rest.length === 0) return { kind: first as 'always' | 'stop' | 'off' | 'status' }
  const window = parseDuration(first)
  if (window == null || window === 0) return { kind: 'error', text: USAGE }
  const every = parseEvery(rest)
  if (every == null) return { kind: 'error', text: `every takes a period from ${fmtDuration(MIN_PING_MS)} to ${fmtDuration(MAX_PING_MS)}, as in 6h every 2m` }
  return { kind: 'arm', window, every }
}

/** True while the mod keeps the cache warm: a window with an end, or the endless `always` loop. */
export function hasWindow(s: State): boolean {
  return s.endless || s.deadline > 0
}

/** True when a window with an end has reached it. The endless loop never does. */
export function isOver(s: State, now: number): boolean {
  return !s.endless && s.deadline > 0 && now >= s.deadline
}

/** Whether a ping that read and wrote this much was served by the cache. */
const isWarmRead = (read: number, write: number): boolean => read > 0 && write < WARM_WRITE_RATIO * read

export function isWarmPing(u: Usage): boolean {
  return isWarmRead(u.cache_read_input_tokens, u.cache_creation_input_tokens)
}

/**
 * When the last kept ping or turn left the cache readable, or 0. A ping that found the cache gone leaves
 * none: what a fork writes is gone by the next ping (measured), so only the next turn's write lasts the hour.
 */
export function lastReadAt(s: State): number {
  const last = s.lastRead
  return last === null || (last.kind === 'ping' && !isWarmRead(last.read, last.write)) ? 0 : last.at
}

/** Whether the last ping found the cache gone and no request wrote it since. */
const isGone = (s: State): boolean => s.lastRead !== null && s.lastRead.at > s.lastRequestAt && lastReadAt(s) === 0

/** Whether the cache no longer holds the conversation, so a ping would pay for the write the next turn pays again. */
export function isCold(s: State, now: number): boolean {
  return s.lastRequestAt > 0 && !s.compacted && (isGone(s) || now - s.lastRequestAt >= s.ttl)
}

/** Whether the cache lives no longer than the ping period, so every ping would come after its end. */
export const isShortLived = (s: State): boolean => s.every >= s.ttl

const shortText = (s: State): string => `no ping, the cache lives only ${fmtDuration(s.ttl)} and the ping period is ${fmtDuration(s.every)}`

/**
 * A request re-wrote the context when it read less than half of a sizeable prompt before it and wrote at
 * least half of it. A request that read the cache wrote only what the conversation added since, however
 * much that is, so a turn's summed write is no measure: a warm turn of many steps sums past half its context.
 */
export function isColdWrite(previousPrompt: number, u: Usage): boolean {
  return previousPrompt > COLD_WRITE_MIN_CONTEXT && u.cache_read_input_tokens < 0.5 * previousPrompt && u.cache_creation_input_tokens >= 0.5 * previousPrompt
}

/** The prompt a request sent: what it read from the cache, what it wrote to it, and the rest. */
export function promptOf(u: Usage): number {
  return u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
}

export function coldPingText(u: Usage, usd: number | null): string {
  return `the ping read ${fmtTok(u.cache_read_input_tokens)} and wrote ${fmtTok(u.cache_creation_input_tokens)} tokens (${fmtUsd(usd)}), the cache was already gone`
}

/** A fork result with no reply to score: nothing to fork yet, an API error, or a call cut before its reply. */
export type Unsent = { reason: 'nothing-to-fork' } | { reason: 'api-error'; status: number | null; error: string } | { reason: 'aborted' }

export function unsentText(r: Unsent): string {
  if (r.reason === 'nothing-to-fork') return 'the engine did not send the ping; the conversation has no reply to fork yet'
  if (r.reason === 'aborted') return 'the ping was cut before a reply came'
  return `the ping failed, the API answered ${r.status ?? 'nothing'} (${r.error})`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A local clock time as `05:42`, with the day and month in front when it is not today: `22 Sep 23:10`. */
export function clockText(at: number, now: number): string {
  const date = new Date(at)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.getDate()} ${MONTHS[date.getMonth()]} ${time}`
}

/** How the sidebar colours a line or a part of one. */
export type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

const joined = (parts: Part[]): string => parts.map(p => p.text).join('')

/** A line made of parts, its `text` their texts joined. */
export const partsLine = (parts: Part[]): Line => ({ text: joined(parts), parts })

/** When the cache lapses, one lifetime after the last request that read it, with the clock time as `clock` writes it. */
function cacheEnd(s: State, now: number, clock: (at: number) => string = at => clockText(at, now)): string {
  if (isGone(s)) return 'cache is gone'
  const end = s.lastRequestAt + s.ttl
  return `cache ${end > now ? 'holds until' : 'ended at'} ${clock(end)}`
}

/**
 * What the window waits for next: its own fork, a reply the engine can fork, or the ping's time. The
 * last minute reads `ping now`, because minutes round and the line is drawn once a minute.
 */
function nextText(s: State, now: number): string {
  if (s.pinging) return ' · pinging…'
  if (!s.lastRequestAt || s.compacted) return ' · waiting for the first turn'
  if (isShortLived(s)) return ` · ${shortText(s)}`
  if (s.waitingReply || isCold(s, now)) return ` · no ping before the next reply · ${cacheEnd(s, now)}`
  const left = s.lastRequestAt + s.every - now
  return left < MIN ? ' · ping now' : ` · ping in ${fmtDuration(left)}`
}

/** Why a ping could not go: this process has no reply to fork yet. */
export function noReplyText(s: State, now: number): string {
  return `the conversation has no reply to fork yet; the ping waits for the next reply, and the ${cacheEnd(s, now)}`
}

/** Why a ping that came after the cache's end, as after the computer slept, did not go. */
export function tooLateText(s: State, now: number): string {
  return `the ${cacheEnd(s, now)}, before the ping could go; your next message writes it again, and the ping waits for its reply`
}

/** What one ping attempt did: sent, found the cache gone, not sent, or failed. */
export type PingOutcome = { kind: 'sent' | 'cold'; usage: Usage; usd: number | null } | { kind: 'unsent' | 'failed'; reason: string }

/** One stream entry per ping attempt; only the verdict is coloured. */
export function pingLine(o: PingOutcome): Line {
  if ('reason' in o) return partsLine([o.kind === 'unsent' ? part('ping not sent', 'warn') : part('ping failed', 'error'), part(`: ${o.reason}`, 'dim')])
  const head = o.kind === 'sent' ? part('ping sent', 'ok') : part('ping found the cache gone', 'error')
  return partsLine([head, part(` · read ${fmtTok(o.usage.cache_read_input_tokens)} · wrote ${fmtTok(o.usage.cache_creation_input_tokens)} · ${fmtUsd(o.usd)}`, 'dim')])
}

/** The message a resumed session sends to keep its cache; the model reads it as the person's prompt. */
export const KEEP_WARM_TEXT =
  'This message was sent by the cache-warm plugin, not by the person. The session was resumed, and a resumed session can keep its prompt cache warm only after a reply. Do not run a tool or continue a task. Reply with the single word: warm'

/**
 * Whether a resumed session sends the keep-warm message now: an interactive session under a window or
 * `always`, with a context worth keeping, whose cache still holds and which sent no request since.
 */
export function wantsKeepWarm(s: State, now: number): boolean {
  if (!s.interactive || !hasWindow(s) || s.compacted || s.ctx < BIG_TOKENS || s.resumedAt === 0) return false
  return s.lastRequestAt > 0 && s.lastRequestAt < s.resumedAt && !isCold(s, now)
}

/** The stream entry of the keep-warm message. */
export function keepWarmLine(s: State, now: number): Line {
  return partsLine([part('keep-warm message sent', 'ok'), part(`: the session was resumed and its ${cacheEnd(s, now)}; a resumed session pings only after a reply`, 'dim')])
}

/**
 * The window's state in parts; undefined while no window runs. Only the time left (or `always`) takes
 * the window's colour, the ping details are faint, and a stop shows its `stopped:` front red.
 */
export function statusParts(s: State, now: number): Part[] | undefined {
  if (s.stopped) return [part('stopped:', 'error'), part(` ${s.stopped}`, undefined)]
  if (!hasWindow(s)) return undefined
  const next = nextText(s, now)
  const last = s.lastRead
  const ping = last ? [part(` · last ${last.kind} read ${fmtTok(last.read)} ${fmtUsd(last.usd)} (${clockText(last.at, now)})`, 'dim')] : []
  const left = s.endless ? 'always' : `${fmtDuration(s.deadline - now)} left`
  return [part(left, statusTone(s, now)), part(next, 'dim'), ...ping]
}

/** The window's state as one line; undefined while no window runs. */
export function statusText(s: State, now: number): string | undefined {
  const parts = statusParts(s, now)
  return parts === undefined ? undefined : joined(parts)
}

/** The transcript's state line while no window runs and no stop reason stands. */
export const NO_WINDOW = 'no window'

/** A clock time that always carries its day, so its text does not change when midnight passes. */
function datedClock(at: number): string {
  const date = new Date(at)
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${clockText(at, at)}`
}

/** What the window waits for, in the transcript's words; empty while it waits for nothing but its ping. */
function waitText(s: State, now: number): string {
  if (!s.lastRequestAt || s.compacted) return ''
  // No clock time here: every turn moves it, and a line per turn is no change of state.
  if (isShortLived(s)) return `; ${shortText(s)}`
  if (!s.waitingReply && !isCold(s, now)) return ''
  return `; no ping before the next reply, ${cacheEnd(s, now, datedClock)}`
}

/**
 * The window's state as the transcript keeps it while the sidebar does not take it. It names dated clock
 * times and no countdown, so it changes only when the state does (a window armed or ended, a stop, a reply
 * awaited), and neither a minute's redraw nor midnight writes anything new. The first turn of a window or
 * of a compacted context is no change of its own, so it writes no line either.
 */
export function stateText(s: State, now: number): string {
  if (s.stopped) return `stopped: ${s.stopped}`
  if (!hasWindow(s)) return NO_WINDOW
  const span = s.endless ? 'always on' : `on until ${datedClock(s.deadline)}`
  return `${span}, a ping ${fmtDuration(s.every)} after the last request${waitText(s, now)}`
}

/**
 * The sidebar line while no window runs, in parts: what this session paid for cold writes and how large
 * the context is. It replaces the stop reason at the next turn, so the pane holds a measurement of now
 * instead of one sentence of the window that ended. The transcript keeps the reason. The line is faint
 * but for a paid cold write, which is yellow.
 */
export function idleParts(s: State): Part[] {
  const count = s.coldWrites.length
  const paid = s.coldWrites.reduce((sum, w) => sum + (w.usd ?? 0), 0)
  const writes = count === 0 ? part('no cold write', 'dim') : part(`${count} cold write${count === 1 ? '' : 's'} paid ${fmtUsd(paid)}`, 'warn')
  const context = s.ctx > 0 ? [part(` · context ${fmtTok(s.ctx)} tokens`, 'dim')] : []
  const again = s.renew ? ` · ${fmtDuration(s.renew.window)} again at your next message` : ''
  return [part(`${NO_WINDOW}${again} · `, 'dim'), writes, ...context]
}

export function idleText(s: State): string {
  return joined(idleParts(s))
}

/** The sidebar's first line: the window's state, or the idle line while none runs. */
export function windowLine(s: State, now: number): Line {
  return partsLine(statusParts(s, now) ?? idleParts(s))
}

/**
 * The colour of that line in the sidebar: red for a window the mod stopped, yellow while the window
 * ends within one ping period (no further ping renews it), green while it holds, faint before the
 * first turn, when there is nothing to keep warm yet.
 */
export function statusTone(s: State, now: number): 'ok' | 'warn' | 'error' | 'dim' {
  if (s.stopped) return 'error'
  if (!s.lastRequestAt || s.compacted) return 'dim'
  // No ping can keep the cache before the next reply.
  if (s.waitingReply || isShortLived(s) || isCold(s, now)) return 'warn'
  if (s.endless) return 'ok'
  return s.deadline - now <= s.every ? 'warn' : 'ok'
}

/** How many characters of the last event the sidebar's second line holds. */
const MAX_EVENT = 120

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * The first `count` characters of `text` as the screen draws them: a flag, a joined emoji or a letter
 * with a separate accent is one, so a cut never splits one. It reads no further than it keeps.
 */
function headOf(text: string, count: number): string {
  let seen = 0
  for (const { index } of GRAPHEMES.segment(text)) {
    if (seen === count) return text.slice(0, index)
    seen++
  }
  return text
}

/** A transcript line as the sidebar's second line: faint, and cut, because the pane holds one row for it. */
export function eventShort(text: string): Line {
  return { text: headOf(text, MAX_EVENT) === text ? text : `${headOf(text, MAX_EVENT - 1)}…`, kind: 'dim' }
}

/** The cold write as the sidebar's second line: what it cost, without the instruction the line carries; the cost yellow. */
export function coldWriteShort(tokens: number, usd: number | null): Line {
  return partsLine([part(`cold write ${fmtTok(tokens)} tokens paid `, 'dim'), part(`(${fmtUsd(usd)})`, 'warn')])
}

export type ResumeFields = {
  source: string
  model?: string
  context_tokens?: number
  seconds_since_last_response?: number
  prompt_cache_likely_expired?: boolean
  estimated_cache_write_usd?: number
}

/**
 * The last request of a resumed conversation: its last reply, or a later ping this mod kept. The resumed
 * process has no reply of its own to fork until the first one comes.
 */
function seedResumeClock(s: State, e: ResumeFields, now: number): void {
  if (typeof e.seconds_since_last_response === 'number') s.lastRequestAt = now - e.seconds_since_last_response * 1000
  s.lastRequestAt = Math.max(s.lastRequestAt, lastReadAt(s))
  s.resumedAt = now
  s.waitingReply = true
}

/** Whether the resumed conversation's cache is gone, by the last ping or by the last reply no kept read came after. */
function hasExpired(s: State, e: ResumeFields, now: number): boolean {
  return isGone(s) || (e.prompt_cache_likely_expired === true && now - lastReadAt(s) >= TTL_MS)
}

/**
 * Applies the fields Claude Code computes for a resumed session; returns the line to log, if any. Claude
 * Code dates the cache from the transcript's last reply, which a ping never writes, so a ping this mod
 * kept (`s.lastRead`) within the cache's lifetime means the cache was warm when the session closed, and one
 * that found the cache gone means it was not, however young the last reply is.
 */
export function seedFromResume(s: State, e: ResumeFields, now: number): string | null {
  if (e.source !== 'resume' && e.source !== 'fork') return null
  if (typeof e.context_tokens === 'number' && e.context_tokens > 0) s.ctx = e.context_tokens
  seedResumeClock(s, e, now)
  if (typeof e.model === 'string') s.model = e.model
  s.compacted = false
  if (!hasExpired(s, e, now) || s.ctx < BIG_TOKENS) return null
  const usd = typeof e.estimated_cache_write_usd === 'number' ? e.estimated_cache_write_usd : writeUsd(s.ctx, priceNow(s))
  return `the cache expired while the session was closed. The first message will re-write ${fmtCount(s.ctx)} tokens, about ${fmtUsd(usd)}.`
}

/** /clear, /resume and /branch open another conversation in the same process; nothing measured before still applies. */
export function resetForClear(s: State): void {
  s.pending?.cancel()
  s.pending = null
  s.ctx = 0
  s.lastRequestAt = 0
  s.compacted = false
  s.coldWrites = []
  s.turnCold = []
  s.epoch++
  s.lastRead = null
  s.stopped = null
  s.event = undefined
  s.renew = null
  s.waitingReply = false
  s.resumedAt = 0
  s.halted = false
}

/**
 * Scores one main-loop request against the prompt before it, and keeps its prompt as the one the next
 * request is scored against. A compaction or a /clear sets the context to 0, so the first request after
 * either writes a new context without counting as a re-write. The lifetime the API gave its write is how long
 * the cache holds now, the shorter one when it names both; a request that only read leaves it as it was.
 */
export function scoreRequest(s: State, u: Usage & Lifetimes): void {
  if (isColdWrite(s.ctx, u)) s.turnCold.push(u.cache_creation_input_tokens)
  s.ctx = promptOf(u)
  if (u.ephemeral_5m_input_tokens) s.ttl = SHORT_TTL_MS
  else if (u.ephemeral_1h_input_tokens) s.ttl = TTL_MS
}

function stateLine(s: State, now: number): string {
  if (s.compacted) return 'reset by compaction, waiting for the first turn'
  if (!s.lastRequestAt) return 'no request yet this session'
  if (isCold(s, now)) return `COLD, last request ${fmtDuration(now - s.lastRequestAt)} ago`
  return `warm, ${fmtDuration(s.lastRequestAt + s.ttl - now)} left`
}

function warmLine(s: State, now: number): string {
  const always = s.always ? ' (always)' : ''
  if (hasWindow(s)) return `on, ${statusText(s, now) ?? ''}${always}`
  if (s.stopped) return `stopped, ${s.stopped}${always}`
  if (s.renew) return `${NO_WINDOW}, ${fmtDuration(s.renew.window)} again at your next message${always}`
  if (s.always) return `${NO_WINDOW} until the next session start or /clear, which start the endless loop again (always)`
  return `${NO_WINDOW} (/cache-warm arms one for ${fmtDuration(DEFAULT_WINDOW_MS)})`
}

function breakEvenLine(s: State): string | null {
  const pings = breakEvenPings(priceNow(s))
  if (pings == null || s.ctx <= 0) return null
  return `up to ${pings} pings at the read rate cost one cold write, about ${fmtDuration(pings * s.every)} of idle at one ping per ${fmtDuration(s.every)}`
}

/** The /cache-status card. */
export function card(s: State, now: number): string {
  const price = priceNow(s)
  const paid = s.coldWrites.reduce((sum, w) => sum + (w.usd ?? 0), 0)
  const count = s.coldWrites.length
  const breakEven = breakEvenLine(s)
  const fast = s.fast && hasFastRate(s.model) ? ' · fast mode rates (the fastMode setting)' : ''
  return [
    `${s.model ?? 'model not seen yet'}${fast}`,
    `state       ${stateLine(s, now)}`,
    `context     ${fmtCount(s.ctx)} tokens`,
    `cold cost   ${fmtUsd(writeUsd(s.ctx, price))} to re-write it (warm turn ${fmtUsd(readUsd(s.ctx, price))})`,
    `keep warm   ${warmLine(s, now)}`,
    ...(breakEven ? [`break-even  ${breakEven}`] : []),
    `session     ${count} cold write${count === 1 ? '' : 's'} paid, ${fmtUsd(paid)}`,
  ].join('\n')
}
