import { describe, expect, mock, test, tier, type Engine, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On, SessionMessage, TurnCompleteInput, TurnUsage } from 'claude-code'

tier('user')

const T0 = Date.parse('2026-09-25T12:00:00Z')
const SID = 'sess-1'
const CLEAN = '# branch.oid fe4b552c3f34ec65700b7e65fa605c89f136e825\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -0\n'
const DIRTY = '# branch.oid fe4b552c3f34ec65700b7e65fa605c89f136e825\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +1 -0\n1 .M N... 100644 100644 100644 a a a\n'

const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

/** A conversation of one message; a compaction leaves at least one. */
const SUMMARY: SessionMessage = { role: 'user', text: 'summary', toolUses: [] }

/** Another plugin that makes its own model calls, as memory-save forks at a turn's end. */
const CALLER: Plugin = {
  name: 'caller',
  register(on) {
    on('command.run', { command: 'caller' }, async $ => {
      await $.model.fork({ prompt: 'Reply with the single word ok.' })
      await $.model.complete({ model: 'claude-haiku-4-5', prompt: 'Reply with the single word ok.' })
      return { text: 'called' }
    })
  },
}

const withSidebar =(name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

const run: CommandRunInput = { command: 'session-watch', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } }

const usage = (over: Partial<TurnUsage> = {}): TurnUsage => ({ input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 8000, cache_creation_input_tokens: 500, model: 'claude-opus-5-5', ...over })

let turns = 0
const turn = (agentId?: string): TurnCompleteInput => ({ answer: 'done', durationMs: 10, isAborted: false, turnId: `t${++turns}`, reason: 'answer', usage: usage(), agentId })

/** Where the session's transcripts lie for HOME `/Users/u` and the start directory `/work`. */
const DIR = '/Users/u/.claude/projects/-work'
const MAIN = `${DIR}/${SID}.jsonl`
const SUB = `${DIR}/${SID}/subagents/agent-a1.jsonl`

type Line = { text: string; kind?: string; parts?: { text: string; kind?: string }[] }

/** The start of another conversation in the same window, as Claude Code raises it. */
const begins = (source: string, sid: string) => ({ source, session_id: sid, transcript_path: `${DIR}/${sid}.jsonl` }) as never

/** The world: what git prints, what the usage says, the files, the store, and what the person saw. */
type World = { sid: string; dir: string; live: number[]; killDown: boolean; killHeld: Promise<void> | null; killRuns: number; ended: string | null; storeDown: boolean; version: number; onGet: (() => Promise<void>) | null; onExists: ((path: string) => Promise<void>) | null; tailFail: string | null; stepUsage: TurnUsage | null; onStep: (() => Promise<void>) | null; git: { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: false; isStderrTruncated: false }; gitRuns: number; locks: (string | undefined)[]; percent?: number; usageDown: boolean; settings: Record<string, unknown>; files: Map<string, string>; store: Record<string, unknown>; kept: Record<string, { input: number }>[]; statuses: (string | undefined)[]; logs: string[]; bar: { open: boolean; lines: Line[][]; stream: string[]; held: Promise<void> | null }; clock: MockClock }

/** `kill -0 <pids>`: names the pids that are gone, or a run that did not finish in time. */
async function killRun(w: World, argv: readonly string[]) {
  w.killRuns += 1
  await w.killHeld
  if (w.killDown) return { deny: 'still running after 10000ms' }
  const gone = argv.slice(2).filter(p => !w.live.includes(Number(p)))
  return { value: { isStdoutTruncated: false as const, isStderrTruncated: false as const, exitCode: gone.length === 0 ? 0 : 1, stdout: '', stderr: gone.map(p => `kill: ${p}: No such process\n`).join('') } }
}

/** `git status`: what it prints, with the environment it was asked with noted. */
function gitRun(w: World, env: Readonly<Record<string, string | undefined>> | undefined) {
  w.gitRuns += 1
  w.locks.push(env?.GIT_OPTIONAL_LOCKS)
  // A git with a Turkish locale words its message in Turkish unless the run asks for the C locale.
  const localized = w.git.exitCode === 128 && env?.LC_ALL !== 'C'
  return { value: localized ? { ...w.git, stderr: 'onulmaz: bir git deposu (veya üst dizinlerinden birisi) değil: .git\n' } : w.git }
}

/** One transcript row of a model response, as the engine writes one per content block. */
const response = (id: string | undefined, input: number, output: number, thinking?: number): string =>
  JSON.stringify({ type: 'assistant', message: { ...(id === undefined ? {} : { id }), role: 'assistant', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, ...(thinking === undefined ? {} : { output_tokens_details: { thinking_tokens: thinking } }) } } })

/** The entries of a directory: a file by its name, a directory once. */
function listOf(w: World, dir: string) {
  const names = [...w.files.keys()].filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1))
  const kinds = new Map(names.map(n => [n.split('/')[0] ?? n, n.includes('/') ? 'dir' as const : 'file' as const]))
  return [...kinds].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 1, isLink: false }))
}

/** Writes a stored value, under a condition only while the store stands at the version it names. */
function keep(w: World, e: { key: string; value: unknown; ifVersion?: number }) {
  if (w.storeDown) throw new Error('store down')
  if (e.ifVersion !== undefined && e.ifVersion !== w.version) return { value: { isSet: false, version: w.version } }
  w.version += 1
  w.store[e.key] = e.value
  w.kept.push(e.value as Record<string, { input: number }>)
  return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: w.version } }
}

/** A transcript row with the time it was written. */
const written = (row: string, ms: number): string => `${JSON.stringify({ ...(JSON.parse(row) as object), timestamp: new Date(ms).toISOString() })}\n`

/** A file's text, or the range of it that was asked for; a file that is gone, or what `tailFail` gained, cannot be read. */
function readOf(w: World, e: { path: string; offset?: number; length?: number }) {
  const { path, offset = 0, length = Infinity } = e
  const text = w.files.get(path)
  if (text === undefined || path === w.ended || (path === w.tailFail && offset > 0)) throw new Error('ENOENT')
  return { value: text.slice(offset, offset + length) }
}

function world(on: On, store: Record<string, unknown> = {}): World {
  const w: World = { sid: SID, dir: DIR, live: [], killDown: false, killHeld: null, killRuns: 0, ended: null, storeDown: false, version: 0, onGet: null, onExists: null, tailFail: null, stepUsage: null, onStep: null, git: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: CLEAN, stderr: '' }, gitRuns: 0, locks: [], percent: 12, usageDown: false, settings: {}, files: new Map(), store: { ...store }, kept: [], statuses: [], logs: [], bar: { open: false, lines: [], stream: [], held: null }, clock: mock.clock(on, { now: T0 }) }
  mock.env(on, { HOME: '/Users/u' })
  on('store.get', async (_, e) => {
    const value = w.store[e.key]
    const { version } = w
    await w.onGet?.()
    return e.isVersioned === true ? { value, version } : { value }
  })
  on('store.set', (_, e) => keep(w, e))
  on('store.delete', (_, e) => { delete w.store[e.key]; return { value: undefined } })
  on('fs.exists', async (_, e) => {
    await w.onExists?.(e.path)
    return { value: (w.files.has(e.path) && e.path !== w.ended) || [...w.files.keys()].some(k => k.startsWith(`${e.path}/`)) }
  })
  on('fs.list', (_, e) => ({ value: listOf(w, e.path) }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: w.files.get(e.path)?.length ?? 0, mtimeMs: 1, isLink: false } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work' }))
  on('session.id', () => ({ value: w.sid }))
  on('session.info', () => ({ value: { transcriptPath: `${w.dir}/${w.sid}.jsonl` } }))
  // /clear, resume and fork arrive here; the body passes, the mod's own hook acts.
  on('classic.SessionStart', () => ({}))
  on('session.version', () => ({ value: { version: '2.1.282', base: '2.1.282' } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => {
    if (w.usageDown) throw new Error('usage down')
    return { value: { startedAt: 0, context: { window: 1_000_000, tokens: w.percent === undefined ? undefined : w.percent * 10_000, percent: w.percent }, rateLimits: [], cost: { usd: 0.5 } } }
  })
  on('fs.read', (_, e) => readOf(w, e))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'kill' && e.argv[1] === '-0') return killRun(w, e.argv)
    if (e.argv.join(' ') !== 'git status --porcelain=v2 --branch') throw new Error(`unexpected ${e.argv.join(' ')}`)
    return gitRun(w, e.init?.env)
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('settings.read', () => ({ value: w.settings }))
  on('ui.status', (_, e) => { w.statuses.push(e.text); return { value: undefined } })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('turn.step', async function* (_, e) {
    await w.onStep?.()
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: w.stepUsage }
  })
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)
  // Measured: a fork of 16 input tokens and a haiku completion of 14.
  on('model.fork', () => ({ value: { isAnswered: true, text: 'ok', usage: { input_tokens: 16, output_tokens: 4, cache_read_input_tokens: 74_105, cache_creation_input_tokens: 6845 } } }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'ok', usage: { input_tokens: 14, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }))
  on('session.compact', (_, e) => (e.trigger === 'plugin' ? { skip: 'off' } : { messages: [SUMMARY], usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }))
  return w
}

/** The transcript lines that say a failure, without the reading's own lines a closed sidebar sends there. */
const failures = (w: World): string[] => w.logs.filter(l => !l.startsWith('ctx '))

/** Answers `$.sidebar.set`; only a test that loads the sidebar plugin may seat it. */
function seatSidebar(on: On, w: World): void {
  on('sidebar.set', async (_, e) => {
    const s = e as unknown as { lines: Line[]; until: string }
    if (s.until === 'stream') await w.bar.held
    if (w.bar.open && s.until === 'stream') w.bar.stream.push(...s.lines.map(l => l.text))
    else if (w.bar.open) w.bar.lines.push(s.lines)
    return { value: w.bar.open }
  })
}

/** Starts the session and lets the transcript reading, which runs from a timer, finish. */
async function started($: Engine, w: World, isInteractive = false): Promise<void> {
  await $.session.start({ surface: null, isInteractive, cwd: '/work' })
  await w.clock.advance(0)
}

/** Ends a turn and lets the redraw, which runs from a timer, finish. */
async function ended($: Engine, w: World, agentId?: string): Promise<void> {
  await $.turn.complete(turn(agentId))
  await w.clock.advance(0)
}

async function step($: Engine, effort?: 'low' | 'high', agentId?: string): Promise<void> {
  const stream = $.turn.step({ turnId: `s${++turns}`, index: 0, model: 'claude-opus-5-5', messageCount: 1, ...(effort === undefined ? {} : { effort }), ...(agentId === undefined ? {} : { agentId }) })
  for await (const chunk of stream) void chunk
}

/** One turn of a loop with one request that costs what `usage()` says. */
async function asked($: Engine, w: World, agentId?: string, effort?: 'low' | 'high'): Promise<void> {
  w.stepUsage = usage()
  await step($, effort, agentId)
  w.stepUsage = null
  await $.turn.complete(turn(agentId))
}

describe('session-watch', () => {
  test('while no sidebar takes it, a transcript line is written when the context colour or the git state changes', async ($, on) => {
    const w = world(on)
    await started($, w)
    expect(w.logs).toEqual(['ctx 12% · 120k / 1.0M · $0.50 · main'])
    // The fill drifts inside the same colour: no new line.
    w.percent = 30
    await ended($, w)
    expect(w.logs).toHaveLength(1)
    w.git = { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: DIRTY, stderr: '' }
    await ended($, w)
    w.percent = 60
    await ended($, w)
    expect(w.logs).toEqual(['ctx 12% · 120k / 1.0M · $0.50 · main', 'ctx 30% · 300k / 1.0M · $0.50 · main*', 'ctx 60% · 600k / 1.0M · $0.50 · main*'])
    // The cache hit's colour flips many times an hour in a real session, so it writes no line of its own.
    w.stepUsage = { input_tokens: 9000, output_tokens: 9, cache_read_input_tokens: 0, cache_creation_input_tokens: 9, model: 'claude-opus-5-5' }
    await step($, 'high')
    await ended($, w)
    expect(w.logs).toHaveLength(3)
    expect(w.statuses).toEqual([])
  })

  withSidebar('an open sidebar takes the section, and nothing goes to the transcript or the status line', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    await started($, w)
    await asked($, w, undefined, 'high')
    await ended($, w)
    expect(w.bar.lines.at(-1)).toEqual([
      { text: 'ctx 12% · 120k / 1.0M · CR 8k · CW 500 · CH 84%', parts: [{ text: 'ctx ' }, { text: '12%', kind: 'ok' }, { text: ' · 120k / 1.0M' }, { text: ' · CR 8k · CW 500' }, { text: ' · CH ' }, { text: '84%', kind: 'warn' }] },
      { text: 'tokens T 10k · I 1k · O 500 · TH 0 · CR 8k · CW 500 · CH 84%', parts: [{ text: 'tokens T 10k · I 1k · O 500 · TH 0 · CR 8k · CW 500' }, { text: ' · CH ' }, { text: '84%', kind: 'warn' }] },
      { text: 'cost $0.50' },
      {
        text: 'model opus-5-5 · effort high',
        parts: [{ text: 'model ' }, { text: 'opus-5-5', kind: 'error' }, { text: ' · ' }, { text: 'effort ' }, { text: 'high', kind: 'warn' }],
      },
      { text: 'Claude Code 2.1.282' },
      { text: 'main · clean · ↑0 ↓0', parts: [{ text: 'main · ' }, { text: 'clean', kind: 'ok' }, { text: ' · ' }, { text: '↑0', kind: 'dim' }, { text: ' ' }, { text: '↓0', kind: 'dim' }] },
    ])
    expect(w.statuses).toEqual([])
    expect(w.logs).toEqual([])
  })

  withSidebar('the ctx line carries the last main-loop request, the window it holds now', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    await started($, w)
    w.stepUsage = { input_tokens: 2, output_tokens: 300, cache_read_input_tokens: 450_000, cache_creation_input_tokens: 3000, model: 'claude-opus-5-5' }
    await step($)
    // A subagent's request holds a window of its own, so it leaves the line as it was.
    w.stepUsage = { input_tokens: 9, output_tokens: 9, cache_read_input_tokens: 0, cache_creation_input_tokens: 9, model: 'claude-haiku-4-5' }
    await step($, undefined, 'a1')
    await ended($, w)
    expect(w.bar.lines.at(-1)?.[0]).toEqual({
      text: 'ctx 12% · 120k / 1.0M · CR 450k · CW 3k · CH 99%',
      parts: [{ text: 'ctx ' }, { text: '12%', kind: 'ok' }, { text: ' · 120k / 1.0M' }, { text: ' · CR 450k · CW 3k' }, { text: ' · CH ' }, { text: '99%', kind: 'ok' }],
    })
  })

  test('every loop\'s requests add to the totals, which the store keeps for a reloaded module', async ($, on) => {
    const w = world(on, { totals: { [SID]: { input: 5, output: 5, cacheRead: 5, cacheWrite: 5, thinking: 0 } } })
    await started($, w)
    await asked($, w, 'agent-1')
    await asked($, w)
    expect(w.store.totals).toEqual({ [SID]: { input: 2005, output: 1005, cacheRead: 16005, cacheWrite: 1005, thinking: 0 } })
    expect((await $.command.run(run)).text?.split('\n')[1]).toBe('tokens T 20k · I 2k · O 1k · TH 0 · CR 16k · CW 1k · CH 84%')
  })

  test('a session with no kept totals reads them from its transcripts, each response once, and counts later requests on top', async ($, on) => {
    const w = world(on)
    // One response written as two content-block rows, a second response, a row of another kind, and a subagent's response.
    w.files.set(MAIN, [response('msg_1', 3, 40), response('msg_1', 3, 40), response('msg_2', 2, 60), JSON.stringify({ type: 'user', message: { content: 'hi' } })].join('\n') + '\n')
    w.files.set(SUB, `${response(undefined, 7, 7)}\n`)
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    expect((await $.command.run(run)).text?.split('\n')[1]).toBe('tokens: reading the transcripts')
    // A request that ends while the transcripts are read counts on top of them, and so does what it wrote after the reading began.
    w.files.set(MAIN, `${w.files.get(MAIN) ?? ''}${response('msg_3', 1000, 1000)}\n`)
    await asked($, w)
    expect(w.store.totals).toBeUndefined()
    await w.clock.advance(0)
    expect(w.store.totals).toEqual({ [SID]: { input: 1012, output: 607, cacheRead: 8300, cacheWrite: 530, thinking: 0 } })
    expect(failures(w)).toEqual([])
  })

  test('a session whose start directory is too long for its folder name reads the transcript the engine names', async ($, on) => {
    const w = world(on)
    w.dir = '/Users/u/.claude/projects/-work-cut-short-abgqhj'
    w.files.set(`${w.dir}/${SID}.jsonl`, `${response('msg_1', 3, 40)}\n`)
    w.files.set(`${w.dir}/${SID}/subagents/agent-a1.jsonl`, `${response('sub_1', 7, 7)}\n`)
    await started($, w)
    expect(w.store.totals).toEqual({ [SID]: { input: 10, output: 47, cacheRead: 200, cacheWrite: 20, thinking: 0 } })
  })

  test('a workflow\'s subagents, whose transcripts lie a directory deeper, count too', async ($, on) => {
    const w = world(on)
    w.files.set(MAIN, `${response('msg_1', 3, 40)}\n`)
    w.files.set(`${DIR}/${SID}/subagents/workflows/wf_1/agent-b1.jsonl`, `${response('sub_1', 7, 7)}\n`)
    await started($, w)
    expect(w.store.totals).toEqual({ [SID]: { input: 10, output: 47, cacheRead: 200, cacheWrite: 20, thinking: 0 } })
  })

  withSidebar('the thinking tokens come from the transcripts: the reading, what they gain after it, a response straddling two reads once', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    w.files.set(MAIN, `${response('msg_1', 1, 50, 30)}\n`)
    w.files.set(SUB, `${response('sub_1', 1, 20, 5)}\n`)
    await started($, w)
    // The main loop answers: its response lands in the transcript in two rows, the second after the step.
    w.files.set(MAIN, `${w.files.get(MAIN) ?? ''}${response('msg_2', 1, 40, 10)}\n`)
    w.stepUsage = { input_tokens: 1, output_tokens: 40, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, model: 'claude-opus-5-5' }
    await step($)
    w.files.set(MAIN, `${w.files.get(MAIN) ?? ''}${response('msg_2', 1, 45, 12)}\n`)
    // A subagent thought too, in its own transcript.
    w.files.set(SUB, `${w.files.get(SUB) ?? ''}${response('sub_2', 1, 9, 4)}\n`)
    await ended($, w)
    const [ctx, tokens] = w.bar.lines.at(-1) ?? []
    // The totals: 30 + 5 read, then 12 (msg_2's last row) + 4. The ctx line holds the window's cache split alone.
    expect(ctx?.text).toBe('ctx 12% · 120k / 1.0M · CR 100 · CW 10 · CH 90%')
    expect(tokens?.text).toContain('· TH 51 ·')
    expect(w.logs).toEqual([])
  })

  withSidebar('the other live sessions stand above the git line, a crashed one left out', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    const reg = '/Users/u/.claude/sessions'
    w.files.set(`${reg}/100.json`, JSON.stringify({ pid: 100, sessionId: SID, status: 'busy', cwd: '/work' }))
    w.files.set(`${reg}/200.json`, JSON.stringify({ pid: 200, sessionId: 's-2', status: 'busy', name: 'cors-fix', cwd: '/x/sso' }))
    w.files.set(`${reg}/300.json`, JSON.stringify({ pid: 300, sessionId: 's-3', status: 'idle', cwd: '/x/lankeeper' }))
    w.files.set(`${reg}/400.json`, JSON.stringify({ pid: 400, sessionId: 's-4', status: 'busy', cwd: '/x/gone' }))
    w.files.set(`${reg}/300.abc.key`, 'secret')
    w.live = [100, 200, 300]
    await started($, w)
    const lines = w.bar.lines.at(-1) ?? []
    expect(lines.at(-3)).toEqual({ text: 'sessions: 2 others · 1 busy · 1 idle', parts: [{ text: 'sessions: 2 others' }, { text: ' · ' }, { text: '1 busy', kind: 'warn' }, { text: ' · 1 idle', kind: 'dim' }] })
    expect(lines.at(-2)).toEqual({ text: '  cors-fix', kind: 'dim' })
  })

  withSidebar('a check of their pids that does not finish costs the sessions line alone: the section is still drawn with the last list, and the cause is said once, in the open sidebar', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    const reg = '/Users/u/.claude/sessions'
    w.files.set(`${reg}/100.json`, JSON.stringify({ pid: 100, sessionId: SID, status: 'busy', cwd: '/work' }))
    w.files.set(`${reg}/200.json`, JSON.stringify({ pid: 200, sessionId: 's-2', status: 'busy', name: 'cors-fix', cwd: '/x/sso' }))
    w.live = [100, 200]
    await started($, w)
    const drawn = w.bar.lines.length
    w.killDown = true
    w.percent = 40
    await ended($, w)
    await ended($, w)
    const lines = w.bar.lines.at(-1) ?? []
    expect(w.bar.lines.length).toBeGreaterThan(drawn)
    expect(lines[0]?.text).toContain('ctx 40%')
    expect(lines.at(-2)).toEqual({ text: '  cors-fix', kind: 'dim' })
    expect(w.bar.stream).toEqual(['the other sessions were not read, the last list stays: $.process.run: still running after 10000ms'])
    expect(w.logs).toEqual([])
  })

  test('a session that ends while the registry is read is left out, and the rest is still shown', async ($, on) => {
    const w = world(on)
    const reg = '/Users/u/.claude/sessions'
    w.files.set(`${reg}/200.json`, JSON.stringify({ pid: 200, sessionId: 's-2', status: 'busy', name: 'cors-fix', cwd: '/x/sso' }))
    w.files.set(`${reg}/300.json`, JSON.stringify({ pid: 300, sessionId: 's-3', status: 'busy', name: 'gone', cwd: '/x/gone' }))
    w.live = [200]
    w.ended = `${reg}/300.json`
    await started($, w)
    expect(failures(w)).toEqual([])
    expect((await $.command.run(run)).text?.split('\n')).toContain('sessions: 1 other · 1 busy')
  })

  test('a check of the other sessions that hangs holds back no git command and no turn end, and the timer starts no second one beside it', async ($, on) => {
    const w = world(on)
    w.files.set('/Users/u/.claude/sessions/200.json', JSON.stringify({ pid: 200, sessionId: 's-2', status: 'busy', name: 'cors-fix', cwd: '/x/sso' }))
    w.live = [200]
    await started($, w, true)
    let answer = (): void => undefined
    w.killHeld = new Promise(resolve => { answer = resolve })
    const before = w.killRuns
    await $.tool.call({ tool: 'Bash', command: 'git checkout -b x' } as never)
    await $.turn.complete(turn())
    await w.clock.advance(30_000)
    expect(w.killRuns).toBe(before + 1)
    w.killHeld = null
    w.percent = 60
    answer()
    await w.clock.advance(0)
    // What was asked while it hung is read once more, so the last state is the one shown.
    expect(w.killRuns).toBe(before + 2)
    expect(w.logs.at(-1)).toContain('ctx 60%')
  })

  test('a check of the other sessions that hangs now and then, and answers in between, is said once in a conversation', async ($, on) => {
    const w = world(on)
    const reg = '/Users/u/.claude/sessions'
    w.files.set(`${reg}/200.json`, JSON.stringify({ pid: 200, sessionId: 's-2', status: 'busy', name: 'cors-fix', cwd: '/x/sso' }))
    w.live = [200]
    await started($, w)
    for (const down of [true, false, true, false, true]) {
      w.killDown = down
      await ended($, w)
    }
    expect(failures(w).filter(l => l.startsWith('the other sessions were not read'))).toHaveLength(1)
  })

  test('kept totals stand without a reading of the transcripts; another session keeps its own, and a value missing a count reads as none', async ($, on) => {
    // The kept counts hold plugin model calls no transcript records, so they stand.
    const kept = { input: 500_000, output: 700, cacheRead: 9000, cacheWrite: 800, thinking: 30 }
    const other = { input: 9, output: 9, cacheRead: 9, cacheWrite: 9, thinking: 1 }
    const w = world(on, { totals: { other, broken: { input: 9, output: 9, cacheRead: 9, cacheWrite: 9 }, [SID]: kept } })
    w.files.set(MAIN, `${response('msg_1', 3, 40, 25)}\n`)
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    await w.clock.advance(0)
    await asked($, w)
    expect(w.store.totals).toEqual({ other, [SID]: { input: 501_000, output: 1200, cacheRead: 17_000, cacheWrite: 1300, thinking: 30 } })
    expect(failures(w)).toEqual([])
  })

  test('a transcript that cannot be read leaves the totals counted from the load, and says why once', async ($, on) => {
    const w = world(on)
    w.files.set(MAIN, `${response('msg_1', 3, 40)}\n`)
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    w.files.delete(MAIN)
    await w.clock.advance(0)
    expect(failures(w)).toEqual([`the token totals count from the module's load, because the transcripts were not read: no implementation for fs.read`])
    expect(w.store.totals).toEqual({ [SID]: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 } })
  })

  test('a plugin\'s fork and completion and a compaction\'s summary count, which no transcript records', { plugins: [CALLER] }, async ($, on) => {
    const w = world(on)
    await started($, w)
    await $.command.run({ ...run, command: 'caller' })
    await $.session.compact({ trigger: 'manual', messages: [SUMMARY] })
    // A skipped compaction made no request.
    await $.session.compact({ trigger: 'plugin', messages: [SUMMARY] })
    expect(w.store.totals).toEqual({ [SID]: { input: 130, output: 58, cacheRead: 74_105, cacheWrite: 6845, thinking: 0 } })
    // Each counted call redraws from a timer, so the caller does not wait for git; the skipped one does not.
    const before = w.gitRuns
    await w.clock.advance(0)
    expect(w.gitRuns).toBe(before + 3)
    expect((await $.command.run(run)).text?.split('\n')[1]).toBe('tokens T 81k · I 130 · O 58 · TH 0 · CR 74k · CW 7k · CH 91%')
  })

  test('before the first request the effort comes from the transcript\'s last response, else from the settings', async ($, on) => {
    const w = world(on)
    w.settings = { effortLevel: 'low' }
    w.files.set(MAIN, [JSON.stringify({ type: 'assistant', effort: 'medium', message: { role: 'assistant' } }), JSON.stringify({ type: 'assistant', effort: 'xhigh', message: { role: 'assistant' } }), JSON.stringify({ type: 'user', effort: 'max' }), ''].join('\n'))
    await started($, w)
    expect((await $.command.run(run)).text?.split('\n')[3]).toBe('model opus-5-5 · effort xhigh')
    await step($, 'high')
    expect((await $.command.run(run)).text?.split('\n')[3]).toBe('model opus-5-5 · effort high')
  })

  test('a reloaded session shows the last response\'s cache split on the ctx line before its next request', async ($, on) => {
    const w = world(on)
    w.files.set(MAIN, `${response('m1', 5, 7)}\n`)
    await started($, w)
    expect((await $.command.run(run)).text?.split('\n')[0]).toBe('ctx 12% · 120k / 1.0M · CR 100 · CW 10 · CH 86%')
  })

  test('a response further back than the first tail read is found by a longer one', async ($, on) => {
    const w = world(on)
    w.files.set(MAIN, `${response('m1', 5, 7)}\n${JSON.stringify({ type: 'attachment', text: 'x'.repeat(300_000) })}\n`)
    await started($, w)
    expect((await $.command.run(run)).text?.split('\n')[0]).toBe('ctx 12% · 120k / 1.0M · CR 100 · CW 10 · CH 86%')
  })

  // Measured: a /resume appends an assistant line of the engine's own, `No response requested.`, with zero usage.
  test('a line the engine wrote in the model\'s place is no response, so the real one before it is shown', async ($, on) => {
    const w = world(on)
    const real = JSON.stringify({ ...(JSON.parse(response('m1', 5, 7)) as object), effort: 'xhigh' })
    const zeros = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    const synthetic = JSON.stringify({ type: 'assistant', message: { id: 's1', role: 'assistant', model: '<synthetic>', usage: zeros } })
    w.files.set(MAIN, `${real}\n${JSON.stringify({ type: 'attachment', text: 'x'.repeat(300_000) })}\n${synthetic}\n`)
    await started($, w)
    const lines = (await $.command.run(run)).text?.split('\n')
    expect([lines?.[0], lines?.[3]]).toEqual(['ctx 12% · 120k / 1.0M · CR 100 · CW 10 · CH 86%', 'model opus-5-5 · effort xhigh'])
  })

  test('a new session with no transcript line shows the settings\' effort level until its first request', async ($, on) => {
    const w = world(on)
    w.settings = { effortLevel: 'low' }
    await started($, w)
    expect((await $.command.run(run)).text?.split('\n')[3]).toBe('model opus-5-5 · effort low')
  })

  test('the effort setting is the main loop\'s last request, not a subagent\'s', async ($, on) => {
    const w = world(on)
    await started($, w)
    expect((await $.command.run(run)).text?.split('\n')[3]).toBe('model opus-5-5 · effort: not read yet')
    await step($, 'high')
    await step($, 'low', 'agent-1')
    expect((await $.command.run(run)).text?.split('\n')[3]).toBe('model opus-5-5 · effort high')
    await step($)
    expect((await $.command.run(run)).text?.split('\n')[3]).toBe('model opus-5-5 · no effort setting')
  })

  test('a git command, a subagent\'s turn end and the timer: git is read again only where it may have moved', async ($, on) => {
    const w = world(on)
    await started($, w, true)
    const afterStart = w.gitRuns
    await ended($, w, 'agent-1')
    expect(w.gitRuns).toBe(afterStart)
    await $.tool.call({ tool: 'Bash', command: 'ls -la' } as never)
    await w.clock.advance(0)
    expect(w.gitRuns).toBe(afterStart)
    await $.tool.call({ tool: 'Bash', command: 'git checkout -b x' } as never)
    await w.clock.advance(0)
    expect(w.gitRuns).toBe(afterStart + 1)
    await w.clock.advance(10_000)
    expect(w.gitRuns).toBe(afterStart + 2)
  })

  test('git is read without the optional index lock, which would make a git add or a commit beside it fail', async ($, on) => {
    const w = world(on)
    await started($, w)
    expect([...new Set(w.locks)]).toEqual(['0'])
  })

  test('a directory outside git reads as no repository in every locale, and a failed read is said once, not thrown', async ($, on) => {
    const w = world(on)
    w.git = { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' }
    await started($, w)
    expect((await $.command.run(run)).text?.split('\n').at(-1)).toBe('git: this folder is not a git repository')
    w.usageDown = true
    await ended($, w)
    await ended($, w)
    // The test engine reports a world hook that throws as a missing implementation.
    expect(failures(w)).toEqual(['cannot read the session: no implementation for session.usage'])
  })

  test('a thinking read that keeps failing is said once across turns, not once a turn', async ($, on) => {
    const w = world(on)
    w.files.set(MAIN, `${response('msg_1', 1, 50, 30)}\n`)
    await started($, w)
    // The transcript grows each turn, but its tail cannot be read.
    w.tailFail = MAIN
    w.files.set(MAIN, `${w.files.get(MAIN) ?? ''}${response('msg_2', 1, 40, 10)}\n`)
    await ended($, w)
    w.files.set(MAIN, `${w.files.get(MAIN) ?? ''}${response('msg_3', 1, 40, 10)}\n`)
    await ended($, w)
    expect(failures(w).filter(l => l.startsWith('the thinking tokens were not read'))).toHaveLength(1)
  })

  withSidebar('the thinking of a response whose row is written after its turn ended is shown a second later, not a turn later', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    await started($, w)
    await ended($, w)
    w.files.set(MAIN, `${response('msg_1', 2, 90, 87)}\n`)
    await w.clock.advance(1000)
    expect((w.bar.lines.at(-1) ?? [])[1]?.text).toContain('· TH 87 ·')
    expect(w.store.totals).toMatchObject({ [SID]: { thinking: 87 } })
  })

  withSidebar('a transcript whose tail fails keeps the thinking the ones read before it gained', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    w.files.set(MAIN, `${response('msg_1', 1, 50, 30)}\n`)
    w.files.set(SUB, `${response('sub_1', 1, 20, 5)}\n`)
    await started($, w)
    // The main transcript gains thinking and is read first; the subagent transcript, read after, fails.
    w.tailFail = SUB
    w.files.set(MAIN, `${w.files.get(MAIN) ?? ''}${response('msg_2', 1, 40, 12)}\n`)
    w.files.set(SUB, `${w.files.get(SUB) ?? ''}${response('sub_2', 1, 9, 4)}\n`)
    await ended($, w)
    const tokens = (w.bar.lines.at(-1) ?? [])[1]
    // Seed 30 + 5, plus the main transcript's gained 12; the subagent's 4 is lost to its failed read.
    expect(tokens?.text).toContain('· TH 47 ·')
  })

  test('a /clear re-keys the session: the own registry file is not another session, and later requests land under the new id', async ($, on) => {
    const w = world(on)
    const reg = '/Users/u/.claude/sessions'
    w.files.set(`${reg}/100.json`, JSON.stringify({ pid: 100, sessionId: SID, status: 'busy', cwd: '/work' }))
    w.live = [100]
    await started($, w)
    await asked($, w)
    expect(w.store.totals).toMatchObject({ [SID]: { input: 1000 } })
    // /clear begins a new conversation; Claude Code gives it a new id and rewrites the registry file to it.
    w.sid = 's-new'
    w.files.set(`${reg}/100.json`, JSON.stringify({ pid: 100, sessionId: 's-new', status: 'busy', cwd: '/work' }))
    await $.classic.SessionStart(begins('clear', 's-new'))
    await w.clock.advance(0)
    // The command lists no other session: the own file now carries this session's new id.
    const lines = (await $.command.run(run)).text?.split('\n') ?? []
    expect(lines.some(l => l.startsWith('sessions'))).toBe(false)
    // A request after the clear lands under the new id; the old id's totals stay.
    await asked($, w)
    expect(w.store.totals).toMatchObject({ 's-new': { input: 1000 }, [SID]: { input: 1000 } })
  })

  test('a subagent that goes on over a /clear counts each request in the conversation it ended in, as /cost does', async ($, on) => {
    const w = world(on)
    await started($, w)
    await asked($, w, 'a1')
    await $.classic.SessionStart(begins('clear', 's-new'))
    await w.clock.advance(0)
    await asked($, w, 'a1')
    // The turn's own usage sums both requests.
    await $.turn.complete({ ...turn('a1'), usage: usage({ input_tokens: 2000 }) })
    expect(w.store.totals).toMatchObject({ [SID]: { input: 1000 }, 's-new': { input: 1000 } })
  })

  test('a main-loop request that ends after a /clear does not set the new conversation\'s context split', async ($, on) => {
    const w = world(on)
    await started($, w)
    w.stepUsage = usage()
    const stream = $.turn.step({ turnId: 'late', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
    w.onStep = async () => { await $.classic.SessionStart(begins('clear', 's-new')) }
    for await (const chunk of stream) void chunk
    expect((await $.command.run(run)).text?.split('\n')[0]).toBe('ctx 12% · 120k / 1.0M')
  })

  test('a request neither reads nor writes the store; the end of its turn keeps what it cost', async ($, on) => {
    const w = world(on)
    await started($, w)
    let reads = 0
    w.onGet = () => {
      reads += 1
      return Promise.resolve()
    }
    const writes = w.kept.length
    w.stepUsage = usage()
    await step($)
    expect([reads, w.kept.length - writes]).toEqual([0, 0])
    await $.turn.complete(turn())
    expect(w.store.totals).toMatchObject({ [SID]: { input: 1000 } })
  })

  test('totals another window keeps at the same moment stay in the store', async ($, on) => {
    const w = world(on)
    await started($, w)
    const other = { input: 7, output: 7, cacheRead: 7, cacheWrite: 7, thinking: 7 }
    w.onGet = async () => {
      w.onGet = null
      keep(w, { key: 'totals', value: { ...(w.store.totals as object), other } })
      return Promise.resolve()
    }
    await asked($, w)
    expect(w.store.totals).toMatchObject({ other, [SID]: { input: 1000 } })
  })

  test('a store that fails is said once, and the request keeps its answer', async ($, on) => {
    const w = world(on)
    await started($, w)
    w.storeDown = true
    await asked($, w)
    await asked($, w)
    expect(failures(w)).toEqual(['the token totals were not kept: no implementation for store.set'])
    expect((await $.command.run(run)).text?.split('\n')[1]).toContain('I 2k')
  })

  test('a subagent\'s request that ends while a /clear is taken over adds nothing of the old conversation to the new one', async ($, on) => {
    const w = world(on)
    await started($, w)
    await asked($, w)
    // The first read keeps the old conversation's totals; the second one looks for the new one's.
    let reads = 0
    w.onGet = async () => {
      reads += 1
      if (reads === 2) await asked($, w, 'a1')
    }
    await $.classic.SessionStart(begins('clear', 's-new'))
    w.onGet = null
    await w.clock.advance(0)
    expect(w.store.totals).toMatchObject({ [SID]: { input: 1000 }, 's-new': { input: 1000 } })
  })

  test('a draw that runs while a /clear is taken over takes no thinking of the old conversation from the new one', async ($, on) => {
    const w = world(on)
    await started($, w)
    w.files.set(MAIN, `${response('msg_1', 2, 90, 87)}\n`)
    await $.command.run(run)
    let looks = 0
    const gate = { enter: () => {}, open: () => {} }
    const entered = new Promise<void>(r => { gate.enter = r })
    const opened = new Promise<void>(r => { gate.open = r })
    let drawn: Promise<unknown> = Promise.resolve()
    w.onExists = async path => {
      if (path !== `${DIR}/s-new.jsonl`) return
      looks += 1
      if (looks === 1) {
        drawn = $.command.run(run)
        await Promise.race([entered, drawn])
      } else if (looks === 2) {
        gate.enter()
        await opened
      }
    }
    await $.classic.SessionStart(begins('clear', 's-new'))
    gate.open()
    await drawn
    w.onExists = null
    await w.clock.advance(0)
    expect((await $.command.run(run)).text?.split('\n')[1]).toContain('· TH 0 ·')
  })

  test('a /branch counts from zero, as its cost does, without the responses its transcript begins with', async ($, on) => {
    const w = world(on)
    await started($, w)
    const copied = written(response('msg_1', 100, 200, 30), T0 - 60_000)
    w.files.set(`${DIR}/s-new.jsonl`, copied)
    await $.classic.SessionStart(begins('fork', 's-new'))
    await w.clock.advance(1000)
    expect(w.store.totals).toMatchObject({ 's-new': { input: 0, output: 0, thinking: 0 } })
    await asked($, w)
    w.files.set(`${DIR}/s-new.jsonl`, copied + written(response('msg_2', 1000, 500, 12), T0 + 2000))
    await ended($, w)
    expect(w.store.totals).toMatchObject({ 's-new': { input: 1000, output: 500, thinking: 12 } })
  })

  test('a resumed branch whose totals left the store reads only its own responses', async ($, on) => {
    const w = world(on)
    const copied = JSON.stringify({ ...(JSON.parse(response('msg_1', 100, 200, 30)) as object), forkedFrom: { sessionId: 's-parent', messageUuid: 'u-1' } })
    w.files.set(MAIN, `${copied}\n${response('msg_2', 3, 40, 12)}\n`)
    await started($, w)
    expect(w.store.totals).toMatchObject({ [SID]: { input: 3, output: 40, thinking: 12 } })
  })

  test('a --fork-session start, whose transcript is written at its first request, counts no thinking of its parent', async ($, on) => {
    const w = world(on)
    await started($, w)
    await asked($, w)
    w.files.set(MAIN, written(response('msg_1', 100, 200, 30), T0 - 60_000) + written(response('msg_2', 1000, 500, 12), T0 + 2000))
    await ended($, w)
    expect(w.store.totals).toMatchObject({ [SID]: { input: 1000, output: 500, thinking: 12 } })
  })

  test('a /branch writes its first line once the new transcript is on the screen, not into the one it replaces', async ($, on) => {
    const w = world(on)
    await started($, w)
    w.files.set(`${DIR}/s-new.jsonl`, `${response('msg_1', 100, 200)}\n`)
    const before = w.logs.length
    await $.classic.SessionStart(begins('fork', 's-new'))
    await w.clock.advance(0)
    expect(w.logs).toHaveLength(before)
    await w.clock.advance(1000)
    expect(w.logs.slice(before)).toEqual(['ctx 12% · 120k / 1.0M · $0.50 · CR 100 · CW 10 · CH 47% · main'])
  })

  test('a failure right after a resume is said once the new transcript is on the screen', async ($, on) => {
    const w = world(on)
    await started($, w)
    w.files.set('/Users/u/.claude/sessions/200.json', JSON.stringify({ pid: 200, sessionId: 's-2', status: 'busy', name: 'cors-fix', cwd: '/x/sso' }))
    w.killDown = true
    await $.classic.SessionStart(begins('resume', 's-new'))
    await w.clock.advance(0)
    expect(failures(w)).toEqual([])
    await w.clock.advance(1000)
    expect(failures(w)).toEqual(['the other sessions were not read, the last list stays: $.process.run: still running after 10000ms'])
  })

  withSidebar('a /clear while a failed reading says so stores no totals for the new conversation before they are read', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    w.files.set(MAIN, `${response('msg_1', 3, 40)}\n`)
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    w.files.delete(MAIN)
    let release = (): void => undefined
    w.bar.held = new Promise(resolve => { release = resolve })
    await w.clock.advance(0)
    w.files.set(`${DIR}/s-new.jsonl`, `${response('msg_1', 100, 200)}\n`)
    await $.classic.SessionStart(begins('clear', 's-new'))
    w.bar.held = null
    release()
    await w.clock.advance(0)
    expect(w.kept.map(t => t['s-new']?.input).filter(n => n !== undefined)).toEqual([100])
  })

  test('the startup classic event does not seed before session.start has set the root', async ($, on) => {
    const w = world(on)
    w.files.set(MAIN, `${response('msg_1', 100, 200)}\n`)
    // On a startup the classic event can arrive before session.start; seeding then would read from an unset
    // root and pin the totals at zero, so it waits for the start.
    await $.classic.SessionStart(begins('startup', SID))
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    await w.clock.advance(0)
    expect(w.store.totals).toEqual({ [SID]: { input: 100, output: 200, cacheRead: 100, cacheWrite: 10, thinking: 0 } })
  })

  test('a /clear during the transcript reading adds the old conversation\'s tokens to nothing', async ($, on) => {
    const w = world(on)
    w.files.set(MAIN, `${response('msg_1', 500, 700)}\n`)
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    // Before the reading's timer runs, a /clear begins a new conversation.
    w.sid = 's-new'
    await $.classic.SessionStart(begins('clear', 's-new'))
    await w.clock.advance(0)
    await asked($, w)
    const totals = w.store.totals as Record<string, { input: number }>
    // The request's 1000 alone, not the old transcript's 500 leaked into the new id (AGENTS.md rule 3).
    expect(totals['s-new']?.input).toBe(1000)
  })
})
