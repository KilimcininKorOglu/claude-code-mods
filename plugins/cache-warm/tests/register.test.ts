import { describe, expect, mock, test as kitTest, tier, type Engine, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, ModelForkResult, On, PromptSubmitInput, SessionStartInput, TurnCompleteInput, TurnUsage } from 'claude-code'
import { KEEP_WARM_TEXT } from '../hooks/warm'

tier('user')

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the hooks of `seatSidebar` answer. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

/** Every test runs with the sidebar, whose pane the world opens unless a test closes it. */
const test = (name: string, body: TestBody) => kitTest(name, { plugins: [SIDEBAR] }, body)
const withSidebar = test

type Bar = { open: boolean; sections: { key: string; lines: string[] }[] }

/**
 * The pane: a section it takes is recorded, and the window section's first line goes to `statuses`, so a
 * test reads the window's state as the pane draws it; a clear of the section records undefined there.
 */
function seatSidebar(on: On, w: World): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; title: string; until: string; lines: { text: string; kind?: string }[] }
    if (!w.bar.open) return { value: false }
    w.bar.sections.push({ key: s.key, lines: s.lines.map(l => l.text) })
    if (s.title === 'a step failed' && s.until === 'stream') w.failed.push(...s.lines.filter(l => l.kind === 'warn').map(l => l.text))
    else if (s.key === 'window') w.statuses.push(s.lines[0]?.text)
    else w.stream.push(...s.lines.map(l => l.text))
    return { value: true }
  })
  on('sidebar.clear', (_, e) => {
    if ((e as unknown as { key: string }).key === 'window') w.statuses.push(undefined)
    return { value: undefined }
  })
  on('sidebar.isOpen', () => ({ value: w.bar.open }))
}

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const START = 1_000_000_000

const session: SessionStartInput = { surface: 'terminal', isInteractive: true, cwd: '/work' }

const usage = (over: Partial<TurnUsage> = {}): TurnUsage => ({
  input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 200_000, cache_creation_input_tokens: 500, model: 'claude-fable-5-1', ...over,
})

// TurnCompleteInput is a union on `reason`; these tests drive the answered arm.
type AnsweredTurn = Exclude<TurnCompleteInput, { reason: 'refusal' }>
let turns = 0
const turn = (over: Partial<AnsweredTurn> = {}): TurnCompleteInput => ({
  answer: 'ok', durationMs: 1000, isAborted: false, turnId: `t${++turns}`, reason: 'answer', usage: usage(), ...over,
})

/** One main-loop model request of turn `t1`, read to its end as the engine reads it. */
async function step($: Engine, index = 0): Promise<void> {
  const stream = $.turn.step({ turnId: 't1', index, model: 'claude-fable-5-1', messageCount: 1 })
  for await (const chunk of stream) void chunk
}

/** A main-loop turn as the engine runs it: one model request that reports `u`, then the turn's end with the same usage. */
async function talk($: Engine, w: World, u: TurnUsage = usage()): Promise<void> {
  w.steps.push(u)
  await step($)
  await $.turn.complete(turn({ usage: u }))
}

/** The usage of a request that read nothing of the cache and re-wrote the whole context. */
const coldUsage = () => usage({ cache_read_input_tokens: 0, cache_creation_input_tokens: 200_502 })

const run = (command: 'cache-warm' | 'cache-status', args = ''): CommandRunInput => ({
  command, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/** What a fork reports: the cache read and write of a reply, an engine result as it is, or an Error to throw. */
type ForkAnswer = Error | ModelForkResult | { read: number; write: number; out?: number }

const NOTHING_TO_FORK: ModelForkResult ={ isAnswered: false, reason: 'nothing-to-fork' }
/** The transcript the engine names for session S1 unless a test names another. */
const TRANSCRIPT = '/Users/u/.claude/projects/-work/S1.jsonl'
const NO_USAGE = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

type World = {
  clock: MockClock
  store: Map<string, unknown>
  forks: number
  /** The window section's first line at each draw, undefined at each clear; empty while the pane is closed. */
  statuses: (string | undefined)[]
  /** The pane; open unless a test closes it. */
  bar: Bar
  /** Each stream entry the open pane took, in order. */
  stream: string[]
  /** Each yellow line about a failed step the open pane took into its stream, in order. */
  failed: string[]
  /** Each text the mod gave `$.ui.status`, which it never uses. */
  uiStatus: (string | undefined)[]
  logs: string[]
  live: { tokens?: number }
  /** The merged settings `$.settings.read()` answers; `/fast` writes `fastMode` there. */
  settings: Record<string, unknown>
  /** The session transcripts on disk, by path, with their last write time. */
  transcripts: Map<string, number>
  /** The transcript `$.session.info()` names; empty in a session that keeps none on this machine. */
  transcriptPath: string
  /** Each text the mod submitted as the person's own words (`asUser`) that the engine took. */
  sent: string[]
  /** The engine drops every submitted prompt with this reason. */
  drop?: string
  /** Every store read and write fails, as a store file the engine cannot read or write. */
  failStore?: boolean
  /** The store refuses this write or delete and takes every other one, as a store that fails part way. */
  refuse?: (op: 'set' | 'delete', key: string) => boolean
  /** `$.clock.now` rejects, as an engine call that fails. */
  failClock?: boolean
  /**
   * The engine beneath the mod fails the message or the compaction itself; the test engine reports that
   * as `no implementation for <event>`.
   */
  failBeneath?: boolean
  /** The session id `$.session.id()` answers; /clear starts a conversation under another one. */
  sid: string
  /** Every store key the mod set or deleted, in order. */
  writes: string[]
  /** `$.session.id()` rejects. */
  failSid?: boolean
  /** `$.command.register` rejects. */
  failRegister?: boolean
  /** A store read held until the test releases it. */
  park?: { key: string; arrive: () => void; gate: Promise<void> }
  /** How many model requests reached the engine beneath the mod. */
  requests: number
  /** What each next main-loop request reports, in order; a request past the list reports `usage()`. */
  steps: TurnUsage[]
}

/** Keeps the next read of `key` waiting until the test releases it; `reached` settles once a hook is held there. */
function park(w: World, key: string): { reached: Promise<void>; release: () => void } {
  let arrive = (): void => undefined
  let release = (): void => undefined
  const reached = new Promise<void>(r => { arrive = r })
  const gate = new Promise<void>(r => { release = r })
  w.park = { key, arrive, gate }
  return { reached, release }
}

/** Holds a read at the parked key once; every other read passes at once. */
async function passPark(w: World, key: string): Promise<void> {
  const p = w.park
  if (p === undefined || p.key !== key) return
  w.park = undefined
  p.arrive()
  await p.gate
}

/** Store keys written under no session id, which a session whose id was never read would write. */
const keysWithNoId = (w: World) => w.writes.filter(k => k.endsWith(':'))

const storeFailure = () => new Error('the store cannot be read')

/** The line a stop writes when the store keeps the window it ended. */
const KEPT_WINDOW = 'the window stopped here, but the store did not delete it, so a reload brings it back and pings it, no implementation for store.delete'

/** The answer of /cache-warm off, and of every command but one that turns the mod on while it is off. */
const OFF_TEXT = 'off in every session: no ping, no measuring and no line until /cache-warm, a window such as 90m, or always turns it on'

/** The answer of /cache-warm always. */
const ALWAYS_ON = 'always on: a ping every 50m with no end, in this session and in every later session of every project; /cache-warm off turns it off for good'

/** What always says when the store keeps the end of the window the session had. */
const KEPT_OLD_END = 'the store did not delete the window this session had, so a reload after another session turns always off brings it back and pings it, no implementation for store.delete'

/** What always says when the store keeps only the length or the period of the window the session had. */
const KEPT_OLD_LENGTH = 'the store did not delete the length and the period of the window this session had, which no window reads any more, no implementation for store.delete'

/** mock.clock's clock, whose `$.clock.now` answer fails while `failing()` holds; the kit takes one clock.now hook only. */
function failableClock(on: On, failing: () => boolean): MockClock {
  const register = on as unknown as (event: string, ...rest: unknown[]) => unknown
  const wrapped = (event: string, ...rest: unknown[]): unknown => {
    const handler = rest.at(-1)
    if (event !== 'clock.now' || typeof handler !== 'function') return register(event, ...rest)
    const answer = (...args: unknown[]): unknown => {
      if (failing()) throw new Error('the clock cannot be read')
      return (handler as (...a: unknown[]) => unknown)(...args)
    }
    return register(event, ...rest.slice(0, -1), answer)
  }
  return mock.clock(wrapped as unknown as On, { now: START })
}

// The engine beneath the mod: the store, the session, and a fork that answers
// from a script, so each test decides what the cache looked like.
function world(on: On, answers: ForkAnswer[], opts: { store?: [string, unknown][]; sid?: string } = {}): World {
  const w: World = {
    clock: failableClock(on, () => w.failClock === true),
    store: new Map(opts.store ?? []),
    forks: 0,
    statuses: [],
    bar: { open: true, sections: [] },
    stream: [],
    failed: [],
    uiStatus: [],
    logs: [],
    live: {},
    settings: {},
    transcripts: new Map(),
    transcriptPath: TRANSCRIPT,
    sent: [],
    sid: opts.sid ?? 'S1',
    writes: [],
    requests: 0,
    steps: [],
  }
  on('session.info', () => ({ value: { transcriptPath: w.transcriptPath } }))
  on('settings.read', () => ({ value: w.settings }))
  on('fs.exists', (_, e) => ({ value: w.transcripts.has(e.path) }))
  on('fs.stat', async (_, e) => {
    await passPark(w, `stat:${e.path}`)
    return { value: { kind: 'file' as const, size: 1, mtimeMs: w.transcripts.get(e.path) ?? 0, isLink: false } }
  })
  on('store.get', async (_, e) => {
    await passPark(w, e.key)
    if (w.failStore === true) throw storeFailure()
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    if (w.failStore === true || w.refuse?.('set', e.key) === true) throw storeFailure()
    w.writes.push(e.key)
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    if (w.failStore === true || w.refuse?.('delete', e.key) === true) throw storeFailure()
    w.writes.push(e.key)
    w.store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...w.store.keys()] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => {
    if (w.failSid === true) throw new Error('the session id cannot be read')
    return { value: w.sid }
  })
  on('session.model', () => ({ value: 'claude-fable-5-1' }))
  on('session.usage', () => ({ value: { startedAt: START, context: { window: 1_000_000, tokens: w.live.tokens }, rateLimits: [] } }))
  on('command.register', (_, e) => {
    if (w.failRegister === true) throw new Error('the command cannot be registered')
    return { value: { command: e.name } }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('turn.step', async function* (_, e) {
    w.requests++
    if (w.failBeneath === true) throw new Error('the request failed beneath')
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: w.steps.shift() ?? usage() }
  })
  on('prompt.submit', (_, e) => {
    if (w.failBeneath === true) throw new Error('the message failed beneath')
    if (w.drop !== undefined) return { drop: w.drop }
    const origin = e.origin as { kind?: string; name?: string; asUser?: boolean } | undefined
    if (origin?.kind === 'plugin' && origin.name === 'cache-warm' && origin.asUser === true) w.sent.push(e.text)
    return { text: e.text }
  })
  on('session.compact', (_, e) => {
    if (w.failBeneath === true) throw new Error('the compaction failed beneath')
    return { messages: e.messages }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('ui.status', (_, e) => { w.uiStatus.push(e.text); return { value: undefined } })
  seatSidebar(on, w)
  on('model.fork', async () => {
    w.forks++
    await passPark(w, 'fork')
    const a = answers.shift()
    if (a instanceof Error) throw a
    if (a === undefined) return { value: NOTHING_TO_FORK }
    if ('isAnswered' in a) return { value: a }
    const u = { input_tokens: 2, output_tokens: a.out ?? 1, cache_read_input_tokens: a.read, cache_creation_input_tokens: a.write }
    return { value: { isAnswered: true as const, text: 'warm', usage: u } }
  })
  return w
}

const warm: ForkAnswer = { read: 200_000, write: 0 }

/** The read record a warm ping at `at` keeps in the store. */
const pingAt = (at: number) => ({ kind: 'ping', read: 200_000, write: 0, usd: 0.05, at })

describe('keep warm', () => {
  test('a bare /cache-warm pings 50 minutes after the last request, then again', async ($, on) => {
    const w = world(on, [warm, warm])
    await $.session.start(session)
    const r = await $.command.run(run('cache-warm'))
    expect(r.text).toBe('on for 6h, a ping 50m after each idle stretch keeps the cache read, not re-written')
    expect(w.statuses.at(-1)).toBe('6h left · waiting for the first turn')
    await $.turn.complete(turn())
    expect(w.statuses.at(-1)).toMatch(/^6h left · ping in 50m · last turn read 200k \$0\.06 \((?:\d+ \w{3} )?\d\d:\d\d\)$/)
    await w.clock.advance(49 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
    expect(w.statuses.at(-1)).toMatch(/^5h 10m left · ping in 50m · last ping read 200k \$0\.05 \((?:\d+ \w{3} )?\d\d:\d\d\)$/)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(2)
  })

  test('a running window counts its minutes down between turns and pings', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    await $.turn.complete(turn())
    await w.clock.advance(13 * MIN)
    expect(w.statuses.at(-1)).toMatch(/^5h 47m left · ping in 37m · last turn read 200k \$0\.06 \((?:\d+ \w{3} )?\d\d:\d\d\)$/)
  })

  test('the always loop counts down too, and keeps the last ping on the line', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', 'always'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    await w.clock.advance(13 * MIN)
    expect(w.statuses.at(-1)).toMatch(/^always · ping in 37m · last ping read 200k \$0\.05 \((?:\d+ \w{3} )?\d\d:\d\d\)$/)
  })

  test('the line names the last read alone, a ping or a turn, whichever came last', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', 'always'))
    await $.turn.complete(turn())
    expect(w.statuses.at(-1)).toMatch(/^always · ping in 50m · last turn read 200k \$0\.06 \(/)
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toMatch(/^always · ping in 50m · last ping read 200k \$0\.05 \([^)]*\)$/)
    await $.turn.complete(turn({ usage: usage({ cache_read_input_tokens: 250_000 }) }))
    expect(w.statuses.at(-1)).toMatch(/^always · ping in 50m · last turn read 250k \$0\.07 \([^)]*\)$/)
  })

  test('a reloaded module draws the last read it kept', async ($, on) => {
    const record = { kind: 'ping', read: 247_000, write: 0, usd: 0.05, at: START - 10 * MIN }
    const w = world(on, [], { store: [['always', true], ['last:S1', record], ['last:OLD', { ...record, at: START - 2 * HOUR }]] })
    await $.session.start(session)
    expect(w.statuses.at(-1)).toMatch(/^always · waiting for the first turn · last ping read 247k \$0\.05 \(/)
    // Another session's read older than the cache is dropped with its request time.
    expect(w.store.has('last:OLD')).toBe(false)
  })

  test('a -p run draws no line on a timer', async ($, on) => {
    const w = world(on, [])
    await $.session.start({ ...session, isInteractive: false })
    await $.command.run(run('cache-warm'))
    await $.turn.complete(turn())
    const drawn = w.statuses.length
    await w.clock.advance(13 * MIN)
    expect(w.statuses.length).toBe(drawn)
  })

  withSidebar('an open sidebar takes the window state, and the transcript and the status line stay clear', async ($, on) => {
    const w = world(on, [])
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    expect(bar.sections.at(-1)).toEqual({ key: 'window', lines: ['6h left · waiting for the first turn'] })
    expect(w.logs).toEqual([])
    expect(w.uiStatus).toEqual([])
  })

  withSidebar('a closed sidebar leaves the window state to one transcript line per change, never to the status line', async ($, on) => {
    const w = world(on, [warm])
    const bar: Bar = { open: false, sections: [] }
    w.bar = bar
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    await $.turn.complete(turn())
    // The minute's redraws between the turn and the ping change no clock time, so they write nothing.
    await w.clock.advance(30 * MIN)
    const states = w.logs.filter(l => l.startsWith('on until '))
    expect(states.length).toBe(1)
    expect(states[0]).toMatch(/^on until \d+ \w{3} \d\d:\d\d, a ping 50m after the last request$/)
    expect(bar.sections).toEqual([])
    expect(w.uiStatus).toEqual([])
  })

  withSidebar('a closed sidebar writes no second state line when midnight passes inside the window', async ($, on) => {
    // A 30h window crosses a local midnight wherever the test runs, and its pings change no state.
    const w = world(on, Array<ForkAnswer>(40).fill(warm))
    w.bar = { open: false, sections: [] }
    await $.session.start(session)
    await $.command.run(run('cache-warm', '30h'))
    await $.turn.complete(turn())
    await w.clock.advance(25 * HOUR)
    expect(w.logs.filter(l => l.startsWith('on until ')).length).toBe(1)
  })

  withSidebar('an open sidebar takes each ping entry into its stream, and the transcript stays clean', async ($, on) => {
    const w = world(on, [warm])
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
    expect(bar.sections.filter(s => s.key === 'ping').map(s => s.lines)).toEqual([['ping sent · read 200k · wrote 0 · $0.05']])
    expect(w.logs.filter(l => l.startsWith('ping'))).toEqual([])
  })

  withSidebar('a closed sidebar leaves each ping entry to the transcript line', async ($, on) => {
    const w = world(on, [warm])
    const bar: Bar = { open: false, sections: [] }
    w.bar = bar
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
    expect(w.logs.filter(l => l.startsWith('ping'))).toEqual(['ping sent · read 200k · wrote 0 · $0.05'])
  })

  // AGENTS.md rule 2: a line goes to the sidebar while it takes one, and to the transcript only when it does not.
  withSidebar('an open sidebar takes the line of a failed step alone, and a closed one leaves it to the transcript', async ($, on) => {
    const w = world(on, [])
    await $.session.start({ ...session, isInteractive: false })
    w.failClock = true
    await step($)
    expect([w.failed, w.logs]).toEqual([['the request step failed, no implementation for clock.now'], []])
    w.bar.open = false
    await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'old', toolUses: [] }] })
    expect(w.logs).toEqual(['the compaction step failed, no implementation for clock.now'])
  })

  withSidebar('the section carries the last transcript line under the window state', async ($, on) => {
    const w = world(on, [warm])
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(3 * HOUR)
    await talk($, w, coldUsage())
    expect(bar.sections.at(-1)?.lines).toEqual([expect.stringMatching(/^6h left · ping in 50m · last turn read 0 \$4\.01 /), 'cold write 201k tokens paid ($4.01)'])
  })

  withSidebar('the stop reason gives way to the idle line at the next turn', async ($, on) => {
    const w = world(on, [{ read: 0, write: 180_000 }])
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    w.live.tokens = 315_000
    w.transcripts.set('/Users/u/.claude/projects/-work/S1.jsonl', START - 2 * HOUR)
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(bar.sections.at(-1)?.lines).toEqual(['stopped: the ping read 0 and wrote 180k tokens ($3.60), the cache was already gone'])
    await $.turn.complete(turn())
    // The write the cold ping paid is a cold write of this session like any other.
    expect(bar.sections.at(-1)?.lines).toEqual(['no window · 1 cold write paid $3.60 · context 315k tokens'])
    expect(w.logs).toEqual([])
  })

  test('a compaction whose clock cannot be read still compacts and says why', async ($, on) => {
    const w = world(on, [])
    await $.session.start({ ...session, isInteractive: false })
    w.failClock = true
    const messages = [{ role: 'user' as const, text: 'old', toolUses: [] }]
    const r = await $.session.compact({ trigger: 'manual', messages })
    expect(r.messages).toEqual(messages)
    expect(w.failed.at(-1)).toMatch(/^the compaction step failed, no implementation for \S+$/)
  })

  test('a compaction that fails beneath the mod reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = world(on, [])
    await $.session.start({ ...session, isInteractive: false })
    w.failBeneath = true
    const messages = [{ role: 'user' as const, text: 'old', toolUses: [] }]
    await expect($.session.compact({ trigger: 'manual', messages })).rejects.toThrow(/^no implementation for session\.compact/)
    expect([...w.logs, ...w.failed].filter(l => l.includes('step failed'))).toEqual([])
  })

  test('a new turn moves the ping later', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    await w.clock.advance(40 * MIN)
    await $.turn.complete(turn())
    await w.clock.advance(40 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(10 * MIN)
    expect(w.forks).toBe(1)
  })

  test('the first request of the first turn sets the ping, so one long tool call before any turn ends is covered', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    await step($)
    expect(w.statuses.at(-1)).toBe('6h left · ping in 50m')
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('the first request after a compaction sets the ping again', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    await $.turn.complete(turn())
    await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'old', toolUses: [] }] })
    expect(w.statuses.at(-1)).toMatch(/^6h left · waiting for the first turn · last turn read 200k \$0\.06 \((?:\d+ \w{3} )?\d\d:\d\d\)$/)
    await step($)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a later request of a long turn moves the ping it set later', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    await step($)
    await w.clock.advance(40 * MIN)
    await step($, 1)
    await w.clock.advance(40 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(10 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a subagent turn does not move the ping', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    await w.clock.advance(40 * MIN)
    await $.turn.complete(turn({ agentId: 'a1' }))
    await w.clock.advance(10 * MIN)
    expect(w.forks).toBe(1)
  })

  test('stops when a ping finds the cache gone', async ($, on) => {
    const w = world(on, [{ read: 0, write: 180_000 }, warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toBe('stopped: the ping read 0 and wrote 180k tokens ($3.60), the cache was already gone')
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(1)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^stopped: /)
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     1 cold write paid, \$3\.60/)
  })

  test('a ping\'s own small write passes, a partial re-write stops the loop', async ($, on) => {
    const w = world(on, [{ read: 200_000, write: 500 }, { read: 75_000, write: 70_000 }, warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h every 1m'))
    await $.turn.complete(turn())
    await w.clock.advance(MIN)
    expect(w.statuses.at(-1)).toMatch(/^5h 59m left · ping in 1m · last ping read 200k/)
    await w.clock.advance(MIN)
    expect(w.statuses.at(-1)).toMatch(/^stopped: the ping read 75k and wrote 70k tokens/)
    await w.clock.advance(5 * MIN)
    expect(w.forks).toBe(2)
  })

  test('with no reply to fork the window waits, says until when the cache holds, and the next turn pings again', async ($, on) => {
    const w = world(on, [NOTHING_TO_FORK, warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    const clock = String.raw`(?:\d+ \w{3} )?\d\d:\d\d`
    expect(w.statuses.at(-1)).toMatch(new RegExp(`^5h 10m left · no ping before the next reply · cache holds until ${clock} · last turn read`))
    expect(w.stream.at(-1)).toMatch(new RegExp(`^ping not sent: the conversation has no reply to fork yet; the ping waits for the next reply, and the cache holds until ${clock}$`))
    // The line no longer counts down to a ping that cannot go, and no second fork is tried.
    await w.clock.advance(20 * MIN)
    expect(w.statuses.at(-1)).toMatch(new RegExp(`cache ended at ${clock}`))
    expect(w.forks).toBe(1)
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(2)
    expect(w.stream.at(-1)).toBe('ping sent · read 200k · wrote 0 · $0.05')
  })

  test('the last minute before a ping reads ping now, and the fork out reads pinging', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm'))
    // The turn ends half a minute after the minute's redraw, so a redraw falls in the ping's last minute.
    await w.clock.advance(30 * 1000)
    await $.turn.complete(turn())
    await w.clock.advance(49 * MIN + 30 * 1000)
    expect(w.statuses.at(-1)).toMatch(/^5h 10m left · ping now · last turn read/)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
    expect(w.statuses.some(t => t?.includes(' · pinging…'))).toBe(true)
    expect(w.statuses.at(-1)).toMatch(/ · ping in 50m · last ping read 200k/)
  })

  test('stops with the status and kind of an API error, and scores no cold ping', async ($, on) => {
    const w = world(on, [{ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: NO_USAGE }])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '1h'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toBe('stopped: the ping failed, the API answered 529 (overloaded)')
    expect(w.stream).toContain('ping failed: the ping failed, the API answered 529 (overloaded)')
    expect([...w.logs, ...w.stream].some(l => l.includes('cache was already gone'))).toBe(false)
  })

  test('a ping that found the cache gone writes its own stream entry before the stop', async ($, on) => {
    const w = world(on, [{ read: 0, write: 180_000 }])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '1h'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.stream).toContain('ping found the cache gone · read 0 · wrote 180k · $3.60')
    expect(w.statuses.at(-1)).toMatch(/^stopped: the ping read 0 and wrote 180k tokens/)
  })

  test('a reload after pings alone takes the last ping as the last request, and the loop keeps its time', async ($, on) => {
    // The last turn is two hours old; a ping 20 minutes ago kept the cache.
    const kept = { kind: 'ping', read: 200_000, write: 0, usd: 0.05, at: START - 20 * MIN }
    const w = world(on, [warm], { store: [['always', true], ['request:S1', START - 2 * HOUR], ['last:S1', kept]] })
    w.live.tokens = 200_000
    await $.session.start(session)
    expect(w.statuses.at(-1)).toMatch(/^always · ping in 30m · last ping read 200k/)
    await w.clock.advance(30 * MIN)
    expect(w.forks).toBe(1)
  })

  test('stops when the ping was cut before its reply', async ($, on) => {
    const w = world(on, [{ isAnswered: false, reason: 'aborted', usage: NO_USAGE }])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '1h'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toBe('stopped: the ping was cut before a reply came')
  })

  test('a reply without text still read the cache, so it counts as a warm ping', async ($, on) => {
    const w = world(on, [{ isAnswered: false, reason: 'empty-reply', usage: { ...NO_USAGE, cache_read_input_tokens: 200_000 } }])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '1h'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toMatch(/^10m left · ping in 50m · last ping read 200k \$0\.05 \((?:\d+ \w{3} )?\d\d:\d\d\)$/)
  })

  test('stops with the error when the fork throws', async ($, on) => {
    const w = world(on, [new Error('rate limited')])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '1h'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    // The engine skips a hook that throws and rejects the call with its own error.
    expect(w.statuses.at(-1)).toMatch(/^stopped: the ping failed, \S/)
    expect(w.forks).toBe(1)
  })

  test('the ping figure counts the output at the model\'s rate', async ($, on) => {
    const w = world(on, [{ read: 200_000, write: 0, out: 1000 }])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn({ usage: usage({ model: 'claude-sonnet-5' }) }))
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toMatch(/^5h 10m left · ping in 50m · last ping read 200k \$0\.05 \((?:\d+ \w{3} )?\d\d:\d\d\)$/)
  })

  test('the window ends on its own and forgets the every period', async ($, on) => {
    const w = world(on, [warm, warm, warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '3m every 1m'))
    expect(w.store.get('every:S1')).toBe(MIN)
    await $.turn.complete(turn())
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
    await w.clock.advance(5 * MIN)
    expect(w.forks).toBe(2)
    expect(w.statuses.at(-1)).toMatch(/^no window · 3m again at your next message/)
    expect(w.store.has('deadline:S1')).toBe(false)
    expect(w.store.has('every:S1')).toBe(false)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    await w.clock.advance(10 * MIN)
    expect(w.forks).toBe(2)
  })

  withSidebar('the next message arms the window again, as long as the one that ran out', async ($, on) => {
    const w = world(on, [warm, warm, warm])
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    await $.session.start(session)
    await $.command.run(run('cache-warm', '3m every 1m'))
    await talk($, w)
    await w.clock.advance(6 * MIN)
    expect(w.statuses.at(-1)).toBe('no window · 3m again at your next message · no cold write · context 201k tokens')
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('no window · 3m again at your next message · no cold write · context 201k tokens')
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    // The renewal line is written before the window starts, so the watcher is off at that moment and
    // the stream takes it instead of the transcript.
    expect(w.logs.some(l => l.startsWith('the 3m window ran out'))).toBe(false)
    expect(bar.sections.filter(s => s.key === 'event').at(-1)).toEqual({ key: 'event', lines: ['the 3m window ran out; this message arms another one. /cache-warm stop stops it.'] })
    expect(w.store.get('every:S1')).toBe(MIN)
    await $.turn.complete(turn())
    await w.clock.advance(MIN)
    expect(w.forks).toBe(3)
  })

  test('a window the ping stopped is not armed again', async ($, on) => {
    const w = world(on, [{ read: 0, write: 180_000 }])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '3h'))
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toMatch(/^stopped: /)
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^stopped: /)
    expect(w.store.has('deadline:S1')).toBe(false)
  })

  test('off turns the mod off in every session: no ping, no section, and status says it is off', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await talk($, w)
    const off = await $.command.run(run('cache-warm', 'off'))
    expect(off.text).toBe(OFF_TEXT)
    expect(w.store.get('enabled')).toBe(false)
    expect(w.statuses.at(-1)).toBe(undefined)
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(0)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe(OFF_TEXT)
    expect((await $.command.run(run('cache-status'))).text).toBe(OFF_TEXT)
  })

  test('while off a cold write arms no window, and nothing is drawn, written or stored', async ($, on) => {
    const w = world(on, [warm], { store: [['enabled', false]] })
    w.live.tokens = 200_000
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(3 * HOUR)
    await talk($, w, coldUsage())
    await w.clock.advance(2 * HOUR)
    // A stop is no window command: it answers that the mod is off and turns nothing on.
    expect((await $.command.run(run('cache-warm', 'stop'))).text).toBe(OFF_TEXT)
    expect(w.forks).toBe(0)
    expect(w.bar.sections).toEqual([])
    expect(w.logs).toEqual([])
    expect(w.uiStatus).toEqual([])
    expect([...w.store.entries()]).toEqual([['enabled', false]])
  })

  test('a window command turns the mod on again, and the stored off is gone', async ($, on) => {
    const w = world(on, [warm], { store: [['enabled', false]] })
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    expect(w.store.has('enabled')).toBe(false)
    await talk($, w)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('stop ends the window and keeps the mod on, so a cold write arms a window again', async ($, on) => {
    const w = world(on, [warm])
    w.live.tokens = 200_000
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await talk($, w)
    const stopped = await $.command.run(run('cache-warm', 'stop'))
    expect(stopped.text).toBe('stopped; a cold write arms a window again')
    expect(w.store.has('enabled')).toBe(false)
    await w.clock.advance(3 * HOUR)
    expect(w.forks).toBe(0)
    await talk($, w, coldUsage())
    expect(w.store.has('deadline:S1')).toBe(true)
  })

  test('stop under always ends the loop in this conversation only, until /clear', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    on('classic.SessionStart', () => ({}))
    await $.session.start(session)
    await talk($, w)
    const stopped = await $.command.run(run('cache-warm', 'stop'))
    expect(stopped.text).toBe('the always loop is stopped in this conversation until /clear; other sessions keep it')
    expect(w.store.get('always')).toBe(true)
    expect(w.store.has('halted:S1')).toBe(true)
    await talk($, w)
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(0)
    await $.classic.SessionStart(cleared())
    expect(w.store.has('halted:S1')).toBe(false)
    await talk($, w)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a stop of the always loop holds after a reload of the module', async ($, on) => {
    // A reloaded module starts from what the store holds: the switch, and this conversation's stop.
    const w = world(on, [warm], { store: [['always', true], ['halted:S1', START - MIN]] })
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(0)
    await $.command.run(run('cache-warm', 'always'))
    expect(w.store.has('halted:S1')).toBe(false)
  })

  test('an argument it cannot read changes nothing', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    const r = await $.command.run(run('cache-warm', 'soon'))
    expect(r.text).toBe('expects a window such as 6h or 90m, or always, stop, off, or status')
    expect(w.store.size).toBe(0)
  })
})

describe('always', () => {
  test('/cache-warm always sets the switch and starts the endless loop, with no window in the store', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    const r = await $.command.run(run('cache-warm', 'always'))
    expect(r.text).toMatch(/^always on: a ping every 50m with no end/)
    // The switch is the only key: it is global, and the endless loop needs no per-session deadline.
    expect(w.store.get('always')).toBe(true)
    expect(w.store.has('deadline:S1')).toBe(false)
  })

  test('a session start takes the endless loop over a stale window, and off ends it for good', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true], ['deadline:S1', START + 10 * MIN], ['every:S1', MIN]] })
    await $.session.start(session)
    expect(w.store.has('deadline:S1')).toBe(false)
    expect(w.store.has('every:S1')).toBe(false)
    await $.turn.complete(turn())
    await w.clock.advance(MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(49 * MIN)
    expect(w.forks).toBe(1)
    const status = await $.command.run(run('cache-status'))
    expect(status.text).toMatch(/keep warm   on, always · ping in 50m · last ping read 200k \$0\.05 \((?:\d+ \w{3} )?\d\d:\d\d\) \(always\)/)
    const off = await $.command.run(run('cache-warm', 'off'))
    expect(off.text).toBe(OFF_TEXT)
    expect(w.store.has('always')).toBe(false)
  })

  test('a reload in a warm conversation reads the last request from the transcript the engine names and pings on time', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    w.live.tokens = 200_000
    // A config directory of its own (CLAUDE_CONFIG_DIR): only the engine knows where the transcript is.
    w.transcriptPath = '/Users/u/cfg/projects/-work-app-v1/S1.jsonl'
    w.transcripts.set(w.transcriptPath, START - 10 * MIN)
    await $.session.start({ ...session, cwd: '/work/app.v1' })
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · ping in 40m')
    await w.clock.advance(40 * MIN)
    expect(w.forks).toBe(1)
    // No turn ended since the reload, so the price comes from the model the start read.
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/last ping read 200k \$0\.05 \(/)
  })

  test('a reload after a shell cd reads the transcript the engine names, not one under the new directory', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START - 10 * MIN)
    await $.session.start({ ...session, cwd: '/work/plugins/sub' })
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · ping in 40m')
  })

  test('a reload takes the last request a turn kept, not the transcript write the reload itself made', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true], ['request:S1', START - 30 * MIN]] })
    w.live.tokens = 200_000
    w.transcripts.set('/Users/u/.claude/projects/-work/S1.jsonl', START)
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · ping in 20m')
    await w.clock.advance(20 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a kept request older than the cache waits for the first turn, whatever the transcript says', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true], ['request:S1', START - 2 * HOUR]] })
    w.live.tokens = 200_000
    w.transcripts.set('/Users/u/.claude/projects/-work/S1.jsonl', START)
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · waiting for the first turn')
  })

  // A clock set back leaves the times the mod kept ahead of it. Such a time is no request: the reload pings
  // one period after the transcript's last write (README), and the start deletes the record for good.
  test('a kept request ahead of the clock is no request: the reload reads the transcript, and the start deletes it', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true], ['request:S1', START + 10 * HOUR]] })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START - 10 * MIN)
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · ping in 40m')
    expect(w.store.has('request:S1')).toBe(false)
  })

  test('a kept ping ahead of the clock is no ping: the reload reads the transcript, and the start deletes it', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true], ['last:S1', pingAt(START + 10 * HOUR)]] })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START - 10 * MIN)
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · ping in 40m')
    expect(w.store.has('last:S1')).toBe(false)
  })

  test('a kept request ahead of the clock leaves a kept ping beside it in force', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true], ['request:S1', START + 10 * HOUR], ['last:S1', pingAt(START - 5 * MIN)]] })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START - 20 * MIN)
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^always · ping in 45m · last ping read 200k \$0\.05 \(/)
    expect(w.store.has('request:S1')).toBe(false)
    expect(w.store.get('last:S1')).toEqual(pingAt(START - 5 * MIN))
  })

  test('a transcript written ahead of the clock is no request: the reload waits for the first turn', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START + 10 * HOUR)
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · waiting for the first turn')
  })

  test('a start deletes the records of other sessions ahead of the clock, and keeps the ones the cache still holds', async ($, on) => {
    const w = world(on, [], {
      store: [['request:S2', START + 10 * HOUR], ['last:S2', pingAt(START + 10 * HOUR)], ['request:S3', START - 10 * MIN], ['last:S3', pingAt(START - 10 * MIN)]],
    })
    await $.session.start(session)
    expect([...w.store.keys()]).toEqual(['request:S3', 'last:S3'])
  })

  // The time is read after the record: a record another window writes while the start reads is no time ahead.
  test('a request another window keeps while the start reads it stays', async ($, on) => {
    const w = world(on, [], { store: [['request:S2', START - 10 * MIN]] })
    const held = park(w, 'request:S2')
    const started = $.session.start(session)
    await held.reached
    await w.clock.advance(5 * MIN)
    w.store.set('request:S2', START + 5 * MIN)
    held.release()
    await started
    expect(w.store.get('request:S2')).toBe(START + 5 * MIN)
  })

  test('a transcript line the engine writes while the start reads the transcript is the last request', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START - 10 * MIN)
    const held = park(w, `stat:${TRANSCRIPT}`)
    const started = $.session.start(session)
    await held.reached
    await w.clock.advance(MIN)
    w.transcripts.set(TRANSCRIPT, START + MIN)
    held.release()
    await started
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · ping in 50m')
  })

  test('each turn keeps its last request, and a session start drops the ones older than the cache', async ($, on) => {
    const w = world(on, [], { store: [['request:OLD', START - 2 * HOUR], ['request:S2', START - 10 * MIN]] })
    await $.session.start(session)
    expect(w.store.has('request:OLD')).toBe(false)
    expect(w.store.get('request:S2')).toBe(START - 10 * MIN)
    await w.clock.advance(5 * MIN)
    await $.turn.complete(turn())
    expect(w.store.get('request:S1')).toBe(START + 5 * MIN)
  })

  test('a reload in a live conversation whose transcript it cannot find says so', async ($, on) => {
    const w = world(on, [], { store: [['always', true]] })
    w.live.tokens = 200_000
    await $.session.start(session)
    expect(w.failed).toEqual([`the last request time of this session was not read: ${TRANSCRIPT} does not exist`])
  })

  test('a reload in a session that keeps no transcript on this machine says so and waits for the first turn', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    w.live.tokens = 200_000
    w.transcriptPath = ''
    await $.session.start(session)
    expect(w.failed).toEqual(['the last request time of this session was not read: the session keeps no transcript on this machine'])
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · waiting for the first turn')
  })

  test('a reload whose transcript is older than the cache waits for the first turn instead of paying a cold ping', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    w.live.tokens = 200_000
    w.transcripts.set('/Users/u/.claude/projects/-work/S1.jsonl', START - 2 * HOUR)
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('always · waiting for the first turn')
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(0)
  })

  test("a store that stays unreadable is reported once by the minute's redraw, and again after it recovered", async ($, on) => {
    const w = world(on, [], { store: [['always', true]] })
    await $.session.start(session)
    w.failStore = true
    await w.clock.advance(3 * MIN)
    expect(w.failed).toEqual([expect.stringMatching(/^the minute's redraw failed, no implementation for \S+$/)])
    w.failStore = false
    await w.clock.advance(MIN)
    w.failStore = true
    await w.clock.advance(MIN)
    expect(w.failed).toEqual([expect.stringMatching(/^the minute's redraw failed, /), expect.stringMatching(/^the minute's redraw failed, /)])
  })

  test('a redraw that fails another way within a streak says so at once', async ($, on) => {
    const w = world(on, [], { store: [['always', true]] })
    await $.session.start(session)
    w.failStore = true
    await w.clock.advance(2 * MIN)
    w.failStore = false
    w.failClock = true
    await w.clock.advance(2 * MIN)
    expect(w.failed).toEqual([
      "the minute's redraw failed, no implementation for store.get",
      "the minute's redraw failed, no implementation for clock.now",
    ])
  })

  test('a request whose step fails goes out, and the person reads once why', async ($, on) => {
    const w = world(on, [])
    await $.session.start({ ...session, isInteractive: false })
    w.failClock = true
    await step($)
    await step($, 1)
    expect([w.requests, w.failed]).toEqual([2,['the request step failed, no implementation for clock.now']])
  })

  test('a request that fails beneath the mod reaches the caller as it came, sent once and with no line from the mod', async ($, on) => {
    const w = world(on, [])
    await $.session.start({ ...session, isInteractive: false })
    w.failBeneath = true
    await expect(step($)).rejects.toThrow(/^no implementation for turn\.step/)
    expect([w.requests, w.logs, w.failed]).toEqual([1, [], []])
  })

  test('a turn end whose step fails keeps its answer, says so once, and the next turn arms the ping once the store answers', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start({ ...session, isInteractive: false })
    await $.command.run(run('cache-warm'))
    // The store reads and refuses each write, so the switch is read and the turn end's own write fails.
    w.refuse = () => true
    const answers = [(await $.turn.complete(turn({ answer: 'one' }))).text, (await $.turn.complete(turn({ answer: 'two' }))).text]
    expect([answers, w.failed]).toEqual([['one', 'two'], ['the turn end step failed, no implementation for store.set']])
    w.refuse = undefined
    await $.turn.complete(turn())
    expect(w.store.get('request:S1')).toBe(START)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a ping step that fails stops the loop with its reason, and says once that the store could not forget it', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    await $.session.start({ ...session, isInteractive: false })
    await $.turn.complete(turn())
    w.failStore = true
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toBe('stopped: the ping step failed, no implementation for store.get')
    expect(w.failed).toEqual([KEPT_WINDOW])
  })

  test('a resume whose step fails is reported, not lost', async ($, on) => {
    // With no window and no always, the cold-resume line reads the always switch before it is written.
    const w = world(on, [], { store: [] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start({ ...session, isInteractive: false })
    w.failStore = true
    await $.classic.SessionStart(resumed(2 * 3600))
    // The switch is the first read that fails, and the next hook reads it again.
    expect(w.failed.at(-1)).toBe('the stored window of this session was not read, no implementation for store.get; the next message, turn or command reads it again')
  })

  test('a resume that fails beneath the mod reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = resumeWorld(on, [['request:S1', START - 30 * MIN]])
    await $.session.start({ ...session, isInteractive: false })
    w.failBeneath = true
    await expect($.classic.SessionStart(resumed(30 * 60))).rejects.toThrow(/^no implementation for classic\.SessionStart/)
    expect([...w.logs, ...w.failed].filter(l => l.includes('step failed'))).toEqual([])
  })

  test('the endless loop keeps pinging past six hours', async ($, on) => {
    const w = world(on, Array.from({ length: 8 }, () => warm), { store: [['always', true]] })
    await $.session.start(session)
    await $.turn.complete(turn())
    // Eight ping periods is over six hours: a window with an end would have run out by now.
    for (let i = 0; i < 8; i += 1) await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(8)
    const status = await $.command.run(run('cache-status'))
    expect(status.text).toMatch(/keep warm   on, always · /)
  })

  // Measured: what a fork writes to the cache is gone minutes later, so a ping after a cold one pays the whole
  // context again, and only the write of a turn lasts the hour.
  test('a ping that found the cache gone stops the endless loop until the next turn, so no later ping pays again', async ($, on) => {
    const cold: ForkAnswer = { read: 0, write: 200_000 }
    const w = world(on, [cold, warm], { store: [['always', true]] })
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.advance(10 * HOUR)
    expect(w.forks).toBe(1)
    expect(w.statuses.at(-1)).toBe('stopped: the ping read 0 and wrote 200k tokens ($4.00), the cache was already gone')
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(2)
    const status = await $.command.run(run('cache-status'))
    expect(status.text).toMatch(/keep warm   on, always · /)
    expect(status.text).toMatch(/session     1 cold write paid, \$4\.00/)
  })

  test('a reload after a ping that found the cache gone pays for no ping before the next turn', async ($, on) => {
    const cold = { kind: 'ping', read: 0, write: 200_000, usd: 4, at: START - 5 * MIN }
    const w = world(on, [warm], { store: [['always', true], ['request:S1', START - 55 * MIN], ['last:S1', cold]] })
    w.live.tokens = 200_000
    await $.session.start(session)
    await w.clock.advance(3 * HOUR)
    expect(w.forks).toBe(0)
    expect(w.statuses.at(-1)).toMatch(/^always · no ping before the next reply · cache is gone · last ping read 0/)
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a ping that comes after the end of the cache is not sent, and the next turn sets the next one', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.advance(2 * HOUR)
    await $.command.run(run('cache-warm'))
    await w.clock.advance(30 * MIN)
    expect(w.forks).toBe(0)
    expect(w.stream).toHaveLength(1)
    expect(w.stream[0]).toMatch(/^ping not sent: the cache ended at (?:\d+ \w{3} )?\d\d:\d\d, before the ping could go; your next message writes it again, and the ping waits for its reply$/)
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  // The API names the lifetime of each cache write; Claude Code asks for five minutes in place of an hour at times.
  test('while the cache lives five minutes no ping is paid and no window armed, and a one-hour write brings the ping back', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    await $.session.start(session)
    await talk($, w, usage({ ephemeral_5m_input_tokens: 500, ephemeral_1h_input_tokens: 0 }))
    await w.clock.advance(3 * HOUR)
    expect(w.forks).toBe(0)
    expect(w.statuses.at(-1)).toMatch(/^always · no ping, the cache lives only 5m and the ping period is 50m · last turn read/)
    await $.command.run(run('cache-warm', 'off'))
    await $.command.run(run('cache-warm', '1m'))
    await $.command.run(run('cache-warm', 'stop'))
    await talk($, w, { ...coldUsage(), ephemeral_5m_input_tokens: 200_502, ephemeral_1h_input_tokens: 0 })
    expect(w.store.has('deadline:S1')).toBe(false)
    await $.command.run(run('cache-warm', 'always'))
    await talk($, w, usage({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 500 }))
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a ping that failed stops the loop for that turn alone; the next turn starts it again', async ($, on) => {
    const w = world(on, [{ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: NO_USAGE }, warm], { store: [['always', true]] })
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toMatch(/^stopped: the ping failed/)
    await $.turn.complete(turn())
    const status = await $.command.run(run('cache-status'))
    expect(status.text).toMatch(/keep warm   on, always · /)
    // The endless loop is back, so no per-session window took its place.
    expect(w.store.has('deadline:S1')).toBe(false)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(2)
  })

  test('a cold write under always keeps the endless loop instead of arming a six-hour window', async ($, on) => {
    const w = world(on, [NOTHING_TO_FORK], { store: [['always', true]] })
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(50 * MIN)
    await talk($, w, coldUsage())
    const status = await $.command.run(run('cache-status'))
    expect(status.text).toMatch(/session     1 cold write paid/)
    expect(status.text).toMatch(/keep warm   on, always · /)
    expect(w.store.has('deadline:S1')).toBe(false)
  })

  test('a window armed under always runs out on time and gives way to the endless loop, not to a renewal', async ($, on) => {
    const w = world(on, [warm, warm, warm], { store: [['always', true]] })
    await $.session.start(session)
    await $.command.run(run('cache-warm', '3m every 1m'))
    expect(w.statuses.at(-1)).toBe('3m left · waiting for the first turn')
    await $.turn.complete(turn())
    await w.clock.advance(10 * MIN)
    // Pings at 1m and 2m; the window ends at 3m, and the endless loop pings 50 minutes after the last one.
    expect(w.forks).toBe(2)
    expect(w.statuses.at(-1)).toMatch(/^always · ping in 42m · last ping read 200k/)
    expect([w.store.has('deadline:S1'), w.store.has('every:S1'), w.store.has('window:S1'), w.store.get('always')]).toEqual([false, false, false, true])
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    expect(w.store.has('deadline:S1')).toBe(false)
  })

  test("another session's off ends this session's endless loop within the minute, and no ping is paid", async ($, on) => {
    const w = world(on, [warm, warm], { store: [['always', true]] })
    await $.session.start(session)
    await talk($, w)
    // Another session turned always off: the switch is gone from the store every session shares.
    w.store.delete('always')
    await w.clock.advance(MIN)
    expect(w.statuses.at(-1)).toBe('no window · no cold write · context 201k tokens')
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(0)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('no window · no cold write · context 201k tokens')
  })

  test('a run with no pane reads the switch before it pays for a ping', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    await $.session.start({ ...session, isInteractive: false })
    await $.turn.complete(turn())
    w.store.delete('always')
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(0)
  })

  test("another session's always starts the endless loop here at the next turn, and a window armed here holds", async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.turn.complete(turn())
    w.store.set('always', true)
    await $.turn.complete(turn())
    expect(w.statuses.at(-1)).toMatch(/^always · ping in 50m/)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
    // A window this session armed by hand is its own: another session's off leaves it running.
    await $.command.run(run('cache-warm', '6h'))
    w.store.delete('always')
    await $.turn.complete(turn())
    expect(w.statuses.at(-1)).toMatch(/^6h left · ping in 50m/)
  })
})

describe('cold writes', () => {
  test('a paid cold write is scored and keeps the cache warm for six hours', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(3 * HOUR)
    await talk($, w, coldUsage())
    // The auto-arm line is written before the window starts, so the watcher is off at that moment:
    // with no sidebar installed the line is dropped, and no transcript line is written.
    expect(w.logs.some(l => l.startsWith('cold write of'))).toBe(false)
    expect(w.statuses.at(-1)).toMatch(/^6h left · ping in 50m · last turn read 0 \$4\.01 \(/)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
    const status = await $.command.run(run('cache-status'))
    expect(status.text).toMatch(/session     1 cold write paid, \$4\.01/)
    expect(status.text).toMatch(/keep warm   on, 5h 10m left/)
  })

  test('a longer window already armed is kept', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '8h'))
    await talk($, w)
    await talk($, w, coldUsage())
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     1 cold write paid/)
    expect(w.store.get('deadline:S1')).toBe(START + 8 * HOUR)
    expect(w.logs).toEqual([])
  })

  test('the context comes from the live window, not the turn\'s summed usage', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await talk($, w)
    w.live.tokens = 100_000
    await $.turn.complete(turn({ usage: usage({ cache_read_input_tokens: 500_000, cache_creation_input_tokens: 2_000 }) }))
    const status = await $.command.run(run('cache-status'))
    expect(status.text).toMatch(/context     100,000 tokens/)
    expect(status.text).toMatch(/0 cold writes paid/)
  })

  // A turn's usage sums its requests: ten warm requests over a 200k context sum to a write no single request paid.
  test('a warm turn of many requests is no cold write, whatever its summed usage', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await talk($, w)
    w.steps.push(usage({ cache_read_input_tokens: 200_000, cache_creation_input_tokens: 5_000 }))
    await step($)
    await $.turn.complete(turn({ usage: usage({ cache_read_input_tokens: 2_000_000, cache_creation_input_tokens: 120_000 }) }))
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     0 cold writes paid/)
    expect(w.store.has('deadline:S1')).toBe(false)
  })

  test('each request that re-wrote the context is a cold write of its own', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await talk($, w)
    w.steps.push(coldUsage(), coldUsage())
    await step($, 0)
    await step($, 1)
    await $.turn.complete(turn({ usage: usage({ cache_read_input_tokens: 0, cache_creation_input_tokens: 401_004 }) }))
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     2 cold writes paid, \$8\.02/)
  })

  // A reload or an update mid-session has seen no request yet: the live context stands for the one before.
  test('the first request a reloaded module sees is scored against the live context', async ($, on) => {
    const w = world(on, [])
    w.live.tokens = 200_000
    await $.session.start(session)
    w.steps.push(coldUsage())
    await step($)
    await $.turn.complete(turn({ usage: coldUsage() }))
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     1 cold write paid/)
    expect(w.store.has('deadline:S1')).toBe(true)
  })

  test('a request after a small context is no cold write, whatever it wrote', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await talk($, w, usage({ cache_read_input_tokens: 0, cache_creation_input_tokens: 10_000 }))
    w.steps.push(coldUsage())
    await step($)
    await $.turn.complete(turn({ usage: coldUsage() }))
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     0 cold writes paid/)
  })

  test('the card states the break-even and the cold price', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await talk($, w)
    const status = (await $.command.run(run('cache-status'))).text
    expect(status).toMatch(/^claude-fable-5-1\nstate       warm, 1h left/)
    expect(status).toMatch(/cold cost   \$4\.01 to re-write it \(warm turn \$0\.05\)/)
    expect(status).toMatch(/break-even  up to 80 pings at the read rate cost one cold write, about 2d 18h of idle at one ping per 50m/)
  })
})

// A ping's fork takes seconds; what the person did meanwhile decides, not the answer that comes after it.
/**
 * A stale answer is not a request of the new window, so the cache counts as unread since the last turn:
 * the next ping goes within a minute, and the loop runs one period apart after it.
 */
async function expectPingsResume(w: World): Promise<void> {
  expect(w.forks).toBe(1)
  await w.clock.advance(MIN)
  expect(w.forks).toBe(2)
  await w.clock.advance(49 * MIN)
  expect(w.forks).toBe(2)
  await w.clock.advance(MIN)
  expect(w.forks).toBe(3)
}

describe('a ping whose window changed while its fork was out', () => {
  test('off during the fork: the cold answer neither stops a window nor counts', async ($, on) => {
    const w = world(on, [{ read: 0, write: 200_000 }])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await talk($, w)
    const kept = w.store.get('last:S1')
    const held = park(w, 'fork')
    const moved = w.clock.advance(50 * MIN)
    await held.reached
    await $.command.run(run('cache-warm', 'off'))
    held.release()
    await moved
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe(OFF_TEXT)
    expect(w.store.get('last:S1')).toEqual(kept)
    // An off mod writes nothing to the transcript, its late ping included.
    expect(w.logs.filter(l => l.startsWith('ping'))).toEqual([])
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(1)
  })

  withSidebar('off during the fork: the late ping draws nothing, in the stream or the section', async ($, on) => {
    const w = world(on, [{ read: 0, write: 200_000 }])
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await talk($, w)
    const held = park(w, 'fork')
    const moved = w.clock.advance(50 * MIN)
    await held.reached
    await $.command.run(run('cache-warm', 'off'))
    const drawn = bar.sections.length
    held.release()
    await moved
    expect(bar.sections.length).toBe(drawn)
    expect(w.stream).toEqual([])
  })

  // AGENTS.md rule 1: an off mod writes no line, a failed step's included.
  test('off during the fork: a ping step that then fails writes no line', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await talk($, w)
    const held = park(w, 'fork')
    const moved = w.clock.advance(50 * MIN)
    await held.reached
    await $.command.run(run('cache-warm', 'off'))
    w.failClock = true
    held.release()
    await moved
    expect([...w.failed, ...w.logs]).toEqual([])
  })

  test("another window's off applies here at the next hook: the window ends and its keys are deleted", async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await talk($, w)
    w.store.set('enabled', false)
    const lines = w.logs.length
    await talk($, w)
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(0)
    expect(w.statuses.at(-1)).toBe(undefined)
    expect(['deadline:S1', 'every:S1', 'window:S1'].filter(k => w.store.has(k))).toEqual([])
    expect(w.logs.length).toBe(lines)
  })

  test('always during the fork: the cold answer neither stops the loop nor counts', async ($, on) => {
    const w = world(on, [{ read: 0, write: 200_000 }, warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await talk($, w)
    const held = park(w, 'fork')
    const moved = w.clock.advance(50 * MIN)
    await held.reached
    await $.command.run(run('cache-warm', 'always'))
    await w.clock.settle()
    // The endless loop sends no second fork beside the one still out.
    expect(w.forks).toBe(1)
    held.release()
    await moved
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^always/)
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     0 cold writes paid/)
    await expectPingsResume(w)
  })

  test('a compaction during the fork: the warm answer is no read of the compacted conversation', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    await $.session.start(session)
    await talk($, w)
    const kept = w.store.get('last:S1')
    const held = park(w, 'fork')
    const moved = w.clock.advance(50 * MIN)
    await held.reached
    await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'old', toolUses: [] }] })
    held.release()
    await moved
    expect(w.store.get('last:S1')).toEqual(kept)
    expect(w.statuses.at(-1)).toMatch(/^always · waiting for the first turn/)
  })

  // The fork takes seconds; the cache was read when its answer came, not when it was sent.
  test('the ping record is dated when the fork answered', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    await $.session.start(session)
    await talk($, w)
    const held = park(w, 'fork')
    const moved = w.clock.advance(50 * MIN)
    await held.reached
    const sent = w.clock.now()
    await w.clock.set(sent + 20_000)
    held.release()
    await moved
    expect(w.store.get('last:S1')).toMatchObject({ kind: 'ping', at: sent + 20_000 })
  })

  test('a new window during the fork: the cold answer does not stop it', async ($, on) => {
    const w = world(on, [{ read: 0, write: 200_000 }, warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await talk($, w)
    const held = park(w, 'fork')
    const moved = w.clock.advance(50 * MIN)
    await held.reached
    await $.command.run(run('cache-warm', '3h'))
    await w.clock.settle()
    // The new window sends no second fork beside the one still out.
    expect(w.forks).toBe(1)
    held.release()
    await moved
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^3h left/)
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     0 cold writes paid/)
    await expectPingsResume(w)
  })

  test('/clear during the fork: the warm answer is kept for no conversation', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    on('classic.SessionStart', () => ({}))
    await $.session.start(session)
    await talk($, w)
    const held = park(w, 'fork')
    const moved = w.clock.advance(50 * MIN)
    await held.reached
    w.sid = 'B'
    await $.classic.SessionStart(cleared('B'))
    held.release()
    await moved
    expect(w.store.has('last:B')).toBe(false)
    expect(w.store.has('request:B')).toBe(false)
  })
})

describe('fast mode', () => {
  const opus55 = () => usage({ model: 'claude-opus-5-5' })

  test('the fastMode setting prices Opus 5.5 at its fast rates, and the card says where the rates come from', async ($, on) => {
    const w = world(on, [])
    w.settings = { fastMode: true }
    await $.session.start(session)
    await talk($, w, opus55())
    const status = (await $.command.run(run('cache-status'))).text
    expect(status).toMatch(/^claude-opus-5-5 · fast mode rates \(the fastMode setting\)\n/)
    // 200,502 tokens at $16 a 1-hour write and $0.40 a read.
    expect(status).toMatch(/cold cost   \$3\.21 to re-write it \(warm turn \$0\.08\)/)
    expect(status).toMatch(/break-even  up to 40 pings/)
  })

  test('per-session opt-in starts the session at standard rates, whatever fastMode holds', async ($, on) => {
    const w = world(on, [])
    w.settings = { fastMode: true, fastModePerSessionOptIn: true }
    await $.session.start(session)
    await talk($, w, opus55())
    const status = (await $.command.run(run('cache-status'))).text
    expect(status).toMatch(/^claude-opus-5-5\n/)
    expect(status).toMatch(/cold cost   \$1\.60 to re-write it \(warm turn \$0\.04\)/)
  })

  test('a model fast mode does not bill keeps its standard rates and the card names no fast mode', async ($, on) => {
    const w = world(on, [])
    w.settings = { fastMode: true }
    await $.session.start(session)
    await talk($, w, usage({ model: 'claude-sonnet-5' }))
    const status = (await $.command.run(run('cache-status'))).text
    expect(status).toMatch(/^claude-sonnet-5\n/)
    expect(status).toMatch(/cold cost   \$0\.80 to re-write it/)
  })

  test('a /fast during the session takes effect at the next turn', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await talk($, w, opus55())
    expect((await $.command.run(run('cache-status'))).text).toMatch(/cold cost   \$1\.60/)
    w.settings = { fastMode: true }
    await talk($, w, opus55())
    expect((await $.command.run(run('cache-status'))).text).toMatch(/cold cost   \$3\.21/)
  })
})

describe('compaction', () => {
  test('holds the ping until the first turn after a compaction', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    await w.clock.advance(10 * MIN)
    await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'old', toolUses: [] }] })
    expect(w.statuses.at(-1)).toMatch(/^5h 50m left · waiting for the first turn · last turn read 200k \$0\.06 \((?:\d+ \w{3} )?\d\d:\d\d\)$/)
    expect((await $.command.run(run('cache-status'))).text).toMatch(/state       reset by compaction/)
    await w.clock.advance(HOUR)
    expect(w.forks).toBe(0)
  })
})

describe('store per session', () => {
  test('another session\'s window does not arm this one and is left alone', async ($, on) => {
    const w = world(on, [warm], { sid: 'mine', store: [['deadline:other', START + HOUR], ['every:other', MIN]] })
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('no window · no cold write')
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(0)
    expect(w.store.get('deadline:other')).toBe(START + HOUR)
  })

  test('this session\'s own window is restored on start', async ($, on) => {
    const w = world(on, [warm], { sid: 'mine', store: [['deadline:mine', START + 2 * HOUR], ['every:mine', MIN]] })
    await $.session.start(session)
    expect(w.statuses.at(-1)).toBe('2h left · waiting for the first turn')
    await $.turn.complete(turn())
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  test('a reload inside a window pings one period after the last request a turn kept', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 5 * HOUR], ['window:S1', 6 * HOUR], ['request:S1', START - 5 * MIN]] })
    w.live.tokens = 200_000
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('5h left · ping in 45m')
    await w.clock.advance(44 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  test('a reload inside a window counts from a later kept ping, and keeps the window\'s own period', async ($, on) => {
    const ping = { kind: 'ping', read: 200_000, write: 300, usd: 0.05, at: START - 10 * MIN }
    const w = world(on, [warm], {
      store: [['deadline:S1', START + 5 * HOUR], ['window:S1', 6 * HOUR], ['every:S1', 20 * MIN], ['request:S1', START - 40 * MIN], ['last:S1', ping]],
    })
    w.live.tokens = 200_000
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^5h left · ping in 10m · last ping read 200k /)
    await w.clock.advance(9 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  test('a reload inside a window with no request kept pings one period after the transcript\'s last write', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 5 * HOUR], ['window:S1', 6 * HOUR]] })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START - 10 * MIN)
    await $.session.start(session)
    await w.clock.advance(39 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  test('a reload inside a window whose last request is older than the cache pays no cold ping', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 5 * HOUR], ['window:S1', 6 * HOUR], ['request:S1', START - 2 * HOUR]] })
    w.live.tokens = 200_000
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('5h left · waiting for the first turn')
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(0)
  })

  test('a stored period with no window left of it does not set the period of the next window', async ($, on) => {
    const w = world(on, [warm], { store: [['every:S1', 20 * MIN], ['window:S1', 2 * HOUR]] })
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(3 * HOUR)
    // A cold write arms the 6h window with the default period, not the one a window that is gone left behind.
    await talk($, w, coldUsage())
    expect(w.statuses.at(-1)).toMatch(/^6h left · ping in 50m · /)
    await w.clock.advance(49 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  // A period of an hour or more pings after the one-hour cache is gone, so `every` never writes one.
  test('a stored period past 55 minutes reads as absent, and the window pings at the default 50m', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 3 * HOUR], ['window:S1', 3 * HOUR], ['every:S1', 56 * MIN]] })
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(49 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  test('a stored period of 55 minutes is kept', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 3 * HOUR], ['window:S1', 3 * HOUR], ['every:S1', 55 * MIN]] })
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(54 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  test('every past 55 minutes is refused and stores nothing; 55 minutes is armed', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    const refused = await $.command.run(run('cache-warm', '6h every 56m'))
    expect(refused.text).toBe('every takes a period from 1m to 55m, as in 6h every 2m')
    expect([...w.store.keys()].filter(k => k.endsWith(':S1') && k !== 'request:S1')).toEqual([])
    await $.command.run(run('cache-warm', '6h every 55m'))
    expect(w.store.get('every:S1')).toBe(55 * MIN)
  })

  test('a window restored from the store keeps its length, so the next message arms it again as long', async ($, on) => {
    const w = world(on, [warm, warm, warm], { store: [['deadline:S1', START + 2 * HOUR], ['window:S1', 2 * HOUR]] })
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(3 * HOUR)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('no window · 2h again at your next message · no cold write · context 201k tokens')
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    expect(w.store.get('deadline:S1')).toBe(START + 5 * HOUR)
    expect(w.store.get('window:S1')).toBe(2 * HOUR)
  })

  test('a window that cannot be armed again still lets the message through and says why', async ($, on) => {
    const w = world(on, [warm, warm, warm], { store: [['deadline:S1', START + 2 * HOUR], ['window:S1', 2 * HOUR]] })
    await $.session.start({ ...session, isInteractive: false })
    await $.turn.complete(turn())
    await w.clock.advance(3 * HOUR)
    w.refuse = () => true
    const r = await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    expect(r).toMatchObject({ text: 'go on' })
    expect(w.failed.at(-1)).toMatch(/^the prompt step failed, no implementation for \S+$/)
  })

  test('a prompt step that fails the same way again says nothing new, and one that fails another way says so at once', async ($, on) => {
    const w = world(on, [warm, warm, warm], { store: [['deadline:S1', START + 2 * HOUR], ['window:S1', 2 * HOUR]] })
    await $.session.start({ ...session, isInteractive: false })
    await $.turn.complete(turn())
    await w.clock.advance(3 * HOUR)
    w.refuse = () => true
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    w.refuse = undefined
    w.failClock = true
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    // The window goes to the store before anything else, so its first write is what fails.
    expect(w.failed.filter(l => l.includes('step failed'))).toEqual([
      'the prompt step failed, no implementation for store.delete',
      'the prompt step failed, no implementation for clock.now',
    ])
  })

  test('a prompt step and a compaction step that fail in turn write one line each', async ($, on) => {
    const w = world(on, [warm, warm, warm], { store: [['deadline:S1', START + 2 * HOUR], ['window:S1', 2 * HOUR]] })
    await $.session.start({ ...session, isInteractive: false })
    await $.turn.complete(turn())
    await w.clock.advance(3 * HOUR)
    // Both steps fail at their clock: the same failure in two steps is still one line for each step.
    w.failClock = true
    const messages = [{ role: 'user' as const, text: 'old', toolUses: [] }]
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    await $.session.compact({ trigger: 'manual', messages })
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    await $.session.compact({ trigger: 'manual', messages })
    expect(w.failed.filter(l => l.includes('step failed'))).toEqual([
      'the prompt step failed, no implementation for clock.now',
      'the compaction step failed, no implementation for clock.now',
    ])
  })

  test('a message that fails beneath the mod reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start({ ...session, isInteractive: false })
    w.failBeneath = true
    await expect($.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })).rejects.toThrow(/^no implementation for prompt\.submit/)
    expect([...w.logs, ...w.failed].filter(l => l.includes('step failed'))).toEqual([])
  })

  test('a window stored without its length ends without coming back', async ($, on) => {
    const w = world(on, [warm, warm, warm], { store: [['deadline:S1', START + 2 * HOUR]] })
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(3 * HOUR)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('no window · no cold write · context 201k tokens')
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    expect(w.store.has('deadline:S1')).toBe(false)
  })

  test('values the mod never writes beside a live window read as absent, so the window pings as on an empty store and ends without coming back', async ($, on) => {
    const kept = { kind: 'ping', read: '200000', write: 0, usd: 0.05, at: START - 5 * MIN }
    const w = world(on, [warm, warm, warm], {
      store: [['always', 1], ['deadline:S1', START + 2 * HOUR], ['every:S1', String(20 * MIN)], ['window:S1', String(2 * HOUR)], ['request:S1', String(START - 10 * MIN)], ['last:S1', kept]],
    })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START - 20 * MIN)
    await $.session.start(session)
    // No always, the default period, and the transcript's last write as the last request.
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('2h left · ping in 30m')
    await $.turn.complete(turn())
    await w.clock.advance(3 * HOUR)
    // A ping 50 and 100 minutes after the turn; the next one would fall after the 2-hour end.
    expect(w.forks).toBe(2)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^no window · no cold write · /)
    expect(w.store.get('always')).toBe(1)
  })

  test('a period below the minimum and a length of no time beside a live window read as absent', async ($, on) => {
    const w = world(on, [warm, warm, warm], { store: [['deadline:S1', START + 2 * HOUR], ['every:S1', MIN - 1], ['window:S1', -HOUR]] })
    w.live.tokens = 200_000
    w.transcripts.set(TRANSCRIPT, START - 20 * MIN)
    await $.session.start(session)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toBe('2h left · ping in 30m')
    await $.turn.complete(turn())
    await w.clock.advance(3 * HOUR)
    expect(w.forks).toBe(2)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^no window · no cold write · /)
  })

  test('a start deletes a window whose end is no number, and records of other sessions the mod never writes', async ($, on) => {
    const w = world(on, [], {
      store: [['deadline:S1', String(START + 2 * HOUR)], ['every:S1', MIN], ['window:S1', 2 * HOUR], ['request:OTHER', String(START - MIN)], ['last:OTHER', { kind: 'ping', at: START - MIN }]],
    })
    await $.session.start(session)
    expect([...w.store.keys()]).toEqual([])
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^no window/)
  })

  test('off deletes only this session\'s keys and the always switch, and stores the off', async ($, on) => {
    const w = world(on, [], { sid: 'mine', store: [['deadline:other', START + HOUR], ['every:other', MIN], ['always', true]] })
    await $.session.start(session)
    await $.command.run(run('cache-warm', '1h every 1m'))
    expect(w.store.get('every:mine')).toBe(MIN)
    await $.command.run(run('cache-warm', 'off'))
    expect([...w.store.entries()]).toEqual([['deadline:other', START + HOUR], ['every:other', MIN], ['enabled', false]])
  })

  test('a start clears every ended window and keeps the running ones', async ($, on) => {
    const w = world(on, [], {
      sid: 'mine',
      store: [
        ['deadline:mine', START - MIN], ['every:mine', MIN], ['window:mine', HOUR],
        ['deadline:recent', START - DAY], ['every:recent', MIN],
        ['deadline:old', START - 8 * DAY], ['every:old', MIN], ['window:old', HOUR],
        ['deadline:live', START + HOUR], ['window:live', 2 * HOUR],
        ['deadline:broken', 'x'],
      ],
    })
    await $.session.start(session)
    expect([...w.store.keys()]).toEqual(['deadline:live', 'window:live'])
  })
})

/** The fields Claude Code computes for a resume, `seconds` after the last reply. */
const resumed = (seconds: number, tokens = 300_000, sid = 'S1') =>
  ({ session_id: sid, transcript_path: '/t', cwd: '/work', hook_event_name: 'SessionStart', source: 'resume', context_tokens: tokens, seconds_since_last_response: seconds, prompt_cache_likely_expired: seconds >= 3600 }) as never
const forked = (seconds: number, tokens = 300_000, sid = 'F') =>
  ({ session_id: sid, transcript_path: '/t', cwd: '/work', hook_event_name: 'SessionStart', source: 'fork', context_tokens: tokens, seconds_since_last_response: seconds, prompt_cache_likely_expired: seconds >= 3600 }) as never

/** A world for a resumed session with a context worth keeping. */
function resumeWorld(on: On, store: [string, unknown][]): World {
  const w = world(on, [warm], { store: [['always', true], ...store] })
  on('classic.SessionStart', () => {
    if (w.failBeneath === true) throw new Error('the session start failed beneath')
    return {}
  })
  w.live.tokens = 300_000
  return w
}

/** The fields Claude Code sends for a /clear. */
const cleared = (sid = 'S1') => ({ session_id: sid, transcript_path: '/t', cwd: '/work', hook_event_name: 'SessionStart', source: 'clear' }) as never

describe('clear', () => {
  withSidebar('/clear draws the pane again from the cleared state, not from the tally it dropped', async ($, on) => {
    const w = world(on, [])
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 200_000
    await $.session.start(session)
    await talk($, w)
    await w.clock.advance(3 * HOUR)
    await talk($, w, coldUsage())
    expect(w.store.has('deadline:S1')).toBe(true)
    await $.classic.SessionStart(cleared())
    expect(bar.sections.filter(s => s.key === 'window').at(-1)?.lines).toEqual(['no window · no cold write'])
    expect(w.store.has('deadline:S1')).toBe(false)
  })

  test('/clear under always starts the endless loop again', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    on('classic.SessionStart', () => ({}))
    await $.session.start(session)
    await $.turn.complete(turn())
    await $.classic.SessionStart(cleared())
    expect(w.statuses.at(-1)).toBe('always · waiting for the first turn')
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })
})

// Measured live: while the SessionStart of an in-process /resume or /branch runs, $.session.id() still answers
// the conversation left behind, so each test leaves `w.sid` on that one until the start has settled.
describe('a conversation change inside the running session', () => {
  test('/resume leaves the window stored, runs the other conversation\'s own, and a return runs on with the first', async ($, on) => {
    const w = world(on, [warm], { sid: 'A', store: [['deadline:B', START + 5 * HOUR], ['window:B', 6 * HOUR]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start(session)
    await $.command.run(run('cache-warm', '2h'))
    await $.turn.complete(turn())
    await w.clock.advance(10 * MIN)
    await $.classic.SessionStart(resumed(20 * 60, 300_000, 'B'))
    expect(w.statuses.at(-1)).toMatch(/^4h 50m left · no ping before the next reply/)
    expect(w.store.get('deadline:A')).toBe(START + 2 * HOUR)
    w.sid = 'B'
    await $.turn.complete(turn())
    expect([w.store.get('request:A'), w.store.get('request:B')]).toEqual([START, START + 10 * MIN])
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
    await $.classic.SessionStart(resumed(3600, 300_000, 'A'))
    expect(w.statuses.at(-1)).toMatch(/^1h left/)
    expect(w.store.get('deadline:B')).toBe(START + 5 * HOUR)
  })

  test('/resume into a conversation with no window sends no ping and no keep-warm message there', async ($, on) => {
    const w = world(on, [warm], { sid: 'A' })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start(session)
    await $.command.run(run('cache-warm', '2h'))
    await $.turn.complete(turn())
    await $.classic.SessionStart(resumed(10 * 60, 300_000, 'B'))
    expect(w.statuses.at(-1)).toMatch(/^no window/)
    w.sid = 'B'
    await $.turn.complete(turn())
    await w.clock.advance(HOUR)
    expect([w.forks, w.sent, w.store.has('deadline:B')]).toEqual([0, [], false])
  })

  test('/branch takes the running window along with its end and period, and the conversation it left keeps its own', async ($, on) => {
    const w = world(on, [warm], { sid: 'A' })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start(session)
    await $.command.run(run('cache-warm', '2h every 20m'))
    await $.turn.complete(turn())
    await w.clock.advance(10 * MIN)
    await $.classic.SessionStart(forked(10 * 60, 300_000, 'B'))
    const stored = (sid: string) => ['deadline:', 'window:', 'every:'].map(k => w.store.get(k + sid))
    expect(stored('B')).toEqual([START + 2 * HOUR, 2 * HOUR, 20 * MIN])
    expect(stored('A')).toEqual([START + 2 * HOUR, 2 * HOUR, 20 * MIN])
    expect(w.statuses.at(-1)).toMatch(/^1h 50m left/)
    w.sid = 'B'
    await $.turn.complete(turn())
    await w.clock.advance(20 * MIN)
    expect(w.forks).toBe(1)
  })

  // Measured live: the new transcript comes on the screen after the start hook, and a line written in the hook is lost.
  test('a closed sidebar gets the lines of a /resume once its transcript is on the screen', async ($, on) => {
    const w = world(on, [], { sid: 'A', store: [['always', true]] })
    w.bar.open = false
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start(session)
    w.logs.length = 0
    await $.classic.SessionStart(resumed(2 * 3600, 300_000, 'B'))
    expect(w.logs).toEqual([])
    await w.clock.advance(1000)
    expect(w.logs.filter(l => l.startsWith('the cache expired while the session was closed'))).toHaveLength(1)
    expect(w.logs.filter(l => l.startsWith('always on, a ping 50m after the last request; no ping before the next reply, cache ended at'))).toHaveLength(1)
  })

  // README, `/cache-warm stop` under always: it holds until /clear, and a branch is no /clear.
  test('a stop of the always loop holds in a /branch, and is stored under its id', async ($, on) => {
    const w = world(on, [warm], { sid: 'A', store: [['always', true]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start(session)
    await $.command.run(run('cache-warm', 'stop'))
    await $.classic.SessionStart(forked(10 * 60, 300_000, 'B'))
    w.sid = 'B'
    await $.turn.complete(turn())
    await w.clock.advance(HOUR)
    expect([w.forks, w.sent, w.store.has('halted:B')]).toEqual([0, [], true])
    expect(w.statuses.at(-1)).toMatch(/^no window/)
  })

  test('a --fork-session process takes no window of the session it came from', async ($, on) => {
    const w = world(on, [], { sid: 'F', store: [['deadline:A', START + 5 * HOUR], ['window:A', 6 * HOUR]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start(session)
    await $.classic.SessionStart(forked(10 * 60))
    expect([w.store.has('deadline:F'), w.store.get('deadline:A')]).toEqual([false, START + 5 * HOUR])
  })

  test('while off, /resume writes nothing and ends the window stored there, so turning on brings none back', async ($, on) => {
    const w = world(on, [], { sid: 'A', store: [['enabled', false], ['deadline:B', START + 5 * HOUR], ['window:B', 6 * HOUR]] })
    on('classic.SessionStart', () => ({}))
    await $.session.start(session)
    await $.classic.SessionStart(resumed(2 * 3600, 300_000, 'B'))
    expect([w.bar.sections, w.logs, [...w.store.keys()]]).toEqual([[], [], ['enabled']])
  })
})

describe('keep warm after a resume', () => {
  test('a store read that fails before the keep-warm message is reported, not lost', async ($, on) => {
    const w = resumeWorld(on, [['request:S1', START - 30 * MIN]])
    await $.session.start(session)
    await $.classic.SessionStart(resumed(30 * 60))
    w.failStore = true
    await w.clock.advance(3000)
    expect(w.sent).toEqual([])
    expect(w.failed.at(-1)).toBe('the stored window of this session was not read, no implementation for store.get; the next message, turn or command reads it again')
  })

  test('a resume with the cache still warm sends the keep-warm message, and its turn arms the ping', async ($, on) => {
    const w = resumeWorld(on, [['request:S1', START - 30 * MIN]])
    await $.session.start(session)
    await $.classic.SessionStart(resumed(30 * 60))
    await w.clock.advance(3000)
    expect(w.sent).toEqual([KEEP_WARM_TEXT])
    expect(w.stream.at(-1)).toMatch(/^keep-warm message sent: the session was resumed and its cache holds until (?:\d+ \w{3} )?\d\d:\d\d; a resumed session pings only after a reply$/)
    // The message is a turn; its end arms the ping as any turn does, and no fork was tried before it.
    expect(w.forks).toBe(0)
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
    expect(w.statuses.at(-1)).toMatch(/^always · ping in 50m · last ping read 200k/)
  })

  // A --fork-session start has no reply of its own to fork either, so it keeps its cache the way a resume does.
  // A fork gets a new session id, so no window or request of the session it came from is stored under it.
  test('a forked session under always with the cache still warm sends the keep-warm message too', async ($, on) => {
    const w = resumeWorld(on, [])
    w.sid = 'F'
    await $.session.start(session)
    await $.classic.SessionStart(forked(30 * 60))
    await w.clock.advance(3000)
    expect(w.sent).toEqual([KEEP_WARM_TEXT])
    expect(w.forks).toBe(0)
  })

  test('a resumed window with no always sends the keep-warm message before any ping, and pings one period after its turn', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 5 * HOUR], ['window:S1', 6 * HOUR], ['request:S1', START - 30 * MIN]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start(session)
    await $.classic.SessionStart(resumed(30 * 60))
    await w.clock.advance(3000)
    expect(w.sent).toEqual([KEEP_WARM_TEXT])
    expect(w.forks).toBe(0)
    await $.turn.complete(turn())
    await w.clock.advance(49 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  test('a resumed window with no keep-warm message forks nothing before a reply, also when armed again, and pings one period after it', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 5 * HOUR], ['window:S1', 6 * HOUR], ['request:S1', START - 30 * MIN]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    await $.session.start({ ...session, isInteractive: false })
    await $.classic.SessionStart(resumed(30 * 60))
    await w.clock.advance(20 * MIN)
    expect(w.forks).toBe(0)
    await $.command.run(run('cache-warm', '2h'))
    await w.clock.advance(5 * MIN)
    expect(w.forks).toBe(0)
    await $.turn.complete(turn())
    await w.clock.advance(49 * MIN)
    expect(w.forks).toBe(0)
    await w.clock.advance(MIN)
    expect(w.forks).toBe(1)
  })

  test('a session.start that settles after the resume\'s wait still sends the keep-warm message, once', async ($, on) => {
    // With many plugins loaded, session.start settled four seconds after classic.SessionStart (2.1.285).
    const w = resumeWorld(on, [['request:S1', START - 30 * MIN]])
    await $.classic.SessionStart(resumed(30 * 60))
    await w.clock.advance(5000)
    expect(w.sent).toEqual([])
    await $.session.start(session)
    await w.clock.advance(3000)
    expect(w.sent).toEqual([KEEP_WARM_TEXT])
    await w.clock.advance(3000)
    expect(w.sent).toHaveLength(1)
  })

  test('no keep-warm message when the cache is already gone, the session is not interactive, or the person wrote first', async ($, on) => {
    const w = resumeWorld(on, [])
    await $.session.start(session)
    await $.classic.SessionStart(resumed(2 * 3600))
    await w.clock.advance(3000)
    expect(w.sent).toEqual([])
    // A request of the person's inside the wait: its reply is what the ping needs, so nothing is sent.
    await $.classic.SessionStart(resumed(20 * 60))
    await step($)
    await w.clock.advance(3000)
    expect(w.sent).toEqual([])
  })

  test('a keep-warm message the engine drops is reported as a failed ping', async ($, on) => {
    const w = resumeWorld(on, [['request:S1', START - 30 * MIN]])
    w.drop = 'a stop is pending'
    await $.session.start(session)
    await $.classic.SessionStart(resumed(30 * 60))
    await w.clock.advance(3000)
    expect(w.sent).toEqual([])
    expect(w.stream.at(-1)).toBe('ping failed: the keep-warm message was dropped: a stop is pending')
  })

  test('a headless resume sends nothing', async ($, on) => {
    const w = resumeWorld(on, [['request:S1', START - 30 * MIN]])
    await $.session.start({ ...session, isInteractive: false })
    await $.classic.SessionStart(resumed(30 * 60))
    await w.clock.advance(3000)
    expect(w.sent).toEqual([])
  })

  withSidebar('while the watcher is off, the cold-resume line goes to the sidebar stream, not the transcript', async ($, on) => {
    const w = world(on, [], { store: [] })
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    on('classic.SessionStart', () => ({}))
    await $.session.start(session)
    await $.classic.SessionStart(resumed(2 * 3600))
    expect(w.logs.every(l => !l.startsWith('the cache expired'))).toBe(true)
    const entry = bar.sections.filter(s => s.key === 'event').at(-1)
    expect(entry?.lines[0]).toMatch(/^the cache expired while the session was closed\. The first message will re-write 300,000 tokens, about \$/)
  })

  withSidebar('with no window, a closed sidebar leaves the cold-resume line to the transcript', async ($, on) => {
    const w = world(on, [], { store: [] })
    const bar: Bar = { open: false, sections: [] }
    w.bar = bar
    on('classic.SessionStart', () => ({}))
    await $.session.start(session)
    await $.classic.SessionStart(resumed(2 * 3600))
    expect(w.logs.filter(l => l.startsWith('the cache expired while the session was closed')).length).toBe(1)
    expect(bar.sections).toEqual([])
  })

  withSidebar('while always runs, the cold-resume line stays a transcript line', async ($, on) => {
    const w = world(on, [], { store: [['always', true]] })
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    on('classic.SessionStart', () => ({}))
    await $.session.start(session)
    await $.classic.SessionStart(resumed(2 * 3600))
    expect(w.logs.some(l => l.startsWith('the cache expired while the session was closed'))).toBe(true)
    expect(bar.sections.some(s => s.key === 'event')).toBe(false)
  })
})

/** A 90-minute window with 80 minutes left, whose last request was ten minutes ago: its ping is due in 40 minutes. */
const STORED_WINDOW: [string, unknown][] = [['deadline:S1', START + 80 * MIN], ['window:S1', 90 * MIN], ['request:S1', START - 10 * MIN]]
const notRead = (call: string) => `the stored window of this session was not read, no implementation for ${call}; the next message, turn or command reads it again`

describe('a store that cannot be read at the session start', () => {
  test('a session start that cannot read the store draws nothing, says so once, and the first turn that reads it runs the stored window', async ($, on) => {
    const w = world(on, [warm], { store: STORED_WINDOW })
    w.live.tokens = 300_000
    w.failStore = true
    await $.session.start(session)
    expect(w.statuses).toEqual([])
    await $.turn.complete(turn())
    w.failStore = false
    await $.turn.complete(turn())
    expect(w.failed.filter(l => l.includes('was not read'))).toEqual([notRead('store.get')])
    expect([w.store.get('deadline:S1'), w.store.get('window:S1')]).toEqual([START + 80 * MIN, 90 * MIN])
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a session whose id cannot be read at its start writes no key until the id is read', async ($, on) => {
    const w = world(on, [], { store: [] })
    w.failSid = true
    await $.session.start(session)
    w.failSid = false
    await $.command.run(run('cache-warm', '2h'))
    await $.turn.complete(turn())
    expect(keysWithNoId(w)).toEqual([])
    expect(w.store.get('deadline:S1')).toBe(START + 2 * HOUR)
    expect(w.failed.filter(l => l.includes('was not read'))).toEqual([notRead('session.id')])
  })

  test('a command the engine refuses to register is said once, and the stored window still pings on time', async ($, on) => {
    const w = world(on, [warm], { store: STORED_WINDOW })
    w.live.tokens = 300_000
    w.failRegister = true
    await $.session.start(session)
    expect(w.failed.filter(l => l.includes('step failed'))).toEqual(['the session start step failed, no implementation for command.register'])
    await w.clock.advance(40 * MIN - 1000)
    expect(w.forks).toBe(0)
    await w.clock.advance(1000)
    expect(w.forks).toBe(1)
  })

  test('an off that comes while the start reads the stored window ends that window, and the read brings it back nowhere', async ($, on) => {
    const w = world(on, [warm], { store: STORED_WINDOW })
    w.live.tokens = 300_000
    const held = park(w, 'window:S1')
    const start = $.session.start(session)
    await held.reached
    const off = $.command.run(run('cache-warm', 'off'))
    await w.clock.settle()
    held.release()
    await start
    expect((await off).text).toBe(OFF_TEXT)
    await w.clock.advance(HOUR)
    expect(w.forks).toBe(0)
    expect(['deadline:S1', 'every:S1', 'window:S1'].filter(k => w.store.has(k))).toEqual([])
  })

  test('/cache-status reads the stored state first, so always pings one period after the stored request', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true], ['request:S1', START - 10 * MIN]] })
    w.live.tokens = 300_000
    w.failStore = true
    await $.session.start(session)
    w.failStore = false
    await $.command.run(run('cache-status'))
    await w.clock.advance(40 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a request of a turn reads the stored window, so a long turn pings one period after it', async ($, on) => {
    const w = world(on, [warm], { store: STORED_WINDOW })
    w.live.tokens = 300_000
    w.failStore = true
    await $.session.start(session)
    w.failStore = false
    await step($)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a message of the person reads the stored window, which then pings on time', async ($, on) => {
    const w = world(on, [warm], { store: STORED_WINDOW })
    w.live.tokens = 300_000
    w.failStore = true
    await $.session.start(session)
    w.failStore = false
    await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
    await w.clock.advance(40 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a resume reads the stored state, so it can say the cache expired while the session was closed', async ($, on) => {
    const w = world(on, [], { store: [['always', true]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    w.failStore = true
    await $.session.start(session)
    w.failStore = false
    await $.classic.SessionStart(resumed(2 * 3600))
    expect(w.logs.some(l => l.startsWith('the cache expired while the session was closed'))).toBe(true)
  })

  test('a resume that cannot read the stored state says only that, and claims nothing of the cache', async ($, on) => {
    // A ping 10 minutes ago read the cache; the record of it sits in the store the resume cannot read.
    const ping = { kind: 'ping', read: 300_000, write: 0, usd: 0, at: START - 10 * MIN }
    const w = world(on, [], { store: [['last:S1', ping]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    w.failStore = true
    await $.classic.SessionStart(resumed(2 * 3600))
    expect(w.failed).toEqual(['the stored window of this session was not read, no implementation for store.get; the next message, turn or command reads it again'])
  })

  test('the keep-warm wait reads the stored window once the store answers, and sends the message for it', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 5 * HOUR], ['window:S1', 6 * HOUR], ['request:S1', START - 30 * MIN]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 300_000
    w.failStore = true
    await $.session.start(session)
    await $.classic.SessionStart(resumed(30 * 60))
    w.failStore = false
    await w.clock.advance(3000)
    expect(w.sent).toEqual([KEEP_WARM_TEXT])
  })

  test('the stored state is read once: a window armed by hand under always runs on past the next turn', async ($, on) => {
    const w = world(on, [warm], { store: [['always', true]] })
    await $.session.start(session)
    await $.command.run(run('cache-warm', '2h'))
    await $.turn.complete(turn())
    expect(w.statuses.at(-1)).toMatch(/^2h left/)
  })

  test('a /clear whose old window cannot be deleted leaves no old id behind: the next turn writes under the new one', async ($, on) => {
    const w = world(on, [warm], { sid: 'A', store: [] })
    on('classic.SessionStart', () => ({}))
    await $.session.start(session)
    await $.command.run(run('cache-warm', '1h'))
    w.sid = 'B'
    w.failStore = true
    await $.classic.SessionStart(cleared('B'))
    w.failStore = false
    await $.turn.complete(turn())
    expect([w.store.has('request:A'), w.store.has('request:B')]).toEqual([false, true])
  })

  test('a mistyped argument gets its usage also while the stored window cannot be read, and changes nothing', async ($, on) => {
    const w = world(on, [warm], { store: [['deadline:S1', START + 5 * HOUR], ['window:S1', 6 * HOUR]] })
    w.failStore = true
    await $.session.start(session)
    const before = [...w.store.entries()]
    const r = await $.command.run(run('cache-warm', 'soon'))
    expect([r.text, [...w.store.entries()]]).toEqual(['expects a window such as 6h or 90m, or always, stop, off, or status', before])
  })

  test('a /clear ends the old window in the store also when the session start could not read it', async ($, on) => {
    const w = world(on, [warm], { sid: 'A', store: [['deadline:A', START + 5 * HOUR], ['window:A', 6 * HOUR], ['every:A', 20 * MIN]] })
    on('classic.SessionStart', () => ({}))
    w.failStore = true
    await $.session.start(session)
    w.failStore = false
    w.sid = 'B'
    await $.classic.SessionStart(cleared('B'))
    expect(['deadline:A', 'window:A', 'every:A'].filter(k => w.store.has(k))).toEqual([])
  })
})

const composer: PromptSubmitInput = { text: 'go on', wait: false, origin: { kind: 'composer' } }

describe('a store that refuses part of a change', () => {
  test('a window the store refuses to arm fails the command, and leaves no window to draw or to ping', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.turn.complete(turn())
    const before = [...w.store.entries()]
    w.refuse = op => op === 'set'
    await expect($.command.run(run('cache-warm', '90m'))).rejects.toThrow(/no implementation for /)
    w.refuse = undefined
    expect([...w.store.entries()]).toEqual(before)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^no window/)
    await w.clock.advance(55 * MIN)
    expect(w.forks).toBe(0)
  })

  test('a window whose length the store refuses keeps no end in the store, so no reload brings it back', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    w.refuse = (op, key) => op === 'set' && key === 'window:S1'
    await expect($.command.run(run('cache-warm', '90m'))).rejects.toThrow(/no implementation for /)
    expect(w.store.has('deadline:S1')).toBe(false)
  })

  test('an off whose deletes the store refuses still turns every session off, so no ping goes', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    const before = [...w.store.entries()]
    w.refuse = op => op === 'delete'
    await expect($.command.run(run('cache-warm', 'off'))).rejects.toThrow(/no implementation for /)
    // The switch is the one write; the refused deletes leave every other key as it was.
    expect([...w.store.entries()]).toEqual([...before, ['enabled', false]])
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(0)
  })

  test('an off whose store refuses only the window delete still turns every session off, so no ping goes', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    w.refuse = (op, key) => op === 'delete' && key === 'window:S1'
    await expect($.command.run(run('cache-warm', 'off'))).rejects.toThrow(/no implementation for /)
    expect(w.store.get('enabled')).toBe(false)
    expect(w.store.has('window:S1')).toBe(true)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(0)
  })

  test('an off whose store cannot be read fails, and the window keeps pinging as the store still holds it', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    const before = [...w.store.entries()]
    w.failStore = true
    await expect($.command.run(run('cache-warm', 'off'))).rejects.toThrow(/no implementation for /)
    w.failStore = undefined
    expect([...w.store.entries()]).toEqual(before)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a ping that finds the cache gone stops the window with its reason, and says once that the store kept it', async ($, on) => {
    const w = world(on, [{ read: 0, write: 180_000 }])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '3h'))
    await $.turn.complete(turn())
    w.refuse = op => op === 'delete'
    await w.clock.advance(50 * MIN)
    expect(w.statuses.at(-1)).toBe('stopped: the ping read 0 and wrote 180k tokens ($3.60), the cache was already gone')
    expect(w.failed.filter(l => l === KEPT_WINDOW)).toEqual([KEPT_WINDOW])
    await w.clock.advance(2 * HOUR)
    expect(w.forks).toBe(1)
  })

  test('a stop whose store fails the same way again says nothing new', async ($, on) => {
    const w = world(on, [new Error('down'), new Error('down')])
    await $.session.start(session)
    w.refuse = op => op === 'delete'
    for (let i = 0; i < 2; i++) {
      await $.command.run(run('cache-warm', '1h every 2m'))
      await $.turn.complete(turn())
      await w.clock.advance(2 * MIN)
    }
    expect([w.forks, w.failed.filter(l => l === KEPT_WINDOW).length]).toEqual([2, 1])
  })

  test('a window that runs out while the store keeps it is still armed again by the next message', async ($, on) => {
    const w = world(on, [warm, warm, warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '3m every 1m'))
    await $.turn.complete(turn())
    w.refuse = op => op === 'delete'
    await w.clock.advance(6 * MIN)
    w.refuse = undefined
    await $.prompt.submit(composer)
    expect(w.store.get('deadline:S1')).toBe(START + 9 * MIN)
  })

  test('a cold write whose window the store refuses says nothing of keeping the cache warm, and the window it had runs on', async ($, on) => {
    const w = world(on, [])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '90m'))
    await talk($, w)
    w.refuse = (op, key) => op === 'set' && key === 'deadline:S1'
    await talk($, w, coldUsage())
    w.refuse = undefined
    expect((await $.command.run(run('cache-status'))).text).toMatch(/session     1 cold write paid/)
    expect(w.logs.some(l => l.startsWith('cold write of'))).toBe(false)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^1h 30m left/)
  })

  withSidebar('a renewal the store refuses writes no renewal line, and the next message renews the window', async ($, on) => {
    const w = world(on, [warm, warm, warm])
    const bar: Bar = { open: true, sections: [] }
    w.bar = bar
    await $.session.start(session)
    await $.command.run(run('cache-warm', '3m every 1m'))
    await $.turn.complete(turn())
    await w.clock.advance(6 * MIN)
    const renewals = () => bar.sections.filter(s => s.key === 'event' && s.lines[0]?.startsWith('the 3m window ran out')).length
    w.refuse = (op, key) => op === 'set' && key === 'deadline:S1'
    await $.prompt.submit(composer)
    expect(renewals()).toBe(0)
    w.refuse = undefined
    await $.prompt.submit(composer)
    expect([renewals(), w.store.get('deadline:S1')]).toEqual([1, START + 9 * MIN])
  })

  test('an always the store refuses fails, and changes nothing stored or running', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.turn.complete(turn())
    const before = [...w.store.entries()]
    w.refuse = op => op === 'set'
    await expect($.command.run(run('cache-warm', 'always'))).rejects.toThrow(/no implementation for /)
    w.refuse = undefined
    expect([...w.store.entries()]).toEqual(before)
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^no window/)
    await w.clock.advance(55 * MIN)
    expect(w.forks).toBe(0)
  })

  test('an always whose old window end the store keeps is on and pinging, and says why that window can come back', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    w.refuse = (op, key) => op === 'delete' && key === 'deadline:S1'
    const r = await $.command.run(run('cache-warm', 'always'))
    expect(r.text).toBe(`${ALWAYS_ON}; ${KEPT_OLD_END}`)
    expect([w.store.get('always'), w.store.has('deadline:S1')]).toEqual([true, true])
    expect((await $.command.run(run('cache-warm', 'status'))).text).toMatch(/^always/)
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('an always whose old window length the store keeps deletes the end first, and says the rest is never read', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.command.run(run('cache-warm', '6h'))
    await $.turn.complete(turn())
    w.refuse = (op, key) => op === 'delete' && key === 'window:S1'
    const r = await $.command.run(run('cache-warm', 'always'))
    expect(r.text).toBe(`${ALWAYS_ON}; ${KEPT_OLD_LENGTH}`)
    expect([w.store.has('deadline:S1'), w.store.has('window:S1')]).toEqual([false, true])
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })

  test('a reload under always whose old window the store keeps still loads and pings, and says so once across a /clear', async ($, on) => {
    const w = world(on, [warm], { sid: 'A', store: [['always', true], ['deadline:A', START + 5 * HOUR], ['window:A', 6 * HOUR], ['request:A', START - 5 * MIN]] })
    on('classic.SessionStart', () => ({}))
    w.live.tokens = 200_000
    w.refuse = (op, key) => op === 'delete' && key.startsWith('deadline:')
    await $.session.start(session)
    expect(w.failed).toEqual([KEPT_OLD_END])
    await w.clock.advance(45 * MIN)
    expect(w.forks).toBe(1)
    w.sid = 'B'
    await $.classic.SessionStart(cleared('B'))
    expect(w.failed.filter(l => l === KEPT_OLD_END)).toEqual([KEPT_OLD_END])
  })
})

describe('an always whose steps after the switch fail', () => {
  test('an always whose ping cannot be set is on, and says the first ping goes a period after the next turn', async ($, on) => {
    const w = world(on, [warm])
    await $.session.start(session)
    await $.turn.complete(turn())
    w.failClock = true
    const r = await $.command.run(run('cache-warm', 'always'))
    w.failClock = false
    expect(r.text).toBe(`${ALWAYS_ON}; the ping was not set in this session, so the first one goes a period after the next turn, no implementation for clock.now`)
    expect(w.store.get('always')).toBe(true)
    await w.clock.advance(55 * MIN)
    expect(w.forks).toBe(0)
    await $.turn.complete(turn())
    await w.clock.advance(50 * MIN)
    expect(w.forks).toBe(1)
  })
})
