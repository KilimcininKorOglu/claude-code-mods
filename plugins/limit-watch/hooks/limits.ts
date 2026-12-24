import type { SessionRateLimit } from 'claude-code'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The usage percentages that raise a warning, once per limit cycle each. */
export const THRESHOLDS: readonly number[] = [80, 95]

/** Samples kept per limit. At one sample a minute this covers the 24 hour lookback of the 7-day limit. */
const MAX_SAMPLES = 1500

/** A reset time that moves by more than this starts a new cycle. Smaller moves are treated as jitter. */
const RESET_JITTER = 5 * MINUTE

/** A fall in the percentage larger than this starts a new cycle when the limit reports no reset time. */
const PERCENT_JITTER = 0.5

/**
 * A fall up to this many points inside one cycle is a reading that came late, never a restart (measured: a
 * window's answer lagged one point behind another window's).
 */
const LATE_POINTS = 5

/** An unchanged percentage adds a sample at most this often, however many windows sample the account. */
const SAMPLE_GAP = 55_000

/** How old the last stored sample may be while some window still samples the account. */
const SAMPLED_LATELY = 5 * MINUTE

export type Sample = { at: number; percent: number }

/**
 * What limit-watch remembers about one limit during its current cycle. `since` is when the percentage was
 * first seen to fall with the reset time unchanged: the provider can restart a limit in the middle of its
 * cycle (measured twice: 82% to 0% and 98% to 0%).
 */
export type Track = { resetsAt?: string; since?: number; samples: Sample[]; warned: number[] }

export type Tracks = Record<string, Track>

/**
 * How one kind of limit is named and measured. `lookback` is the span of recent samples the pace
 * is read from. `minSpan` is the shortest span that gives a pace worth showing. A limit with a
 * `cycle` reads its pace as the average since the cycle began, `resetsAt` minus `cycle`, instead.
 */
export type Profile = { short: string; name: string; lookback: number; minSpan: number; cycle?: number }

const PROFILES: Record<string, Profile> = {
  five_hour: { short: '5h', name: '5-hour limit', lookback: HOUR, minSpan: 10 * MINUTE },
  seven_day: { short: '7d', name: '7-day limit', lookback: DAY, minSpan: DAY, cycle: 7 * DAY },
  spend_limit: { short: 'spend', name: 'Spend limit', lookback: DAY, minSpan: 2 * HOUR },
}

/** The kind prefix of a per-model weekly limit; the model's display name follows it, as `seven_day:Fable`. */
export const SCOPED_PREFIX = 'seven_day:'

export function profile(kind: string): Profile {
  const fixed = PROFILES[kind]
  if (fixed !== undefined) return fixed
  if (kind.startsWith(SCOPED_PREFIX)) {
    const model = kind.slice(SCOPED_PREFIX.length)
    return { short: `7d ${model}`, name: `${model} 7-day limit`, lookback: DAY, minSpan: DAY, cycle: 7 * DAY }
  }
  return { short: kind, name: kind.replaceAll('_', ' '), lookback: DAY, minSpan: 2 * HOUR }
}

/** The time a limit resets, in milliseconds since the epoch, or undefined when the limit reports none. */
export function resetTime(limit: SessionRateLimit): number | undefined {
  if (limit.resetsAt === undefined) return undefined
  const at = Date.parse(limit.resetsAt)
  return Number.isFinite(at) ? at : undefined
}

/**
 * Whether the limit's reset has passed with no newer reading, which is what a window that waits idle holds: its
 * percentage is of a cycle that is over, so nothing is measured, warned about or forecast from it.
 */
export function isEnded(limit: SessionRateLimit, now: number): boolean {
  const reset = resetTime(limit)
  return reset !== undefined && reset <= now
}

/** Whether a reading starts a new cycle of the limit the track holds: its percentage fell, or its reset moved. */
export function isNewCycle(track: Track, limit: SessionRateLimit): boolean {
  const fall = (track.samples.at(-1)?.percent ?? 0) - limit.percentUsed
  if (track.resetsAt === undefined || limit.resetsAt === undefined) return fall > PERCENT_JITTER
  return fall > LATE_POINTS || Math.abs(Date.parse(limit.resetsAt) - Date.parse(track.resetsAt)) > RESET_JITTER
}

/** The track a reading continues: an empty one in a new cycle, which keeps its start when the reset did not move. */
function continued(track: Track | undefined, limit: SessionRateLimit, now: number): Track {
  if (track === undefined) return { samples: [], warned: [] }
  if (!isNewCycle(track, limit)) return track
  return { since: isSameCycle(track, limit) ? now : undefined, samples: [], warned: [] }
}

function recordOne(track: Track | undefined, limit: SessionRateLimit, now: number): Track {
  const { since, samples, warned } = continued(track, limit, now)
  const oldest = now - profile(limit.kind).lookback
  // A sample from the future was written before the clock was set back.
  const kept = samples.filter(s => s.at >= oldest && s.at <= now).slice(-(MAX_SAMPLES - 1))
  const last = kept.at(-1)
  const isRepeated = last !== undefined && last.percent === limit.percentUsed && now - last.at < SAMPLE_GAP
  return {
    resetsAt: limit.resetsAt,
    since,
    samples: isRepeated ? kept : [...kept, { at: now, percent: limit.percentUsed }],
    // A level far above the reading was passed before a restart, so it is due again.
    warned: warned.filter(level => level <= limit.percentUsed + LATE_POINTS),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSample(value: unknown): value is Sample {
  return isRecord(value) && typeof value.at === 'number' && typeof value.percent === 'number'
}

function isTrack(value: unknown): value is Track {
  if (!isRecord(value)) return false
  const resetsAtOk = value.resetsAt === undefined || typeof value.resetsAt === 'string'
  const warnedOk = Array.isArray(value.warned) && value.warned.every(w => typeof w === 'number')
  return resetsAtOk && warnedOk && optionalNumber(value.since) && Array.isArray(value.samples) && value.samples.every(isSample)
}

/**
 * Reads the tracks kept in the store. Nothing stored reads as no tracks.
 * A stored value of another shape returns undefined, so the caller can report it.
 */
export function parseTracks(value: unknown): Tracks | undefined {
  if (value === undefined) return {}
  if (!isRecord(value) || !Object.values(value).every(isTrack)) return undefined
  return value as Tracks
}

/** The longest model name shown: it stands in one line of the sidebar and in the model's note. */
const MAX_MODEL_NAME = 40

/**
 * The display name of the model a usage-endpoint limit is scoped to, or undefined when it has none. The engine
 * draws no text with a control character in it.
 */
function scopedModel(entry: Record<string, unknown>): string | undefined {
  const scope = entry.scope
  if (!isRecord(scope) || !isRecord(scope.model) || typeof scope.model.display_name !== 'string') return undefined
  const name = scope.model.display_name.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, MAX_MODEL_NAME)
  return name === '' ? undefined : name
}

/**
 * One entry of the endpoint's answer as a limit. JSON reads `1e999` as Infinity and writes it back as null, which
 * would make every stored sample unreadable. A reset time that is no date counts as none: it equals no other one,
 * so each sample would start a new cycle and tell the model the level again.
 */
function scopedLimit(entry: unknown): SessionRateLimit[] {
  if (!isRecord(entry) || entry.kind !== 'weekly_scoped' || typeof entry.percent !== 'number' || !Number.isFinite(entry.percent)) return []
  const model = scopedModel(entry)
  if (model === undefined) return []
  const limit: SessionRateLimit = { kind: `${SCOPED_PREFIX}${model}`, percentUsed: entry.percent }
  const isDated = typeof entry.resets_at === 'string' && Number.isFinite(Date.parse(entry.resets_at))
  return [isDated ? { ...limit, resetsAt: String(entry.resets_at) } : limit]
}

/**
 * The per-model weekly limits in the account's usage-endpoint answer (`limits[]` entries of kind
 * `weekly_scoped` with a model scope), which `$.session.usage()` does not report. An answer without a
 * `limits` array returns undefined, so the caller can report the unknown shape.
 */
export function scopedLimits(body: unknown): SessionRateLimit[] | undefined {
  if (!isRecord(body) || !Array.isArray(body.limits)) return undefined
  return body.limits.flatMap(scopedLimit)
}

/** Adds one sample per reported limit. A limit that is not reported keeps its track unchanged. */
export function record(tracks: Tracks, limits: readonly SessionRateLimit[], now: number): Tracks {
  const next: Tracks = { ...tracks }
  for (const limit of limits) next[limit.kind] = recordOne(tracks[limit.kind], limit, now)
  return next
}

/** A pace in percent per hour, or the span still missing before a pace can be read. */
export type Pace = { perHour: number; span: number } | { missing: number }

/**
 * The least-squares slope of the samples, in percent per millisecond. Every sample weighs in, so one
 * jump of the whole-number percentage at either end does not set the pace alone, as it did when the
 * pace was read from the first and last sample.
 */
function slope(samples: readonly Sample[]): number {
  const meanAt = samples.reduce((a, s) => a + s.at, 0) / samples.length
  const meanPercent = samples.reduce((a, s) => a + s.percent, 0) / samples.length
  let cov = 0
  let variance = 0
  for (const s of samples) {
    cov += (s.at - meanAt) * (s.percent - meanPercent)
    variance += (s.at - meanAt) ** 2
  }
  return cov / variance
}

/** Reads the pace of a limit from the samples of its lookback. */
export function pace(track: Track | undefined, kind: string, now: number): Pace {
  const { lookback, minSpan } = profile(kind)
  const recent = (track?.samples ?? []).filter(s => s.at >= now - lookback)
  const first = recent.at(0)
  const last = recent.at(-1)
  const span = first !== undefined && last !== undefined ? last.at - first.at : 0
  if (first === undefined || last === undefined || span < minSpan) return { missing: minSpan - span }
  return { perHour: slope(recent) * HOUR, span }
}

/**
 * The pace a forecast uses. A limit with a `cycle` and a reset time averages its percentage over
 * the whole cycle so far, nights and idle hours included, because a few busy hours of samples
 * stretched over days put the 7-day limit at 100% days too early (measured: 4% after 2.4 busy hours
 * read as full in 2d 8h). A restart in the middle of the cycle starts that average over. Any other
 * limit reads the pace from its samples.
 */
export function limitPace(limit: SessionRateLimit, track: Track | undefined, now: number): Pace {
  const { cycle, minSpan } = profile(limit.kind)
  const reset = resetTime(limit)
  if (cycle === undefined || reset === undefined) return pace(track, limit.kind, now)
  const span = now - Math.max(reset - cycle, track?.since ?? 0)
  if (span < minSpan) return { missing: minSpan - span }
  return { perHour: (limit.percentUsed / span) * HOUR, span }
}

export type Forecast =
  | { kind: 'reached' }
  | { kind: 'measuring' }
  | { kind: 'flat' }
  | { kind: 'reset-first' }
  | { kind: 'full-at'; at: number }

/** When the limit reaches 100% at the current pace, if it does before its reset. */
export function forecast(limit: SessionRateLimit, p: Pace, now: number): Forecast {
  if (limit.percentUsed >= 100) return { kind: 'reached' }
  if (!('perHour' in p)) return { kind: 'measuring' }
  if (p.perHour <= 0) return { kind: 'flat' }
  const at = now + ((100 - limit.percentUsed) / p.perHour) * HOUR
  const reset = resetTime(limit)
  if (reset !== undefined && at >= reset) return { kind: 'reset-first' }
  return { kind: 'full-at', at }
}

/**
 * The thresholds a limit passed and has not warned about in this cycle, highest first.
 * The caller logs the first one and marks all of them as warned.
 */
export function newThresholds(track: Track, percent: number): number[] {
  return THRESHOLDS.filter(t => percent >= t && !track.warned.includes(t)).sort((a, b) => b - a)
}

/** Two tracks of one limit belong to one cycle when their reset times differ by no more than the jitter. */
function isSameCycle(a: Pick<Track, 'resetsAt'>, b: Pick<Track, 'resetsAt'>): boolean {
  if (a.resetsAt === undefined || b.resetsAt === undefined) return a.resetsAt === b.resetsAt
  return Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) <= RESET_JITTER
}

/**
 * The track one limit goes on with. The stored one is what every window of the account last wrote, so it
 * leads while its reset time is this limit's; with another reset time it is an older cycle or another
 * account's, and this session's own track stays. A limit without a reset time cannot tell the two apart.
 */
function joined(limit: SessionRateLimit, mine: Track | undefined, stored: Track | undefined): Track | undefined {
  if (stored === undefined || limit.resetsAt === undefined || !isSameCycle(stored, limit)) return mine ?? stored
  return mine === undefined || !isSameCycle(mine, stored) ? stored : afterWrites(mine, stored)
}

/** The stored track of this session's cycle, with what a write that overlapped this session's own took back. */
function afterWrites(mine: Track, stored: Track): Track {
  // Written by a window that read the tracks before this session saw a restart.
  if ((mine.since ?? 0) > (stored.since ?? 0)) return mine
  // A warning that write dropped stays, except one from before a restart.
  return mine.since === stored.since ? { ...stored, warned: [...new Set([...stored.warned, ...mine.warned])] } : stored
}

/** The tracks a sample goes on with: per limit the joined one, and the stored one of a limit that is not among them. */
export function joinTracks(limits: readonly SessionRateLimit[], mine: Tracks, stored: Tracks): Tracks {
  const next: Tracks = { ...stored }
  for (const limit of limits) {
    const track = joined(limit, mine[limit.kind], stored[limit.kind])
    if (track !== undefined) next[limit.kind] = track
  }
  return next
}

/**
 * The values a session itself reported at its last sample, each with the `since` of the track it was read into.
 * None before the first sample of a module and after the watcher was off.
 */
export type Seen = Record<string, { percent: number; since?: number }>

/**
 * Whether a session's own value is newer than the last stored one. Its engine keeps the value of its last
 * response for as long as the session waits, so an unchanged value is an old one; with nothing seen before,
 * it counts as old while some window sampled lately. A percentage only grows until its reset or a restart, so
 * the higher value is the newer one, except an old value from before a restart another window saw.
 */
function isOwnNewest(limit: SessionRateLimit, seen: Seen | undefined, track: Track, last: Sample, now: number): boolean {
  const before = seen?.[limit.kind]
  const isOld = seen === undefined ? now - last.at <= SAMPLED_LATELY : before?.percent === limit.percentUsed
  if (!isOld) return limit.percentUsed >= last.percent || last.percent - limit.percentUsed > LATE_POINTS
  return limit.percentUsed >= last.percent && before?.since === track.since
}

/** The reading to show for a limit: the last one any window of the account took, when this session's own is older. */
export function newestReading(limit: SessionRateLimit, seen: Seen | undefined, track: Track | undefined, now: number): SessionRateLimit {
  const last = track?.samples.at(-1)
  if (track === undefined || last === undefined || limit.resetsAt === undefined || !isSameCycle(track, limit)) return limit
  return isOwnNewest(limit, seen, track, last, now) ? limit : { ...limit, percentUsed: last.percent }
}

/** The session's own values after a sample that showed `shown`; one that was not shown belongs to no track. */
export function seenAfter(own: readonly SessionRateLimit[], shown: readonly SessionRateLimit[], seen: Seen | undefined, tracks: Tracks): Seen {
  return Object.fromEntries(own.map(({ kind, percentUsed: percent }, i) => {
    const before = seen?.[kind]
    if (before?.percent === percent) return [kind, before]
    return [kind, { percent, since: shown[i]?.percentUsed === percent ? tracks[kind]?.since : undefined }]
  }))
}

/**
 * The last read of the usage endpoint, shared by every session of the account through the store, so
 * the account sends one read per interval however many sessions run. `at` is the last attempt, `readAt`
 * the read the `limits` come from, and `until` the end of a wait the endpoint asked for with a 429.
 */
export type ScopedRecord = { at: number; readAt?: number; limits: SessionRateLimit[]; until?: number }

const isLimit = (v: unknown): v is SessionRateLimit => {
  const l = v as Partial<SessionRateLimit> | null
  return l !== null && typeof l === 'object' && typeof l.kind === 'string' && typeof l.percentUsed === 'number'
}
const optionalNumber = (v: unknown): boolean => v === undefined || typeof v === 'number'

/** A stored record, or undefined when the store holds none or one of an unknown shape. */
export function parseScopedRecord(value: unknown): ScopedRecord | undefined {
  const r = value as Partial<ScopedRecord> | null
  if (r === null || typeof r !== 'object' || typeof r.at !== 'number') return undefined
  if (!optionalNumber(r.readAt) || !optionalNumber(r.until) || !Array.isArray(r.limits) || !r.limits.every(isLimit)) return undefined
  return r as ScopedRecord
}

/** How long to wait after a 429 when the endpoint names no time. */
export const RATE_LIMIT_WAIT = 15 * MINUTE

/**
 * The wait a `Retry-After` header asks for, in seconds or as an HTTP date, kept between one minute and
 * six hours; a missing or unreadable header waits `RATE_LIMIT_WAIT`.
 */
export function retryAfterMs(value: string | undefined, now: number): number {
  const text = value?.trim() ?? ''
  const asked = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now
  if (!Number.isFinite(asked)) return RATE_LIMIT_WAIT
  return Math.min(6 * HOUR, Math.max(MINUTE, asked))
}

/**
 * Whether a session reads the endpoint now: not while a wait runs, and not before the interval passed. A record
 * from the future was written before the clock was set back, and would stop every read until that time.
 */
export function isScopedDue(record: ScopedRecord | undefined, now: number, interval: number): boolean {
  if (record === undefined || record.at > now) return true
  if (record.until !== undefined && now < record.until) return false
  return now - record.at >= interval
}

/** The usage percentages the model is told about, once per limit cycle each in every session. */
export const MODEL_THRESHOLDS: readonly number[] = [80, 90, 95]

/** The levels the model of this session was told about for one limit, and the cycle they belong to. */
export type Noted = { resetsAt?: string; levels: number[] }

/**
 * The levels of one reading the model was not told about yet, highest first, and what is noted after
 * it. A new reset time starts the cycle over; so does a percentage that fell under a noted level,
 * which is how a limit without a reset time shows its new cycle. Kept per session, not in the store,
 * because each session's model needs its own note.
 */
export function noteLevels(prev: Noted | undefined, limit: SessionRateLimit): { noted: Noted; levels: number[] } {
  const same = prev !== undefined && isSameCycle(prev, { resetsAt: limit.resetsAt })
  const kept = same ? prev.levels.filter(l => limit.percentUsed >= l) : []
  const levels = MODEL_THRESHOLDS.filter(t => limit.percentUsed >= t && !kept.includes(t)).sort((a, b) => b - a)
  return { noted: { resetsAt: limit.resetsAt, levels: [...kept, ...levels] }, levels }
}

export function markWarned(tracks: Tracks, kind: string, levels: readonly number[]): Tracks {
  const track = tracks[kind]
  if (track === undefined || levels.length === 0) return tracks
  return { ...tracks, [kind]: { ...track, warned: [...track.warned, ...levels] } }
}

// Formatting. Nothing below reads the engine or the clock.

export function percentText(percent: number): string {
  return `${Number(percent.toFixed(1))}%`
}

/** A duration as `<1m`, `45m`, `2h 5m` or `5d 11h`. */
export function durationText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / MINUTE)
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 > 0 ? `${hours}h ${minutes % 60}m` : `${hours}h`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * A local clock time as `15:00`, with the weekday in front when it is not today, and with the date from six
 * days on, where a weekday can name today's or another week's.
 */
export function clockText(at: number, now: number): string {
  const date = new Date(at)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (date.toDateString() === new Date(now).toDateString()) return time
  return `${Math.abs(at - now) < 6 * DAY ? WEEKDAYS[date.getDay()] : `${date.getDate()} ${MONTHS[date.getMonth()]}`} ${time}`
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/** The colour of one limit: red over the top threshold, yellow over the first, green under both. */
export function limitTone(percent: number): Tone {
  if (percent >= (THRESHOLDS[1] ?? 95)) return 'error'
  return percent >= (THRESHOLDS[0] ?? 80) ? 'warn' : 'ok'
}

/** What stands for an ended limit in place of its percentage. */
export const endedText = (limit: SessionRateLimit, now: number): string => `reset at ${clockText(resetTime(limit) ?? now, now)}, not read since`

/** One limit as `5h 23%, reset in 46m`: only the percentage coloured, the reset faint. */
function limitLine(limit: SessionRateLimit, now: number): Line {
  if (isEnded(limit, now)) return { text: `${profile(limit.kind).short} ${endedText(limit, now)}`, kind: 'dim' }
  const reset = resetTime(limit)
  const head = [part(`${profile(limit.kind).short} `, undefined), part(percentText(limit.percentUsed), limitTone(limit.percentUsed))]
  return partsLine(reset === undefined ? head : [...head, part(`, reset in ${durationText(reset - now)}`, 'dim')])
}

/** What the forecasts of all limits come to: one reached, one filling first, the pace still measured, or none filling. */
type Tail =
  | { kind: 'reached'; limit: SessionRateLimit }
  | { kind: 'full-at'; limit: SessionRateLimit; at: number }
  | { kind: 'measuring' }
  | { kind: 'none' }

/** The tail of the limits that still run, or undefined when every one has ended. */
function tailOf(limits: readonly SessionRateLimit[], tracks: Tracks, now: number): Tail | undefined {
  const forecasts = limits.filter(l => !isEnded(l, now)).map(l => ({ limit: l, f: forecast(l, limitPace(l, tracks[l.kind], now), now) }))
  if (forecasts.length === 0) return undefined
  const reached = forecasts.find(x => x.f.kind === 'reached')
  if (reached !== undefined) return { kind: 'reached', limit: reached.limit }
  const filling = forecasts
    .flatMap(x => (x.f.kind === 'full-at' ? [{ kind: 'full-at' as const, limit: x.limit, at: x.f.at }] : []))
    .sort((a, b) => a.at - b.at)
    .at(0)
  if (filling !== undefined) return filling
  return forecasts.every(x => x.f.kind === 'measuring') ? { kind: 'measuring' } : { kind: 'none' }
}

/**
 * The tail names the limit that fills first, or says why none does: a reached limit red, the time
 * to fill yellow, a pace still being measured faint, and no limit filling green.
 */
function tailLine(tail: Tail, now: number): Line {
  if (tail.kind === 'reached') return partsLine([part(`${profile(tail.limit.kind).short} `, undefined), part('limit reached', 'error')])
  if (tail.kind === 'full-at') {
    return partsLine([part(`${profile(tail.limit.kind).short} hits 100% in `, undefined), part(`~${durationText(tail.at - now)}`, 'warn')])
  }
  if (tail.kind === 'measuring') return { text: 'measuring the pace', kind: 'dim' }
  return { text: 'no limit fills before its reset', kind: 'ok' }
}

/** The tail of the transcript line: a clock time where the sidebar counts down. */
function tailLogText(tail: Tail, now: number): string {
  if (tail.kind === 'reached') return `${profile(tail.limit.kind).short} limit reached`
  if (tail.kind === 'full-at') return `${profile(tail.limit.kind).short} hits 100% at ~${clockText(tail.at, now)}`
  return tail.kind === 'measuring' ? 'measuring the pace' : 'no limit fills before its reset'
}

/** One limit as `5h 23%, resets 15:00`: the reset as a clock time, never a countdown. */
function limitLogText(limit: SessionRateLimit, now: number): string {
  if (isEnded(limit, now)) return `${profile(limit.kind).short} ${endedText(limit, now)}`
  const reset = resetTime(limit)
  const head = `${profile(limit.kind).short} ${percentText(limit.percentUsed)}`
  return reset === undefined ? head : `${head}, resets ${clockText(reset, now)}`
}

/** The transcript line while the sidebar does not take the section. */
export function logLine(limits: readonly SessionRateLimit[], tracks: Tracks, now: number): string {
  if (limits.length === 0) return 'no usage limits reported yet'
  const tail = tailOf(limits, tracks, now)
  return [...limits.map(l => limitLogText(l, now)), ...(tail === undefined ? [] : [tailLogText(tail, now)])].join(' · ')
}

/**
 * What a transcript line stands for: each limit's colour, or that it ended, and what the forecasts come to. A
 * percentage, a reset time or a time to fill that drifts writes no new line; the caller tells a new cycle apart.
 */
export function logKey(limits: readonly SessionRateLimit[], tracks: Tracks, now: number): string {
  if (limits.length === 0) return 'none'
  return [...limits.map(l => `${l.kind} ${isEnded(l, now) ? 'ended' : limitTone(l.percentUsed)}`), tailOf(limits, tracks, now)?.kind].join(' · ')
}

/** The reading, one line per limit, for the shared sidebar. */
export function sidebarLines(limits: readonly SessionRateLimit[], tracks: Tracks, now: number): Line[] {
  if (limits.length === 0) return [{ text: 'no usage limits reported yet', kind: 'dim' }]
  const tail = tailOf(limits, tracks, now)
  return [...limits.map(l => limitLine(l, now)), ...(tail === undefined ? [] : [tailLine(tail, now)])]
}

/** A bar of `width` cells, filled up to the percentage. A percentage above 100 fills the whole bar. */
export function barCells(percent: number, width: number): { filled: string; empty: string } {
  const cells = Math.max(1, width)
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * cells)
  return { filled: '█'.repeat(filled), empty: '░'.repeat(cells - filled) }
}

/** The bar color for a percentage: green below the first threshold, yellow below the last, red above. */
export function barColor(percent: number): string {
  const [low = 80, high = 95] = THRESHOLDS
  if (percent >= high) return 'red'
  return percent >= low ? 'yellow' : 'green'
}

export function paceText(p: Pace): string {
  if ('perHour' in p) return `pace ${p.perHour >= 0 ? '+' : ''}${p.perHour.toFixed(1)}%/h over the last ${durationText(p.span)}`
  return `pace: measuring, ${durationText(p.missing)} of samples still needed`
}

/** A forecast in words, for the model. */
function forecastText(f: Forecast, now: number): string {
  if (f.kind === 'full-at') return `reaches 100% at ${clockText(f.at, now)} (in ~${durationText(f.at - now)}) at this pace`
  return { reached: 'reached', measuring: 'pace still measured', flat: 'not rising', 'reset-first': 'resets before it reaches 100% at this pace' }[f.kind]
}

/** One limit for the model: used, reset, pace and forecast on one line. */
function limitReading(limit: SessionRateLimit, tracks: Tracks, now: number): string {
  if (isEnded(limit, now)) return `${profile(limit.kind).name}: ${endedText(limit, now)}`
  const p = limitPace(limit, tracks[limit.kind], now)
  const reset = resetTime(limit)
  const when = reset === undefined ? 'no reset time reported' : `resets ${clockText(reset, now)} (in ${durationText(reset - now)})`
  return `${profile(limit.kind).name}: ${percentText(limit.percentUsed)} used, ${when}, ${paceText(p)}, ${forecastText(forecast(limit, p, now), now)}`
}

/** What the limits tool answers: the local time, then one line per limit. */
export function toolText(limits: readonly SessionRateLimit[], tracks: Tracks, now: number): string {
  if (limits.length === 0) return 'No usage limits reported. A session on an API key reports none.'
  return [`Usage limits at ${clockText(now, now)} local time:`, ...limits.map(l => `- ${limitReading(l, tracks, now)}`)].join('\n')
}

/**
 * The note the model reads when a limit passed a level. It is information only: a model that read
 * "before long work" as a stop order deferred tasks all day, and stop rules belong to the user's own instructions.
 */
export function modelNoteText(limit: SessionRateLimit, level: number, now: number): string {
  return `limit-watch: the account's ${warningText(limit, level, now)}. Tell the user in one line. This is information, not a reason to stop, shorten or defer the current task: keep working unless the user's own instructions say otherwise.`
}

export function warningText(limit: SessionRateLimit, level: number, now: number): string {
  const reset = resetTime(limit)
  const when = reset === undefined ? '' : `, resets ${clockText(reset, now)} (in ${durationText(reset - now)})`
  return `${profile(limit.kind).name} passed ${level}% (now ${percentText(limit.percentUsed)})${when}`
}
