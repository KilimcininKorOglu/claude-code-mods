import { describe, expect, mock, test, tier, type Engine, type MockClock } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

tier('user')

const run = (args: string): CommandRunInput => ({
  command: 'desk-notify', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/**
 * The host beneath the mod: what `uname -s` and git answer, how a notification command exits (`throw` when
 * it is missing), every notification argv the mod ran, the lines it logged, and the store every window
 * shares, which a test writes as another window.
 */
type World = {
  uname: string
  commonDir: string
  top: string
  notifyExit: number | 'throw'
  sent: string[][]
  logs: string[]
  clock: MockClock
  store: Map<string, unknown>
  /** The directory the session started in, `START` when unset. */
  root?: string
  /** The shell's directory, which a Bash `cd` moves. */
  cwd?: string
  /** When set, git answers by the directory it is asked from: the deepest of these top levels that holds it. */
  tops?: string[]
  /** What a Stop hook beneath the mod sends the model back to work with. */
  stopBlock?: string
  /** The call that fails at the moment, as one cut at its time limit does. */
  failing?: 'store' | 'uname' | 'git'
  /** What happens while the notification command runs. */
  onNotify?: () => Promise<void>
  /** Whether a hook beneath the mod refuses the question or the plan, so the person never sees it. */
  isRefusing?: boolean
  /** Answers the open question or plan. */
  answer?: () => void
}

const START = '/Users/u/app/sub'

const answer = (exitCode: number, stdout: string, stderr: string) => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })

/** The directory a process runs in: the one it was given, else the shell's. */
const dirOf = (w: World, e: unknown): string => (e as { init?: { cwd?: string } }).init?.cwd ?? w.cwd ?? w.root ?? START

/** What git answers in `dir`: the world's fixed repository, or the deepest of `tops` that holds `dir`. */
function gitAnswer(w: World, rest: readonly string[], dir: string) {
  const asked = rest.includes('--git-common-dir')
  if (w.tops === undefined) return answer(0, `${asked ? w.commonDir : w.top}\n`, '')
  const top = w.tops.filter(t => `${dir}/`.startsWith(`${t}/`)).sort((a, b) => b.length - a.length)[0]
  if (top === undefined) return answer(128, '', 'fatal: not a git repository')
  return answer(0, `${asked ? `${top}/.git` : top}\n`, '')
}

function world(on: On, env: Record<string, string> = {}, store: Record<string, unknown> = {}): World {
  const w: World = { uname: 'Darwin', commonDir: '/Users/u/app/.git', top: '/Users/u/app', notifyExit: 0, sent: [], logs: [], clock: mock.clock(on), store: new Map(Object.entries(store)) }
  on('store.get', (_, e) => (w.failing === 'store' ? { deny: 'timed out' } : { value: w.store.get(e.key) }))
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  mock.env(on, env)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: w.root ?? START }))
  // A Bash `cd` moves the shell's directory; the directory the session started in stays.
  on('session.cwd', () => ({ value: w.cwd ?? w.root ?? START }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('process.run', async (_, e) => {
    const [cmd, ...rest] = e.argv
    if (cmd === w.failing) return { deny: 'timed out' }
    if (cmd === 'uname') return answer(0, `${w.uname}\n`, '')
    if (cmd === 'git') return gitAnswer(w, rest, dirOf(w, e))
    if (w.notifyExit === 'throw') throw new Error(`${cmd}: not found`)
    w.sent.push([...e.argv])
    await w.onNotify?.()
    return answer(w.notifyExit, '', w.notifyExit === 0 ? '' : 'daemon down')
  })
  on('tool.call', { tool: /^(AskUserQuestion|ExitPlanMode)$/ }, async () => {
    if (w.isRefusing === true) return { deny: 'not now' }
    await new Promise<void>(resolve => { w.answer = resolve })
    return { result: 'answered' } as never
  })
  on('classic.Stop', () => (w.stopBlock === undefined ? {} : { block: w.stopBlock }))
  on('classic.StopFailure', () => ({}))
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: START })
}

/** A call that stays open for a second, as one that waits for the person does, and is answered then. */
async function waiting($: Engine, w: World, call: object): Promise<void> {
  const answered = $.tool.call(call as never)
  await w.clock.settle()
  await w.clock.advance(1_000)
  w.answer?.()
  await answered
}

const ask = ($: Engine, w: World) => waiting($, w, { tool: 'AskUserQuestion', questions: [] })
const plan = ($: Engine, w: World) => waiting($, w, { tool: 'ExitPlanMode', plan: 'p' })

describe('desk-notify', () => {
  test('a question, a plan and a turn end each send one notification naming the project', async ($, on) => {
    const w = world(on)
    await started($)
    await ask($, w)
    await plan($, w)
    await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'done' })
    await w.clock.settle()
    expect(w.sent).toEqual([
      ['osascript', '-e', 'display notification "app" with title "Question awaiting your answer" subtitle "Claude Code"'],
      ['osascript', '-e', 'display notification "app" with title "Plan awaiting your approval" subtitle "Claude Code"'],
      ['osascript', '-e', 'display notification "app" with title "Turn finished" subtitle "Claude Code"'],
    ])
  })

  test('a question or a plan that is refused before the person sees it is not announced', async ($, on) => {
    const w = world(on)
    await started($)
    w.isRefusing = true
    await ask($, w)
    await plan($, w)
    await w.clock.advance(5_000)
    expect(w.sent).toEqual([])
  })

  test('a claude -p run waits for nobody, so it sends nothing, runs nothing and writes nothing', async ($, on) => {
    const w = world(on)
    w.uname = 'FreeBSD'
    await $.session.start({ surface: null, isInteractive: false, cwd: START })
    await ask($, w)
    await $.classic.Stop({ stop_hook_active: false })
    await $.classic.StopFailure({ error: 'server_error' } as never)
    await w.clock.settle()
    expect(w.sent).toEqual([])
    expect(w.logs).toEqual([])
    // The status still answers the one who asks for it.
    expect((await $.command.run(run(''))).text).toContain('stop on')
  })

  test('a turn a Stop hook keeps going is announced once, when it ends', async ($, on) => {
    const w = world(on)
    await started($)
    w.stopBlock = 'run the tests first'
    expect(await $.classic.Stop({ stop_hook_active: false })).toEqual({ block: 'run the tests first' })
    await w.clock.settle()
    expect(w.sent).toEqual([])
    w.stopBlock = undefined
    await $.classic.Stop({ stop_hook_active: true })
    await w.clock.settle()
    expect(w.sent).toEqual([['osascript', '-e', 'display notification "app" with title "Turn finished" subtitle "Claude Code"']])
  })

  test('a reload after a cd keeps naming the project the session started in', async ($, on) => {
    const w = world(on)
    const nested = `${START}/vendor/lib`
    w.tops = ['/Users/u/app', nested]
    // A reload runs the session start again at the shell's directory: once a nested repository, once a
    // folder outside any.
    for (const cwd of [nested, '/Users/other']) {
      w.cwd = cwd
      w.sent.length = 0
      await $.session.start({ surface: 'terminal', isInteractive: true, cwd })
      await ask($, w)
      await w.clock.settle()
      expect(w.sent, cwd).toEqual([['osascript', '-e', 'display notification "app" with title "Question awaiting your answer" subtitle "Claude Code"']])
    }
  })

  test('a session started outside any repository keeps its folder name after a cd into one', async ($, on) => {
    const w = world(on)
    w.root = '/Users/u/notes'
    w.tops = ['/Users/u/app']
    w.cwd = '/Users/u/app/src'
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: w.cwd })
    await ask($, w)
    await w.clock.settle()
    expect(w.sent).toEqual([['osascript', '-e', 'display notification "notes" with title "Question awaiting your answer" subtitle "Claude Code"']])
  })

  test('a failed turn names the first line of its error, and a worktree names its primary repository', async ($, on) => {
    const w = world(on)
    w.commonDir = '/Users/u/app/.git/worktrees/fix'
    w.top = '/Users/u/fix'
    await started($)
    await $.classic.StopFailure({ error: 'server_error', error_details: '## API Error: Connection lost mid-response\nretry 10', last_assistant_message: 'half' } as never)
    await w.clock.settle()
    expect(w.sent.at(-1)?.[2]).toBe('display notification "app: API Error: Connection lost mid-response" with title "Turn failed" subtitle "Claude Code"')
  })

  test('each event turns off on its own and the setting is kept in the store', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('ask off'))).text).toBe(
      'notifications on darwin\nask off: a question waits for your answer\nplan on: a plan waits for your approval\nstop on: a turn ended or failed',
    )
    expect((await $.command.run(run('ask maybe'))).text).toBe('expects nothing (the status), or ask, plan or stop followed by on or off')
    await ask($, w)
    await plan($, w)
    await w.clock.settle()
    expect(w.sent.map(a => a[2])).toEqual(['display notification "app" with title "Plan awaiting your approval" subtitle "Claude Code"'])
  })

  test('a stored off holds in the next session', async ($, on) => {
    const w = world(on, {}, { stop: false })
    await started($)
    await $.classic.Stop({ stop_hook_active: false })
    await w.clock.settle()
    expect(w.sent).toEqual([])
    expect((await $.command.run(run(''))).text).toContain('stop off')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    // Every window shares the store: another one turned the question notice off, and this one never ran the command.
    w.store.set('ask', false)
    await ask($, w)
    await w.clock.settle()
    expect(w.sent).toEqual([])
    expect((await $.command.run(run(''))).text).toContain('ask off')
    w.store.set('ask', true)
    await ask($, w)
    await w.clock.settle()
    expect(w.sent.map(a => a[2])).toEqual(['display notification "app" with title "Question awaiting your answer" subtitle "Claude Code"'])
  })

  test('Windows is read from its OS variable and gets a PowerShell toast', async ($, on) => {
    const w = world(on, { OS: 'Windows_NT' })
    await started($)
    await ask($, w)
    await w.clock.settle()
    expect(w.sent[0]?.[0]).toBe('powershell.exe')
    expect(w.sent[0]?.[3]).toBe('-EncodedCommand')
    expect(w.sent[0]?.[4]).toMatch(/^[A-Za-z0-9+/]+=*$/)
  })

  test('on Linux notify-send carries the subtitle in the body', async ($, on) => {
    const w = world(on)
    w.uname = 'Linux'
    await started($)
    await ask($, w)
    await w.clock.settle()
    expect(w.sent).toEqual([['notify-send', 'Question awaiting your answer', 'Claude Code\napp']])
  })

  test('a start whose uname, git or store fails is told once, and the next question is announced', async ($, on) => {
    const w = world(on)
    for (const failing of ['uname', 'git', 'store'] as const) {
      w.failing = failing
      w.logs.length = 0
      w.sent.length = 0
      await started($)
      await ask($, w)
      await w.clock.settle()
      expect(w.logs.filter(line => line.includes('timed out')), failing).toHaveLength(1)
      w.failing = undefined
      w.sent.length = 0
      await ask($, w)
      await w.clock.settle()
      expect(w.sent.map(a => a[2]), failing).toEqual(['display notification "app" with title "Question awaiting your answer" subtitle "Claude Code"'])
      expect((await $.command.run(run(''))).text, failing).toContain('notifications on darwin')
    }
  })

  test('a question is announced with the last settings while the store cannot be read', async ($, on) => {
    const w = world(on, {}, { plan: false })
    await started($)
    w.failing = 'store'
    await ask($, w)
    await plan($, w)
    await w.clock.settle()
    expect(w.sent.map(a => a[2])).toEqual(['display notification "app" with title "Question awaiting your answer" subtitle "Claude Code"'])
  })

  test('with every event off a start runs nothing and writes nothing', async ($, on) => {
    const w = world(on, {}, { ask: false, plan: false, stop: false })
    w.uname = 'FreeBSD'
    await started($)
    await ask($, w)
    await w.clock.settle()
    expect(w.logs).toEqual([])
    expect(w.sent).toEqual([])
  })

  test('a notification that fails after its event was turned off writes nothing', async ($, on) => {
    const w = world(on)
    await started($)
    w.notifyExit = 1
    w.onNotify = async () => { await $.command.run(run('ask off')) }
    await ask($, w)
    await w.clock.settle()
    expect(w.sent).toHaveLength(1)
    expect(w.logs).toEqual([])
  })

  test('a failing notification command is reported once, and a system without one sends nothing', async ($, on) => {
    const w = world(on)
    w.notifyExit = 1
    await started($)
    await ask($, w)
    await ask($, w)
    await w.clock.settle()
    expect(w.logs).toEqual(['osascript exited 1: daemon down'])
    w.uname = 'FreeBSD'
    await started($)
    await ask($, w)
    await w.clock.settle()
    expect(w.logs.at(-1)).toBe('no notification command on this system; nothing is sent')
    expect(w.sent).toHaveLength(2)
  })
})
