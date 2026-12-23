import type {} from '../types/sidebar'
import type { EngineInterface, Register, SessionRateLimit } from 'claude-code'
import {
  barCells,
  barColor,
  clockText,
  durationText,
  endedText,
  isEnded,
  isNewCycle,
  isNewReading,
  joinTracks,
  newestReading,
  isScopedDue,
  logKey,
  logLine,
  markWarned,
  modelNoteText,
  newThresholds,
  noteLevels,
  limitPace,
  limitTone,
  paceText,
  parseScopedRecord,
  parseTracks,
  percentText,
  profile,
  record,
  resetTime,
  retryAfterMs,
  scopedLimits,
  sidebarLines,
  toolText,
  warningText,
  type Line,
  type Noted,
  type ScopedRecord,
  type Track,
  type Tracks,
} from './limits'

const PANE_ID = 'limit-watch'
const TRACKS_KEY = 'tracks'
const ENABLED_KEY = 'enabled'
const TICK_MS = 60_000
/** The classic SessionStart sources that begin a new conversation in the same window. */
const NEW_CONVERSATION: readonly string[] = ['clear', 'resume', 'fork']
/**
 * How long after a new conversation its first line waits: an in-process /resume or /branch puts its transcript
 * on the screen after classic.SessionStart, and a line written before that is lost (measured).
 */
const NEW_TRANSCRIPT_MS = 1000
/** Body rows one limit takes in the pane: heading, bar, reset, pace, blank line. */
const ROWS_PER_LIMIT = 5

const USAGE = 'expects nothing (opens or closes the pane), on or off'
const OFF_TEXT = 'off. /limit-watch on starts it again.'
/** The title of a sidebar entry about a read that failed. */
const READ_FAILED = 'read failed'
const BROKEN_TRACKS = 'the stored samples have an unknown shape, so the pace starts over'

/** The tool the model reads the limits through: listed from the session's start, declared once. */
const TOOL_NAME = 'limits'
const TOOL_DESCRIPTION = "Read the account's usage limits now: each limit's percentage used, reset time, pace and when it reaches 100%. Call it before long or costly work, or when the person asks about limits."
const TOOL_OFF = 'limit-watch is off, so it reads no limits; the person turns it on with /limit-watch on.'

/**
 * The account's usage endpoint: the only source of the per-model weekly limits (Fable), which
 * `$.session.usage()` does not report. The engine sets the credential header; the mod never sees it.
 */
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const USAGE_BETA = 'oauth-2025-04-20'
/** The account reads the usage endpoint at most this often over all its sessions, and never by the idle timer. */
const SCOPED_MS = 5 * 60_000
/** A tool call and a command wait for the endpoint's answer, so a slow one is given up. */
const ENDPOINT_TIMEOUT_MS = 10_000
/** The store key of the shared last read of the usage endpoint. */
const SCOPED_KEY = 'scoped'

/** How a sample treats the usage endpoint: not at all, or asked first when the account's last read is old enough. */
type ScopedRead = 'none' | 'due'

/** A usage endpoint answer that was not a success, with the wait a 429 asked for. */
class EndpointError extends Error {
  constructor(readonly status: number, readonly retryAfter: string | undefined) {
    super(`HTTP ${status}`)
  }
}

type Elements = ReturnType<EngineInterface['ui']['resolve']>

/**
 * What the hooks share: the last reading, the tracks kept in the store, the stored on/off setting with
 * whether a drawing of it stands, what the last transcript line stood for, the last timer error, and the
 * account's last read of the per-model limits with the last error this session logged about it.
 */
type State = {
  limits: readonly SessionRateLimit[]
  tracks: Tracks
  /** The percentages the session itself reported at the last sample. */
  seen?: Record<string, number>
  enabled: boolean
  /** True from the start, because a module before a reload may have left its section. */
  drawn: boolean
  logged?: string
  lastError?: string
  scoped?: ScopedRecord
  scopedError?: string
  noted: Record<string, Noted>
  /** The level each limit's note waits to tell. Its text is built when it goes, because a prompt can come hours later. */
  pending: Record<string, number>
  /** Whether session.start ran, so the stored settings and samples are read. */
  started: boolean
  /** Whether the tool is declared. */
  declared: boolean
}

/** The warnings about each threshold the last sample passed for the first time in its cycle, which it marks. */
function newWarnings(state: State, running: readonly SessionRateLimit[], now: number): Line[] {
  return running.flatMap(limit => {
    const track = state.tracks[limit.kind]
    const levels = track === undefined ? [] : newThresholds(track, limit.percentUsed)
    const top = levels.at(0)
    if (top === undefined) return []
    state.tracks = markWarned(state.tracks, limit.kind, levels)
    return [{ text: warningText(limit, top, now), kind: limitTone(top) }]
  })
}

/** Adds one entry to the sidebar's stream; false when the sidebar mod is absent or closed. */
async function toStream($: EngineInterface, title: string, line: Line): Promise<boolean> {
  try {
    return await $.sidebar.set({ consumer: 'limit-watch', key: 'event', title, lines: [line], until: 'stream' })
  } catch {
    return false
  }
}

/** Writes one event line: into the sidebar's stream, or into the transcript while the sidebar does not take it. */
async function toPerson($: EngineInterface, state: State, title: string, line: Line): Promise<void> {
  if (state.enabled && !(await toStream($, title, line)) && state.enabled) $.ui.log(line.text)
}

/**
 * Queues a note for the model about each level a limit passed for the first time in this session's
 * cycle. Only the highest new level is told; the next tool result or prompt of the main loop carries it.
 */
function queueNotes(state: State, running: readonly SessionRateLimit[]): void {
  for (const limit of running) {
    const { noted, levels } = noteLevels(state.noted[limit.kind], limit)
    state.noted[limit.kind] = noted
    const top = levels.at(0)
    if (top !== undefined) state.pending[limit.kind] = top
  }
}

/** A tool result or a prompt with the notes after its own context texts, so the model reads them right after it. */
function withNotes<R extends { context?: readonly string[] }>(r: R, notes: readonly string[]): R {
  return notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...notes] }
}

/**
 * The waiting notes as the limits stand now, once: none waits afterwards. A note is dropped when the watcher
 * is off by now, here or in another window, and when its limit no longer stands at the level it names.
 */
async function takeNotes($: EngineInterface, state: State): Promise<string[]> {
  if (Object.keys(state.pending).length === 0) return []
  await readSettings($, state)
  const now = await $.clock.now()
  const { pending } = state
  state.pending = {}
  if (!state.enabled) return []
  return state.limits.flatMap(limit => {
    const level = pending[limit.kind]
    return level === undefined || isEnded(limit, now) || limit.percentUsed < level ? [] : [modelNoteText(limit, level, now)]
  })
}

/** Writes the reading into the shared sidebar; false when the sidebar mod is absent or closed. */
async function toSidebar($: EngineInterface, state: State, now: number): Promise<boolean> {
  try {
    return await $.sidebar.set({
      consumer: 'limit-watch',
      key: 'limits',
      title: 'usage limits',
      lines: sidebarLines(state.limits, state.tracks, now),
      until: 'session',
      order: 10,
    })
  } catch {
    return false
  }
}

/**
 * Reads the on/off setting from the store, which every window shares, so a change made in another
 * window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
}

const isCycleStart = (track: Track | undefined, limit: SessionRateLimit): boolean => track !== undefined && isNewCycle(track, limit)

/**
 * While the sidebar does not take the section, the reading goes to the transcript, but only when a
 * limit's colour, the forecast or a cycle changed since the last line there.
 */
function logChange($: EngineInterface, state: State, now: number): void {
  const key = logKey(state.limits, state.tracks, now)
  if (key === state.logged) return
  state.logged = key
  $.ui.log(logLine(state.limits, state.tracks, now))
}

/**
 * Drops everything the mod drew: the sidebar section and an open pane. The last transcript line is
 * forgotten, so turning the watcher on again writes the reading again.
 */
async function clearDrawings($: EngineInterface, state: State): Promise<void> {
  state.logged = undefined
  // While off, nothing tells how old the session's own values get.
  state.seen = undefined
  if (!state.drawn) return
  state.drawn = false
  try {
    await $.sidebar.clear({ consumer: 'limit-watch', key: 'limits' })
  } catch {
    // The sidebar mod is not installed.
  }
  if ((await $.ui.panes()).some(pane => pane.id === PANE_ID)) await $.ui.close({ id: PANE_ID })
}

/**
 * The handle of the session's first-party OAuth credential, or undefined when it has none (an API key, a
 * gateway, a third-party provider). Asking makes no request.
 */
async function bearerHandle($: EngineInterface): Promise<string | undefined> {
  const auth = await $.session.authorize()
  return auth?.kind === 'bearer' ? auth.handle : undefined
}

/** Reads the per-model weekly limits from the usage endpoint. */
async function fetchScoped($: EngineInterface, auth: string): Promise<SessionRateLimit[]> {
  const response = await $.http.fetch(USAGE_URL, { auth, headers: { 'anthropic-beta': USAGE_BETA }, timeoutMs: ENDPOINT_TIMEOUT_MS })
  if (!response.ok) throw new EndpointError(response.status, response.headers['retry-after'])
  const limits = scopedLimits(JSON.parse(response.text))
  if (limits === undefined) throw new Error('the answer has no limits list')
  return limits
}

/**
 * What the account's last read of the usage endpoint left in the store, so a read another session made, or
 * one from before a reload, shows here without a request of its own. A session with no first-party
 * credential takes nothing, because those limits are another account's.
 */
async function sharedScoped($: EngineInterface): Promise<ScopedRecord | undefined> {
  return (await bearerHandle($)) === undefined ? undefined : parseScopedRecord(await $.store.get(SCOPED_KEY))
}

/**
 * Reads the per-model limits again when the account's last read is old enough, stores them for every
 * session, and answers whether it asked. The attempt is stored before the request goes, so the other
 * sessions skip theirs.
 */
async function readEndpoint($: EngineInterface, state: State): Promise<boolean> {
  const auth = await bearerHandle($)
  if (auth === undefined) return false
  const now = await $.clock.now()
  const shared = parseScopedRecord(await $.store.get(SCOPED_KEY))
  if (!state.enabled || !isScopedDue(shared, now, SCOPED_MS)) return false
  await $.store.set(SCOPED_KEY, { ...shared, at: now, limits: shared?.limits ?? [], until: undefined })
  try {
    const limits = await fetchScoped($, auth)
    if (!state.enabled) return false
    state.scopedError = undefined
    await $.store.set(SCOPED_KEY, { at: now, readAt: now, limits })
  } catch (err) {
    if (state.enabled) await scopedFailed($, state, shared, now, err)
  }
  return true
}

/**
 * A failed read is logged once per error text. A 429 keeps the last reading and stores the wait the
 * endpoint asked for, so no session of the account asks again before it ends. Any other failure drops
 * the per-model limits, so an old reading is never shown as the current one; the limits
 * `$.session.usage()` reports stay.
 */
async function scopedFailed($: EngineInterface, state: State, last: ScopedRecord | undefined, now: number, err: unknown): Promise<void> {
  const error = errorText(err)
  const isRepeated = error === state.scopedError
  state.scopedError = error
  const { record: left, text } = afterFailure(last, now, err)
  await $.store.set(SCOPED_KEY, left)
  if (!isRepeated) await toPerson($, state, READ_FAILED, { text, kind: 'error' })
}

/** The record a failed read leaves, and its line for the person. */
function afterFailure(last: ScopedRecord | undefined, now: number, err: unknown): { record: ScopedRecord; text: string } {
  const text = `cannot read the per-model limits: ${errorText(err)}`
  if (!(err instanceof EndpointError) || err.status !== 429) return { record: { at: now, limits: [] }, text }
  const until = now + retryAfterMs(err.retryAfter, now)
  const limits = last?.limits ?? []
  const next = `the next read is at ${clockText(until, now)}`
  const kept = last?.readAt === undefined || limits.length === 0 ? next : `the reading of ${clockText(last.readAt, now)} stays, and ${next}`
  return { record: { at: now, readAt: last?.readAt, limits, until }, text: `${text}; ${kept}` }
}

/**
 * Reads the limits, records a sample, raises new warnings, stores the tracks and redraws. The stored
 * tracks are read again first and go on from there, so this window shows the newest percentage any window
 * of the account read, keeps their samples, and repeats no warning of theirs.
 * The stored on/off setting is read first too: while it says off nothing is sampled and what stands
 * is cleared, so a watcher another window turned off stops here as well.
 */
async function sample($: EngineInterface, state: State, read: ScopedRead): Promise<void> {
  await readSettings($, state)
  if (!state.enabled) {
    await clearDrawings($, state)
    return
  }
  if (read === 'due') await readEndpoint($, state)
  const usage = await $.session.usage()
  const now = await $.clock.now()
  const scoped = await sharedScoped($)
  const stored = parseTracks(await $.store.get(TRACKS_KEY)) ?? {}
  // An `off` that landed while these reads ran leaves nothing to write.
  if (!state.enabled) return
  state.scoped = scoped
  const perModel = scoped?.limits ?? []
  // The stored track of an ended limit can be the new cycle of the windows that read it, so it stays as it is.
  const tracks = joinTracks([...usage.rateLimits, ...perModel].filter(l => !isEnded(l, now)), state.tracks, stored)
  // The per-model limits come from a record every window shares already.
  const own = usage.rateLimits.map(l => newestReading(l, isNewReading(l, state.seen, tracks[l.kind], now), tracks[l.kind]))
  state.seen = Object.fromEntries(usage.rateLimits.map(l => [l.kind, l.percentUsed]))
  state.limits = [...own, ...perModel]
  const running = state.limits.filter(l => !isEnded(l, now))
  // A reset is a new state even when the colour stays, so the next transcript line is due.
  if (running.some(l => isCycleStart(state.tracks[l.kind], l))) state.logged = undefined
  state.tracks = record(tracks, running, now)
  const warnings = newWarnings(state, running, now)
  queueNotes(state, running)
  state.drawn = true
  // All go out in one step, so an `off` clears the section they wrote and never comes between them.
  const [isTaken] = await Promise.all([
    toSidebar($, state, now),
    $.store.set(TRACKS_KEY, state.tracks),
    ...warnings.map(line => toPerson($, state, 'limit passed', line)),
  ])
  if (!isTaken && state.enabled) logChange($, state, now)
  $.ui.invalidate('ui.render')
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const failedText = (err: unknown): string => `cannot read the usage limits: ${errorText(err)}`

/**
 * Samples and logs a failed read instead of throwing: a timer sample has no hook to fail, and a failed
 * read must not stop the hook or the command that took it. The same error is logged once.
 */
async function sampleOrLog($: EngineInterface, state: State, read: ScopedRead): Promise<void> {
  try {
    await sample($, state, read)
    state.lastError = undefined
  } catch (err) {
    await logFailure($, state, err)
  }
}

async function logFailure($: EngineInterface, state: State, err: unknown): Promise<void> {
  const text = failedText(err)
  const isRepeated = text === state.lastError
  state.lastError = text
  if (!isRepeated) await toPerson($, state, READ_FAILED, { text, kind: 'error' })
}

/**
 * Samples at once, and reads the usage endpoint on a timer after it when that is due: an endpoint that answers
 * late would hold the session's start or the end of its turn (measured: an 8 s answer held the first prompt 8 s).
 */
async function sampleAndRead($: EngineInterface, state: State): Promise<void> {
  await sampleOrLog($, state, 'none')
  if (state.enabled) $.clock.after(0, () => void readAndSample($, state))
}

async function readAndSample($: EngineInterface, state: State): Promise<void> {
  try {
    if (await readEndpoint($, state)) await sample($, state, 'none')
  } catch (err) {
    await logFailure($, state, err)
  }
}

/**
 * The /limit-watch command. A bare run opens or closes the pane. `on` and `off` stop and start the
 * whole watcher; the setting is stored, so it holds for every window at its next hook that acts on it.
 */
async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  if (word === 'on') {
    await $.store.set(ENABLED_KEY, true)
    state.enabled = true
    await sampleOrLog($, state, 'due')
    if (!state.enabled) return OFF_TEXT
    return 'on. /limit-watch opens the pane.'
  }
  if (word === 'off') {
    await $.store.set(ENABLED_KEY, false)
    state.enabled = false
    await clearDrawings($, state)
    return OFF_TEXT
  }
  if (word !== '') return USAGE
  if (!state.enabled) return OFF_TEXT
  const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE_ID)
  if (isOpen) {
    await $.ui.close({ id: PANE_ID })
    return 'pane closed'
  }
  await sampleOrLog($, state, 'due')
  if (!state.enabled) return OFF_TEXT
  await $.ui.open({ id: PANE_ID, title: 'Usage limits', rows: Math.max(2, state.limits.length * ROWS_PER_LIMIT) })
  return 'pane open. /limit-watch closes it.'
}

/** Declares the tool once, and only while the watcher is on, because a declared tool cannot be taken back. */
async function declareTool($: EngineInterface, state: State): Promise<void> {
  if (state.declared || !state.enabled) return
  state.declared = true
  await $.tool.register({ name: TOOL_NAME, description: TOOL_DESCRIPTION, inputSchema: { type: 'object', properties: {} } })
}

/**
 * The tool's answer: a new sample, so the model reads the limits as they stand now. The usage endpoint
 * keeps the account's interval here too, and a reading kept through a failed read names its time. A
 * watcher turned off samples nothing, here as on its timer.
 */
async function serveTool($: EngineInterface, state: State): Promise<string> {
  await sample($, state, 'due')
  if (!state.enabled) return TOOL_OFF
  const now = await $.clock.now()
  const text = toolText(state.limits, state.tracks, now)
  const { scoped } = state
  // Only a 429 keeps the limits of an older read, and its wait stands in the record.
  if (scoped?.until === undefined || scoped.readAt === undefined || scoped.limits.length === 0) return text
  return `${text}\nThe per-model limits are as read at ${clockText(scoped.readAt, now)}; the last read of the usage endpoint failed: HTTP 429.`
}

export const register: Register = on => {
  const state: State = { limits: [], tracks: {}, enabled: true, drawn: true, noted: {}, pending: {}, started: false, declared: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    const stored = parseTracks(await $.store.get(TRACKS_KEY))
    state.tracks = stored ?? {}
    await readSettings($, state)
    if (stored === undefined) await toPerson($, state, READ_FAILED, { text: BROKEN_TRACKS, kind: 'warn' })
    await $.command.register({
      name: 'limit-watch',
      description: 'Open or close the usage limits pane, or turn the watcher off and on (limit-watch)',
      argumentHint: '[on | off]',
      immediate: true,
    })
    // Declared at the start, so the tool list the prompt cache holds does not change mid-session.
    await declareTool($, state)
    // A -p run draws nothing, so only an interactive session samples on a timer. The timer is armed
    // before the first read, so a first read that fails does not leave the session without one. The
    // idle timer never reads the usage endpoint; only a session's own activity does.
    if (e.isInteractive) $.clock.every(TICK_MS, () => void sampleOrLog($, state, 'none'))
    if (state.enabled) await sampleAndRead($, state)
    state.started = true
    return r
  })

  // A watcher turned on after the start, here or in another window, declares its tool with the next turn.
  on('turn.start', async ($, e, next) => {
    if (!state.declared && e.agentId === undefined) {
      await readSettings($, state)
      await declareTool($, state)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) await sampleAndRead($, state)
    return r
  })

  // The engine says so when a limit moves a whole point, also in the middle of a turn and in a session with no
  // timer, so a long turn learns about a passed level while it runs.
  on('session.measure', async ($, e, next) => {
    const r = await next(e)
    if (state.started && e.changed.includes('rateLimits')) await sampleOrLog($, state, 'none')
    return r
  })

  // A clear, a resume and a fork open a new transcript, which gets the reading again.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined || !NEW_CONVERSATION.includes(e.source)) return r
    // The model of the new conversation has read no note.
    state.noted = {}
    state.pending = {}
    // Claude Code started with --resume raises this before session.start, which reads the stored samples; a
    // sample taken first would write over them.
    if (state.started) {
      $.clock.after(NEW_TRANSCRIPT_MS, () => {
        state.logged = undefined
        void sampleOrLog($, state, 'none')
      })
    }
    return r
  })

  // A plugin's tool waits behind ToolSearch by default; this one is listed, and it reads only, so it asks no approval.
  on('tool.describe', { tool: /^mcp__limit-watch__limits$/ }, async (_, e, next) => ({ ...(await next(e)), isDeferred: false }))
  on('tool.check', { tool: /^mcp__limit-watch__limits$/ }, async () => ({ decision: 'allow' as const }))
  on('tool.call', { tool: /^mcp__limit-watch__limits$/ }, async $ => {
    try {
      return { result: await serveTool($, state) }
    } catch (err) {
      return { result: failedText(err), isError: true as const }
    }
  })

  // A passed level reaches the main loop's model at its next tool result, in the middle of its work, or
  // with the next prompt when no tool runs first. A subagent's result does not take it: the main loop
  // decides whether to stop.
  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    // A refused call carries no context, so the notes wait for the next result.
    if (e.agentId !== undefined || r.deny !== undefined) return r
    return withNotes(r, await takeNotes($, state))
  })
  on('prompt.submit', async ($, e, next) => {
    const { pending } = state
    const r = await next(withNotes(e, await takeNotes($, state)))
    // A prompt another mod dropped took its notes with it, so they wait for the next one.
    if (r.drop !== undefined && state.enabled) state.pending = { ...pending, ...state.pending }
    return r
  })

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'limit-watch' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) return next(e)
    const els = $.ui.resolve(e)
    const now = await $.clock.now()
    const width = Math.max(10, e.props.bodyColumns - 2)
    if (state.limits.length === 0) {
      return <els.Text dimColor>No usage limits reported yet. An API key session reports none.</els.Text>
    }
    return (
      <els.Box flexDirection="column">
        {state.limits.map(limit => limitBlock(els, limit, state.tracks, now, width))}
      </els.Box>
    )
  })
}

function limitBlock(els: Elements, limit: SessionRateLimit, tracks: Tracks, now: number, width: number) {
  const { Box, Text } = els
  if (isEnded(limit, now)) {
    return (
      <Box key={limit.kind} flexDirection="column" marginBottom={1}>
        <Text bold>{profile(limit.kind).name}</Text>
        <Text dimColor>{endedText(limit, now)}</Text>
      </Box>
    )
  }
  const p = limitPace(limit, tracks[limit.kind], now)
  const bar = barCells(limit.percentUsed, width)
  const reset = resetTime(limit)
  return (
    <Box key={limit.kind} flexDirection="column" marginBottom={1}>
      <Text bold>{`${profile(limit.kind).name} · ${percentText(limit.percentUsed)} used`}</Text>
      <Text>
        <Text color={barColor(limit.percentUsed)}>{bar.filled}</Text>
        <Text dimColor>{bar.empty}</Text>
      </Text>
      <Text dimColor>
        {reset === undefined ? 'no reset time reported' : `resets ${clockText(reset, now)}, in ${durationText(reset - now)}`}
      </Text>
      <Text dimColor>{paceText(p)}</Text>
    </Box>
  )
}
