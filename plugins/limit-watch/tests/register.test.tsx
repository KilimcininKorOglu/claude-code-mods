import { describe, expect, mock, test, tier, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On, SessionAuthorization, SessionRateLimit, SessionStartInput, TurnCompleteInput, UiPane } from 'claude-code'

tier('user')

const T0 = Date.parse('2026-09-18T12:00:00Z')
const RESET = '2026-09-18T15:00:00Z'
const session: SessionStartInput = { surface: null, isInteractive: false, cwd: '/work' }
const turn = (agentId?: string): TurnCompleteInput => ({
  answer: 'done',
  durationMs: 10,
  isAborted: false,
  turnId: 't1',
  reason: 'answer',
  agentId,
})
const run: CommandRunInput = {
  command: 'limit-watch',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
}

/** A local clock time, with the weekday in front when it is another day in the test machine's zone. */
const CLOCK = '(?:\\w{3} )?\\d\\d:\\d\\d'

type World = {
  logs: string[]
  panes: UiPane[]
  /** The tools the mod declared. */
  tools: string[]
  setLimits: (l: SessionRateLimit[]) => void
  /** How many of the next usage reads fail. */
  failUsage: number
  clock: MockClock
  /** What the store holds; another session writes here too. */
  store: Record<string, unknown>
  /** The session's credential: null on an API key or a gateway, as the engine answers there. */
  auth: SessionAuthorization
  /** The usage endpoint's status and body, and the requests it received. */
  usage: { status: number; body: string; retryAfter?: string }
  /** While set, the usage endpoint answers only after it. */
  hold?: Promise<void>
  fetches: { url: string; auth?: string; beta?: string }[]
  /** The commands registered; `storeFails` makes every read of the store throw. */
  commands: string[]
  storeFails?: true
}

/** The usage endpoint's answer as measured on 2026-11-12, trimmed to the parts the mod reads. */
const usageBody = (fable: number): string =>
  JSON.stringify({
    five_hour: { utilization: 52 },
    limits: [
      { kind: 'session', group: 'session', percent: 52, resets_at: RESET, scope: null, is_active: true },
      { kind: 'weekly_all', group: 'weekly', percent: 33, resets_at: '2026-09-20T00:00:00Z', scope: null, is_active: false },
      {
        kind: 'weekly_scoped',
        group: 'weekly',
        percent: fable,
        resets_at: '2026-09-20T00:00:00Z',
        scope: { model: { id: null, display_name: 'Fable' }, surface: null },
        is_active: false,
      },
    ],
  })

/** Answers the credential and the usage endpoint from the world's fields, and records each request. */
function seatEndpoint(on: On, w: World): void {
  on('session.authorize', () => ({ value: w.auth }))
  on('http.fetch', async (_, e) => {
    w.fetches.push({ url: e.url, auth: e.init?.auth, beta: e.init?.headers?.['anthropic-beta'] })
    await w.hold
    const headers: Record<string, string> = w.usage.retryAfter === undefined ? {} : { 'retry-after': w.usage.retryAfter }
    return { value: { status: w.usage.status, ok: w.usage.status < 300, headers, text: w.usage.body } }
  })
}

function world(on: On, store: Record<string, unknown> = {}): World {
  const endpoint = { auth: null, usage: { status: 200, body: usageBody(25) }, fetches: [] }
  const w: World = { logs: [], panes: [], tools: [], setLimits: () => undefined, failUsage: 0, clock: mock.clock(on, { now: T0 }), store: { ...store }, commands: [], ...endpoint }
  seatEndpoint(on, w)
  let limits: SessionRateLimit[] = []
  w.setLimits = l => {
    limits = l
  }
  on('store.get', (_, e) => {
    if (w.storeFails === true) throw new Error('the store cannot be read')
    return { value: w.store[e.key] }
  })
  on('store.set', (_, e) => {
    w.store[e.key] = e.value
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('classic.SessionStart', () => ({}))
  on('command.register', (_, e) => { w.commands.push(e.name); return { value: { command: e.name } } })
  on('tool.register', (_, e) => {
    w.tools.push(e.name)
    return { value: { tool: `mcp__limit-watch__${e.name}` } }
  })
  on('tool.describe', (_, e) => ({ description: e.description }))
  on('session.usage', () => {
    if (w.failUsage > 0) {
      w.failUsage -= 1
      throw new Error('usage down')
    }
    return { value: { startedAt: 0, context: { window: 200_000 }, rateLimits: limits } }
  })
  on('ui.log', (_, e) => {
    w.logs.push(e.text)
    return { value: undefined }
  })
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: w.panes }))
  on('ui.open', (_, e) => {
    w.panes.push({ id: e.id, title: e.title ?? e.id, isShown: true, isFocused: false, isPlaced: true })
    return { value: { isPlaced: true as const } }
  })
  on('ui.close', (_, e) => {
    w.panes = w.panes.filter(p => p.id !== e.id)
    return { value: undefined }
  })
  return w
}

const fiveHour = (percentUsed: number, resetsAt = RESET): SessionRateLimit => ({ kind: 'five_hour', percentUsed, resetsAt })

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the hooks of `seatSidebar` answer. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

type Section = { title: string; lines: { text: string; kind?: string }[] }

/** The sections and the stream entries the sidebar took; `open` says whether it takes them at all, `cleared` lists the drops. */
type Bar = { open: boolean; sections: Section[]; entries?: Section[]; cleared?: string[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const { title, lines, until } = e as unknown as Section & { until: string }
    if (bar.open) (until === 'stream' ? (bar.entries ??= []) : bar.sections).push({ title, lines })
    return { value: bar.open }
  })
  on('sidebar.clear', (_, e) => {
    const drop = e as unknown as { consumer: string; key: string }
    if (bar.cleared !== undefined) bar.cleared.push(`${drop.consumer}:${drop.key}`)
    return { value: undefined }
  })
}

describe('limit-watch', () => {
  // Measured: a store file that is no JSON makes every read of it throw.
  test('the command is registered when the store cannot be read', async ($, on) => {
    const w = world(on)
    w.storeFails = true
    await $.session.start(session)
    expect(w.commands).toEqual(['limit-watch'])
  })

  test('with no sidebar, writes every limit to the transcript at session start, resets as clock times', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23), { kind: 'seven_day', percentUsed: 8, resetsAt: '2026-09-20T00:00:00Z' }])
    await $.session.start(session)
    // The 7-day pace is the cycle's own average, so it needs no samples: 8% in 5.5 days fills after the reset.
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toMatch(new RegExp(`^5h 23%, resets ${CLOCK} · 7d 8%, resets ${CLOCK} · no limit fills before its reset$`))
  })

  test("while no sidebar takes it, a transcript line is written when a limit's colour or cycle changes, not when it drifts", async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    expect(w.logs).toHaveLength(1)
    w.setLimits([fiveHour(24)])
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(1)
    // A reset keeps the colour green, but it is a new state.
    w.setLimits([fiveHour(5, '2026-09-18T20:00:00Z')])
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(2)
    expect(w.logs[1]).toMatch(/^5h 5%, resets /)
    w.setLimits([fiveHour(70, '2026-09-18T20:00:00Z')])
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(2)
    // 85% turns the limit yellow; the threshold warning comes with it.
    w.setLimits([fiveHour(85, '2026-09-18T20:00:00Z')])
    await $.turn.complete(turn())
    expect(w.logs.filter(l => l.startsWith('5h 85%, resets '))).toHaveLength(1)
  })

  test('a clear, a resume and a fork write the reading into the new transcript, a compaction and a subagent do not', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    for (const source of ['clear', 'resume', 'fork']) {
      const before = w.logs.length
      await $.classic.SessionStart({ source } as never)
      // An in-process /resume shows its transcript after this hook, and a line written before that is lost.
      expect(w.logs).toHaveLength(before)
      await w.clock.advance(1_000)
      expect(w.logs.slice(before)).toHaveLength(1)
      expect(w.logs.at(-1)).toContain('5h 23%')
    }
    const before = w.logs.length
    await $.classic.SessionStart({ source: 'compact' } as never)
    await $.classic.SessionStart({ source: 'clear', agent_id: 'a1' } as never)
    await w.clock.advance(1_000)
    expect(w.logs).toHaveLength(before)
    // While off, a new conversation gets no line.
    await $.command.run({ ...run, args: 'off' })
    await $.classic.SessionStart({ source: 'clear' } as never)
    await w.clock.advance(1_000)
    expect(w.logs).toHaveLength(before)
  })

  test('says so when the account reports no limits', async ($, on) => {
    const w = world(on)
    await $.session.start(session)
    expect(w.logs).toEqual(['no usage limits reported yet'])
  })

  test('warns once per cycle when a limit passes a threshold', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(82)])
    await $.session.start(session)
    await $.turn.complete(turn())
    w.setLimits([fiveHour(84)])
    await $.turn.complete(turn())
    // The reset clock time is local, so only the time-zone independent parts are compared.
    const warnings = w.logs.filter(l => l.includes('passed'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('5-hour limit passed 80% (now 82%), resets ')
    expect(warnings[0]).toContain('(in 3h)')

    w.setLimits([fiveHour(81, '2026-09-18T20:00:00Z')])
    await $.turn.complete(turn())
    expect(w.logs.filter(l => l.includes('passed'))).toHaveLength(2)
  })

  // Measured on the account: the 7-day limit went from 98% to 0% with its reset time unchanged.
  test('a limit restarted in the middle of its cycle warns again and starts its pace over', async ($, on) => {
    const w = world(on)
    const sevenDay = (percentUsed: number): SessionRateLimit => ({ kind: 'seven_day', percentUsed, resetsAt: '2026-09-21T00:00:00Z' })
    const reading = async (): Promise<string> => String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    w.setLimits([sevenDay(98)])
    await $.session.start(session)
    await w.clock.advance(60_000)
    w.setLimits([sevenDay(0)])
    expect(await reading()).toContain('pace: measuring')
    // 39% over the 26 hours since the restart is 1.5% an hour; over the whole cycle it would read 0.3%.
    await w.clock.advance(26 * 3_600_000)
    w.setLimits([sevenDay(39)])
    expect(await reading()).toContain('pace +1.5%/h over the last 1d 2h')
    w.setLimits([sevenDay(81)])
    await $.turn.complete(turn())
    expect(w.logs.filter(l => l.includes('passed')).map(l => l.slice(0, 22))).toEqual(['7-day limit passed 95%', '7-day limit passed 80%'])
  })

  // The person's decision: an idle window shows the newest percentage any window read. Measured before it: one
  // window stored 18% every minute for seven hours while the others went to 25%.
  test('an idle window shows the newest reading of the others and keeps their samples', async ($, on) => {
    const w = world(on)
    const reading = async (): Promise<string> => String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    const percents = () => (w.store.tracks as Record<string, { samples: { percent: number }[] }>).five_hour?.samples.map(s => s.percent)
    await $.session.start(session)
    w.setLimits([fiveHour(18)])
    await $.turn.complete(turn())
    await w.clock.advance(60_000)
    const samples = [{ at: T0, percent: 18 }, { at: T0 + 30_000, percent: 22 }, { at: T0 + 50_000, percent: 25 }]
    w.store.tracks = { five_hour: { resetsAt: RESET, samples, warned: [] } }
    expect(await reading()).toContain('5-hour limit: 25% used')
    await w.clock.advance(60_000)
    expect(await reading()).toContain('5-hour limit: 25% used')
    expect(percents()?.slice(0, 3)).toEqual([18, 22, 25])
    expect(percents()?.at(-1)).toBe(25)
    // Its own next response counts again, but not one that comes a point late.
    w.setLimits([fiveHour(24)])
    expect(await reading()).toContain('5-hour limit: 25% used')
    w.setLimits([fiveHour(27)])
    expect(await reading()).toContain('5-hour limit: 27% used')
  })

  // Two samples that overlap, of one window or of two, each write the tracks they read before the other wrote.
  test('a write that overlapped this window\'s sample does not bring the older percentage back', async ($, on) => {
    const w = world(on)
    const reading = async (): Promise<string> => String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    const sampled = async (percent: number): Promise<unknown> => {
      w.setLimits([fiveHour(percent)])
      await $.turn.complete(turn())
      await w.clock.advance(1000)
      return structuredClone(w.store.tracks)
    }
    await $.session.start(session)
    const before = await sampled(80)
    await sampled(81)
    w.store.tracks = before
    expect(await reading()).toContain('5-hour limit: 81% used')
    const full = await sampled(98)
    await sampled(0)
    w.store.tracks = full
    expect(await reading()).toContain('5-hour limit: 0% used')
  })

  test('a window that waits past the reset leaves the samples of the new cycle to the others', async ($, on) => {
    const w = world(on)
    await $.session.start(session)
    w.setLimits([fiveHour(60)])
    await $.turn.complete(turn())
    await w.clock.advance(6 * 3_600_000)
    const now = T0 + 6 * 3_600_000
    const next = { resetsAt: new Date(now + 4 * 3_600_000).toISOString(), samples: [{ at: now - 30_000, percent: 82 }], warned: [80] }
    w.store.tracks = { five_hour: next }
    expect(String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)).toContain('5-hour limit: reset at')
    expect(w.store.tracks).toEqual({ five_hour: next })
  })

  test('a window of another account keeps its own reading: its reset time is another one', async ($, on) => {
    const w = world(on)
    await $.session.start(session)
    w.setLimits([fiveHour(18)])
    await $.turn.complete(turn())
    await w.clock.advance(60_000)
    w.store.tracks = { five_hour: { resetsAt: '2026-09-18T16:10:00Z', samples: [{ at: T0 + 50_000, percent: 91 }], warned: [80] } }
    expect(String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)).toContain('5-hour limit: 18% used')
    expect(w.logs.join()).not.toContain('91%')
  })

  test('keeps the warning state across sessions through the store', async ($, on) => {
    const stored = { five_hour: { resetsAt: RESET, samples: [{ at: T0 - 60_000, percent: 81 }], warned: [80] } }
    const w = world(on, { tracks: stored })
    w.setLimits([fiveHour(83)])
    await $.session.start(session)
    expect(w.logs.filter(l => l.includes('passed'))).toEqual([])
  })

  // Measured: `claude --resume` raises classic.SessionStart (resume) before session.start.
  test('a session started with --resume keeps the stored samples and warnings', async ($, on) => {
    const stored = { five_hour: { resetsAt: RESET, samples: [{ at: T0 - 30 * 60_000, percent: 40 }, { at: T0 - 60_000, percent: 82 }], warned: [80] } }
    const w = world(on, { tracks: stored })
    w.setLimits([fiveHour(82)])
    await $.classic.SessionStart({ source: 'resume' } as never)
    await $.session.start(session)
    const track = (w.store.tracks as Record<string, { samples: { percent: number }[] }>).five_hour
    expect(track?.samples.map(s => s.percent)).toEqual([40, 82, 82])
    expect(w.logs.filter(l => l.includes('passed'))).toEqual([])
  })

  test('does not warn again about a threshold another session already warned about', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(70)])
    await $.session.start(session)
    // Another session of the same account passed 80% and stored its warning.
    w.store.tracks = { five_hour: { resetsAt: RESET, samples: [{ at: T0, percent: 81 }], warned: [80] } }
    w.setLimits([fiveHour(82)])
    await $.turn.complete(turn())
    expect(w.logs.filter(l => l.includes('passed'))).toEqual([])
    w.setLimits([fiveHour(96)])
    await $.turn.complete(turn())
    expect(w.logs.filter(l => l.includes('passed'))).toHaveLength(1)
  })

  test('reports a stored value of an unknown shape and starts over', async ($, on) => {
    const w = world(on, { tracks: { five_hour: 'broken' } })
    w.setLimits([fiveHour(10)])
    await $.session.start(session)
    expect(w.logs).toContain('the stored samples have an unknown shape, so the pace starts over')
    expect(w.logs.at(-1)).toContain('5h 10%')
  })

  // Rule 1.
  test('a session that starts while the watcher is off writes no line about the stored samples', async ($, on) => {
    const w = world(on, { tracks: { five_hour: 'broken' }, enabled: false })
    await $.session.start(session)
    expect(w.logs).toEqual([])
  })

  test('does not sample on a subagent turn', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    w.setLimits([fiveHour(85)])
    await $.turn.complete(turn('a1'))
    expect(w.logs).toHaveLength(1)
  })

  test('the pane draws a block per limit with its bar, reset and pace, and no forecast', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(50)])
    await $.session.start(session)
    const tree = await $.ui.render({
      surface: 'terminal',
      component: 'Pane',
      requestId: 'limit-watch',
      props: {
        title: 'Usage limits',
        isFocused: false,
        bodyColumns: 22,
        placement: 'inline',
        scroll: { offset: 0, bodyRows: 12 },
        view: {},
      },
    })
    const text = JSON.stringify(tree)
    expect(text).toContain('5-hour limit')
    expect(text).toContain('50%')
    expect(text).toContain('██████████')
    expect(text).toContain('░░░░░░░░░░')
    expect(text).toContain('in 3h')
    expect(text).toContain('pace: measuring')
    expect(text).not.toContain('forecast')
  })

  test('the pane shows the measured pace and still no forecast', async ($, on) => {
    const stored = { five_hour: { resetsAt: RESET, samples: [{ at: T0 - 30 * 60_000, percent: 40 }], warned: [] } }
    const w = world(on, { tracks: stored })
    w.setLimits([fiveHour(60)])
    await $.session.start(session)
    const tree = await $.ui.render({
      surface: 'terminal',
      component: 'Pane',
      requestId: 'limit-watch',
      props: {
        title: 'Usage limits',
        isFocused: false,
        bodyColumns: 40,
        placement: 'inline',
        scroll: { offset: 0, bodyRows: 12 },
        view: {},
      },
    })
    const text = JSON.stringify(tree)
    expect(text).toContain('pace +40.0%/h over the last 30m')
    expect(text).not.toContain('forecast')
  })

  withSidebar('an open sidebar takes the reading and the transcript gets no line', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    w.setLimits([fiveHour(23), { kind: 'seven_day', percentUsed: 88, resetsAt: '2026-09-20T00:00:00Z' }])
    await $.session.start(session)
    expect(bar.sections.at(-1)).toEqual({
      title: 'usage limits',
      lines: [
        { text: '5h 23%, reset in 3h', parts: [{ text: '5h ' }, { text: '23%', kind: 'ok' }, { text: ', reset in 3h', kind: 'dim' }] },
        { text: '7d 88%, reset in 1d 12h', parts: [{ text: '7d ' }, { text: '88%', kind: 'warn' }, { text: ', reset in 1d 12h', kind: 'dim' }] },
        // 88% after 5.5 days of the cycle is 2/3% an hour, so the last 12% take 18 hours.
        { text: '7d hits 100% in ~18h', parts: [{ text: '7d hits 100% in ' }, { text: '~18h', kind: 'warn' }] },
      ],
    })
    expect(w.logs.filter(l => l.startsWith('5h '))).toEqual([])
  })

  // An idle window holds the last reading it got, and a limit whose reset passed is no longer at that percentage.
  withSidebar('a limit whose reset passed with no new reading shows no percentage, warns nobody and tells no model', async ($, on) => {
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    const w = world(on)
    on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
    w.setLimits([fiveHour(70)])
    await $.session.start({ ...session, isInteractive: true })
    // The level is passed in the last minute of the cycle, and the note still waits when the cycle ends.
    await w.clock.advance(3 * 3_600_000 - 30_000)
    w.setLimits([fiveHour(90)])
    await $.turn.complete(turn())
    const samples = (): number => (w.store.tracks as Record<string, { samples: unknown[] }>).five_hour?.samples.length ?? 0
    const before = samples()
    await w.clock.advance(10 * 60_000)
    const lines = bar.sections.at(-1)?.lines ?? []
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ kind: 'dim' })
    expect(lines[0]?.text).toMatch(new RegExp(`^5h reset at ${CLOCK}, not read since$`))
    expect(samples()).toBe(before)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).context).toBe(undefined)
    const text = String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    expect(text).toMatch(new RegExp(`- 5-hour limit: reset at ${CLOCK}, not read since$`))
  })

  withSidebar('a limit over the top threshold is drawn red, and so is a limit already reached', async ($, on) => {
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    const w = world(on)
    w.setLimits([fiveHour(96)])
    await $.session.start(session)
    expect(bar.sections.at(-1)?.lines[0]).toEqual({
      text: '5h 96%, reset in 3h',
      parts: [{ text: '5h ' }, { text: '96%', kind: 'error' }, { text: ', reset in 3h', kind: 'dim' }],
    })
    w.setLimits([fiveHour(100)])
    await $.turn.complete(turn())
    expect(bar.sections.at(-1)?.lines.at(-1)).toEqual({ text: '5h limit reached', parts: [{ text: '5h ' }, { text: 'limit reached', kind: 'error' }] })
  })

  withSidebar('a tail with no single token to colour keeps its whole-line colour', async ($, on) => {
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    const w = world(on)
    w.setLimits([fiveHour(23), { kind: 'seven_day', percentUsed: 8, resetsAt: '2026-09-20T00:00:00Z' }])
    await $.session.start(session)
    expect(bar.sections.at(-1)?.lines.at(-1)).toEqual({ text: 'no limit fills before its reset', kind: 'ok' })
  })

  // Rule 2: each line goes to the sidebar, and to the transcript only while the sidebar does not take it.
  withSidebar('warnings and failed reads go to the sidebar, and to the transcript once it is closed', async ($, on) => {
    const bar: Bar = { open: true, sections: [], entries: [] }
    seatSidebar(on, bar)
    const w = world(on)
    w.setLimits([fiveHour(82)])
    await $.session.start(session)
    w.setLimits([fiveHour(96)])
    await $.turn.complete(turn())
    w.failUsage = 1
    await $.turn.complete(turn())
    expect(w.logs).toEqual([])
    expect(bar.entries?.flatMap(e => e.lines.map(l => `${l.kind}: ${l.text.slice(0, 33)}`))).toEqual([
      'warn: 5-hour limit passed 80% (now 82%)',
      'error: 5-hour limit passed 95% (now 96%)',
      'error: cannot read the usage limits: no ',
    ])
    bar.open = false
    w.setLimits([fiveHour(81, '2026-09-18T20:00:00Z')])
    await $.turn.complete(turn())
    expect(w.logs.filter(l => l.includes('passed 80%'))).toHaveLength(1)
  })

  withSidebar('a closed sidebar sends the reading to the transcript', async ($, on) => {
    const w = world(on)
    seatSidebar(on, { open: false, sections: [] })
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    expect(w.logs.at(-1)).toContain('5h 23%')
  })

  test('a failed first read still arms the timer, which samples a minute later', async ($, on) => {
    const w = world(on)
    w.failUsage = 1
    w.setLimits([fiveHour(23)])
    await $.session.start({ ...session, isInteractive: true })
    expect(w.logs).toEqual(['cannot read the usage limits: no implementation for session.usage'])
    await w.clock.advance(60_000)
    expect(w.logs).toHaveLength(2)
    expect(w.logs.at(-1)).toContain('5h 23%')
  })

  // Rule 8.
  test('a failed read fails no turn, command or tool call: the person gets one line, the model an error result', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    const before = w.logs.length
    w.failUsage = 4
    const failure = 'cannot read the usage limits: no implementation for session.usage'
    expect((await $.turn.complete(turn())).text).toBe('done')
    expect(await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).toMatchObject({ result: failure, isError: true })
    expect((await $.command.run(run)).text).toContain('pane open')
    expect((await $.command.run({ ...run, args: 'on' })).text).toContain('on.')
    expect(w.failUsage).toBe(0)
    expect(w.logs.slice(before)).toEqual([failure])
  })

  test('/limit-watch opens the pane and closes it on the second run', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    expect((await $.command.run(run)).text).toContain('pane open')
    expect(w.panes.map(p => p.id)).toEqual(['limit-watch'])
    expect((await $.command.run(run)).text).toContain('pane closed')
    expect(w.panes).toEqual([])
  })

  test('off stops the sampling, clears the drawings and holds in the store', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start({ ...session, isInteractive: true })
    expect(w.logs).toHaveLength(1)
    expect((await $.command.run({ ...run, args: 'off' })).text).toContain('off')
    expect(w.store.enabled).toBe(false)
    // A limit turning red while off writes nothing.
    w.setLimits([fiveHour(97)])
    await $.turn.complete(turn())
    await w.clock.advance(60_000)
    expect(w.logs).toHaveLength(1)
  })

  // Rules 1 and 3: the read started while the watcher was on, and its answer comes after `off`.
  withSidebar('an off that lands during a read of the usage endpoint leaves nothing of that read', async ($, on) => {
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    w.auth = { handle: 'h1', kind: 'bearer' }
    w.setLimits([fiveHour(97)])
    for (const status of [200, 500]) {
      await $.command.run({ ...run, args: 'on' })
      await w.clock.advance(5 * 60_000)
      let release = (): void => undefined
      w.hold = new Promise(resolve => {
        release = resolve
      })
      w.usage.status = status
      const reads = w.fetches.length
      const call = $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)
      await w.clock.settle()
      expect(w.fetches).toHaveLength(reads + 1)
      await $.command.run({ ...run, args: 'off' })
      const before = { store: structuredClone(w.store), logs: w.logs.length, sections: bar.sections.length }
      release()
      w.hold = undefined
      expect((await call).result).toContain('limit-watch is off')
      expect({ store: w.store, logs: w.logs.length, sections: bar.sections.length }).toEqual(before)
    }
  })

  test('on samples again at once, writes the reading again and stores the setting', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    await $.command.run({ ...run, args: 'off' })
    expect((await $.command.run({ ...run, args: 'on' })).text).toContain('on')
    expect(w.store.enabled).toBe(true)
    expect(w.logs).toHaveLength(2)
    expect(w.logs.at(-1)).toContain('5h 23%')
  })

  withSidebar('off closes an open pane and drops the sidebar section', async ($, on) => {
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    expect((await $.command.run(run)).text).toContain('pane open')
    expect((await $.command.run({ ...run, args: 'off' })).text).toContain('off')
    expect(w.panes).toEqual([])
    expect(bar.cleared).toEqual(['limit-watch:limits'])
  })

  // Rule 1. The section of the module before a reload stands while the new module has drawn nothing yet.
  withSidebar('off drops the section even when this module has not drawn one', async ($, on) => {
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    const w = world(on)
    w.failUsage = 1
    await $.session.start(session)
    await $.command.run({ ...run, args: 'off' })
    expect(bar.cleared).toEqual(['limit-watch:limits'])
  })

  test('a watcher another window turned off stops here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    expect(w.logs).toHaveLength(1)
    w.store.enabled = false
    w.setLimits([fiveHour(97)])
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(1)
    w.store.enabled = true
    await $.turn.complete(turn())
    expect(w.logs.filter(l => l.startsWith('5h 97%'))).toHaveLength(1)
  })

  test('the main loop model is told once per level at 80, 90 and 95%, at its next tool result or prompt', async ($, on) => {
    const w = world(on)
    on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
    const prompts: (readonly string[] | undefined)[] = []
    on('prompt.submit', (_, e) => {
      prompts.push(e.context)
      return { text: e.text, context: e.context }
    })
    const bash = async (agentId?: string) => (await $.tool.call({ tool: 'Bash', command: 'ls', agentId } as never)).context ?? []
    w.setLimits([fiveHour(70)])
    await $.session.start(session)
    expect(await bash()).toEqual([])
    // A jump past 80 and 90 tells only the highest level, in the middle of the work.
    w.setLimits([fiveHour(91)])
    await $.turn.complete(turn())
    expect(await bash('sub-1')).toEqual([])
    const notes = await bash()
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain("limit-watch: the account's 5-hour limit passed 90% (now 91%), resets ")
    expect(notes[0]).toContain('Tell the user')
    // The note is information only: it must not read as a reason to stop or defer the work.
    expect(notes[0]).toContain('not a reason to stop, shorten or defer the current task')
    expect(notes[0]).not.toContain('before you start new long or costly work')
    expect(await bash()).toEqual([])
    w.setLimits([fiveHour(93)])
    await $.turn.complete(turn())
    expect(await bash()).toEqual([])
    // With no tool call first, the next prompt carries the note.
    w.setLimits([fiveHour(96)])
    await $.turn.complete(turn())
    await $.prompt.submit({ text: 'devam', origin: { kind: 'composer' }, wait: false })
    expect(prompts.at(-1)?.some(c => c.includes('5-hour limit passed 95% (now 96%)'))).toBe(true)
    // A new cycle tells the model again.
    w.setLimits([fiveHour(81, '2026-09-18T20:00:00Z')])
    await $.turn.complete(turn())
    expect((await bash()).join()).toContain('5-hour limit passed 80% (now 81%)')
  })

  // The README: the model is told at its next tool result, in the middle of its work. A -p run has no timer.
  test('a level passed in the middle of a turn reaches the model in that turn, in a session with no timer too', async ($, on) => {
    const w = world(on)
    on('session.measure', (_, e) => ({ changed: e.changed }))
    on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
    const measure = async (changed: string[]) => $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed } as never)
    const bash = async () => ((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).context ?? []).join()
    w.setLimits([fiveHour(70)])
    await $.session.start(session)
    w.setLimits([fiveHour(81)])
    await measure(['context'])
    expect(await bash()).toBe('')
    await measure(['rateLimits'])
    expect(await bash()).toContain('5-hour limit passed 80% (now 81%)')
  })

  // Rule 1: a note that waits when the watcher goes off never reaches the model, whichever window turned it off.
  test('a waiting note is dropped once the watcher is off', async ($, on) => {
    const w = world(on)
    on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
    const prompts: (readonly string[] | undefined)[] = []
    on('prompt.submit', (_, e) => {
      prompts.push(e.context)
      return { text: e.text }
    })
    w.setLimits([fiveHour(85)])
    await $.session.start(session)
    await $.command.run({ ...run, args: 'off' })
    await $.prompt.submit({ text: 'devam', origin: { kind: 'composer' }, wait: false })
    await $.command.run({ ...run, args: 'on' })
    w.setLimits([fiveHour(91)])
    await $.turn.complete(turn())
    w.store.enabled = false
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).context).toBe(undefined)
    expect(prompts).toEqual([undefined])
  })

  // The README: each level is told once per cycle in each session. A dropped prompt and a refused call tell nothing.
  test('a dropped prompt and a refused tool call leave the note waiting', async ($, on) => {
    const w = world(on)
    const prompts: (readonly string[] | undefined)[] = []
    let isRefused = true
    on('tool.call', { tool: 'Bash' }, () => (isRefused ? { deny: 'no' } : { result: 'ok' }) as never)
    on('prompt.submit', (_, e) => {
      prompts.push(e.context)
      return isRefused ? { drop: 'no' } : { text: e.text }
    })
    const prompt = { text: 'devam', origin: { kind: 'composer' as const }, wait: false }
    w.setLimits([fiveHour(85)])
    await $.session.start(session)
    await $.prompt.submit(prompt)
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    isRefused = false
    await $.prompt.submit(prompt)
    expect(prompts.at(-1)?.join()).toContain('5-hour limit passed 80% (now 85%)')
    await $.prompt.submit(prompt)
    expect(prompts.at(-1)).toBe(undefined)
  })

  // Rule 13, and the README's reason: each conversation's model needs its own note.
  test('the model of a new conversation is told about a level the old one was told about', async ($, on) => {
    const w = world(on)
    on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
    const bash = async () => ((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).context ?? []).join()
    w.setLimits([fiveHour(85)])
    await $.session.start(session)
    expect(await bash()).toContain('passed 80%')
    await $.classic.SessionStart({ source: 'compact' } as never)
    await w.clock.advance(1_000)
    expect(await bash()).toBe('')
    await $.classic.SessionStart({ source: 'clear' } as never)
    await w.clock.advance(1_000)
    expect(await bash()).toContain('5-hour limit passed 80% (now 85%)')
  })

  // A prompt can come hours after the turn that queued the note, when its limit has long been reset.
  test('a note whose limit no longer stands at its level is not told', async ($, on) => {
    const w = world(on)
    on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
    w.setLimits([fiveHour(91)])
    await $.session.start(session)
    w.setLimits([fiveHour(3, '2026-09-18T20:00:00Z')])
    await $.turn.complete(turn())
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).context).toBe(undefined)
  })

  test("another session's stored warning does not keep this session's model from its note", async ($, on) => {
    const stored = { five_hour: { resetsAt: RESET, samples: [{ at: T0 - 60_000, percent: 81 }], warned: [80] } }
    const w = world(on, { tracks: stored })
    on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
    w.setLimits([fiveHour(83)])
    await $.session.start(session)
    expect(w.logs.filter(l => l.includes('passed'))).toEqual([])
    expect(((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).context ?? []).join()).toContain('5-hour limit passed 80% (now 83%)')
  })

  test('the model reads the limits as they stand now through a listed tool that asks no approval', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    expect(w.tools).toEqual(['limits'])
    const TOOL = 'mcp__limit-watch__limits'
    expect((await $.tool.describe({ tool: TOOL, description: 'd', provider: { kind: 'plugin', name: 'limit-watch' } } as never)).isDeferred).toBe(false)
    expect((await $.tool.check({ tool: TOOL, input: {} } as never)).decision).toBe('allow')
    // The tool samples again, so it answers the reading of this moment, not the one of the last turn.
    w.setLimits([fiveHour(41)])
    const text = String((await $.tool.call({ tool: TOOL } as never)).result)
    expect(text).toContain('5-hour limit: 41% used, resets')
    await $.command.run({ ...run, args: 'off' })
    expect((await $.tool.call({ tool: TOOL } as never)).result).toContain('limit-watch is off')
  })

  // Rule 10.
  test('the tool is declared only while the watcher is on, once, at the start or at the next turn', async ($, on) => {
    const w = world(on, { enabled: false })
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    const start = async (agentId?: string) => $.turn.start({ text: 'x', turnId: 't1', agentId } as never)
    await $.session.start(session)
    await start()
    expect(w.tools).toEqual([])
    w.store.enabled = true
    await start('a1')
    expect(w.tools).toEqual([])
    await start()
    await start()
    expect(w.tools).toEqual(['limits'])
  })

  test('a subscription session shows the per-model weekly limit the usage endpoint reports', async ($, on) => {
    const w = world(on)
    w.auth = { handle: 'h1', kind: 'bearer' }
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    await w.clock.advance(0)
    // The engine sets the credential header from the handle; the mod sends the handle and the beta header only.
    expect(w.fetches).toEqual([{ url: 'https://api.anthropic.com/api/oauth/usage', auth: 'h1', beta: 'oauth-2025-04-20' }])
    expect(w.logs.at(-1)).toMatch(new RegExp(`^5h 23%, resets ${CLOCK} · 7d Fable 25%, resets ${CLOCK}`))
    const text = String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    expect(text).toContain('- Fable 7-day limit: 25% used, resets')
  })

  // Rule 7. Measured: an 8 s answer held the first prompt of the session 8 s.
  test('a usage endpoint that does not answer holds neither the start of the session nor the end of a turn', async ($, on) => {
    const w = world(on)
    w.auth = { handle: 'h1', kind: 'bearer' }
    let release = (): void => undefined
    w.hold = new Promise(resolve => {
      release = resolve
    })
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    expect(w.logs).toHaveLength(1)
    await $.turn.complete(turn())
    await w.clock.advance(0)
    expect(w.fetches).toHaveLength(1)
    release()
    await w.clock.settle()
    expect(w.logs.at(-1)).toContain('7d Fable 25%')
  })

  test('the usage endpoint is read at most every five minutes, never by the idle timer, and the tool keeps the interval', async ($, on) => {
    const w = world(on)
    w.auth = { handle: 'h1', kind: 'bearer' }
    await $.session.start({ ...session, isInteractive: true })
    await $.turn.complete(turn())
    await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)
    expect(w.fetches).toHaveLength(1)
    await w.clock.advance(10 * 60_000)
    expect(w.fetches).toHaveLength(1)
    w.usage.body = usageBody(30)
    const text = String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    expect(w.fetches).toHaveLength(2)
    expect(text).toContain('- Fable 7-day limit: 30% used')
  })

  test('every session and a reload share one read of the usage endpoint per five minutes through the store', async ($, on) => {
    // Another session of the account read the endpoint a minute ago and stored what it got.
    const shared = { at: T0 - 60_000, readAt: T0 - 60_000, limits: [{ kind: 'seven_day:Fable', percentUsed: 44, resetsAt: '2026-09-20T00:00:00Z' }] }
    const w = world(on, { scoped: shared })
    w.auth = { handle: 'h1', kind: 'bearer' }
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    const before = String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    expect(w.fetches).toEqual([])
    expect(before).toContain('- Fable 7-day limit: 44% used')
    await w.clock.advance(5 * 60_000)
    await $.turn.complete(turn())
    await w.clock.advance(0)
    expect(w.fetches).toHaveLength(1)
    const after = String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    expect(w.fetches).toHaveLength(1)
    expect(after).toContain('- Fable 7-day limit: 25% used')
  })

  test('a clock that was set back does not stop the reads and the samples until the old time', async ($, on) => {
    const later = T0 + 48 * 3_600_000
    const w = world(on, {
      scoped: { at: later, readAt: later, limits: [], until: later + 1_800_000 },
      tracks: { five_hour: { resetsAt: RESET, samples: [{ at: later, percent: 23 }], warned: [] } },
    })
    w.auth = { handle: 'h1', kind: 'bearer' }
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    await w.clock.advance(0)
    expect(w.fetches).toHaveLength(1)
    expect((w.store.tracks as Record<string, { samples: unknown[] }>).five_hour?.samples).toEqual([{ at: T0, percent: 23 }])
  })

  test('a 429 keeps the last reading with its time and waits as long as Retry-After asks, in every session', async ($, on) => {
    const w = world(on)
    w.auth = { handle: 'h1', kind: 'bearer' }
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    await w.clock.advance(5 * 60_000)
    w.usage = { status: 429, body: 'rate limited', retryAfter: '1800' }
    await $.turn.complete(turn())
    await w.clock.advance(0)
    expect(w.fetches).toHaveLength(2)
    const failures = w.logs.filter(l => l.startsWith('cannot'))
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatch(/^cannot read the per-model limits: HTTP 429; the reading of \S+ stays, and the next read is at \S+$/)
    const text = String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)
    expect(text).toContain('- Fable 7-day limit: 25% used')
    expect(text).toContain('The per-model limits are as read at ')
    expect(text).toContain('the last read of the usage endpoint failed: HTTP 429.')
    // The wait is stored, so it holds past the five minutes and for a session that starts now.
    await w.clock.advance(20 * 60_000)
    await $.turn.complete(turn())
    await w.clock.advance(0)
    expect(w.fetches).toHaveLength(2)
    expect(w.store.scoped).toMatchObject({ until: T0 + 5 * 60_000 + 1_800_000 })
    await w.clock.advance(11 * 60_000)
    w.usage = { status: 200, body: usageBody(30) }
    await $.turn.complete(turn())
    await w.clock.advance(0)
    expect(w.fetches).toHaveLength(3)
    expect(String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)).toContain('- Fable 7-day limit: 30% used')
  })

  test('a session with no first-party OAuth credential sends nothing to the usage endpoint', async ($, on) => {
    const w = world(on)
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    w.auth = { handle: 'k1', kind: 'api-key' }
    await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)
    expect(w.fetches).toEqual([])
    expect(w.logs.filter(l => l.startsWith('cannot'))).toEqual([])
  })

  test('a session with no first-party OAuth credential neither shows nor writes over the per-model limits of the account', async ($, on) => {
    const shared = { at: T0 - 6 * 60_000, readAt: T0 - 6 * 60_000, limits: [{ kind: 'seven_day:Fable', percentUsed: 44, resetsAt: '2026-09-20T00:00:00Z' }] }
    const w = world(on, { scoped: shared })
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    expect(String((await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)).result)).not.toContain('Fable')
    expect(w.logs.join()).not.toContain('Fable')
    expect(w.store.scoped).toEqual(shared)
  })

  test('a failed endpoint read other than a 429 is logged once, drops the per-model limit and keeps the others', async ($, on) => {
    const w = world(on)
    w.auth = { handle: 'h1', kind: 'bearer' }
    w.setLimits([fiveHour(23)])
    await $.session.start(session)
    await w.clock.advance(0)
    expect(w.logs.at(-1)).toContain('7d Fable 25%')
    w.usage.status = 500
    await w.clock.advance(5 * 60_000)
    await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)
    await w.clock.advance(5 * 60_000)
    await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)
    expect(w.fetches).toHaveLength(3)
    expect(w.logs.filter(l => l.startsWith('cannot'))).toEqual(['cannot read the per-model limits: HTTP 500'])
    // The dropped limit is a new state, so the transcript gets the reading without it.
    expect(w.logs.at(-1)).toContain('5h 23%')
    expect(w.logs.at(-1)).not.toContain('Fable')
    w.usage = { status: 200, body: '{"five_hour":null}' }
    await w.clock.advance(5 * 60_000)
    await $.tool.call({ tool: 'mcp__limit-watch__limits' } as never)
    expect(w.logs.at(-1)).toBe('cannot read the per-model limits: the answer has no limits list')
  })

  test('a bare run while off reports off and opens no pane, and an unknown word gets the usage', async ($, on) => {
    const w = world(on)
    await $.command.run({ ...run, args: 'off' })
    expect((await $.command.run(run)).text).toContain('off')
    expect(w.panes).toEqual([])
    expect((await $.command.run({ ...run, args: 'maybe' })).text).toContain('on or off')
    expect(w.panes).toEqual([])
  })
})
