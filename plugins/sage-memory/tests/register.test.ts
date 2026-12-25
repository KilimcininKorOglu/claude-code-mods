import { describe, expect, mock, test, tier, type Engine, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On, UiPane } from 'claude-code'
import type { Memory } from '../hooks/shared/model'
import { TOOLS } from '../hooks/tools'
import { captureOf } from '../hooks/capture'
import { countsLine, stateLine, stateLines, storedLine } from '../hooks/link'

tier('user')

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the world's hooks answer. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

const run = (args: string): CommandRunInput => ({
  command: 'sage-memory', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const NODE_OK = JSON.stringify({ version: 'v24.18.0', typescript: 'strip', sqlite: true })
const LAUNCH_OK = JSON.stringify({ ready: true, started: true, hello: { name: 'sage-memory', version: '0.1.0', protocol: 1, pid: 4242, startedAt: '' } })
const OFF = { embedding: { state: 'off' }, setup: { state: 'idle' } }

/**
 * What the host answers: the Node facts, the launcher's line, the token file and each daemon route's
 * value; what reached it: argvs, fetches, sidebar lines and log lines. `store` is the store every
 * window shares, which a test writes as another window.
 */
type World = {
  node: string
  /** Whether git does not finish, as when the engine cuts it at its time limit. */
  gitDown?: true
  /** Whether the engine drops the next prompts, as after the person's Escape. */
  dropsPrompt?: boolean
  /** The error git ends with, when it runs but gives no answer. */
  gitFails?: string
  /** The session's id, `sess-1` when unset. */
  sid?: string
  /** While set, every run of node waits for it, so a test can turn the mod off while a connection is under way. */
  nodeGate?: Promise<void>
  /** The directory the session started in, `START.cwd` when unset. */
  root?: string
  /** The shell's directory, which a Bash `cd` moves. */
  cwd?: string
  /** When set, git answers by the directory it is asked from: the deepest of these top levels that holds it. */
  tops?: string[]
  routes: Map<string, unknown>
  argvs: string[][]
  fetches: { url: string; socketPath?: string; auth?: string; body: Record<string, unknown> }[]
  lines: string[]
  logs: string[]
  store: Map<string, unknown>
  clock: MockClock
  percent?: number
  spawned: string[]
  tasks: { id: string; status: string; subject: string }[]
  toolFails: boolean
  /** What a tool the world runs returns: a file's text for Read. */
  toolText: string
  /** How the daemon is lost until the launcher runs again: its socket refuses, it refuses the token, or it answers 503 while closing. */
  lost?: 'socket' | 'token' | 'closing'
  /** The reason the launcher gives when it does not start the daemon, as when a newer one runs. */
  launchError?: string
  /** How many daemon requests the engine cuts with their dispatch, as after the person's Escape. */
  cutFetches?: number
  /** How many launcher runs the engine cuts with their dispatch. */
  cutLaunches?: number
  /** Every look at whether a file exists fails. */
  lookFails?: boolean
  tools: string[]
  asked: { system: string; prompt: string; model: string; maxTokens?: number; timeoutMs?: number }[]
  modelText?: string
  /** How many model calls the world answers with an empty body before the texts flow again. */
  emptyReplies: number
  /** How many model calls the world answers with this unanswered reason, before the texts flow again. */
  noAnswer?: { reason: 'aborted' | 'api-error'; times: number; status?: number; error?: string }
  /** Texts the next model calls answer, one each, before `modelText` and the job answers flow again. */
  replies?: string[]
  /** While set, every job model call waits for it, so a test can hold a running job at its first question. */
  gate?: Promise<void>
  curatorText?: string
  rateText?: string
  mergeText?: string
  /** The containment answer for one prompt, which names the two texts in order. */
  contains?: (prompt: string) => string | undefined
  conflictText?: string
  /** The recommendation for one review, by the question's prompt. */
  advice?: (prompt: string) => string | undefined
  /** The rewrite of a long memory, by the question's prompt. */
  shorten?: (prompt: string) => string | undefined
  /** The text of a memory without its write days, by the question's prompt. */
  redate?: (prompt: string) => string | undefined
  /** The answer to the rule question (does a new text add anything to its related memories?), by its prompt. */
  rule?: (prompt: string) => string | undefined
  /** When true, every browser opener the webui command runs exits non-zero, so its fall-through is taken. */
  openerFails?: boolean
  files: Map<string, string>
  panes: UiPane[]
  buttons: unknown[]
  /** The lines the sidebar was given under each key, in order, as written. */
  byKey: Map<string, Drawn[]>
  /** When true, the sidebar takes no section, as with its pane closed. */
  paneClosed?: boolean
  /** The keys of the sections the mod cleared, in order. */
  cleared: string[]
  /** The questions a dialog of the mod asked, in order. */
  questions: { question: string; options: string[] }[]
  /** What the person answers to the next dialogs, one each; without one left the person closes the dialog. */
  answers: string[]
}

type Drawn = { text: string; kind?: string; parts?: { text: string; kind?: string }[]; button?: { label: string; command: string; args?: string } }

/** The person's answer to an AskUserQuestion dialog, or its dismissal. */
function dialogAnswer(w: World, input: unknown): unknown {
  const questions = (input as { questions: { question: string; options: { label: string }[] }[] }).questions
  const question = questions[0]?.question ?? ''
  w.questions.push({ question, options: (questions[0]?.options ?? []).map(option => option.label) })
  const answer = w.answers.shift()
  return answer === undefined ? { deny: 'The user closed the question.' } : { result: { questions, answers: { [question]: answer } } }
}

/** The world's answer while the daemon is lost in one of the three ways, or undefined to serve the route. */
function lostAnswer(lost: World['lost']): { value: unknown } | undefined {
  if (lost === 'socket') throw new Error('connect ENOENT daemon.sock')
  if (lost === 'closing') return { value: { status: 503, ok: false, headers: {}, text: JSON.stringify({ ok: false, error: 'the daemon is closing' }) } }
  if (lost === 'token') return { value: { status: 401, ok: false, headers: {}, text: JSON.stringify({ ok: false, error: 'unauthorized' }) } }
  return undefined
}

/** The texts the engine gives a call it cut with its dispatch (measured after an Escape). */
const CUT_RUN = 'sage-memory: $.process.run(node) aborted'
const CUT_FETCH = 'The operation was aborted.'

/** A deny for the next launcher run the world cuts, or undefined to run it. */
function cutLaunch(w: World, argv: readonly string[]): { deny: string } | undefined {
  if (!argv.includes('--dir') || (w.cutLaunches ?? 0) === 0) return undefined
  w.cutLaunches = (w.cutLaunches ?? 0) - 1
  return { deny: CUT_RUN }
}

/** A deny for the next daemon request the world cuts, or undefined to serve it. */
function cutFetch(w: World): { deny: string } | undefined {
  if ((w.cutFetches ?? 0) === 0) return undefined
  w.cutFetches = (w.cutFetches ?? 0) - 1
  return { deny: CUT_FETCH }
}

/** The launcher's last line: the daemon ready, or the reason it was not started. */
function launchLine(w: World): string {
  return w.launchError === undefined ? LAUNCH_OK : JSON.stringify({ ready: false, error: w.launchError })
}

/** What a node run prints: the Node facts, or the launcher's line. Only a launch that started the daemon brings it back; a refused one leaves it lost. */
function nodeStdout(w: World, argv: readonly string[]): string {
  if (argv[1] === '-p') return w.node
  if (argv.includes('--dir') && w.launchError === undefined) w.lost = undefined
  return launchLine(w)
}

/** The world's answer to a job model call by the system prompt it names. */
function modelAnswer(w: World, system: string): string | undefined {
  if (system.startsWith('Rate one memory')) return w.rateText
  if (system.startsWith('Do these two')) return w.mergeText
  if (system.startsWith('Two project memories, A and B, follow. Do they give')) return w.conflictText
  return system.startsWith('You are a fast, automated memory curator') ? w.curatorText : w.modelText
}

/** The world's answer to a job model call: the questions that read their prompt first, then by the system prompt alone. */
function answerFor(w: World, system: string, prompt: string): string | undefined {
  const byPrompt: [string, ((prompt: string) => string | undefined) | undefined][] = [
    ['Two project memories, A and B, follow. Does B', w.contains],
    ['Two notes an AI coding agent keeps', w.advice],
    ['A check flagged one note', w.advice],
    ['Stored memories follow, each after its id', w.rule],
    ['You edit one stored memory note', w.redate],
    ['You rewrite one stored memory note', w.shorten],
  ]
  const found = byPrompt.find(([opening]) => system.startsWith(opening))
  return found === undefined ? modelAnswer(w, system) : found[1]?.(prompt)
}

const gitValue = (exitCode: number, stdout: string, stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })

/** What git answers where it runs: the directory it is given, else the shell's, which a Bash `cd` moves. */
function gitAnswer(w: World, e: { argv: readonly string[] }) {
  const dir = (e as { init?: { cwd?: string } }).init?.cwd ?? w.cwd ?? w.root ?? START.cwd
  return gitAnswerIn(w, e.argv, dir)
}

/** What git answers in `dir`: the world's fixed repository, or the deepest of `tops` that holds `dir`. */
function gitAnswerIn(w: World, argv: readonly string[], dir: string) {
  if (w.gitFails !== undefined) return gitValue(128, '', w.gitFails)
  const common = argv.includes('--git-common-dir')
  if (w.tops === undefined) return gitValue(0, common ? '/src/my app/.git\n' : '/src/my app\n')
  const top = w.tops.filter(t => `${dir}/`.startsWith(`${t}/`)).sort((a, b) => b.length - a.length)[0]
  if (top === undefined) return gitValue(128, '', 'fatal: not a git repository (or any of the parent directories): .git\n')
  return gitValue(0, `${common ? `${top}/.git` : top}\n`)
}

function world(on: On): World {
  const w: World = { node: NODE_OK, routes: new Map<string, unknown>([['/status', { pid: 4242 }], ['/embed/status', OFF], ['/memory/close-pairs', []], ['/memory/long', []], ['/memory/dated', []], ['/memory/live', (body: Record<string, unknown>) => body.ids], ['/project/owner', (body: Record<string, unknown>) => body.project]]), argvs: [], fetches: [], lines: [], logs: [], store: new Map(), spawned: [], tasks: [], toolFails: false, toolText: 'ok', tools: [], asked: [], emptyReplies: 0, files: new Map(), panes: [], buttons: [], byKey: new Map(), cleared: [], questions: [], answers: [], clock: mock.clock(on, { now: Date.parse('2026-09-28T12:00:00Z') }) }
  on('store.get', (_, e) => ({ value: w.store.get(e.key) }))
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: w.root ?? START.cwd }))
  // A Bash `cd` moves the shell's directory, where a process runs when no directory is given.
  on('session.cwd', () => ({ value: w.cwd ?? w.root ?? START.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: w.panes }))
  on('ui.open', (_, e) => { w.panes.push({ id: e.id, title: e.title ?? e.id, isShown: true, isFocused: true, isPlaced: true }); return { value: { isPlaced: true as const } } })
  on('ui.close', (_, e) => { w.panes = w.panes.filter(p => p.id !== e.id); return { value: undefined } })
  on('sidebar.set', (_, e) => {
    if (w.paneClosed === true) return { value: false }
    const s = e as unknown as { key: string; lines: Drawn[]; buttons?: unknown }
    if (s.buttons !== undefined) w.buttons.push(s.buttons)
    w.lines.push(s.lines.map(l => l.text).join(' / '))
    w.byKey.set(s.key, [...(w.byKey.get(s.key) ?? []), ...s.lines])
    return { value: true }
  })
  on('sidebar.clear', (_, e) => {
    w.cleared.push((e as unknown as { key: string }).key)
    return { value: undefined }
  })
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/Users/k' : undefined }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('server.json') ? JSON.stringify({ token: 'secret-token' }) : (w.files.get(e.path) ?? '') }))
  on('fs.exists', (_, e) => {
    if (w.lookFails) throw new Error('the disk did not answer')
    return { value: w.files.has(e.path) }
  })
  on('process.run', async (_, e) => {
    w.argvs.push([...e.argv])
    if (e.argv[0] === 'node' && w.nodeGate !== undefined) await w.nodeGate
    if (w.openerFails === true && ['open', 'xdg-open', 'cmd'].includes(e.argv[0] ?? '')) return { value: { exitCode: 1, stdout: '', stderr: 'command not found', isStdoutTruncated: false, isStderrTruncated: false } }
    if (e.argv[0] === 'git' && w.gitDown === true) throw new Error('git did not finish in time')
    if (e.argv[0] === 'git') return gitAnswer(w, e)
    const cut = cutLaunch(w, e.argv)
    if (cut !== undefined) return cut as never
    return { value: { exitCode: 0, stdout: nodeStdout(w, e.argv), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.id', () => ({ value: w.sid ?? 'sess-1' }))
  on('model.complete', async (_, e) => {
    w.asked.push({ system: e.system ?? '', prompt: e.prompt, model: e.model, maxTokens: e.maxTokens, timeoutMs: e.timeoutMs })
    if (w.gate !== undefined) await w.gate
    if (w.noAnswer !== undefined && w.noAnswer.times > 0) {
      w.noAnswer.times -= 1
      return { value: { isAnswered: false, reason: w.noAnswer.reason, status: w.noAnswer.status, error: w.noAnswer.error, usage: {} } } as never
    }
    if (w.emptyReplies > 0) {
      w.emptyReplies -= 1
      return { value: { isAnswered: false, reason: 'empty-reply', usage: {} } } as never
    }
    const text = w.replies?.shift() ?? answerFor(w, e.system ?? '', e.prompt)
    return { value: text === undefined ? { isAnswered: false, reason: 'empty-reply', usage: {} } : { isAnswered: true, text, usage: {} } } as never
  })
  on('tool.register', (_, e) => { w.tools.push(e.name); return { value: undefined } as never })
  on('tool.describe', (_, e) => ({ description: e.description }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { percent: w.percent }, rateLimits: [] } as never }))
  on('prompt.submit', (_, e) => (w.dropsPrompt === true ? { drop: 'the session was stopped' } : { text: e.text, context: e.context }))
  on('prompt.section', (_, e) => ({ text: e.text }))
  on('prompt.context', (_, e) => ({ blocks: e.blocks }))
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  on('classic.SessionStart', () => ({}))
  on('classic.PostToolBatch', () => ({}))
  on('session.compact', (_, e) => ({ messages: e.messages }) as never)
  on('agent.spawn', (_, e) => {
    w.spawned.push(e.prompt)
    return { model: 'sonnet', agentId: 'agent-7' }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.end', () => ({ sessionId: 'sess-1' }) as never)
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskList') return { result: { tasks: w.tasks } } as never
    if (e.tool === 'AskUserQuestion') return dialogAnswer(w, e) as never
    if ((e as { command?: string }).command === GATED) return { deny: GATE_TEXT } as never
    return { result: w.toolText, isError: w.toolFails } as never
  })
  on('http.fetch', (_, e) => {
    const init = (e.init ?? {}) as { socketPath?: string; headers?: Record<string, string>; body?: string }
    const path = new URL(e.url).pathname
    w.fetches.push({ url: path, socketPath: init.socketPath, auth: init.headers?.authorization, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> })
    const cut = cutFetch(w)
    if (cut !== undefined) return cut as never
    return daemonAnswer(w, path) as never
  })
  return w
}

/** The daemon's answer to one request: a lost daemon's failure, or the route's reply. */
function daemonAnswer(w: World, path: string): unknown {
  const lost = lostAnswer(w.lost)
  // The closing window catches exactly one request; the relaunch that answers it closes it.
  if (w.lost === 'closing') w.lost = undefined
  if (lost !== undefined) return lost
  const route = w.routes.get(path)
  const value = typeof route === 'function' ? (route as (body: Record<string, unknown>) => unknown)(w.fetches.at(-1)?.body ?? {}) : route
  const reply = value === undefined ? { ok: false, error: 'no such route' } : { ok: true, value }
  return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(reply) } }
}

const START = { surface: 'terminal', isInteractive: true, cwd: '/src/my app/sub' } as const

/** A daemon state line the transcript gets while the sidebar does not take the section. */
const STATE_LINE = /^daemon .* · \d\d:\d\d$/

/** Any daemon state line in the transcript, the starting one included. */
const ANY_STATE_LINE = /^(daemon|starting the daemon) .* · \d\d:\d\d$/

/** A Bash command another mod's gate denies beneath this mod, and the text it denies with. */
const GATED = 'git push --force'
const GATE_TEXT = 'A force push is refused by the push gate.'

describe('sage-memory', () => {
  test('the session counts line draws reminded blue, the global rules faint, used yellow and added green', () => {
    const line = countsLine({ reminded: 6, rules: 40, used: 1, added: 3 })
    expect(line.text).toBe('this session: reminded 6 · added 3 · used 1 · global rules 40')
    expect(line.parts?.filter(part => part.kind !== 'dim').map(part => `${part.kind}:${part.text}`)).toEqual(['info:reminded 6', 'ok:added 3', 'warn:used 1'])
  })

  test('the stored counts line draws the project count green and the global count blue', () => {
    const line = storedLine({ project: 2054, global: 12 })
    expect(line.text).toBe('this project: 2054 rules · global: 12 rules')
    expect(line.parts?.filter(part => part.kind !== 'dim').map(part => `${part.kind}:${part.text}`)).toEqual(['ok:2054 rules', 'info:12 rules'])
  })

  test('a ready daemon puts the project on one line and the embeddings under it', () => {
    const lines = stateLines({ state: 'ready', pid: 1, embedding: { state: 'failed', error: 'no model' } }, 'my app')
    expect(lines.map(line => `${line.kind}:${line.text}`)).toEqual(['ok:daemon ready · my app', 'warn:embeddings failed: no model'])
    expect(stateLines({ state: 'starting' }, 'my app')).toHaveLength(1)
  })

  test('the starting line names no empty project while the project is not known yet', () => {
    expect(stateLine({ state: 'starting' }, '').text).toBe('starting the daemon')
    expect(stateLine({ state: 'starting' }, 'my app').text).toBe('starting the daemon · my app')
  })

  withSidebar('with the pane closed, the daemon state goes to the transcript only when it changes, never while off', async ($, on) => {
    const w = world(on)
    w.paneClosed = true
    const states = () => w.logs.filter(line => STATE_LINE.test(line))
    await $.session.start(START)
    for (let i = 0; i < 3; i++) await w.clock.advance(60_000)
    expect(states()).toEqual([expect.stringMatching(/^daemon ready · my app · embeddings off · \/sage-memory setup · \d\d:\d\d$/)])
    await $.command.run(run('off'))
    expect(states()).toHaveLength(1)
    await $.command.run(run('on'))
    expect(states()).toHaveLength(2)
    expect(states()[1]).toMatch(/^daemon ready · my app · /)
  })

  withSidebar('with the pane closed, a clear, a resume and a fork write the state into the new transcript, a compaction does not', async ($, on) => {
    const w = world(on)
    w.paneClosed = true
    await $.session.start(START)
    w.routes.set('/context/new', {})
    for (const source of ['compact', 'clear', 'resume', 'fork']) {
      const before = w.logs.length
      await $.classic.SessionStart({ source } as never)
      // The timed redraw and another session's start draw too while the new transcript is not on the screen yet.
      await w.clock.advance(500)
      expect(w.logs).toHaveLength(before)
      await w.clock.advance(500)
      await settled(w)
    }
    expect(w.logs.filter(line => STATE_LINE.test(line))).toHaveLength(4)
  })

  withSidebar('starts the daemon, asks it with the token over the socket, and shows it ready', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    expect(w.lines.at(-1)).toBe('daemon ready · my app / embeddings off · /sage-memory setup / this session: reminded 0 · added 0 · used 0 · global rules 0')
    expect(w.argvs.find(a => a.includes('--dir'))?.slice(-2)).toEqual(['--dir', '/Users/k/.claude/sage-memory'])
    const status = w.fetches.find(fetch => fetch.url === '/status')
    if (status === undefined) throw new Error('no status request reached the daemon')
    expect(status.socketPath).toBe('/Users/k/.claude/sage-memory/daemon.sock')
    expect(status.auth).toBe('Bearer secret-token')
    const project = status.body.project as { key: string; name: string; root: string; commonDir: string }
    expect(project.key).toMatch(/^my-app-[0-9a-f]{8}$/)
    expect(project).toMatchObject({ name: 'my app', root: '/src/my app', commonDir: '/src/my app/.git' })
  })

  // A Bash `cd` moves the shell, and a reload runs the session start again there: the store stays the one the session started in.
  withSidebar('a reload after a cd into a nested repository keeps the store of the project the session started in', async ($, on) => {
    const w = world(on)
    w.tops = ['/src/my app', '/src/my app/sub/vendor/lib']
    w.cwd = '/src/my app/sub/vendor/lib'
    await $.session.start(START)
    const project = bodiesOf(w, '/status')[0]?.project as { key: string; name: string; root: string; commonDir: string }
    expect(project.key).toMatch(/^my-app-[0-9a-f]{8}$/)
    expect(project).toMatchObject({ name: 'my app', root: '/src/my app', commonDir: '/src/my app/.git' })
  })

  withSidebar('a session started outside any repository keeps its folder as the project after a cd into one', async ($, on) => {
    const w = world(on)
    w.tops = ['/src/my app']
    w.root = '/Users/k/notes'
    w.cwd = '/src/my app/sub'
    await $.session.start({ ...START, cwd: '/src/my app/sub' })
    const project = bodiesOf(w, '/status')[0]?.project as { key: string; name: string; root: string; commonDir: string }
    // Outside git, the key's hash is taken of the folder the session started in.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('/Users/k/notes'))
    const hash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 8)
    expect(project.key).toBe(`notes-${hash}`)
    expect(project).toMatchObject({ name: 'notes', root: '/Users/k/notes', commonDir: '/Users/k/notes' })
  })

  // The user's rule: a git repository inside a project folder keeps its notes in that project's store.
  withSidebar('a session in a folder a project store above it owns sends every later request as that project', async ($, on) => {
    const w = world(on)
    const OWNER = { key: 'src-0000aaaa', name: 'src', root: '/src', commonDir: '/src/.git' }
    w.routes.set('/project/owner', OWNER)
    await $.session.start(START)
    expect(bodiesOf(w, '/project/owner')[0]?.project).toMatchObject({ name: 'my app', root: '/src/my app' })
    expect(bodiesOf(w, '/status')[0]?.project).toEqual(OWNER)
  })

  withSidebar('a request that lands while the daemon is closing relinks and asks again, with no error line', async ($, on) => {
    const w = world(on)
    w.routes.set('/memory/stats', { project: { total: 2, byStatus: { active: 2 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: {}, byKind: {}, edges: 0 }, reviews: 0 })
    await $.session.start(START)
    w.lost = 'closing'
    const stats = await $.command.run(run('stats'))
    // The ask got the 503 of a closing daemon, the relink started a fresh one, and the retry went
    // through; so the launcher ran once more and the route was asked twice, with no error line.
    expect(w.argvs.filter(a => a.includes('--dir'))).toHaveLength(2)
    expect(w.logs).toEqual([])
    expect(String(stats.text)).toMatch(/^project: 2 memories/)
  })

  // A window whose hooks speak an older protocol than the daemon another window started cannot start it again; the person must read why.
  const NEWER = 'the daemon of pid 7 is newer (version 9.0.0, protocol 99) than this plugin (version 0.1.0, protocol 1)'

  withSidebar('a command whose daemon cannot be started again answers with the reason', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    w.lost = 'token'
    w.launchError = NEWER
    expect((await $.command.run(run('setup'))).text).toBe(`the command failed: ${NEWER}`)
  })

  withSidebar('a daemon that cannot be started again shows as failed, not ready', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    w.lost = 'token'
    w.launchError = NEWER
    await $.command.run(run('setup'))
    expect((await $.command.run(run(''))).text).toBe(`on · daemon failed: ${NEWER}`)
    expect(w.lines.at(-1)).toStartWith(`daemon failed: ${NEWER}`)
  })

  withSidebar("the section counts the active memories of the project's store and the global one, and a failed count read says so", async ($, on) => {
    const w = world(on)
    const stats = (active: number) => ({ total: active + 3, byStatus: { active, stale: 3 }, byKind: {}, edges: 0 })
    w.routes.set('/memory/stats', { project: stats(2031), global: stats(12), reviews: 0 })
    await $.session.start(START)
    const section = 'daemon ready · my app / embeddings off · /sage-memory setup / this project: 2031 rules · global: 12 rules / this session: reminded 0 · added 0 · used 0 · global rules 0'
    expect(w.lines.at(-1)).toBe(section)
    w.routes.delete('/memory/stats')
    await $.command.run(run('on'))
    expect(w.lines).toContain('the store count was not read: /memory/stats answered HTTP 200: no such route')
    // The last counts stay in the section.
    expect(w.lines.at(-1)).toBe(section)
  })

  withSidebar('a store the daemon left out is said once per reason, a new reason is said too, and a count with no such field says nothing', async ($, on) => {
    const w = world(on)
    const stats = (active: number) => ({ total: active, byStatus: { active }, byKind: {}, edges: 0 })
    const broken = '/Users/u/.claude/sage-memory/old-0000aaaa/project.json does not describe the project store it sits in'
    const other = '/Users/u/.claude/sage-memory/gone-0000bbbb/project.json could not be read: Unexpected end of JSON input'
    w.routes.set('/memory/stats', { project: stats(5), global: stats(1), reviews: 0, skipped: [broken] })
    await $.session.start(START)
    const said = (line: string) => w.lines.filter(entry => entry === `a memory store was left out, so its memories are not reminded: ${line}`).length
    expect(said(broken)).toBe(1)
    expect(w.lines.at(-1)).toContain('this project: 5 rules · global: 1 rules')
    await w.clock.advance(60_000)
    expect(said(broken)).toBe(1)
    w.routes.set('/memory/stats', { project: stats(5), global: stats(1), reviews: 0, skipped: [broken, other, 7, null] })
    await w.clock.advance(60_000)
    expect([said(broken), said(other)]).toEqual([1, 1])
    expect(w.lines.filter(entry => entry.startsWith('a memory store was left out')).length).toBe(2)
    w.routes.set('/memory/stats', { project: stats(6), global: stats(1), reviews: 0, skipped: 'not a list' })
    await w.clock.advance(60_000)
    expect(w.lines.at(-1)).toContain('this project: 6 rules · global: 1 rules')
    expect(w.lines.filter(entry => entry.startsWith('the store count was not read'))).toEqual([])
  })

  withSidebar('the section reads the counts again every 60 s, so a memory another session saved shows while this one is idle', async ($, on) => {
    const w = world(on)
    const stats = (active: number) => ({ total: active, byStatus: { active }, byKind: {}, edges: 0 })
    w.routes.set('/memory/stats', { project: stats(5), global: stats(1), reviews: 0 })
    await $.session.start(START)
    expect(w.lines.at(-1)).toContain('this project: 5 rules · global: 1 rules')
    w.routes.set('/memory/stats', { project: stats(6), global: stats(2), reviews: 0 })
    await w.clock.advance(59_000)
    expect(w.lines.at(-1)).toContain('this project: 5 rules · global: 1 rules')
    await w.clock.advance(1000)
    expect(w.lines.at(-1)).toContain('this project: 6 rules · global: 2 rules')
  })

  withSidebar('the 60 s redraw reads the embeddings again, so a model another window loaded shows by name', async ($, on) => {
    const w = world(on)
    w.routes.set('/embed/status', { embedding: { state: 'available' }, setup: { state: 'idle' } })
    await $.session.start(START)
    expect(w.lines.at(-1)).toContain('embeddings available')
    w.routes.set('/embed/status', { embedding: { state: 'ready', modelId: 'paraphrase-multilingual', dims: 384 }, setup: { state: 'idle' } })
    await w.clock.advance(60_000)
    expect(w.lines.at(-1)).toContain('embeddings paraphrase-multilingual')
  })

  withSidebar('a Node without type stripping or node:sqlite fails before any launch', async ($, on) => {
    const w = world(on)
    w.node = JSON.stringify({ version: 'v20.11.0', typescript: false, sqlite: false })
    await $.session.start(START)
    expect(w.lines.at(-1)).toBe('daemon failed: needs Node.js 22.18 or later with built-in TypeScript and node:sqlite; found v20.11.0')
    expect(w.argvs.some(a => a.includes('--dir'))).toBe(false)
  })

  withSidebar('a connection a slow git failed is tried again at a typed prompt, at most once a minute', async ($, on) => {
    const w = world(on)
    w.gitDown = true
    await $.session.start(START)
    expect(w.lines.at(-1)).toMatch(/^daemon failed: /)
    w.gitDown = undefined
    // Within the minute nothing is tried again, so a git that keeps failing does not run at every prompt.
    await $.prompt.submit(typed('first question'))
    expect(w.argvs.some(a => a.includes('--dir'))).toBe(false)
    await w.clock.advance(60_000)
    await $.prompt.submit(typed('second question'))
    expect(w.argvs.some(a => a.includes('--dir'))).toBe(true)
    expect(w.lines.some(line => line.startsWith('daemon ready · my app'))).toBe(true)
  })

  withSidebar('with the pane closed, a minute retry that fails again writes no line, and the one that connects writes one', async ($, on) => {
    const w = world(on)
    w.paneClosed = true
    w.gitDown = true
    await $.session.start(START)
    const logged = w.logs.length
    const states = () => w.logs.slice(logged).filter(line => ANY_STATE_LINE.test(line))
    for (const text of ['first question', 'second question', 'third question']) {
      await w.clock.advance(60_000)
      await $.prompt.submit(typed(text))
    }
    expect(states()).toEqual([])
    w.gitDown = undefined
    await w.clock.advance(60_000)
    await $.prompt.submit(typed('last question'))
    expect(states()).toEqual([expect.stringMatching(/^daemon ready · my app · /)])
  })

  withSidebar('/sage-memory off stops following a setup job: no daemon call and no line after it', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    w.routes.set('/embed/setup', { state: 'running', step: 'install', detail: 'npm install', startedAt: '' })
    await $.command.run(run('setup'))
    await $.command.run(run('off'))
    const asked = w.fetches.length
    const logged = w.logs.length
    w.routes.set('/embed/status', { embedding: { state: 'ready', modelId: 'paraphrase-multilingual', dims: 384 }, setup: { state: 'done', indexed: 3, startedAt: '', finishedAt: '' } })
    await w.clock.advance(2000)
    await w.clock.advance(2000)
    expect(w.fetches).toHaveLength(asked)
    expect(w.logs).toHaveLength(logged)
  })

  withSidebar('off stored: nothing runs, and /sage-memory on connects and stores it', async ($, on) => {
    const w = world(on)
    w.store.set('enabled', false)
    await $.session.start(START)
    expect(w.argvs).toEqual([])
    expect(w.lines).toEqual([])
    expect(w.cleared).toEqual(['state'])
    const r = await $.command.run(run('on'))
    expect(r.text).toBe('on · daemon ready · my app · embeddings off · /sage-memory setup')
    expect(w.store.get('enabled')).toBe(true)
  })

  withSidebar('follows an off another window stored at the next turn', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    w.store.set('enabled', false)
    const drawn = w.lines.length
    await $.turn.start({ text: 'hi', turnId: 't1' } as never)
    expect(w.lines).toHaveLength(drawn)
    expect(w.cleared).toEqual(['state'])
    expect((await $.command.run(run(''))).text).toBe('off · off · /sage-memory on turns it on')
  })

  withSidebar('/sage-memory off clears its section at once and draws nothing while off', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    const drawn = w.lines.length
    await $.command.run(run('off'))
    expect(w.cleared).toEqual(['state'])
    await w.clock.advance(60_000)
    expect(w.lines).toHaveLength(drawn)
  })

  withSidebar('setup starts the job and follows it every 2 s until it is done', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    w.routes.set('/embed/setup', { state: 'running', step: 'install', detail: 'npm install', startedAt: '' })
    expect((await $.command.run(run('setup'))).text).toBe('setup running: install npm install')
    w.routes.set('/embed/status', { embedding: { state: 'ready', modelId: 'paraphrase-multilingual', dims: 384 }, setup: { state: 'done', indexed: 3, startedAt: '', finishedAt: '' } })
    await w.clock.advance(2000)
    expect(streamOf(w, 'setup')).toEqual(['setup done: 3 memories embedded'])
    expect(w.logs).toEqual([])
    expect(w.lines.at(-1)).toBe('daemon ready · my app / embeddings paraphrase-multilingual / this session: reminded 0 · added 0 · used 0 · global rules 0')
  })

  withSidebar('a session end asks for the automatic hygiene run', async ($, on) => {
    const w = world(on)
    w.routes.set('/memory/hygiene', { project: { state: 'started' }, global: { state: 'recent', lastAt: '' } })
    await $.session.start(START)
    await $.session.end({ reason: 'other' } as never)
    expect(w.fetches.filter(f => f.url === '/memory/hygiene').map(f => f.body.automatic)).toEqual([true])
  })

  withSidebar('a command before the session start connects once and answers the ready state', async ($, on) => {
    const w = world(on)
    expect((await $.command.run(run(''))).text).toBe('on · daemon ready · my app · embeddings off · /sage-memory setup')
    await $.session.start(START)
    expect(w.argvs.filter(a => a.includes('--dir'))).toHaveLength(1)
  })

  withSidebar('audit with a memory id answers the rows of that memory with their details, and without one the newest rows', async ($, on) => {
    const w = world(on)
    const row = { at: '2026-09-02T00:00:00.000Z', action: 'memory.deleted', memoryId: 'm1', detail: { reason: 'the branch is gone' } }
    w.routes.set('/audit', (body: Record<string, unknown>) => (body.memoryId === 'm2' ? [] : [row]))
    await $.session.start(START)
    expect((await $.command.run(run('audit m1'))).text).toBe('2026-09-02T00:00:00.000Z memory.deleted {"reason":"the branch is gone"}')
    expect((await $.command.run(run('audit m2'))).text).toBe('the audit log holds nothing about m2')
    expect((await $.command.run(run('audit 5'))).text).toBe('2026-09-02T00:00:00.000Z memory.deleted m1')
    expect(bodiesOf(w, '/audit').map(body => [body.limit, body.memoryId])).toEqual([[1000, 'm1'], [1000, 'm2'], [5, undefined]])
  })

  withSidebar('a daemon that closed while idle, or was replaced, is launched again once and the request goes through', async ($, on) => {
    const w = world(on)
    w.routes.set('/memory/stats', { project: { total: 2, byStatus: { active: 2 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: {}, byKind: {}, edges: 0 }, reviews: 0 })
    w.routes.set('/audit', [])
    await $.session.start(START)
    const launches = () => w.argvs.filter(a => a.includes('--dir')).length
    expect(launches()).toBe(1)
    w.lost = 'socket'
    const [stats, audit] = await Promise.all([$.command.run(run('stats')), $.command.run(run('audit'))])
    expect(String(stats.text)).toMatch(/^project: 2 memories \(2 active\)/)
    expect(audit.text).toBe('the audit log is empty')
    expect(launches()).toBe(2)
    w.lost = 'token'
    expect(String((await $.command.run(run('stats'))).text)).toMatch(/^project: 2 memories/)
    expect(launches()).toBe(3)
  })

  // The person's Escape cuts every daemon request and launcher run of the stopped tool's hook. That is
  // their stop, not a dead daemon: nothing is launched for it, nothing turns failed, nothing turns red.
  withSidebar('a daemon request cut with a stopped tool starts no daemon and writes no red line', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    const launches = () => w.argvs.filter(a => a.includes('--dir')).length
    w.cutFetches = 1
    const r = await $.tool.call({ tool: 'Bash', command: GATED } as never)
    expect('deny' in r && r.deny).toBe(GATE_TEXT)
    expect(w.cutFetches).toBe(0)
    expect(launches()).toBe(1)
    expect([...w.byKey.values()].flat().filter(l => l.kind === 'error' && l.text.includes(CUT_FETCH))).toEqual([])
  })

  withSidebar('a relaunch cut with a stopped tool leaves the daemon link as it was', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    w.lost = 'socket'
    w.cutLaunches = 2
    await $.tool.call({ tool: 'Bash', command: GATED } as never)
    expect(w.cutLaunches).toBe(0)
    expect(String((await $.command.run(run(''))).text)).not.toContain('daemon failed')
  })

  withSidebar('a request whose shared relaunch was cut launches the daemon itself and goes through', async ($, on) => {
    const w = world(on)
    w.routes.set('/memory/stats', { project: { total: 2, byStatus: { active: 2 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: {}, byKind: {}, edges: 0 }, reviews: 0 })
    await $.session.start(START)
    const launches = () => w.argvs.filter(a => a.includes('--dir')).length
    w.lost = 'socket'
    w.cutLaunches = 1
    expect(String((await $.command.run(run('stats'))).text)).toMatch(/^project: 2 memories/)
    expect(launches()).toBe(3)
  })

  withSidebar('a connection cut at the session start is no failure and connects at the next prompt', async ($, on) => {
    const w = world(on)
    w.cutLaunches = 1
    await $.session.start(START)
    const launches = () => w.argvs.filter(a => a.includes('--dir')).length
    expect(launches()).toBe(1)
    expect(w.lines.filter(l => l.startsWith('daemon failed'))).toEqual([])
    await $.prompt.submit(typed('first question'))
    expect(launches()).toBe(2)
  })

  withSidebar('answers an unknown word with the usage', async ($, on) => {
    world(on)
    await $.session.start(START)
    expect(String((await $.command.run(run('frobnicate'))).text)).toMatch(/^expects one of:\n  \(nothing\) the state · on · off · setup\n/)
  })
})

function memory(id: string, text: string, extra: Partial<Memory> = {}): Memory {
  return {
    id, revision: 1, scope: 'project', kind: 'convention', status: 'active', contextPolicy: 'auto', persistence: 'long_lived', text,
    importance: 0.8, confidence: 0.9, freshness: 1, tags: [], anchors: [], sources: [], createdAt: '', updatedAt: '', ...extra,
  }
}

const ranked = (m: Memory, reasons = ['query:lexical']) => ({ memory: m, relationStrength: 0.9, score: 0.8, reasons })

const PNPM = memory('m1', 'Install packages with pnpm, never with npm, in this repository.')
const DAEMON = memory('m2', 'The daemon closes itself five minutes after its last request.', { anchors: [{ type: 'file', path: 'daemon/server.ts' }] })

function bodiesOf(w: World, path: string): Record<string, unknown>[] {
  return w.fetches.filter(f => f.url === path).map(f => f.body)
}

/**
 * Answers `/remind/global` as the daemon does: a request for one loop gets the rules that loop was not
 * reminded of since its context last started over; a request for no loop gets them all.
 */
function globalRoute(w: World, rules: () => Memory[]): (body: Record<string, unknown>) => Memory[] {
  return body => {
    if (body.loop === undefined) return rules()
    const start = w.fetches.findLastIndex(f => f.url === '/context/new' && f.body.loop === body.loop)
    const sent = new Set(w.fetches.slice(start + 1).filter(f => f.url === '/memory/reminded' && f.body.loop === body.loop).flatMap(f => f.body.ids as string[]))
    return rules().filter(rule => !sent.has(rule.id))
  }
}

/**
 * Answers as the daemon's audience route does: nothing for a loop whose role was never recorded,
 * else the memories its current context was not reminded of. `failing` answers no value that many times first.
 */
function audienceRoute(w: World, memories: Memory[], failing = 0): (body: Record<string, unknown>) => Memory[] | undefined {
  const unsent = globalRoute(w, () => memories)
  let left = failing
  return body => {
    if (left > 0) {
      left -= 1
      return undefined
    }
    return w.fetches.some(f => f.url === '/context/audience' && f.body.loop === body.loop) ? unsent(body) : []
  }
}

/** The texts of the stream entries one key wrote, in order. */
const streamOf = (w: World, key: string): string[] => (w.byKey.get(key) ?? []).map(line => line.text)

/** The coloured pieces of each stream entry one key wrote, as `kind:text`; faint text is left out. */
const painted = (w: World, key: string): string[] =>
  (w.byKey.get(key) ?? []).map(line => (line.parts ?? []).filter(p => p.kind !== 'dim').map(p => `${p.kind}:${p.text}`).join(' '))

function readyWorld(on: On): World {
  const w = world(on)
  for (const path of ['/memory/reminded', '/memory/used', '/context/new']) w.routes.set(path, { counted: 1, epoch: 2 })
  w.routes.set('/memory/list', { memories: [], nextCursor: null, total: 0, statusCounts: {} })
  for (const path of ['/remind/prompt', '/remind/tools', '/remind/command']) w.routes.set(path, { candidates: [], rejected: [] })
  w.routes.set('/remind/global', [])
  w.routes.set('/remind/trigger', [])
  // The consolidator looks up the entries about the turn's files and words.
  w.routes.set('/memory/for-path', [])
  w.routes.set('/memory/search', [])
  return w
}

const typed = (text: string) => ({ text, origin: { kind: 'composer' }, wait: false }) as never

describe('memory reminders', () => {
  withSidebar('a typed prompt carries the memories it finds, and the daemon records them for the main loop', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/prompt', { candidates: [ranked(PNPM)], rejected: [] })
    await $.session.start(START)
    const r = await $.prompt.submit(typed('which package manager do we use here?'))
    expect(r.context?.[0]).toContain('<memory id="m1" kind="convention" scope="project" status="active" priority="high" confidence="0.9" persistence="long_lived">\nInstall packages with pnpm')
    expect(bodiesOf(w, '/remind/prompt')[0]).toMatchObject({ sessionId: 'sess-1', loop: 'main', query: 'which package manager do we use here?' })
    expect(bodiesOf(w, '/memory/reminded')[0]).toMatchObject({ loop: 'main', trigger: 'prompt', ids: ['m1'] })
    expect(w.lines.at(-1)).toBe('reminded (prompt): Install packages with pnpm, never with')
    // Only the word is coloured, blue, so a reminder stands apart from an addition, a change and a deletion.
    expect(painted(w, 'reminder').at(-1)).toBe('info:reminded')
    expect(w.lines.at(-2)).toBe('daemon ready · my app / embeddings off · /sage-memory setup / this session: reminded 1 · added 0 · used 0 · global rules 0')
  })

  withSidebar('a long prompt goes to the daemon whole, so a question after a pasted log is read', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/prompt', { candidates: [], rejected: [] })
    await $.session.start(START)
    const log = Array.from({ length: 120 }, (_, i) => `2026-11-16T10:${String(i % 60).padStart(2, '0')}:00Z worker-${i % 4} processed batch ${i} in ${100 + i}ms`).join('\n')
    const prompt = `${log}\nWho approves a large refund?`
    expect(prompt.length).toBeGreaterThan(6000)
    await $.prompt.submit(typed(prompt))
    expect(bodiesOf(w, '/remind/prompt')[0]).toMatchObject({ query: prompt })
  })

  withSidebar('a subagent task goes to the daemon whole', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/subagent', { audience: [], task: [] })
    await $.session.start(START)
    const task = `${'Read the build log and list each failing step. '.repeat(120)}Then find the idle timeout.`
    expect(task.length).toBeGreaterThan(5000)
    await $.agent.spawn({ tool_use_id: 't8', prompt: task, description: 'find', subagentType: 'Explore', permissionMode: 'default' } as never)
    expect(bodiesOf(w, '/remind/subagent')[0]).toMatchObject({ task })
  })

  withSidebar('a prompt reminder that carries a global rule does not call it project memory', async ($, on) => {
    const w = readyWorld(on)
    const RULE = memory('g1', 'All text the user reads must be in Turkish.', { scope: 'global', kind: 'preference' })
    w.routes.set('/remind/prompt', { candidates: [ranked(PNPM), ranked(RULE)], rejected: [] })
    await $.session.start(START)
    const block = (await $.prompt.submit(typed('which package manager do we use here?'))).context?.join('\n') ?? ''
    expect(block).toContain('<memory id="g1" kind="preference" scope="global"')
    expect(block).not.toContain('project memory')
  })

  withSidebar('a slash command and a turned-off mod ask the daemon nothing', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/prompt', { candidates: [ranked(PNPM)], rejected: [] })
    await $.session.start(START)
    await $.prompt.submit({ text: '/compact', command: { name: 'compact', args: '' }, origin: { kind: 'composer' }, wait: false } as never)
    await $.command.run(run('off'))
    await $.prompt.submit(typed('which package manager?'))
    expect(bodiesOf(w, '/remind/prompt')).toEqual([])
  })

  withSidebar("a file read's own result carries the memories of its path and the tasks in progress, leaving out what the file already shows", async ($, on) => {
    const w = readyWorld(on)
    w.tasks = [{ id: '1', status: 'in_progress', subject: 'Shorten the idle timeout' }, { id: '2', status: 'pending', subject: 'Write docs' }]
    w.toolText = 'Install packages with pnpm, never with npm, in this repository.'
    w.routes.set('/remind/tools', { candidates: [ranked(DAEMON, ['anchor:file']), ranked(PNPM)], rejected: [] })
    await $.session.start(START)
    const r = await $.tool.call({ tool: 'Read', file_path: '/src/my app/daemon/server.ts' } as never)
    const body = bodiesOf(w, '/remind/tools')[0]
    expect(body).toMatchObject({ loop: 'main', paths: ['/src/my app/daemon/server.ts'], mutation: false })
    expect(String(body?.query)).toContain('Shorten the idle timeout')
    expect(String(body?.query)).not.toContain('Write docs')
    const context = 'context' in r ? (r.context ?? []) : []
    expect(context[0]).toContain('<memory id="m2"')
    expect(context[0]).not.toContain('<memory id="m1"')
    const batch = await $.classic.PostToolBatch({ tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '/src/my app/daemon/server.ts' }, tool_use_id: 't1', tool_response: w.toolText }] } as never)
    expect(batch.additionalContext).toBe(undefined)
  })

  withSidebar('two memories of one file, one per function, both ride on its read', async ($, on) => {
    const w = readyWorld(on)
    const first = memory('f1', 'startServer binds the socket before it writes server.json.', { anchors: [{ type: 'symbol', path: 'daemon/server.ts', symbol: 'startServer' }] })
    const second = memory('f2', 'closeIdle waits for the write queue before it closes a store.', { anchors: [{ type: 'symbol', path: 'daemon/server.ts', symbol: 'closeIdle' }] })
    w.routes.set('/remind/tools', { candidates: [ranked(first, ['anchor:symbol']), ranked(second, ['anchor:symbol'])], rejected: [] })
    await $.session.start(START)
    const r = await $.tool.call({ tool: 'Read', file_path: '/src/my app/daemon/server.ts' } as never)
    const context = 'context' in r ? (r.context ?? []).join('\n') : ''
    expect(context).toContain('<memory id="f1"')
    expect(context).toContain('<memory id="f2"')
  })

  // A text under 24 characters is never matched as already visible, so only the claim keeps it to one result.
  withSidebar('parallel reads that find the same short memory carry it once', async ($, on) => {
    const w = readyWorld(on)
    const SHORT = memory('s1', 'Port 4000 is taken.', { anchors: [{ type: 'directory', path: 'daemon' }] })
    w.routes.set('/remind/tools', { candidates: [ranked(SHORT, ['anchor:directory'])], rejected: [] })
    await $.session.start(START)
    const results = await Promise.all(['/src/my app/daemon/a.ts', '/src/my app/daemon/b.ts'].map(path => $.tool.call({ tool: 'Read', file_path: path } as never)))
    const carrying = results.filter(r => 'context' in r && (r.context ?? []).some(text => text.includes('<memory id="s1"')))
    expect(bodiesOf(w, '/remind/tools')).toHaveLength(2)
    expect(carrying).toHaveLength(1)
    expect(bodiesOf(w, '/memory/reminded').flatMap(b => b.ids as string[])).toEqual(['s1'])
  })

  // The user's decision: a Bash result carries the memories bound to what the command names, each once in a context, and no command is stopped.
  withSidebar('a Bash result, a failed one too, carries the memories of what the command names, once per context', async ($, on) => {
    const w = readyWorld(on)
    w.cwd = '/src/my app/daemon'
    w.routes.set('/remind/command', { candidates: [ranked(DAEMON, ['anchor:exact-file:daemon/server.ts'])], rejected: [], held: [] })
    await $.session.start(START)
    w.toolFails = true
    const command = 'sed -n 1,20p server.ts'
    const first = await $.tool.call({ tool: 'Bash', command } as never)
    expect('deny' in first && first.deny !== undefined).toBe(false)
    const text = 'context' in first ? (first.context ?? []).join('\n') : ''
    expect(text).toContain('[sage-memory] memory for the command just run and the files it names')
    expect(text).toContain('<memory id="m2"')
    expect(bodiesOf(w, '/remind/command')).toEqual([expect.objectContaining({ sessionId: 'sess-1', loop: 'main', command, cwd: '/src/my app/daemon' })])
    expect(bodiesOf(w, '/memory/reminded').at(-1)).toMatchObject({ trigger: 'command', ids: ['m2'] })
    const second = await $.tool.call({ tool: 'Bash', command } as never)
    expect('context' in second ? (second.context ?? []).join('\n') : '').not.toContain('<memory id="m2"')
  })

  withSidebar('a Bash result brings no memory the output shows, and asks nothing after a deny, with file reminders off, a full context or the mod off', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/command', { candidates: [ranked(PNPM, ['anchor:exact-command:pnpm install'])], rejected: [], held: [] })
    await $.session.start(START)
    await $.tool.call({ tool: 'Bash', command: GATED } as never)
    expect(bodiesOf(w, '/remind/command')).toEqual([])
    w.toolText = 'Install packages with pnpm, never with npm, in this repository.'
    const shown = await $.tool.call({ tool: 'Bash', command: 'pnpm install' } as never)
    expect('context' in shown ? (shown.context ?? []).join('\n') : '').not.toContain('<memory id="m1"')
    w.percent = 95
    await $.tool.call({ tool: 'Bash', command: 'pnpm install' } as never)
    w.percent = 10
    w.store.set('remindTools', false)
    await $.tool.call({ tool: 'Bash', command: 'pnpm install' } as never)
    w.store.set('remindTools', true)
    await $.command.run({ command: 'sage-memory', args: 'off', origin: { kind: 'composer' } } as never)
    await $.tool.call({ tool: 'Bash', command: 'pnpm install' } as never)
    expect(bodiesOf(w, '/remind/command')).toHaveLength(1)
  })

  withSidebar('an anchored memory held back is logged with its reason once per context; a query match is not', async ($, on) => {
    const w = readyWorld(on)
    const deep = memory('d1', 'Every test file under internal applies the six test rules.', { anchors: [{ type: 'directory', path: 'internal' }] })
    w.routes.set('/remind/tools', { candidates: [ranked(PNPM)], rejected: [{ id: 'd1', gate: 'belowScore', reason: 'relation 0.75 is below 0.85' }], held: [{ id: deep.id, gate: 'belowScore', reason: 'relation 0.75 is below 0.85' }] })
    w.routes.set('/memory/held', null)
    await $.session.start(START)
    await $.tool.call({ tool: 'Read', file_path: '/src/my app/internal/rop/store/a_test.go' } as never)
    await $.tool.call({ tool: 'Read', file_path: '/src/my app/internal/rop/store/b_test.go' } as never)
    const logged = bodiesOf(w, '/memory/held')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ trigger: 'tools', paths: ['/src/my app/internal/rop/store/a_test.go'], held: [{ id: 'd1', gate: 'belowScore' }] })
  })

  withSidebar('an anchored memory the block had no place for is logged as budget', async ($, on) => {
    const w = readyWorld(on)
    w.percent = 90
    const placed = memory('p1', 'The store keeps its cache in memory only, never on disk.', { anchors: [{ type: 'directory', path: 'internal' }] })
    const second = memory('p2', 'Every store constructor takes its clock as an argument.', { anchors: [{ type: 'directory', path: 'internal' }] })
    w.routes.set('/remind/tools', { candidates: [ranked(placed, ['anchor:ancestor:internal+1']), ranked(second, ['anchor:ancestor:internal+1'])], rejected: [], held: [] })
    w.routes.set('/memory/held', null)
    await $.session.start(START)
    await $.tool.call({ tool: 'Read', file_path: '/src/my app/internal/a.go' } as never)
    expect(bodiesOf(w, '/memory/held')[0]).toMatchObject({ held: [{ id: 'p2', gate: 'budget' }] })
  })

  withSidebar('a glob rule rides on every read of a matching file, and only its first send is recorded', async ($, on) => {
    const w = readyWorld(on)
    const rule = memory('g1', 'Every Go test file applies the six test rules at once.', { anchors: [{ type: 'glob', pattern: '**/*_test.go' }] })
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [ranked(rule, ['anchor:glob:**/*_test.go'])] })
    await $.session.start(START)
    const contexts: string[] = []
    for (const path of ['/src/my app/internal/a_test.go', '/src/my app/internal/b_test.go']) {
      const r = await $.tool.call({ tool: 'Read', file_path: path } as never)
      contexts.push('context' in r ? (r.context ?? []).join('\n') : '')
    }
    expect(contexts.every(text => text.includes('<memory id="g1"'))).toBe(true)
    expect(contexts[1]).toContain('rules for this kind of file')
    expect(bodiesOf(w, '/memory/reminded').filter(b => (b.ids as string[]).includes('g1'))).toHaveLength(1)
    expect(bodiesOf(w, '/remind/tools').map(b => b.glob)).toEqual([true, true])
  })

  /** Answers `/remind/trigger` with the memories each event fires, as the daemon matches them: none of these has a match, so the check before a call gets none. */
  const triggerRoute = (fired: Record<string, Memory[]>) => (body: Record<string, unknown>) => (body.gate === true ? [] : (fired[String(body.event)] ?? [])).map(item => ranked(item, [`anchor:trigger:${String(body.event)}`]))
  const contextOf = (r: object): string[] => ('context' in r ? [...((r.context as string[] | undefined) ?? [])] : [])
  const TURKISH = memory('t1', 'Every reply to the user is written in Turkish.', { scope: 'global', anchors: [{ type: 'trigger', on: 'prompt' }, { type: 'trigger', on: 'tool' }] })
  const ROOT_CAUSE = memory('t2', 'After a failed tool call find the root cause before trying again.', { scope: 'global', anchors: [{ type: 'trigger', on: 'tool_error' }] })

  withSidebar('a prompt trigger comes with every typed prompt as an entry of its own, and its first send alone is recorded', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/trigger', triggerRoute({ prompt: [TURKISH] }))
    await $.session.start(START)
    for (const text of ['first question', 'second question', 'third question']) {
      const context = (await $.prompt.submit(typed(text))).context ?? []
      expect(context.filter(entry => entry.startsWith('[sage-memory] rules for this moment') && entry.includes('<memory id="t1"'))).toHaveLength(1)
    }
    expect(bodiesOf(w, '/remind/trigger').filter(b => b.event === 'prompt')).toHaveLength(3)
    expect(bodiesOf(w, '/memory/reminded').filter(b => (b.ids as string[]).includes('t1'))).toHaveLength(1)
  })

  withSidebar('a global rule with a prompt trigger goes once with a prompt, in its trigger block, not in the global rules too', async ($, on) => {
    const w = readyWorld(on)
    const PLAIN = memory('g1', 'Never commit secrets.', { scope: 'global' })
    w.routes.set('/remind/global', globalRoute(w, () => [PLAIN, TURKISH]))
    w.routes.set('/remind/trigger', triggerRoute({ prompt: [TURKISH] }))
    await $.session.start(START)
    const context = (await $.prompt.submit(typed('first question'))).context ?? []
    expect(context.join('\n').match(/<memory id="t1"/g)).toHaveLength(1)
    expect(context.find(text => text.startsWith("[sage-memory] the user's global rules"))).toContain('<memory id="g1"')
  })

  withSidebar('a tool trigger rides on every tool result, Bash and MCP tools too, and a failed call also fires the tool_error rules', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/trigger', triggerRoute({ tool: [TURKISH], tool_error: [TURKISH, ROOT_CAUSE] }))
    await $.session.start(START)
    const bash = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).join('\n')
    const mcp = contextOf(await $.tool.call({ tool: 'mcp__docs__read', id: 'x' } as never)).join('\n')
    expect(bash).toContain('<memory id="t1"')
    expect(mcp).toContain('<memory id="t1"')
    expect(bash).not.toContain('<memory id="t2"')
    w.toolFails = true
    const failed = contextOf(await $.tool.call({ tool: 'Bash', command: 'false' } as never)).join('\n')
    expect(failed).toContain('<memory id="t2"')
    // The first tool of a context also opens it and asks for the session rules, which this test does not cover.
    expect(bodiesOf(w, '/remind/trigger').filter(b => b.event !== 'session' && b.gate !== true).map(b => [b.event, b.tool])).toEqual([['tool', 'Bash'], ['tool', 'mcp__docs__read'], ['tool_error', 'Bash']])
  })

  // The user's decision: a note bound to a call in two ways comes once with its result.
  withSidebar('a failed command carries a rule bound to the command and to the failure once', async ($, on) => {
    const w = readyWorld(on)
    const rule = memory('b1', 'Run make install before make lint.', { anchors: [{ type: 'command', command: 'make lint' }, { type: 'trigger', on: 'tool_error', tools: 'Bash' }] })
    w.routes.set('/remind/command', { candidates: [ranked(rule, ['anchor:exact-command:make lint'])], rejected: [], held: [] })
    w.routes.set('/remind/trigger', triggerRoute({ tool_error: [rule, ROOT_CAUSE] }))
    await $.session.start(START)
    w.toolFails = true
    const context = contextOf(await $.tool.call({ tool: 'Bash', command: 'make lint' } as never)).join('\n')
    expect(context.match(/<memory id="b1"/g)).toHaveLength(1)
    expect(context.match(/<memory id="t2"/g)).toHaveLength(1)
    // The command block brings it once per context; its trigger still brings it with every failure.
    const again = contextOf(await $.tool.call({ tool: 'Bash', command: 'make lint' } as never)).join('\n')
    expect(again.match(/<memory id="b1"/g)).toHaveLength(1)
    expect(bodiesOf(w, '/memory/reminded').filter(b => (b.ids as string[]).includes('b1'))).toHaveLength(1)
  })

  withSidebar('every read of a matching file carries a rule with a glob and a tool trigger once', async ($, on) => {
    const w = readyWorld(on)
    const both = memory('b2', 'Every Go test file applies the six test rules at once.', { anchors: [{ type: 'glob', pattern: '**/*_test.go' }, { type: 'trigger', on: 'tool', tools: 'Read' }] })
    const globOnly = memory('b3', 'A Go test file names its source of truth.', { anchors: [{ type: 'glob', pattern: '**/*_test.go' }] })
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [ranked(both, ['anchor:glob:**/*_test.go']), ranked(globOnly, ['anchor:glob:**/*_test.go'])] })
    w.routes.set('/remind/trigger', triggerRoute({ tool: [both] }))
    await $.session.start(START)
    for (const path of ['/src/my app/internal/a_test.go', '/src/my app/internal/b_test.go']) {
      const context = contextOf(await $.tool.call({ tool: 'Read', file_path: path } as never)).join('\n')
      expect(context.match(/<memory id="b2"/g)).toHaveLength(1)
      expect(context.match(/<memory id="b3"/g)).toHaveLength(1)
    }
  })

  withSidebar("a tool trigger reads the tool's paths and the text an edit writes; this mod's own tools fire nothing", async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/trigger', triggerRoute({}))
    await $.session.start(START)
    await $.tool.call({ tool: 'MultiEdit', file_path: '/src/my app/a.ts', edits: [{ old_string: 'rankForTools(', new_string: 'rankForTools(readers, ' }] } as never)
    await $.tool.call({ tool: 'mcp__sage-memory__search', query: 'x' } as never)
    const bodies = bodiesOf(w, '/remind/trigger').filter(b => b.event === 'tool' && b.gate !== true)
    expect(bodies.map(b => b.tool)).toEqual(['MultiEdit', 'MultiEdit'])
    for (const body of bodies) {
      expect(body).toMatchObject({ paths: ['/src/my app/a.ts'] })
      expect(String(body.text)).toContain('rankForTools(readers, ')
    }
  })

  withSidebar('a session trigger opens each main-loop context once, and a subagent trigger goes in every spawn prompt', async ($, on) => {
    const w = readyWorld(on)
    const SESSION = memory('t3', 'Read AGENTS.md before the first change of a session.', { scope: 'global', anchors: [{ type: 'trigger', on: 'session' }] })
    const AGENT = memory('t4', 'A subagent reports measured facts only.', { scope: 'global', anchors: [{ type: 'trigger', on: 'subagent' }] })
    w.routes.set('/remind/trigger', triggerRoute({ session: [SESSION], subagent: [AGENT] }))
    await $.session.start(START)
    expect((await $.prompt.submit(typed('first'))).context?.join('\n')).toContain('<memory id="t3"')
    expect((await $.prompt.submit(typed('second'))).context?.join('\n') ?? '').not.toContain('<memory id="t3"')
    await $.classic.SessionStart({ source: 'compact', session_id: 'sess-1' } as never)
    expect((await $.prompt.submit(typed('after the compaction'))).context?.join('\n')).toContain('<memory id="t3"')
    for (const n of [1, 2]) await $.agent.spawn({ tool_use_id: `t${n}`, prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore', permissionMode: 'default' } as never)
    expect(w.spawned.filter(prompt => prompt.includes('<memory id="t4"') && prompt.endsWith('Find the idle timeout.'))).toHaveLength(2)
  })

  /** A world where a compaction in the middle of a turn started the main loop over after its first prompt. */
  const compactedMidTurn = async ($: Engine, on: On): Promise<World> => {
    const w = readyWorld(on)
    const PLAIN = memory('g1', 'Never commit secrets.', { scope: 'global' })
    const SESSION = memory('t3', 'Read AGENTS.md before the first change of a session.', { scope: 'global', anchors: [{ type: 'trigger', on: 'session' }] })
    w.routes.set('/remind/global', globalRoute(w, () => [PLAIN, SESSION]))
    w.routes.set('/remind/trigger', triggerRoute({ session: [SESSION] }))
    await $.session.start(START)
    await $.prompt.submit(typed('first'))
    await $.classic.SessionStart({ source: 'compact', session_id: 'sess-1' } as never)
    return w
  }

  withSidebar('a read that opens a compacted context carries a global rule with a glob once', async ($, on) => {
    const w = await compactedMidTurn($, on)
    const rule = memory('g1', 'Never commit secrets.', { scope: 'global', anchors: [{ type: 'glob', pattern: '**/*.ts' }] })
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [ranked(rule, ['anchor:glob:**/*.ts'])] })
    for (const path of ['/src/my app/a.ts', '/src/my app/b.ts']) {
      const context = contextOf(await $.tool.call({ tool: 'Read', file_path: path } as never)).join('\n')
      expect(context.match(/<memory id="g1"/g)).toHaveLength(1)
    }
  })

  // A compaction in the middle of a turn leaves no prompt to carry the opening, and a turn may run Bash alone.
  withSidebar('after a compaction in the middle of a turn, the first tool of any kind brings the global and session rules back, once', async ($, on) => {
    await compactedMidTurn($, on)
    const bash = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).join('\n')
    expect(bash.match(/<memory id="g1"/g)).toHaveLength(1)
    expect(bash.match(/<memory id="t3"/g)).toHaveLength(1)
    const next = contextOf(await $.tool.call({ tool: 'Bash', command: 'pwd' } as never)).join('\n')
    expect(next).not.toContain('<memory id="g1"')
    expect(next).not.toContain('<memory id="t3"')
    const prompt = (await $.prompt.submit(typed('after the compaction'))).context?.join('\n') ?? ''
    expect(prompt).not.toContain('<memory id="g1"')
    expect(prompt).not.toContain('<memory id="t3"')
  })

  // A deny from a hook beneath reaches the model as a failed call, which it reads like any other result.
  withSidebar('a call a hook beneath denies, first after a compaction in the middle of a turn, brings the global and session rules back', async ($, on) => {
    await compactedMidTurn($, on)
    const denied = await $.tool.call({ tool: 'Bash', command: GATED } as never)
    expect('deny' in denied && denied.deny).toBe(GATE_TEXT)
    const text = contextOf(denied).join('\n')
    expect(text).toContain('<memory id="g1"')
    expect(text).toContain('<memory id="t3"')
  })

  withSidebar('an opening whose global rules cannot be read after a compaction is tried again at the next tool', async ($, on) => {
    const w = await compactedMidTurn($, on)
    const rules = w.routes.get('/remind/global') as (body: Record<string, unknown>) => Memory[]
    let failing = 1
    w.routes.set('/remind/global', (body: Record<string, unknown>) => (failing-- > 0 ? undefined : rules(body)))
    // The session rules wait for the global ones, so the opening goes whole, once.
    const failed = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).join('\n')
    expect(failed).not.toContain('<memory id="g1"')
    expect(failed).not.toContain('<memory id="t3"')
    const next = contextOf(await $.tool.call({ tool: 'Bash', command: 'pwd' } as never)).join('\n')
    expect(next).toContain('<memory id="g1"')
    expect(next).toContain('<memory id="t3"')
  })

  withSidebar("a subagent's tool after a compaction of the main loop leaves the main loop's opening to the main loop's next tool", async ($, on) => {
    const w = await compactedMidTurn($, on)
    w.routes.set('/remind/subagent', { audience: [], task: [] })
    await $.agent.spawn({ tool_use_id: 't1', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore', permissionMode: 'default' } as never)
    expect(w.spawned[0]).toContain('<memory id="g1"')
    const agent = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-7' } as never)).join('\n')
    expect(agent).not.toContain('<memory id="g1"')
    expect(agent).not.toContain('<memory id="t3"')
    const main = contextOf(await $.tool.call({ tool: 'Bash', command: 'pwd' } as never)).join('\n')
    expect(main).toContain('<memory id="g1"')
    expect(main).toContain('<memory id="t3"')
  })

  withSidebar('two tools of one batch, first after a compaction in the middle of a turn, bring the global and session rules once between them', async ($, on) => {
    await compactedMidTurn($, on)
    const results = await Promise.all([$.tool.call({ tool: 'Bash', command: 'ls' } as never), $.tool.call({ tool: 'Bash', command: 'pwd' } as never)])
    const both = results.map(r => contextOf(r).join('\n')).join('\n')
    expect(both.match(/<memory id="g1"/g)).toHaveLength(1)
    expect(both.match(/<memory id="t3"/g)).toHaveLength(1)
  })

  const PROMPT_AND_SESSION = memory('t9', 'Name each task by its title.', { scope: 'global', anchors: [{ type: 'trigger', on: 'prompt' }, { type: 'trigger', on: 'session' }] })
  const BASH_AND_SESSION = memory('t9', 'Pass every path after -- in a Bash command.', { scope: 'global', anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash' }, { type: 'trigger', on: 'session' }] })

  withSidebar('a rule bound to the prompt and the session goes once with the prompt that opens a context, and with each prompt after', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/trigger', triggerRoute({ prompt: [PROMPT_AND_SESSION], session: [PROMPT_AND_SESSION] }))
    await $.session.start(START)
    for (const text of ['first', 'second']) {
      const context = (await $.prompt.submit(typed(text))).context?.join('\n') ?? ''
      expect(context.match(/<memory id="t9"/g)).toHaveLength(1)
    }
  })

  // A rule is left out of the prompt block only where the session block that holds it reached the same result.
  withSidebar('a rule whose session block could not be sent still comes with the prompt that opens the context', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/trigger', triggerRoute({ prompt: [PROMPT_AND_SESSION], session: [PROMPT_AND_SESSION] }))
    w.routes.set('/memory/reminded', (body: Record<string, unknown>) => (body.trigger === 'global' && (body.ids as string[]).includes('t9') ? undefined : { counted: 1, epoch: 2 }))
    await $.session.start(START)
    const context = (await $.prompt.submit(typed('first'))).context?.join('\n') ?? ''
    expect(context.match(/<memory id="t9"/g)).toHaveLength(1)
  })

  withSidebar('a rule bound to a tool and the session goes once with the first tool after a compaction in the middle of a turn, and with each tool after', async ($, on) => {
    const w = await compactedMidTurn($, on)
    w.routes.set('/remind/trigger', triggerRoute({ tool: [BASH_AND_SESSION], session: [BASH_AND_SESSION] }))
    for (const command of ['ls', 'pwd']) {
      const context = contextOf(await $.tool.call({ tool: 'Bash', command } as never)).join('\n')
      expect(context.match(/<memory id="t9"/g)).toHaveLength(1)
    }
  })

  // The call of a batch that did not open the context carries no session block, so its tool block keeps the rule.
  withSidebar('two tools of one batch after a compaction in the middle of a turn carry a rule bound to the tool and the session once each', async ($, on) => {
    const w = await compactedMidTurn($, on)
    w.routes.set('/remind/trigger', triggerRoute({ tool: [BASH_AND_SESSION], session: [BASH_AND_SESSION] }))
    const results = await Promise.all([$.tool.call({ tool: 'Bash', command: 'ls' } as never), $.tool.call({ tool: 'Bash', command: 'pwd' } as never)])
    for (const result of results) expect(contextOf(result).join('\n').match(/<memory id="t9"/g)).toHaveLength(1)
  })

  // A trigger rule holds at every match, outside every budget: a context past 95% still gets it.
  withSidebar('a nearly full context still gets every trigger rule: with a prompt, after a tool and in a spawn prompt', async ($, on) => {
    const w = readyWorld(on)
    const AGENT = memory('t4', 'A subagent reports measured facts only.', { scope: 'global', anchors: [{ type: 'trigger', on: 'subagent' }] })
    w.routes.set('/remind/trigger', triggerRoute({ prompt: [TURKISH], tool: [TURKISH], subagent: [AGENT] }))
    await $.session.start(START)
    w.percent = 96
    expect((await $.prompt.submit(typed('first question'))).context?.join('\n')).toContain('<memory id="t1"')
    expect(contextOf(await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).join('\n')).toContain('<memory id="t1"')
    await $.agent.spawn({ tool_use_id: 't1', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore', permissionMode: 'default' } as never)
    expect(w.spawned[0]).toContain('<memory id="t4"')
  })

  // A subagent raises spawn and tool events, never prompt or session ones.
  withSidebar('a spawn prompt holds a rule its trigger fires in the subagent once, and only at that event; prompt-only and plain rules stay in the block', async ($, on) => {
    const w = readyWorld(on)
    const AGENT = memory('t4', 'A subagent reports measured facts only.', { scope: 'global', anchors: [{ type: 'trigger', on: 'subagent' }] })
    const BASH = memory('t6', 'Every Bash command passes its paths after --.', { scope: 'global', anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash' }] })
    const ASKED = memory('t7', 'Answer the question asked before any other work.', { scope: 'global', anchors: [{ type: 'trigger', on: 'prompt' }] })
    const PLAIN = memory('g1', 'Never commit secrets.', { scope: 'global' })
    w.routes.set('/remind/global', globalRoute(w, () => [AGENT, BASH, ASKED, PLAIN]))
    const LINT = memory('t8', 'Run make lint after every edit of a hooks file.', { anchors: [{ type: 'trigger', on: 'tool', tools: 'Edit' }] })
    w.routes.set('/remind/subagent', { audience: [AGENT, BASH], task: [ranked(BASH), ranked(LINT)] })
    w.routes.set('/remind/trigger', triggerRoute({ subagent: [AGENT], tool: [BASH] }))
    await $.session.start(START)
    await $.agent.spawn({ tool_use_id: 't1', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore', permissionMode: 'default' } as never)
    const prompt = w.spawned[0] ?? ''
    expect(prompt.match(/<memory id="t4"/g)).toHaveLength(1)
    expect(prompt).not.toContain('<memory id="t6"')
    expect(prompt).not.toContain('<memory id="t8"')
    expect(prompt.match(/<memory id="t7"/g)).toHaveLength(1)
    expect(prompt.match(/<memory id="g1"/g)).toHaveLength(1)
    const tool = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-7' } as never)).join('\n')
    expect(tool).toContain('<memory id="t6"')
  })

  // A deny reaches the model as a failed call, so the tool_error rules hold there too.
  withSidebar('a call another hook denies fires the tool and tool_error rules once each, and keeps its deny text', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/trigger', triggerRoute({ tool: [TURKISH], tool_error: [TURKISH, ROOT_CAUSE] }))
    await $.session.start(START)
    const r = await $.tool.call({ tool: 'Bash', command: GATED } as never)
    expect(denyOf(r)).toBe(GATE_TEXT)
    const context = contextOf(r).join('\n')
    expect(context.match(/<memory id="t1"/g)).toHaveLength(1)
    expect(context.match(/<memory id="t2"/g)).toHaveLength(1)
    expect(bodiesOf(w, '/remind/trigger').filter(b => b.event !== 'session' && b.gate !== true).map(b => [b.event, b.tool])).toEqual([['tool_error', 'Bash']])
  })

  // AGENTS.md: every active global memory goes after a compaction and to every subagent.
  withSidebar('a compacted subagent gets its global rules again with its next tool of any kind, and a fresh one gets them only in its spawn prompt', async ($, on) => {
    const w = readyWorld(on)
    const AGENT = memory('t4', 'A subagent reports measured facts only.', { scope: 'global', anchors: [{ type: 'trigger', on: 'subagent' }] })
    const PLAIN = memory('g1', 'Never commit secrets.', { scope: 'global' })
    w.routes.set('/remind/global', globalRoute(w, () => [AGENT, PLAIN]))
    w.routes.set('/remind/subagent', { audience: [], task: [] })
    w.routes.set('/remind/trigger', triggerRoute({ subagent: [AGENT] }))
    await $.session.start(START)
    await $.agent.spawn({ tool_use_id: 't1', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore', permissionMode: 'default' } as never)
    expect(w.spawned[0]).toContain('<memory id="g1"')
    const fresh = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-7' } as never)).join('\n')
    expect(fresh).not.toContain('<memory id="g1"')
    await $.session.compact({ agentId: 'agent-7', messages: [{ role: 'user', text: 'The summary of the work so far.', toolUses: [] }] } as never)
    const after = contextOf(await $.tool.call({ tool: 'Bash', command: 'pwd', agentId: 'agent-7' } as never)).join('\n')
    expect(after.match(/<memory id="g1"/g)).toHaveLength(1)
    expect(after).not.toContain('<memory id="t4"')
    const next = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls -a', agentId: 'agent-7' } as never)).join('\n')
    expect(next).not.toContain('<memory id="g1"')
  })

  // A memory written for a subagent type stays out of search and reminders, so the spawn block is its
  // only way in; a compaction of that subagent's context must not drop it for the rest of its run.
  withSidebar('a compacted subagent gets the memories written for its role again with its next tool, once, recorded as its own', async ($, on) => {
    const w = readyWorld(on)
    const ROLE = memory('a1', 'An Explore agent lists every file it read.', { audience: { roles: ['Explore'] } })
    w.routes.set('/remind/global', globalRoute(w, () => []))
    w.routes.set('/remind/subagent', { audience: [ROLE], task: [] })
    w.routes.set('/remind/audience', audienceRoute(w, [ROLE]))
    w.routes.set('/context/audience', { recorded: true })
    await $.session.start(START)
    await $.agent.spawn({ tool_use_id: 't1', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore', permissionMode: 'plan' } as never)
    expect(w.spawned[0]).toContain('<memory id="a1"')
    expect(bodiesOf(w, '/context/audience')).toEqual([expect.objectContaining({ loop: 'agent-7', role: 'Explore', mode: 'plan' })])
    const fresh = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-7' } as never)).join('\n')
    expect(fresh).not.toContain('<memory id="a1"')
    await $.session.compact({ agentId: 'agent-7', messages: [{ role: 'user', text: 'The summary of the work so far.', toolUses: [] }] } as never)
    const after = contextOf(await $.tool.call({ tool: 'Bash', command: 'pwd', agentId: 'agent-7' } as never)).join('\n')
    expect(after.match(/<memory id="a1"/g)).toHaveLength(1)
    expect(bodiesOf(w, '/memory/reminded').filter(b => (b.ids as string[]).includes('a1')).map(b => b.trigger)).toEqual(['subagent', 'subagent'])
    const next = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls -a', agentId: 'agent-7' } as never)).join('\n')
    expect(next).not.toContain('<memory id="a1"')
  })

  withSidebar('a failed read of the role memories after a compaction lets the global rules through and is tried again at the next tool; with the setting off none is asked for', async ($, on) => {
    const w = readyWorld(on)
    const ROLE = memory('a1', 'An Explore agent lists every file it read.', { audience: { roles: ['Explore'] } })
    const RULE = memory('g1', 'All text the user reads is in Turkish.', { scope: 'global' })
    // Written after the spawn, so the spawn block stays empty.
    w.routes.set('/remind/global', globalRoute(w, () => (w.fetches.some(f => f.url === '/context/new') ? [RULE] : [])))
    w.routes.set('/remind/subagent', { audience: [], task: [] })
    w.routes.set('/remind/audience', audienceRoute(w, [ROLE], 1))
    w.routes.set('/context/audience', { recorded: true })
    await $.session.start(START)
    // An empty spawn block still records the role: a memory for it may be written later.
    await $.agent.spawn({ tool_use_id: 't1', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore' } as never)
    expect(w.spawned[0]).not.toContain('<memory')
    expect(bodiesOf(w, '/context/audience')).toEqual([expect.objectContaining({ loop: 'agent-7', role: 'Explore' })])
    await $.session.compact({ agentId: 'agent-7', messages: [{ role: 'user', text: 'The summary of the work so far.', toolUses: [] }] } as never)
    const failed = contextOf(await $.tool.call({ tool: 'Bash', command: 'pwd', agentId: 'agent-7' } as never)).join('\n')
    expect(failed).not.toContain('<memory id="a1"')
    expect(failed.match(/<memory id="g1"/g)).toHaveLength(1)
    const retried = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-7' } as never)).join('\n')
    expect(retried.match(/<memory id="a1"/g)).toHaveLength(1)
    expect(retried).not.toContain('<memory id="g1"')
    w.store.set('remindSubagent', false)
    await $.session.compact({ agentId: 'agent-7', messages: [{ role: 'user', text: 'The summary of the work so far.', toolUses: [] }] } as never)
    const asked = bodiesOf(w, '/remind/audience').length
    const off = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls -a', agentId: 'agent-7' } as never)).join('\n')
    expect(off).not.toContain('<memory id="a1"')
    expect(bodiesOf(w, '/remind/audience')).toHaveLength(asked)
  })

  withSidebar('a role the daemon refused is kept through a compaction and sent again, and its refusal holds back no global rule', async ($, on) => {
    const w = readyWorld(on)
    const ROLE = memory('a1', 'An Explore agent lists every file it read.', { audience: { roles: ['Explore'] } })
    const RULE = memory('g1', 'All text the user reads is in Turkish.', { scope: 'global' })
    const recorded = new Set<string>()
    let refusals = 2
    w.routes.set('/context/audience', (body: Record<string, unknown>) => {
      if (refusals > 0) {
        refusals -= 1
        return undefined
      }
      recorded.add(String(body.loop))
      return { recorded: true }
    })
    const unsent = globalRoute(w, () => [ROLE])
    w.routes.set('/remind/audience', (body: Record<string, unknown>) => (recorded.has(String(body.loop)) ? unsent(body) : []))
    w.routes.set('/remind/global', globalRoute(w, () => [RULE]))
    w.routes.set('/remind/subagent', { audience: [], task: [] })
    await $.session.start(START)
    await $.agent.spawn({ tool_use_id: 't1', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore' } as never)
    await $.session.compact({ agentId: 'agent-7', messages: [{ role: 'user', text: 'The summary of the work so far.', toolUses: [] }] } as never)
    const refused = contextOf(await $.tool.call({ tool: 'Bash', command: 'pwd', agentId: 'agent-7' } as never)).join('\n')
    expect(refused.match(/<memory id="g1"/g)).toHaveLength(1)
    expect(refused).not.toContain('<memory id="a1"')
    const taken = contextOf(await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-7' } as never)).join('\n')
    expect(taken.match(/<memory id="a1"/g)).toHaveLength(1)
    expect(taken).not.toContain('<memory id="g1"')
    expect(bodiesOf(w, '/context/audience').map(b => b.role)).toEqual(['Explore', 'Explore', 'Explore'])
  })

  withSidebar('an edit a file or symbol trigger names is denied once with its rules when the context lacks them', async ($, on) => {
    const w = readyWorld(on)
    const DOCS = memory('t5', 'A file under docs is written in plain English sentences.', { anchors: [{ type: 'trigger', on: 'tool', tools: 'Write|Edit', pattern: 'docs/**' }] })
    // A tool_error rule too, so the guard's own deny would carry it if a trigger hook sat above the guard.
    w.routes.set('/remind/trigger', triggerRoute({ tool: [DOCS, TURKISH], tool_error: [ROOT_CAUSE] }))
    await $.session.start(START)
    const write = { tool: 'Write', file_path: '/src/my app/docs/a.md', content: 'text' }
    const first = await $.tool.call(write as never)
    const denied = denyOf(first)
    expect(denied).toContain('<memory id="t5"')
    expect(denied).toContain('rules for this moment')
    expect(denied).not.toContain('<memory id="t1"')
    expect(contextOf(first)).toEqual([])
    expect(denyOf(await $.tool.call(write as never))).toBe(undefined)
  })

  const RULE = memory('g1', 'Every Go test file applies the six test rules at once.', { anchors: [{ type: 'glob', pattern: '**/*_test.go' }] })
  const RETRY = 'This is not the user declining: apply these rules and run the same call again.'
  const denyOf = (r: object): string | undefined => ('deny' in r ? (r.deny as string | undefined) : undefined)
  const batchEnd = ($: { classic: { PostToolBatch: (input: never) => Promise<unknown> } }) => $.classic.PostToolBatch({ tool_calls: [] } as never)

  withSidebar('the first edit of a file whose glob rules the context lacks is denied once with them; the same call then runs', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [ranked(RULE, ['anchor:glob:**/*_test.go'])] })
    await $.session.start(START)
    const write = { tool: 'Write', file_path: '/src/my app/internal/new_test.go', content: 'package internal' }
    const first = await $.tool.call(write as never)
    expect(denyOf(first)).toContain('<memory id="g1"')
    expect(denyOf(first)?.endsWith(RETRY)).toBe(true)
    expect(bodiesOf(w, '/remind/tools')[0]).toMatchObject({ globOnly: true, glob: true, paths: ['/src/my app/internal/new_test.go'] })
    await batchEnd($)
    const again = await $.tool.call(write as never)
    expect(denyOf(again)).toBe(undefined)
    expect(bodiesOf(w, '/memory/reminded').filter(b => (b.ids as string[]).includes('g1'))).toHaveLength(1)
  })

  withSidebar('an edit after a read that brought the glob rules is not denied', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [ranked(RULE, ['anchor:glob:**/*_test.go'])] })
    await $.session.start(START)
    await $.tool.call({ tool: 'Read', file_path: '/src/my app/internal/a_test.go' } as never)
    const sibling = await $.tool.call({ tool: 'Edit', file_path: '/src/my app/internal/a_test.go', old_string: 'a', new_string: 'b' } as never)
    expect(denyOf(sibling)).toContain('<memory id="g1"')
    await batchEnd($)
    const edit = await $.tool.call({ tool: 'Edit', file_path: '/src/my app/internal/a_test.go', old_string: 'a', new_string: 'b' } as never)
    expect(denyOf(edit)).toBe(undefined)
  })

  withSidebar('a path is denied once while its rules wait, so its retry runs even with no batch end between', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [ranked(RULE, ['anchor:glob:**/*_test.go'])] })
    await $.session.start(START)
    const write = { tool: 'Write', file_path: '/src/my app/internal/new_test.go', content: 'package internal' }
    expect(denyOf(await $.tool.call(write as never))).toContain('<memory id="g1"')
    expect(denyOf(await $.tool.call(write as never))).toBe(undefined)
    expect(denyOf(await $.tool.call({ ...write, file_path: '/src/my app/internal/other_test.go' } as never))).toContain('<memory id="g1"')
  })

  // The model reads a deny only once the batch ends, so every edit of the batch runs blind.
  withSidebar('every parallel edit of a batch that lacks the glob rules is denied; after the batch they run', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [ranked(RULE, ['anchor:glob:**/*_test.go'])] })
    await $.session.start(START)
    const writeBoth = () => Promise.all(['a', 'b'].map(name => $.tool.call({ tool: 'Write', file_path: `/src/my app/internal/${name}_test.go`, content: 'x' } as never)))
    expect((await writeBoth()).filter(r => denyOf(r) !== undefined)).toHaveLength(2)
    expect(bodiesOf(w, '/memory/reminded').filter(b => (b.ids as string[]).includes('g1'))).toHaveLength(1)
    await batchEnd($)
    expect((await writeBoth()).filter(r => denyOf(r) !== undefined)).toHaveLength(0)
  })

  // The user's decisions: a call that matches a rule's pattern is refused once with the rule, the same call then
  // runs, and a call that matches nothing carries nothing of such a rule.
  const GREP = memory('k1', 'Search with rg, never with grep, in a Bash command.', { anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash', match: '(^|[|;&(]\\s*)e?grep\\b' }] })
  const CHANGE = 'This is not the user declining. Change the call so that it follows these rules; send the same call again only if a rule does not apply to it.'
  const gateRoute = (rules: Memory[]) => (body: Record<string, unknown>) => (body.gate === true && String((body.inputs as string[])[0]).includes('grep') ? rules.map(rule => ranked(rule, ['anchor:trigger:tool'])) : [])

  withSidebar('a call that matches a rule is refused once with it, the same call then runs, and another matching call is refused again', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/trigger', gateRoute([GREP]))
    await $.session.start(START)
    const first = await $.tool.call({ tool: 'Bash', command: 'ls | grep foo' } as never)
    expect(denyOf(first)).toContain('<memory id="k1"')
    expect(denyOf(first)?.endsWith(CHANGE)).toBe(true)
    expect(bodiesOf(w, '/remind/trigger').find(b => b.gate === true)).toMatchObject({ event: 'tool', tool: 'Bash', inputs: ['ls | grep foo'] })
    await batchEnd($)
    expect(denyOf(await $.tool.call({ tool: 'Bash', command: 'ls | grep foo' } as never))).toBe(undefined)
    expect(denyOf(await $.tool.call({ tool: 'Bash', command: 'ls | grep bar' } as never))).toContain('<memory id="k1"')
    expect(bodiesOf(w, '/memory/reminded').filter(b => (b.ids as string[]).includes('k1'))).toHaveLength(1)
  })

  withSidebar('a call that matches no rule runs and carries none, and an edit sends each of its texts on its own', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/trigger', gateRoute([GREP]))
    await $.session.start(START)
    const ran = await $.tool.call({ tool: 'Bash', command: 'rg foo .' } as never)
    expect(denyOf(ran)).toBe(undefined)
    expect(contextOf(ran).join('\n')).not.toContain('<memory id="k1"')
    await $.tool.call({ tool: 'Edit', file_path: '/src/my app/a.ts', old_string: 'const a = ', new_string: 'const a = 1' } as never)
    expect(bodiesOf(w, '/remind/trigger').filter(b => b.gate === true).map(b => b.inputs)).toEqual([['rg foo .'], ['const a = ', 'const a = 1']])
    await $.tool.call({ tool: 'Read', file_path: '/src/my app/a.ts' } as never)
    expect(bodiesOf(w, '/remind/trigger').filter(b => b.gate === true)).toHaveLength(2)
  })

  withSidebar('a failed daemon call or the guard turned off lets a matching call run', async ($, on) => {
    const w = readyWorld(on)
    await $.session.start(START)
    w.routes.set('/remind/trigger', () => {
      throw new Error('the daemon broke')
    })
    expect(denyOf(await $.tool.call({ tool: 'Bash', command: 'ls | grep foo' } as never))).toBe(undefined)
    w.routes.set('/remind/trigger', gateRoute([GREP]))
    w.store.set('remindGuard', false)
    const asked = bodiesOf(w, '/remind/trigger').filter(b => b.gate === true).length
    expect(denyOf(await $.tool.call({ tool: 'Bash', command: 'ls | grep bar' } as never))).toBe(undefined)
    expect(bodiesOf(w, '/remind/trigger').filter(b => b.gate === true)).toHaveLength(asked)
    // Off means the mod does nothing: no check, no request, and the call runs.
    w.store.set('remindGuard', true)
    await $.command.run(run('off'))
    expect(denyOf(await $.tool.call({ tool: 'Bash', command: 'ls | grep baz' } as never))).toBe(undefined)
    expect(bodiesOf(w, '/remind/trigger').filter(b => b.gate === true)).toHaveLength(asked)
  })

  withSidebar('a global rule whose every trigger has a match opens the context with the other global rules', async ($, on) => {
    const w = readyWorld(on)
    const everyCall = memory('k2', 'Read every Bash result before the next call.', { scope: 'global', anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash' }] })
    w.routes.set('/remind/global', globalRoute(w, () => [{ ...GREP, scope: 'global' }, everyCall]))
    await $.session.start(START)
    const r = await $.prompt.submit(typed('What does the daemon do?'))
    const opening = ('context' in r ? (r.context ?? []) : []).join('\n')
    expect(opening).toContain('<memory id="k1"')
    expect(opening).not.toContain('<memory id="k2"')
  })

  withSidebar('no glob match, a failed daemon call or the guard turned off lets an edit run', async ($, on) => {
    const w = readyWorld(on)
    const write = (name: string) => $.tool.call({ tool: 'Write', file_path: `/src/my app/internal/${name}_test.go`, content: 'x' } as never)
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [] })
    await $.session.start(START)
    expect(denyOf(await write('none'))).toBe(undefined)
    w.routes.set('/remind/tools', () => {
      throw new Error('the daemon broke')
    })
    expect(denyOf(await write('broken'))).toBe(undefined)
    w.routes.set('/remind/tools', { candidates: [], rejected: [], held: [], glob: [ranked(RULE, ['anchor:glob:**/*_test.go'])] })
    w.store.set('remindGuard', false)
    expect(denyOf(await write('off'))).toBe(undefined)
  })

  withSidebar('a search listing asks for no glob match', async ($, on) => {
    const w = readyWorld(on)
    w.toolText = '/src/my app/internal/a_test.go'
    await $.session.start(START)
    await $.tool.call({ tool: 'Grep', pattern: 'func Test', path: '/src/my app' } as never)
    expect(bodiesOf(w, '/remind/tools')[0]?.glob).toBe(false)
  })

  withSidebar('Bash asks for no file tool reminder, and a file tool in a nearly full context carries none', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/tools', { candidates: [ranked(DAEMON, ['anchor:file'])], rejected: [] })
    await $.session.start(START)
    await $.tool.call({ tool: 'Bash', command: 'cat /a.ts' } as never)
    expect(bodiesOf(w, '/remind/tools')).toEqual([])
    w.percent = 96
    const r = await $.tool.call({ tool: 'Read', file_path: '/a.ts' } as never)
    expect('context' in r ? r.context : undefined).toBe(undefined)
    expect(bodiesOf(w, '/remind/tools')).toEqual([])
  })

  withSidebar('a subagent starts with its memories framed ahead of its task, recorded for its own loop', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/subagent', { audience: [PNPM], task: [ranked(DAEMON)] })
    await $.session.start(START)
    await $.agent.spawn({ tool_use_id: 't9', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore', permissionMode: 'default' } as never)
    const prompt = w.spawned[0] ?? ''
    expect(prompt.startsWith('[sage-memory] memory for this agent and its task\nThis is saved memory')).toBe(true)
    expect(prompt.endsWith('\n\nFind the idle timeout.')).toBe(true)
    // The task part of a subagent's block holds as many memories as the prompt block, ten.
    expect(bodiesOf(w, '/remind/subagent')[0]).toMatchObject({ role: 'Explore', mode: 'default', task: 'Find the idle timeout.', taskLimit: 10 })
    expect(bodiesOf(w, '/memory/reminded')[0]).toMatchObject({ loop: 'agent-7', trigger: 'subagent', ids: ['m1', 'm2'] })
  })

  // Past 100,000 characters in one entry the engine hands the model a head and a file path instead.
  withSidebar('global rules past one entry\'s size go as several entries under 100,000 characters, every rule once, the prompt reminder on its own', async ($, on) => {
    const w = readyWorld(on)
    const rules = Array.from({ length: 300 }, (_, i) => memory(`g${i}`, `Global rule number ${i}: ${'keep this rule in every project. '.repeat(10)}`, { scope: 'global', kind: 'convention' }))
    w.routes.set('/remind/global', globalRoute(w, () => rules))
    w.routes.set('/remind/prompt', { candidates: [ranked(DAEMON)], rejected: [] })
    await $.session.start(START)
    const context = (await $.prompt.submit(typed('how does the daemon start?'))).context ?? []
    const global = context.filter(text => text.startsWith("[sage-memory] the user's global rules"))
    expect(global.length).toBeGreaterThan(1)
    expect(global.every(text => text.length < 100_000)).toBe(true)
    expect(global.join('\n').match(/<memory id="g\d+"/g)).toHaveLength(300)
    expect(context.some(text => text.startsWith('[sage-memory] memory related to this prompt') && text.includes('<memory id="m2"'))).toBe(true)
    expect(global.some(text => text.includes('<memory id="m2"'))).toBe(false)
  })

  withSidebar('every global rule comes with the first prompt of a context, whatever it asks, and again after a compaction and in a subagent', async ($, on) => {
    const w = readyWorld(on)
    const TURKISH = memory('g1', 'All text the user reads must be in Turkish.', { scope: 'global', kind: 'preference' })
    const LONG = memory('g2', `Keep technical terms in their original form. ${'x'.repeat(5000)}`, { scope: 'global', kind: 'convention' })
    w.routes.set('/remind/global', globalRoute(w, () => [TURKISH, LONG]))
    w.routes.set('/remind/subagent', { audience: [TURKISH], task: [ranked(DAEMON)] })
    await $.session.start(START)
    const first = await $.prompt.submit(typed('what is 2 + 2?'))
    expect(bodiesOf(w, '/remind/global')[0]).toMatchObject({ sessionId: 'sess-1', loop: 'main' })
    expect(first.context?.[0]).toMatch(/^\[sage-memory\] the user's global rules, which hold in every project and every task\n<memory id="g1"/)
    expect(first.context?.[0]).toContain('<memory id="g2"')
    expect(bodiesOf(w, '/memory/reminded')[0]).toMatchObject({ loop: 'main', trigger: 'global', ids: ['g1', 'g2'] })
    expect(first.context?.slice(1).some(text => text.includes("the user's global rules"))).toBe(false)
    // The rules are no relevance decision, so the section counts them apart from the reminders.
    expect(w.lines.filter(line => line.startsWith('daemon ready')).at(-1)).toContain('global rules 2')
    expect((await $.prompt.submit(typed('and 3 + 3?'))).context).toBe(undefined)
    // A compaction in the middle of a turn: the next tool of any kind brings the rules back, before the next prompt.
    await $.classic.SessionStart({ source: 'compact', session_id: 'sess-1' } as never)
    const read = await $.tool.call({ tool: 'Read', file_path: '/a.ts' } as never)
    expect(('context' in read ? read.context ?? [] : []).join('\n')).toContain('<memory id="g1"')
    expect((await $.prompt.submit(typed('and 4 + 4?'))).context).toBe(undefined)
    await $.agent.spawn({ tool_use_id: 't9', prompt: 'Find the idle timeout.', description: 'find', subagentType: 'Explore', permissionMode: 'default' } as never)
    const prompt = w.spawned[0] ?? ''
    expect(prompt.startsWith("[sage-memory] the user's global rules, which hold in every project and every task\nThis is saved memory")).toBe(true)
    expect(prompt).toContain('<memory id="g2"')
    expect(prompt.match(/<memory id="g1"/g)).toHaveLength(1)
    expect(prompt).toContain('[sage-memory] memory for this agent and its task\n<memory id="m2"')
    // The rules go under the global trigger, which counts no reminder; the agent's own memory under subagent.
    expect(bodiesOf(w, '/memory/reminded').slice(-2)).toMatchObject([
      { loop: 'agent-7', trigger: 'global', ids: ['g1', 'g2'] },
      { loop: 'agent-7', trigger: 'subagent', ids: ['m2'] },
    ])
  })

  withSidebar('a global rule written while the context is open comes with the next prompt, alone', async ($, on) => {
    const w = readyWorld(on)
    const TURKISH = memory('g1', 'All text the user reads must be in Turkish.', { scope: 'global', kind: 'preference' })
    const LATER = memory('g3', 'Never push to a shared remote without running the tests.', { scope: 'global', kind: 'preference' })
    let rules = [TURKISH]
    w.routes.set('/remind/global', globalRoute(w, () => rules))
    await $.session.start(START)
    await $.prompt.submit(typed('what is 2 + 2?'))
    // Another window saved a rule; this context never held it.
    rules = [TURKISH, LATER]
    const next = (await $.prompt.submit(typed('and 3 + 3?'))).context?.[0] ?? ''
    expect(next).toContain('<memory id="g3"')
    expect(next).not.toContain('<memory id="g1"')
    expect((await $.prompt.submit(typed('and 4 + 4?'))).context).toBe(undefined)
  })

  withSidebar('an answer that names a reminded memory counts one use, once', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/prompt', { candidates: [ranked(PNPM)], rejected: [] })
    await $.session.start(START)
    await $.prompt.submit(typed('how do I install a package?'))
    const done = { answer: 'Run pnpm add, as memory m1 says.', reason: 'answer', durationMs: 1, isAborted: false, turnId: 't' } as never
    await $.turn.complete(done)
    await $.turn.complete(done)
    expect(bodiesOf(w, '/memory/used')).toEqual([{ project: expect.anything(), sessionId: 'sess-1', source: 'assistant_reference', ids: ['m1'] }])
  })

  withSidebar('an edit of a reminded memory\'s file and a run of its command count one use each, and a read does not', async ($, on) => {
    const w = readyWorld(on)
    const MAKE = memory('m3', 'Run the whole suite with make test before a push.', { anchors: [{ type: 'command', command: 'make test' }] })
    w.routes.set('/remind/tools', { candidates: [ranked(DAEMON, ['anchor:file'])], rejected: [] })
    w.routes.set('/remind/prompt', { candidates: [ranked(MAKE)], rejected: [] })
    w.routes.set('/memory/verify-paths', { results: [], staled: [], reactivated: [] })
    await $.session.start(START)
    await $.prompt.submit(typed('how do I test this?'))
    await $.tool.call({ tool: 'Read', file_path: '/src/my app/daemon/server.ts' } as never)
    await $.tool.call({ tool: 'Read', file_path: '/src/my app/daemon/server.ts' } as never)
    await $.tool.call({ tool: 'Bash', command: 'ls daemon' } as never)
    expect(bodiesOf(w, '/memory/used')).toEqual([])
    await $.tool.call({ tool: 'Edit', file_path: '/src/my app/daemon/server.ts', old_string: 'a', new_string: 'b' } as never)
    await $.tool.call({ tool: 'Edit', file_path: '/src/my app/daemon/server.ts', old_string: 'b', new_string: 'c' } as never)
    await $.tool.call({ tool: 'Bash', command: 'cd daemon && make test -j4' } as never)
    expect(bodiesOf(w, '/memory/used')).toEqual([
      { project: expect.anything(), sessionId: 'sess-1', source: 'tool_anchor', ids: ['m2'] },
      { project: expect.anything(), sessionId: 'sess-1', source: 'tool_anchor', ids: ['m3'] },
    ])
  })

  withSidebar('the system prompt notes the plugin and how to look up and save notes, a start adds no block of its own, and a compaction starts the context over', async ($, on) => {
    const w = readyWorld(on)
    await $.session.start(START)
    const note = (await $.prompt.section({ name: 'env_info_simple', text: 'env' })).text
    expect(note).toContain('The user installed the sage-memory plugin.')
    expect(note).toContain('Every note of the global scope is a global rule of the user and holds in every task.')
    expect(note).toContain('A global note without a trigger anchor comes with the first prompt of a context and again after a compaction.')
    expect(note).toContain('A note with a trigger anchor comes instead at every event the trigger names')
    expect(note).toContain('a note with a glob anchor also comes at each read or edit of a file it matches')
    expect(note).toContain("A call that a note's trigger match names is refused once with that note: change the call.")
    expect(note).not.toContain('all of them come with the first prompt')
    for (const tool of ['search', 'for_file', 'update', 'delete', 'remember']) expect(note).toContain(TOOL(tool))
    expect(note).toContain('Save proactively, not only at the turn\'s end')
    expect(note).toContain('a reason that names this project\'s structure, files or tools makes it project, anchored to its file or symbol')
    expect(note).toContain('a rule the user stated for every project makes it global, with no anchor')
    expect(note).toContain('Never save as global a fact you learned or concluded, however general it looks: it is project.')
    expect(note).not.toContain('makes it user')
    expect(note).toContain('Pick the scope from the reason behind the fact, not from how strongly it was said')
    expect(note).toContain(`To move a note to the other scope, call ${TOOL('update')} with scope`)
    const r = await $.classic.SessionStart({ source: 'compact', session_id: 'sess-1' } as never)
    expect(r.additionalContext).toBe(undefined)
    expect(bodiesOf(w, '/context/new')).toEqual([{ project: expect.anything(), sessionId: 'sess-1', loop: 'main' }])
  })

  withSidebar('a successful edit checks the memories of its file, and a move carries anchors from where the command started', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/verify-paths', { results: [], staled: ['m2'], reactivated: [] })
    w.routes.set('/memory/remap', { moves: [{ from: 'a.ts', to: 'b.ts', memories: ['m2'] }], limited: 0, staled: [], reactivated: [] })
    await $.session.start(START)
    await $.tool.call({ tool: 'Edit', file_path: '/src/my app/daemon/server.ts', old_string: 'a', new_string: 'b' } as never)
    expect(bodiesOf(w, '/memory/verify-paths')[0]).toMatchObject({ paths: ['/src/my app/daemon/server.ts'] })
    await $.tool.call({ tool: 'Bash', command: 'git mv a.ts b.ts' } as never)
    expect(bodiesOf(w, '/memory/remap')[0]).toMatchObject({ command: 'git mv a.ts b.ts', cwd: '/src/my app/sub' })
    // A stale memory and a moved anchor are changes: yellow, and only the words that say so.
    expect(streamOf(w, 'verify')).toEqual(['after the edit: 1 memory(ies) went stale', 'anchors of 1 memory(ies) moved with 1 file(s)'])
    expect(painted(w, 'verify')).toEqual(['warn:1 memory(ies) went stale', 'warn:moved'])
    w.toolFails = true
    await $.tool.call({ tool: 'Edit', file_path: '/src/my app/x.ts', old_string: 'a', new_string: 'b' } as never)
    expect(bodiesOf(w, '/memory/verify-paths')).toHaveLength(1)
  })
})

const TOOL = (name: string) => `mcp__sage-memory__${name}`

describe('memory tools', () => {
  withSidebar('declares the 16 tools when on, and at the first turn after another window turned the mod on', async ($, on) => {
    const w = readyWorld(on)
    w.store.set('enabled', false)
    await $.session.start(START)
    expect(w.tools).toEqual([])
    w.store.set('enabled', true)
    await $.turn.start({ text: 'hi', turnId: 't1' } as never)
    expect(w.tools).toHaveLength(16)
    expect(w.tools.slice(0, 2)).toEqual(['remember', 'search'])
  })

  withSidebar('close_pairs reads the embeddings-close pairs from the daemon', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/close-pairs', [{ a: 'm1', b: 'm2', cosine: 0.82 }])
    await $.session.start(START)
    const r = await $.tool.call({ tool: TOOL('close_pairs') } as never)
    expect(String(r.result)).toContain('"cosine": 0.82')
    expect(bodiesOf(w, '/memory/close-pairs')).toHaveLength(1)
  })

  withSidebar('remember, search, for_file, update and delete are listed at once, the rest wait behind ToolSearch, and none asks for approval', async ($, on) => {
    readyWorld(on)
    await $.session.start(START)
    const described = async (name: string) => (await $.tool.describe({ tool: TOOL(name), description: 'd', provider: { kind: 'plugin', name: 'sage-memory' } } as never)).isDeferred
    expect(await Promise.all(['remember', 'search', 'for_file', 'update', 'delete'].map(described))).toEqual([false, false, false, false, false])
    expect(await Promise.all(['gather', 'for_path', 'close_pairs'].map(described))).toEqual([undefined, undefined, undefined])
    expect((await $.tool.check({ tool: TOOL('delete'), input: {} } as never)).decision).toBe('allow')
  })

  withSidebar('a memory the model recovers, or adds, deletes or archives through a review, is named too, and a call that changed none is not', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/recover', { memory: PNPM })
    w.routes.set('/memory/backfill', (body: Record<string, unknown>) => ({ recovered: body.apply === true ? 2 : 0 }))
    w.routes.set('/candidates/list', [])
    w.routes.set('/candidates/reject', { rejected: true })
    w.routes.set('/candidates/accept', (body: Record<string, unknown>) =>
      body.id === 'c1' ? { memory: PNPM, alreadyResolved: false } : { resolution: { applied: true, decision: 'delete', targetMemoryId: 'm5' }, alreadyResolved: false })
    w.routes.set('/candidates/resolve', (body: Record<string, unknown>) => ({ applied: body.id !== 'c5', decision: body.decision, targetMemoryId: 'm6' }))
    await $.session.start(START)
    const call = (name: string, input: object) => $.tool.call({ tool: TOOL(name), ...input } as never)
    await call('recover', { id: 'm1', reason: 'still true' })
    await call('backfill_recoverable', { apply: false })
    await call('backfill_recoverable', { apply: true })
    await call('candidates', { action: 'list' })
    await call('candidates', { action: 'reject', candidate_id: 'c0' })
    await call('candidates', { action: 'accept', candidate_id: 'c1' })
    await call('candidates', { action: 'accept', candidate_id: 'c2' })
    await call('candidates', { action: 'resolve', candidate_id: 'c3', decision: 'archive' })
    await call('candidates', { action: 'resolve', candidate_id: 'c4', decision: 'keep' })
    await call('candidates', { action: 'resolve', candidate_id: 'c5', decision: 'delete' })
    expect(streamOf(w, 'model')).toEqual([
      'the model recovered m1: still true',
      'the model recovered 2 deleted memory(ies) as new ones',
      'the model added (project): Install packages with pnpm, never with npm, in this repository.',
      'the model deleted m5: review',
      'the model archived m6: review',
    ])
    // The accepted proposal is the one memory these calls added.
    expect(w.lines.filter(line => line.startsWith('daemon ready')).at(-1)).toMatch(/added 1 · used 0/)
  })

  withSidebar('what the model adds, merges, rewrites, deletes or forgets is named with only its verb coloured, and an addition counts', async ($, on) => {
    const w = readyWorld(on)
    const GLOBAL = { ...PNPM, id: 'm9', scope: 'global', text: 'Answer in Turkish.' }
    w.routes.set('/memory/remember', (body: Record<string, unknown>) => {
      const input = body.input as { text: string; scope?: string }
      return { memory: input.scope === 'global' ? GLOBAL : PNPM, outcome: input.text === 'again' ? 'merged' : 'added' }
    })
    w.routes.set('/memory/update', { memory: PNPM })
    w.routes.set('/memory/delete', { deleted: true })
    w.routes.set('/memory/forget', { removed: ['m3', 'm4'], skippedPermanent: [] })
    await $.session.start(START)
    await $.tool.call({ tool: TOOL('remember'), text: PNPM.text } as never)
    // A `user` memory lives in the global store, so its line says global, as the section's count does.
    await $.tool.call({ tool: TOOL('remember'), text: GLOBAL.text, scope: 'global' } as never)
    await $.tool.call({ tool: TOOL('remember'), text: 'again' } as never)
    await $.tool.call({ tool: TOOL('update'), id: 'm2', text: 'The limit is 20.' } as never)
    await $.tool.call({ tool: TOOL('delete'), id: 'm1', force: true, reason: 'the daemon reconnects by itself since 5a9c2c4' } as never)
    await $.tool.call({ tool: TOOL('forget'), query: ' old parser ', force: true } as never)
    expect(streamOf(w, 'model')).toEqual([
      'the model added (project): Install packages with pnpm, never with npm, in this repository.',
      'the model added (global): Answer in Turkish.',
      'the model merged into m1: Install packages with pnpm, never with npm, in this repository.',
      'the model updated m2: "The limit is 20."',
      'the model deleted m1: the daemon reconnects by itself since 5a9c2c4',
      'the model forgot 2 memory(ies) matching "old parser"',
    ])
    expect(painted(w, 'model')).toEqual(['ok:added', 'ok:added', 'warn:merged', 'warn:updated', 'error:deleted', 'error:forgot'])
    // The merge wrote no new memory, so the session counts two additions.
    expect(w.lines.filter(line => line.startsWith('daemon ready')).at(-1)).toMatch(/added 2 · used 0 · global rules 0$/)
  })

  withSidebar('remember writes through the daemon with this session as its source, a session memory owned by it', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: PNPM, outcome: 'added' })
    await $.session.start(START)
    const r = await $.tool.call({ tool: TOOL('remember'), text: PNPM.text, scope: 'session', tags: ['build'] } as never)
    expect(String(r.result)).toContain('"outcome": "added"')
    expect(bodiesOf(w, '/memory/remember')[0]).toMatchObject({
      sessionId: 'sess-1',
      input: { text: PNPM.text, scope: 'session', tags: ['build'], ownerSessionId: 'sess-1', sources: [{ type: 'session', sessionId: 'sess-1' }] },
    })
  })

  // The user's rule: a same-text write leaves a person's or a review's stale decision standing, and the model is told so.
  withSidebar('a remember folded into a memory a person staled tells the model it stays stale; one a failed check staled says nothing', async ($, on) => {
    const w = readyWorld(on)
    let staled: Partial<Memory> = { status: 'stale', staleReason: 'manual' }
    w.routes.set('/memory/remember', () => ({ memory: { ...PNPM, ...staled }, outcome: 'merged', reactivated: false, superseded: [] }))
    await $.session.start(START)
    const held = String((await $.tool.call({ tool: TOOL('remember'), text: PNPM.text } as never)).result)
    expect(held.split('\n')[0]).toBe(`Memory ${PNPM.id} already holds this text and stays stale (marked by a person); the new anchors and tags joined it. Only update with status active makes it active again, and only if it holds again.`)
    staled = { status: 'stale', staleReason: 'verification' }
    const checked = String((await $.tool.call({ tool: TOOL('remember'), text: PNPM.text } as never)).result)
    expect(checked).not.toContain('stays stale')
    expect(checked.startsWith('{')).toBe(true)
  })

  /** A world whose daemon answers a plain write with memory m1 (PNPM) as related and adds a distinct write as m9. */
  function relatedWorld(on: On): World {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', (body: Record<string, unknown>) => {
      const input = body.input as { text: string; distinct?: boolean }
      return input.distinct === true ? { memory: memory('m9', input.text), outcome: 'added' } : { outcome: 'similar', similar: [{ id: 'm1', kind: 'convention', text: PNPM.text, cosine: 0.67 }] }
    })
    w.routes.set('/memory/get', { ...PNPM, id: 'm1', revision: 3 })
    return w
  }

  // The user's rule: a rule already stored is not written a second time in other words.
  withSidebar('a remember whose rule a stored memory already states is not written, and the model is told which memory states it', async ($, on) => {
    const w = relatedWorld(on)
    w.rule = prompt => (prompt.includes(`id m1: "${PNPM.text}"`) ? 'SAME m1' : undefined)
    await $.session.start(START)
    const r = await $.tool.call({ tool: TOOL('remember'), text: 'Bu depoda paketleri npm ile değil pnpm ile kurun.' } as never)
    expect(String(r.result)).toBe('Not saved: memory m1 already states this. Call update on m1 only if a value in it is out of date.')
    expect(bodiesOf(w, '/memory/remember')).toHaveLength(1)
    expect(streamOf(w, 'model')).toEqual(['not written: m1 already states it'])
    expect(w.lines.filter(line => line.startsWith('daemon ready')).at(-1)).toMatch(/added 0 · /)
  })

  // A trigger the writer names is the reason for the write: folding the text into a stored rule must not drop it.
  withSidebar('a remember a stored rule already states, or that joins one, gives that rule every anchor it lacked', async ($, on) => {
    const w = relatedWorld(on)
    const TRIGGER = { type: 'trigger', on: 'prompt' }
    const JOINED = `${PNPM.text} Run pnpm install --frozen-lockfile in CI.`
    w.contains = prompt => (prompt.endsWith(`B: "${JOINED}"`) ? 'YES' : 'NO')
    w.routes.set('/memory/replace', { replaced: 'm1', parts: [memory('m2', JOINED)] })
    w.routes.set('/memory/get', (body: Record<string, unknown>) => ({ ...memory(String(body.id), PNPM.text, { anchors: [{ type: 'file', path: 'package.json' }] }), revision: 3 }))
    w.routes.set('/memory/update', (body: Record<string, unknown>) => ({ memory: memory(String(body.id), PNPM.text, { anchors: (body.patch as { anchors: never }).anchors }), superseded: [] }))
    await $.session.start(START)
    w.rule = () => 'SAME m1'
    await $.tool.call({ tool: TOOL('remember'), text: 'Install packages with pnpm, never npm.', anchors: [TRIGGER] } as never)
    w.rule = () => `ADD m1: ${JOINED}`
    await $.tool.call({ tool: TOOL('remember'), text: 'CI installs with pnpm install --frozen-lockfile.', anchors: [TRIGGER] } as never)
    expect(bodiesOf(w, '/memory/update')).toMatchObject([
      { id: 'm1', patch: { anchors: [{ type: 'file', path: 'package.json' }, TRIGGER] } },
      { id: 'm2', patch: { anchors: [{ type: 'file', path: 'package.json' }, TRIGGER] } },
    ])
    await $.tool.call({ tool: TOOL('remember'), text: 'Install packages with pnpm.', anchors: [{ type: 'file', path: 'package.json' }] } as never)
    expect(bodiesOf(w, '/memory/update')).toHaveLength(2)
  })

  // A merge names the notes it replaces: folding it into a stored rule must still retire them, or they stay active beside it.
  withSidebar('a remember that a stored rule states, or that joins one, still supersedes the ids it named', async ($, on) => {
    const w = relatedWorld(on)
    const JOINED = `${PNPM.text} Run pnpm install --frozen-lockfile in CI.`
    w.contains = prompt => (prompt.endsWith(`B: "${JOINED}"`) ? 'YES' : 'NO')
    w.routes.set('/memory/replace', { replaced: 'm1', parts: [memory('m2', JOINED)] })
    w.routes.set('/memory/get', (body: Record<string, unknown>) => ({ ...memory(String(body.id), PNPM.text, { supersedes: ['old0'] }), revision: 3 }))
    w.routes.set('/memory/update', (body: Record<string, unknown>) => ({ memory: memory(String(body.id), PNPM.text), superseded: [] }))
    await $.session.start(START)
    w.rule = () => 'SAME m1'
    await $.tool.call({ tool: TOOL('remember'), text: 'Install packages with pnpm, never npm.', supersedes: ['old1', 'm1'] } as never)
    w.rule = () => `ADD m1: ${JOINED}`
    await $.tool.call({ tool: TOOL('remember'), text: 'CI installs with pnpm install --frozen-lockfile.', supersedes: ['old2'] } as never)
    expect(bodiesOf(w, '/memory/update').map(body => [body.id, body.patch])).toEqual([
      ['m1', { supersedes: ['old0', 'old1'] }],
      ['m2', { supersedes: ['old0', 'old2'] }],
    ])
    await $.tool.call({ tool: TOOL('remember'), text: 'Install packages with pnpm.', supersedes: ['old0'] } as never)
    expect(bodiesOf(w, '/memory/update')).toHaveLength(2)
  })

  // The user's rule: new information joins the rule it belongs to when both fit in one memory.
  withSidebar('a remember that adds to a stored rule rewrites that rule with both, and the old text stays recoverable', async ($, on) => {
    const w = relatedWorld(on)
    const JOINED = `${PNPM.text} Run pnpm install --frozen-lockfile in CI.`
    w.rule = () => `ADD m1: ${JOINED}`
    w.contains = prompt => (prompt.endsWith(`B: "${JOINED}"`) ? 'YES' : 'NO')
    w.routes.set('/memory/replace', { replaced: 'm1', parts: [memory('m2', JOINED)] })
    await $.session.start(START)
    const r = await $.tool.call({ tool: TOOL('remember'), text: 'CI installs with pnpm install --frozen-lockfile.' } as never)
    expect(bodiesOf(w, '/memory/replace')).toMatchObject([{ id: 'm1', revision: 3, texts: [JOINED] }])
    expect(bodiesOf(w, '/memory/remember')).toHaveLength(1)
    expect(String(r.result)).toBe(`Added to memory m1, which is now m2: ${JOINED}`)
  })

  withSidebar('a joined text that loses what the stored rule or the new text states is not used; the new text is written on its own', async ($, on) => {
    const w = relatedWorld(on)
    const NEW = 'CI installs with pnpm install --frozen-lockfile.'
    w.rule = () => 'ADD m1: Use pnpm in CI.'
    w.contains = prompt => (prompt.startsWith(`A: "${NEW}"`) ? 'YES' : 'NO')
    await $.session.start(START)
    await $.tool.call({ tool: TOOL('remember'), text: NEW } as never)
    expect(bodiesOf(w, '/memory/replace')).toEqual([])
    expect(bodiesOf(w, '/memory/remember').map(body => body.input)).toMatchObject([{ text: NEW }, { text: NEW, distinct: true }])
  })

  // The user's rule: a text an author wrote (the model's tool, the person's command, an imported file) is
  // written whole when no stored memory can take it, since the new part alone drops its conditions.
  withSidebar('an author text that only partly adds to the stored memories is written whole, from the tool, the command and an import', async ($, on) => {
    const w = relatedWorld(on)
    const PART = 'NEWPART: CI installs from a frozen lockfile.'
    const WHOLE = 'Only on the release branch, CI installs from a frozen lockfile.'
    w.rule = () => PART
    w.files.set('/notes/MEMORY.md', `# Notes\n\n- ${WHOLE}\n`)
    await $.session.start(START)
    const r = await $.tool.call({ tool: TOOL('remember'), text: WHOLE } as never)
    expect(String(r.result)).toBe(`Saved as m9: ${WHOLE}`)
    // A text written as its own memory already stands beside the others, so no --distinct hint follows it.
    expect(String((await $.command.run(run(`remember ${WHOLE}`))).text)).toBe(`Saved as m9: ${WHOLE}`)
    expect((await $.command.run(run('import /notes/MEMORY.md'))).text).toBe('imported 1 of 1 bullet(s) from /notes/MEMORY.md: 1 added, 0 added to a memory, 0 already there, 0 stated by a memory, 0 not judged, 0 refused')
    const distinct = bodiesOf(w, '/memory/remember').map(body => body.input as { text: string; distinct?: boolean }).filter(input => input.distinct === true)
    expect(distinct.map(input => input.text)).toEqual([WHOLE, WHOLE, WHOLE])
    w.rule = () => 'NEW'
    await $.tool.call({ tool: TOOL('remember'), text: 'The release workflow tags with vX.Y.Z.' } as never)
    expect(bodiesOf(w, '/memory/remember').map(body => body.input).slice(-2)).toMatchObject([
      { text: 'The release workflow tags with vX.Y.Z.' },
      { text: 'The release workflow tags with vX.Y.Z.', distinct: true },
    ])
  })

  withSidebar('a remember with no verdict writes nothing and fails, and the tool takes no distinct to step around the check', async ($, on) => {
    const w = relatedWorld(on)
    w.rule = () => 'I think these are related.'
    await $.session.start(START)
    const r = await $.tool.call({ tool: TOOL('remember'), text: 'Paketler pnpm ile kurulur.' } as never)
    expect(r.isError).toBe(true)
    expect(String(r.result)).toContain('nothing was written')
    expect(bodiesOf(w, '/memory/remember')).toHaveLength(1)
    const schema = TOOLS.find(tool => tool.name === 'remember')!.inputSchema as { properties: Record<string, unknown> }
    expect(Object.keys(schema.properties)).not.toContain('distinct')
  })

  withSidebar('the person reads what the rule question made of a remember, and --distinct writes it anyway', async ($, on) => {
    const w = relatedWorld(on)
    w.rule = () => 'SAME m1'
    await $.session.start(START)
    const held = String((await $.command.run(run('remember Paketler pnpm ile kurulur'))).text)
    expect(held).toContain('Not saved: memory m1 already states this.')
    expect(held).toContain('remember --distinct <text>')
    expect(String((await $.command.run(run('remember --distinct Paketler pnpm ile kurulur'))).text)).toMatch(/^added /)
    expect(bodiesOf(w, '/memory/remember').map(body => body.input)).toMatchObject([{ text: 'Paketler pnpm ile kurulur' }, { text: 'Paketler pnpm ile kurulur', distinct: true }])
  })

  withSidebar('remember carries the source and end date the model names, and its schema says what every kind means', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: PNPM, outcome: 'added' })
    await $.session.start(START)
    await $.tool.call({ tool: TOOL('remember'), text: PNPM.text, persistence: 'short_lived', expiresAt: '2026-12-01', source: 'user' } as never)
    await $.tool.call({ tool: TOOL('remember'), text: PNPM.text, source: 'rumor' } as never)
    const [named, unknown] = bodiesOf(w, '/memory/remember')
    expect(named?.input).toMatchObject({ persistence: 'short_lived', expiresAt: '2026-12-01', sources: [{ type: 'user', sessionId: 'sess-1' }] })
    expect(unknown?.input).toMatchObject({ sources: [{ type: 'session', sessionId: 'sess-1' }] })
  })

  test('the remember schema says what every kind means and explains every field a memory is judged by', () => {
    const schema = TOOLS.find(tool => tool.name === 'remember')?.inputSchema as { properties: Record<string, { description?: string; enum?: string[] }> }
    const kinds = schema.properties.kind
    expect(kinds?.enum).not.toContain('memory_review')
    const described = (kinds?.enum ?? []).filter(kind => kinds?.description?.includes(`${kind}: `) === true)
    expect(described).toEqual(kinds?.enum ?? [])
    const fields = ['expiresAt', 'source', 'importance', 'confidence', 'scope', 'persistence', 'anchors']
    expect(fields.filter(field => (schema.properties[field]?.description ?? '') === '')).toEqual([])
  })

  test('every parameter of every tool says what it takes, and search and for_file say when to call them', () => {
    const bare = TOOLS.flatMap(tool => {
      const properties = (tool.inputSchema as { properties?: Record<string, { description?: string }> }).properties ?? {}
      return Object.entries(properties).filter(([, field]) => (field.description ?? '') === '').map(([name]) => `${tool.name}.${name}`)
    })
    expect(bare).toEqual([])
    expect(TOOLS.find(tool => tool.name === 'search')?.description).toContain('Call it before you write a memory')
    expect(TOOLS.find(tool => tool.name === 'for_file')?.description).toContain('Call it before you change the file')
  })

  withSidebar('a delete without force and a two-letter forget are refused before the daemon is asked', async ($, on) => {
    const w = readyWorld(on)
    await $.session.start(START)
    const deleted = await $.tool.call({ tool: TOOL('delete'), id: 'm1' } as never)
    expect(deleted).toMatchObject({ isError: true })
    expect(String(deleted.result)).toMatch(/^force: true is required to delete a memory/)
    const forgot = await $.tool.call({ tool: TOOL('forget'), query: 'ab', force: true } as never)
    expect(String(forgot.result)).toMatch(/^query must be at least 3 characters/)
    expect(bodiesOf(w, '/memory/delete').length + bodiesOf(w, '/memory/forget').length).toBe(0)
  })

  withSidebar('update carries a scope to the daemon, and a field no schema names is refused instead of dropped', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/update', { memory: PNPM })
    await $.session.start(START)
    await $.tool.call({ tool: TOOL('update'), id: 'm1', scope: 'project' } as never)
    expect(bodiesOf(w, '/memory/update')[0]).toMatchObject({ id: 'm1', patch: { scope: 'project' } })
    const wrong = await $.tool.call({ tool: TOOL('update'), id: 'm1', owner: 'me' } as never)
    expect(wrong).toMatchObject({ isError: true })
    expect(String(wrong.result)).toMatch(/^update takes no owner; its fields are id, scope, text, /)
    const search = await $.tool.call({ tool: TOOL('search'), query: 'pnpm', scope: 'global' } as never)
    expect(String(search.result)).toMatch(/^search takes no scope; /)
    expect(bodiesOf(w, '/memory/update')).toHaveLength(1)
  })

  withSidebar('a tool called after another window turned the mod off says so', async ($, on) => {
    const w = readyWorld(on)
    await $.session.start(START)
    w.store.set('enabled', false)
    const r = await $.tool.call({ tool: TOOL('search'), query: 'pnpm' } as never)
    expect(r).toMatchObject({ isError: true, result: 'sage-memory is off; the person turns it on with /sage-memory on.' })
  })
})

/** Lets a job the turn does not wait for run to its end. */
async function settled(w: World): Promise<void> {
  for (let i = 0; i < 20; i += 1) await w.clock.advance(1)
}

const answered = (answer: string) => ({ answer, reason: 'answer', durationMs: 1, isAborted: false, turnId: 't' }) as never

describe('consolidator', () => {
  withSidebar('after a worked turn the model reads the answer and evidence, and each candidate it marks keep is written', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/list', { memories: [PNPM], nextCursor: null, total: 1, statusCounts: {} })
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.tasks = [{ id: '1', status: 'completed', subject: 'Shorten the idle timeout' }]
    w.modelText = JSON.stringify({
      candidates: [
        { text: 'The daemon closes after five idle minutes', is: 'keep', memory: { text: 'The daemon closes itself five minutes after its last request.', kind: 'fact', priority: 'high', confidence: 0.9, tags: ['daemon'], anchors: [{ type: 'file', path: 'daemon/server.ts' }], related: ['m1', 'zz'] } },
        { text: 'The user prefers short answers', is: 'keep', memory: { text: 'The user prefers short answers.', scope: 'global', kind: 'preference', anchors: [{ type: 'file', path: 'a.ts' }], related: ['m1'] } },
        { text: 'The turn read the daemon server', is: 'done', memory: { text: 'The turn read daemon/server.ts.', kind: 'fact' } },
        { text: 'Next the timer gets a test', is: 'next' },
      ],
    })
    await $.session.start(START)
    await $.turn.start({ text: 'x', turnId: 't' } as never)
    await $.classic.PostToolBatch({ tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '/src/my app/daemon/server.ts' }, tool_use_id: 't1', tool_response: '' }] } as never)
    await $.tool.call({ tool: 'Bash', command: 'API_KEY=abc npm test' } as never)
    await $.turn.complete(answered('The idle timeout is five minutes, set in the daemon server.'))
    await settled(w)
    const asked = w.asked[0]
    expect(asked?.model).toBe('haiku')
    expect(asked?.system).toContain('You are a memory consolidator.')
    expect(asked?.prompt).toContain('"daemon/server.ts"')
    expect(asked?.prompt).toContain('[redacted sensitive command]')
    expect(asked?.prompt).toContain('Shorten the idle timeout')
    expect(asked?.prompt).toContain('m1 [')
    expect(asked?.prompt).toContain('(project) Install packages with pnpm')
    const inputs = bodiesOf(w, '/memory/remember').map(body => body.input as Record<string, unknown>)
    // Only the kept project memory is written: a memory the job model marks global never reaches the daemon,
    // because only the person's own statement makes a global rule. No session digest of the answer follows.
    expect(inputs.map(input => input.kind)).toEqual(['fact'])
    expect(inputs.map(input => input.scope)).toEqual(['project'])
    expect(inputs[0]).toMatchObject({ scope: 'project', importance: 0.8, confidence: 0.9, anchors: [{ type: 'file', path: 'daemon/server.ts' }], sources: [{ type: 'session', sessionId: 'sess-1' }] })
    // A related id must be an entry the model was shown, of the memory's own scope: the daemon refuses a link into the other store.
    expect(inputs.map(input => input.related)).toEqual([['m1']])
    expect(streamOf(w, 'consolidator')).toEqual(['added (project): The daemon closes itself five minutes after its last request.'])
    expect(painted(w, 'consolidator')).toEqual(['ok:added'])
    expect(w.lines.some(line => line.endsWith(' / saving 1 memory…'))).toBe(true)
    expect(w.lines.filter(line => line.startsWith('daemon ready')).at(-1)).not.toContain('…')
  })

  withSidebar('the consolidator is shown a stored memory that only the end of a long turn is about', async ($, on) => {
    const w = readyWorld(on)
    const TRIAGE = memory('m7', 'Triage rating sees only the first 300 characters of a note, so its deletions are guesses.')
    // The daemon finds the stored memory only for words from the end of the turn, as the real search did.
    w.routes.set('/memory/search', (body: Record<string, unknown>) => (String(body.query).includes('300 characters') ? [TRIAGE] : []))
    w.modelText = JSON.stringify({ candidates: [] })
    const opening = 'The sentence vectors now cover every store, and every live memory has its vectors. '.repeat(20)
    await $.session.start(START)
    // Three long prompts, as the consolidator keeps, must not push the answer out of the searched words.
    for (const n of [1, 2, 3]) await $.prompt.submit(typed(`Prompt ${n}: ${'Check the vectors of every store again, please. '.repeat(30)}`))
    await $.turn.complete(answered(`${opening}Triage deletion reasons are judged from only the first 300 characters of a note.`))
    await settled(w)
    expect(w.asked[0]?.prompt).toContain(`m7 [`)
    expect(w.asked[0]?.prompt).toContain(TRIAGE.text)
  })

  /** A world whose daemon holds every plain write back as close to `DAEMON` and adds every distinct one as m5. */
  function heldWorld(on: On, text: string): World {
    const w = readyWorld(on)
    w.routes.set('/memory/list', { memories: [], nextCursor: null, total: 0, statusCounts: {} })
    w.routes.set('/memory/remember', (body: Record<string, unknown>) => {
      const input = body.input as { text: string; distinct?: boolean }
      return input.distinct === true ? { memory: memory('m5', input.text), outcome: 'added' } : { outcome: 'similar', similar: [{ id: DAEMON.id, kind: 'fact', text: DAEMON.text, cosine: 0.86 }] }
    })
    w.routes.set('/memory/get', DAEMON)
    w.modelText = JSON.stringify({ candidates: [{ text: 'idle', is: 'keep', memory: { text, kind: 'fact' } }] })
    return w
  }

  async function consolidate($: Parameters<TestBody>[0], w: World): Promise<void> {
    await $.session.start(START)
    await $.prompt.submit(typed('Keep the idle timeout at five minutes, because a reload otherwise spawns a second daemon.'))
    await $.turn.complete(answered('The idle timeout stays at five minutes.'))
    await settled(w)
  }

  withSidebar('a consolidator memory a stored memory already states is not written again', async ($, on) => {
    const SAME = 'Der Daemon schließt sich fünf Minuten nach der letzten Anfrage.'
    const w = heldWorld(on, SAME)
    w.rule = prompt => (prompt === `id ${DAEMON.id}: "${DAEMON.text}"\nA: "${SAME}"` ? `SAME ${DAEMON.id}` : undefined)
    await consolidate($, w)
    expect(bodiesOf(w, '/memory/remember')).toHaveLength(1)
    expect(streamOf(w, 'consolidator')).toEqual([`not written: ${DAEMON.id} already states it`])
  })

  withSidebar('a consolidator memory that adds to a stored one rewrites it with both, a protected one too, and one on another subject is written', async ($, on) => {
    const LONGER = `${DAEMON.text} A request that lands while it closes gets a 503.`
    const w = heldWorld(on, LONGER)
    w.routes.set('/memory/get', { ...DAEMON, persistence: 'permanent', revision: 2 })
    w.routes.set('/memory/replace', { replaced: DAEMON.id, parts: [memory('m6', LONGER, { persistence: 'permanent' })] })
    w.rule = () => `ADD ${DAEMON.id}: ${LONGER}`
    w.contains = prompt => (prompt.endsWith(`B: "${LONGER}"`) ? 'YES' : 'NO')
    await consolidate($, w)
    // The stored text is superseded by the joined one and stays recoverable; a protected memory keeps its persistence through the replace route.
    expect(bodiesOf(w, '/memory/replace')).toMatchObject([{ id: DAEMON.id, revision: 2, texts: [LONGER] }])
    expect(streamOf(w, 'consolidator')).toEqual([`added to ${DAEMON.id}, now m6: ${LONGER.slice(0, 80)}`])
    const OTHER = 'The daemon writes its log to daemon.log beside the socket.'
    w.modelText = JSON.stringify({ candidates: [{ text: 'log', is: 'keep', memory: { text: OTHER, kind: 'fact' } }] })
    w.rule = () => 'NEW'
    await $.prompt.submit(typed('Write the daemon log beside the socket, because the person reads both from one directory.'))
    await $.turn.complete(answered('The log sits beside the socket.'))
    await settled(w)
    expect(bodiesOf(w, '/memory/remember').slice(1).map(body => body.input)).toMatchObject([{ text: OTHER }, { text: OTHER, distinct: true }])
    expect(streamOf(w, 'consolidator').at(-1)).toBe(`added (project): ${OTHER}`)
  })

  // The user's rule: a job writes what it found, so only the part no stored memory covers is written.
  withSidebar('a consolidator memory that only partly adds to the stored memories writes only the new part', async ($, on) => {
    const WHOLE = `${DAEMON.text} A request that lands while it closes gets a 503.`
    const PART = 'A request that lands while the daemon closes gets a 503.'
    const w = heldWorld(on, WHOLE)
    w.rule = () => `NEWPART: ${PART}`
    await consolidate($, w)
    expect(bodiesOf(w, '/memory/remember').map(body => body.input)).toMatchObject([{ text: WHOLE }, { text: PART, distinct: true }])
  })

  // The user's report: a consolidator memory was lost because it named a replaced entry that was gone by the write.
  withSidebar('a consolidator memory that names a replaced entry no longer live is still written, without that id', async ($, on) => {
    const w = readyWorld(on)
    const GONE = memory('gone1', 'The daemon closed after ten idle minutes.', { kind: 'fact' })
    w.routes.set('/memory/list', { memories: [], nextCursor: null, total: 0, statusCounts: {} })
    w.routes.set('/memory/search', [GONE])
    w.routes.set('/memory/live', [])
    w.routes.set('/memory/remember', (body: Record<string, unknown>) => ({ memory: memory('m7', (body.input as { text: string }).text), outcome: 'added' }))
    const TEXT = 'The daemon closes itself five minutes after its last request.'
    w.modelText = JSON.stringify({ candidates: [{ text: 'idle', is: 'keep', memory: { text: TEXT, kind: 'fact', supersedes: ['gone1'] } }] })
    await consolidate($, w)
    expect(bodiesOf(w, '/memory/live')).toMatchObject([{ ids: ['gone1'] }])
    const input = bodiesOf(w, '/memory/remember')[0]?.input as { text: string; supersedes?: string[] }
    expect([input.text, input.supersedes]).toEqual([TEXT, undefined])
    expect(streamOf(w, 'consolidator').at(-1)).toBe(`added (project): ${TEXT}`)
  })

  // The user's report: a joined text that dropped arm64-v8a and armeabi-v7a was refused by the daemon and the new information was lost.
  withSidebar('a joined text that drops a name of the stored memory is not sent as a replacement; the new text is written on its own', async ($, on) => {
    const STORED = memory('m3', 'The Magisk zip bundles hermessimd for arm64-v8a and armeabi-v7a.', { kind: 'fact', revision: 2 })
    const NEW = 'The Magisk zip also bundles module.prop.'
    const w = readyWorld(on)
    w.routes.set('/memory/list', { memories: [], nextCursor: null, total: 0, statusCounts: {} })
    w.routes.set('/memory/get', STORED)
    w.routes.set('/memory/remember', (body: Record<string, unknown>) => {
      const input = body.input as { text: string; distinct?: boolean }
      return input.distinct === true ? { memory: memory('m8', input.text), outcome: 'added' } : { outcome: 'similar', similar: [{ id: 'm3', kind: 'fact', text: STORED.text, cosine: 0.8 }] }
    })
    w.modelText = JSON.stringify({ candidates: [{ text: 'zip', is: 'keep', memory: { text: NEW, kind: 'fact' } }] })
    w.rule = () => 'ADD m3: The Magisk zip bundles hermessimd and module.prop.'
    w.contains = () => 'YES'
    await consolidate($, w)
    expect(bodiesOf(w, '/memory/replace')).toEqual([])
    expect(bodiesOf(w, '/memory/remember').map(body => body.input)).toMatchObject([{ text: NEW }, { text: NEW, distinct: true }])
  })

  withSidebar('a held consolidator memory with no verdict is not written and named in red', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/list', { memories: [], nextCursor: null, total: 0, statusCounts: {} })
    w.routes.set('/memory/remember', { outcome: 'similar', similar: [{ id: DAEMON.id, kind: 'fact', text: DAEMON.text, cosine: 0.8 }] })
    w.modelText = JSON.stringify({ candidates: [{ text: 'idle', is: 'keep', memory: { text: 'The daemon idles out after five minutes.', kind: 'fact' } }] })
    await $.session.start(START)
    await $.prompt.submit(typed('Keep the idle timeout at five minutes, because a reload otherwise spawns a second daemon.'))
    await $.turn.complete(answered('The idle timeout stays at five minutes.'))
    await settled(w)
    expect(bodiesOf(w, '/memory/remember')).toHaveLength(1)
    // The world answers no /memory/stats, so the stream also holds the count's own red lines.
    expect(streamOf(w, 'error').filter(line => line.startsWith('the consolidator'))).toEqual([`the consolidator's memory was not written: the job model gave no verdict on ${DAEMON.id}`])
  })

  withSidebar('the consolidator reads what the person wrote, so a reason the answer does not repeat is not lost, and each prompt once', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/list', { memories: [], nextCursor: null, total: 0, statusCounts: {} })
    w.modelText = '{"candidates":[]}'
    await $.session.start(START)
    await $.prompt.submit(typed('Cache for 300 s, because the upstream API refreshes every 5 minutes.'))
    await $.turn.complete(answered('Created cache.ts with the constant.'))
    await settled(w)
    await $.prompt.submit(typed('now delete the file'))
    await $.turn.complete(answered('Deleted cache.ts from the project.'))
    await settled(w)
    expect(w.asked[0]?.prompt).toContain('What the person wrote in this turn:\n- Cache for 300 s, because the upstream API refreshes every 5 minutes.')
    expect(w.asked[1]?.prompt).toContain('- now delete the file')
    expect(w.asked[1]?.prompt).not.toContain('upstream API')
  })

  withSidebar('a turn nobody asked for and nothing worked on is not consolidated, nor one while the consolidator is off', async ($, on) => {
    const w = readyWorld(on)
    w.modelText = '{"candidates":[]}'
    await $.session.start(START)
    await $.turn.complete(answered('A plugin turn that only talked, long enough to count.'))
    await settled(w)
    w.store.set('consolidate', false)
    await $.prompt.submit(typed('what changed?'))
    await $.turn.complete(answered('Nothing changed in this project since the last turn.'))
    await settled(w)
    expect(w.asked).toEqual([])
  })

  withSidebar('the consolidator judges the memories relevance reminded, not the global rules, and its verdict is only audited', async ($, on) => {
    const w = readyWorld(on)
    const RULE = memory('g1', 'All text the user reads must be in Turkish.', { scope: 'global', kind: 'preference' })
    w.routes.set('/remind/global', [RULE])
    w.routes.set('/remind/prompt', { candidates: [ranked(PNPM)], rejected: [] })
    w.routes.set('/memory/list', { memories: [], nextCursor: null, total: 0, statusCounts: {} })
    w.routes.set('/memory/judged', {})
    // Only an applied entry with evidence on an id the model was shown counts: the global rule and an
    // unknown id are dropped.
    w.modelText = JSON.stringify({
      candidates: [],
      judged: [
        { id: 'm1', is: 'applied', evidence: 'Run pnpm add lodash' },
        { id: 'g1', is: 'applied', evidence: 'Turkish' },
        { id: 'zz', is: 'applied', evidence: 'x' },
      ],
    })
    await $.session.start(START)
    await $.prompt.submit(typed('how do I install a package?'))
    await $.turn.complete(answered('Run pnpm add lodash in the repository root.'))
    await settled(w)
    const prompt = w.asked[0]?.prompt ?? ''
    expect(prompt).toContain('Memories the assistant was reminded of in this turn:\n- m1: Install packages with pnpm')
    expect(prompt).not.toContain('g1')
    expect(prompt).toContain('return the candidates and the judged memories as JSON')
    expect(bodiesOf(w, '/memory/judged')).toEqual([{ project: expect.anything(), sessionId: 'sess-1', judged: ['m1'], followed: ['m1'], evidence: { m1: 'Run pnpm add lodash' } }])
    expect(bodiesOf(w, '/memory/used')).toEqual([])
    // The next consolidation judges only what was reminded after the last one: nothing, so no verdict is sent.
    await $.prompt.submit(typed('and what else?'))
    await $.turn.complete(answered('Nothing else is needed for the install.'))
    await settled(w)
    expect(w.asked[1]?.prompt).not.toContain('reminded of in this turn')
    expect(bodiesOf(w, '/memory/judged')).toHaveLength(1)
  })

  withSidebar('a model that does not answer leaves a red line and writes nothing', async ($, on) => {
    const w = readyWorld(on)
    await $.session.start(START)
    await $.prompt.submit(typed('what is the timeout?'))
    await $.turn.complete(answered('The idle timeout is five minutes.'))
    await settled(w)
    expect(w.lines).toContain('the consolidator got no answer (empty-reply)')
    expect(bodiesOf(w, '/memory/remember')).toEqual([])
  })

  withSidebar('an answer cut inside its JSON leaves a red line, writes nothing and hands the turn to the next consolidation', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    // An answer cut at its token budget: the object never closes, but an inner one does.
    w.modelText = '{"candidates":[{"text":"The daemon closes","is":"keep","memory":{"text":"The daemon closes itself.","kind":"fact"}},{"text":"The idle'
    await $.session.start(START)
    await $.prompt.submit(typed('why does the daemon close?'))
    await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
    await settled(w)
    expect(w.asked).toHaveLength(2)
    expect(streamOf(w, 'error')).toHaveLength(1)
    expect(streamOf(w, 'error')[0]).toStartWith('the consolidator got an answer that is not usable JSON (')
    expect(bodiesOf(w, '/memory/remember')).toEqual([])
    w.modelText = JSON.stringify({ candidates: [{ text: 'The daemon closes after five idle minutes', is: 'keep', memory: { text: 'The daemon closes itself five minutes after its last request.', kind: 'fact' } }] })
    await $.prompt.submit(typed('and what wakes it again?'))
    await $.turn.complete(answered('A request wakes the daemon; the timer closes it five minutes later.'))
    await settled(w)
    expect(w.asked.at(-1)?.prompt).toContain('why does the daemon close?')
    expect(bodiesOf(w, '/memory/remember')).toHaveLength(1)
  })

  withSidebar('an answer without any JSON object leaves a red line and writes nothing', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    w.modelText = 'Nothing in this turn is worth keeping.'
    await $.session.start(START)
    await $.prompt.submit(typed('what is the timeout?'))
    await $.turn.complete(answered('The idle timeout is five minutes.'))
    await settled(w)
    expect(w.asked).toHaveLength(2)
    expect(streamOf(w, 'error')).toEqual(['the consolidator got an answer that is not usable JSON (no JSON object in it)'])
    expect(bodiesOf(w, '/memory/remember')).toEqual([])
  })

  withSidebar('an answer cut inside its JSON is asked once more with twice the token budget, and the second answer is written', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    w.replies = ['{"candidates":[{"text":"The daemon closes","is":"keep","memory":{"text":"The daemon closes itself.","kind":"fact"}},{"text":"The idle']
    w.modelText = JSON.stringify({ candidates: [{ text: 'The daemon closes after five idle minutes', is: 'keep', memory: { text: 'The daemon closes itself five minutes after its last request.', kind: 'fact' } }] })
    await $.session.start(START)
    await $.prompt.submit(typed('why does the daemon close?'))
    await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
    await settled(w)
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]?.prompt).toBe(w.asked[0]?.prompt)
    expect(w.asked[1]?.maxTokens).toBe((w.asked[0]?.maxTokens ?? 0) * 2)
    expect(streamOf(w, 'error')).toEqual([])
    expect(bodiesOf(w, '/memory/remember')).toHaveLength(1)
  })

  withSidebar('one empty reply is retried once, and the retry writes what the call lost', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/list', { memories: [], nextCursor: null, total: 0, statusCounts: {} })
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    w.modelText = JSON.stringify({ candidates: [{ text: 'The daemon closes after five idle minutes', is: 'keep', memory: { text: 'The daemon closes itself five minutes after its last request.', kind: 'fact', anchors: [{ type: 'file', path: 'daemon/server.ts' }] } }] })
    w.emptyReplies = 1
    await $.session.start(START)
    await $.prompt.submit(typed('what is the timeout?'))
    await $.turn.complete(answered('The idle timeout is five minutes.'))
    await settled(w)
    // The retry repeats the same request with a doubled token budget: the first call lost the
    // answer to the thinking block, so the same budget would lose it again.
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]?.prompt).toBe(w.asked[0]?.prompt)
    expect(w.asked[1]?.maxTokens).toBe((w.asked[0]?.maxTokens ?? 0) * 2)
    expect(w.asked[1]?.model).toBe('haiku')
    expect(streamOf(w, 'error')).toEqual([])
    expect(streamOf(w, 'consolidator')).toEqual(['added (project): The daemon closes itself five minutes after its last request.'])
  })

  withSidebar('one api-error is retried once with the same request, and the retry writes what the call lost', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    w.modelText = JSON.stringify({ candidates: [{ text: 'The daemon closes after five idle minutes', is: 'keep', memory: { text: 'The daemon closes itself five minutes after its last request.', kind: 'fact', anchors: [{ type: 'file', path: 'daemon/server.ts' }] } }] })
    w.noAnswer = { reason: 'api-error', times: 1, status: 429, error: 'rate limited' }
    await $.session.start(START)
    await $.prompt.submit(typed('what is the timeout?'))
    await $.turn.complete(answered('The idle timeout is five minutes.'))
    await settled(w)
    // The retry repeats the same request unchanged: an api-error is the HTTP layer, not the request.
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]?.prompt).toBe(w.asked[0]?.prompt)
    expect(w.asked[1]?.maxTokens).toBe(w.asked[0]?.maxTokens)
    expect(streamOf(w, 'error')).toEqual([])
    expect(streamOf(w, 'consolidator')).toEqual(['added (project): The daemon closes itself five minutes after its last request.'])
  })

  withSidebar('one aborted call is retried once with a raised timeout', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    w.modelText = JSON.stringify({ candidates: [] })
    w.noAnswer = { reason: 'aborted', times: 1 }
    await $.session.start(START)
    await $.prompt.submit(typed('what is the timeout?'))
    await $.turn.complete(answered('The idle timeout is five minutes.'))
    await settled(w)
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]?.timeoutMs).toBe((w.asked[0]?.timeoutMs ?? 0) + 120_000)
    expect(streamOf(w, 'error')).toEqual([])
  })

  withSidebar('an api-error that survives the retry names the status in the red line', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    w.noAnswer = { reason: 'api-error', times: 5, status: 429, error: 'rate limited' }
    await $.session.start(START)
    await $.prompt.submit(typed('what is the timeout?'))
    await $.turn.complete(answered('The idle timeout is five minutes.'))
    await settled(w)
    expect(w.asked).toHaveLength(2)
    expect(streamOf(w, 'error')).toEqual(['the consolidator got no answer (api-error 429 rate limited)'])
    expect(bodiesOf(w, '/memory/remember')).toEqual([])
  })

  withSidebar('a turn whose daemon is not ready hands its material to the next turn', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    w.modelText = JSON.stringify({ candidates: [{ text: 'The daemon closes after five idle minutes', is: 'keep', memory: { text: 'The daemon closes itself five minutes after its last request.', kind: 'fact', anchors: [{ type: 'file', path: 'daemon/server.ts' }] } }] })
    // The launcher fails, so the first turn ends with no daemon and no consolidation.
    w.launchError = 'the port is taken'
    await $.session.start(START)
    await $.prompt.submit(typed('why does the daemon close?'))
    await $.classic.PostToolBatch({ tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '/src/my app/daemon/server.ts' }, tool_use_id: 't1', tool_response: 'ok' }] } as never)
    await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
    await settled(w)
    expect(w.asked).toEqual([])
    // The daemon comes back at the minute retry: the next consolidation reads both turns' prompts and the first turn's evidence.
    w.launchError = undefined
    await w.clock.advance(60_000)
    await $.prompt.submit(typed('and what wakes it again?'))
    await $.turn.complete(answered('A request wakes the daemon; the timer closes it five minutes later.'))
    await settled(w)
    expect(w.asked).toHaveLength(1)
    const prompt = w.asked[0]?.prompt ?? ''
    expect(prompt).toContain('why does the daemon close?')
    expect(prompt).toContain('and what wakes it again?')
    expect(prompt).toContain('daemon/server.ts')
    expect(bodiesOf(w, '/memory/remember')).toHaveLength(1)
  })

  withSidebar('a long turn consolidates mid-turn, without waiting for its end', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }, reviews: 0 })
    w.modelText = JSON.stringify({ candidates: [] })
    await $.session.start(START)
    await $.prompt.submit(typed('scan the project'))
    for (let i = 0; i < 30; i++) {
      await $.classic.PostToolBatch({ tool_calls: [{ tool_name: 'Read', tool_input: { file_path: `/src/my app/src/f${i}.ts` }, tool_use_id: `t${i}`, tool_response: 'ok' }] } as never)
    }
    await settled(w)
    // The mid-turn consolidation read the typed prompt and carried no answer block.
    expect(w.asked).toHaveLength(1)
    expect(w.asked[0]?.prompt).not.toContain('Answer that ended the turn')
    expect(w.asked[0]?.prompt).toContain('scan the project')
    expect(streamOf(w, 'error')).toEqual([])
    // The turn's end consolidates once more, over the whole evidence.
    await $.turn.complete(answered('The project is a TypeScript plugin marketplace.'))
    await settled(w)
    expect(w.asked).toHaveLength(2)
  })
})

describe('curator', () => {
  withSidebar('after a turn that wrote a file, the memories about it are audited and the decisions applied to the ids shown', async ($, on) => {
    const w = readyWorld(on)
    const OLD = memory('m3', 'The daemon closes itself ten minutes after its last request.', { anchors: [{ type: 'file', path: 'daemon/server.ts' }] })
    const KEPT = memory('m4', 'The server file holds the idle timer and the socket.', { anchors: [{ type: 'file', path: 'daemon/server.ts' }], persistence: 'permanent' })
    w.routes.set('/memory/for-path', [OLD, KEPT])
    w.routes.set('/memory/get', storedFrom([OLD, KEPT]))
    w.routes.set('/candidates/list', [])
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.routes.set('/memory/update', { memory: DAEMON, superseded: [] })
    w.routes.set('/memory/delete', { deleted: true })
    w.modelText = '{"candidates":[]}'
    w.curatorText = JSON.stringify({
      operations: [
        { action: 'merge', targetIds: ['m3', 'm4', 'unknown'], text: 'The daemon closes itself five minutes after its last request.', type: 'fact', priority: 'high', reason: 'timer changed' },
        { action: 'supersede', targetId: 'm4', reason: 'permanent' },
        { action: 'recalibrate', targetId: 'm4', importance: 1.5, status: 'archived', reason: 'x' },
        { action: 'contradict', targetId: 'm3', contradictsWith: 'a fact', reason: 'no id' },
      ],
    })
    await $.session.start(START)
    await $.turn.start({ text: 'x', turnId: 't' } as never)
    await $.classic.PostToolBatch({ tool_calls: [{ tool_name: 'Edit', tool_input: { file_path: '/src/my app/daemon/server.ts' }, tool_use_id: 't1', tool_response: 'ok' }] } as never)
    await $.turn.complete(answered('The idle timeout is now five minutes in the daemon server.'))
    await settled(w)
    expect(w.asked.map(a => a.system.slice(0, 30))).toEqual(['You are a memory consolidator.', 'You are a fast, automated memo'])
    expect(w.asked[1]?.prompt).toContain('Modified files:\ndaemon/server.ts')
    expect(bodiesOf(w, '/memory/for-path')[0]).toMatchObject({ path: 'daemon/server.ts', limit: 4 })
    // The merged memory is deleted, not kept as superseded; the permanent one keeps its place and only its score moves.
    expect(bodiesOf(w, '/memory/delete').map(b => ({ id: b.id, reason: b.reason }))).toEqual([{ id: 'm3', reason: 'curator: merged into m2' }])
    expect(bodiesOf(w, '/memory/update').map(b => ({ id: b.id, patch: b.patch }))).toEqual([{ id: 'm4', patch: { importance: 1 } }])
    expect(streamOf(w, 'curator')).toEqual(['curated: 1 merged, 1 recalibrated'])
    expect(painted(w, 'curator')).toEqual(['warn:1 merged warn:1 recalibrated'])
    // While the jobs after the turn run, the section's last line names each; the line goes once they end.
    const section = w.lines.filter(line => line.startsWith('daemon ready'))
    const jobs = section.map(line => line.split(' / ').find(part => part.endsWith('…'))).filter(job => job !== undefined)
    expect([...new Set(jobs)]).toEqual(['consolidating…', 'curating 2 memories…'])
    expect(section.at(-1)).not.toContain('…')
  })

  withSidebar('a curator answer cut inside its JSON is asked once more with twice the budget, and the second answer is applied', async ($, on) => {
    const w = curatorWorld(on)
    w.replies = ['{"candidates":[]}', '{"operations":[{"action":"delete","targetId":"m3","reason":"the timer']
    w.curatorText = JSON.stringify({ operations: [{ action: 'delete', targetId: 'm3', reason: 'the timer is gone' }] })
    await curatorTurn($, w)
    expect(w.asked).toHaveLength(3)
    expect(w.asked[2]?.maxTokens).toBe((w.asked[1]?.maxTokens ?? 0) * 2)
    expect(bodiesOf(w, '/memory/delete').map(b => b.id)).toEqual(['m3'])
    expect(streamOf(w, 'error')).toEqual([])
  })

  withSidebar('a curator answer without usable JSON twice applies nothing and says why', async ($, on) => {
    const w = curatorWorld(on)
    w.curatorText = 'These memories look fine.'
    await curatorTurn($, w)
    expect(w.asked).toHaveLength(3)
    expect(streamOf(w, 'error')).toEqual(['the curator got an answer that is not usable JSON (no JSON object in it)'])
    expect(bodiesOf(w, '/memory/update').length + bodiesOf(w, '/memory/delete').length).toBe(0)
  })

  withSidebar('a memory another writer changed while the curator read it is left alone; an unchanged one is acted on', async ($, on) => {
    const w = curatorWorld(on)
    const changed = memory('m3', 'The daemon closes itself ten minutes after its last request.', { anchors: [{ type: 'file', path: 'daemon/server.ts' }] })
    const sibling = memory('m5', 'The daemon writes its pid into the server file.', { anchors: [{ type: 'file', path: 'daemon/server.ts' }] })
    w.routes.set('/memory/for-path', [changed, sibling])
    // Someone edited m3 while the model read it, so the store now holds its next revision.
    w.routes.set('/memory/get', storedFrom([{ ...changed, text: 'The daemon closes itself five minutes after its last request.', revision: 2 }, sibling]))
    w.curatorText = JSON.stringify({ operations: [{ action: 'delete', targetId: 'm3', reason: 'old' }, { action: 'delete', targetId: 'm5', reason: 'old' }] })
    await curatorTurn($, w)
    expect(bodiesOf(w, '/memory/delete').map(b => b.id)).toEqual(['m5'])
    expect(streamOf(w, 'error')).toEqual([])
  })

  withSidebar('a split whose second part is refused takes back the part it added and keeps the original', async ($, on) => {
    const w = await refusedSplit($, on, 'added')
    expect(bodiesOf(w, '/memory/delete').map(b => b.id)).toEqual(['p1'])
  })

  withSidebar('a split whose second part is refused leaves a part that joined a stored memory alone', async ($, on) => {
    const w = await refusedSplit($, on, 'merged')
    expect(bodiesOf(w, '/memory/delete')).toEqual([])
  })
})

/** A curator split of m3 into two parts whose first part the daemon answers with `outcome` and whose second it refuses. */
async function refusedSplit($: Parameters<TestBody>[0], on: On, outcome: 'added' | 'merged'): Promise<World> {
  const w = curatorWorld(on)
  const answers: unknown[] = [{ memory: memory('p1', 'The daemon closes itself after five idle minutes.'), outcome, reactivated: false, superseded: [] }]
  // The second write finds no answer, which the world sends as a refusal.
  w.routes.set('/memory/remember', () => answers.shift())
  const items = [{ text: 'The daemon closes itself after five idle minutes.', type: 'fact' }, { text: 'The daemon socket lives in the store folder.', type: 'fact' }]
  w.curatorText = JSON.stringify({ operations: [{ action: 'split', targetId: 'm3', items, reason: 'two facts' }] })
  await curatorTurn($, w)
  expect(bodiesOf(w, '/memory/remember')).toHaveLength(2)
  expect(streamOf(w, 'error')).toHaveLength(1)
  expect(streamOf(w, 'error')[0]).toContain('a curator step was not applied')
  expect(streamOf(w, 'curator').join(' ')).not.toContain('split')
  return w
}

/** A `/memory/get` route that answers each id with its record in `stored`. */
function storedFrom(stored: readonly Memory[]): (body: Record<string, unknown>) => Memory | undefined {
  return body => stored.find(memory => memory.id === body.id)
}

function curatorWorld(on: On): World {
  const w = readyWorld(on)
  const shown = [memory('m3', 'The daemon closes itself ten minutes after its last request.', { anchors: [{ type: 'file', path: 'daemon/server.ts' }] })]
  w.routes.set('/memory/stats', { project: { total: 1, byStatus: { active: 1 }, byKind: {}, edges: 0 }, global: { total: 0, byStatus: {}, byKind: {}, edges: 0 }, reviews: 0 })
  w.routes.set('/memory/for-path', shown)
  w.routes.set('/memory/get', storedFrom(shown))
  w.routes.set('/candidates/list', [])
  w.routes.set('/memory/delete', { deleted: true })
  w.modelText = '{"candidates":[]}'
  return w
}

async function curatorTurn($: Parameters<TestBody>[0], w: World): Promise<void> {
  await $.session.start(START)
  await $.turn.start({ text: 'x', turnId: 't' } as never)
  await $.classic.PostToolBatch({ tool_calls: [{ tool_name: 'Edit', tool_input: { file_path: '/src/my app/daemon/server.ts' }, tool_use_id: 't1', tool_response: 'ok' }] } as never)
  await $.turn.complete(answered('The idle timeout is now five minutes in the daemon server.'))
  await settled(w)
}

describe('history, unreachable and review', () => {
  const NEWER = memory('n1', 'The port is 9090.', { createdAt: '2026-09-20T00:00:00.000Z', status: 'stale', staleReason: 'review' })
  const OLDER = memory('o1', 'The port is 8080.', { createdAt: '2026-09-10T00:00:00.000Z', status: 'stale', staleReason: 'review' })
  const PAIR = { candidate: { id: 'c1', reviewReason: 'Possible contradiction with memory o1' }, memory: NEWER, other: OLDER }
  const DOUBT = { candidate: { id: 'c2', reviewReason: 'confidence_low' }, memory: memory('d1', 'The cache may live in Redis.', { confidence: 0.4 }) }
  const EMPTY = { total: 0, byStatus: { active: 0 }, byKind: {}, edges: 0 }
  const contextOf = (r: object): string[] => ('context' in r ? [...((r.context as string[] | undefined) ?? [])] : [])

  /** A world with these open reviews, whose person gives `answers` in order and then closes the dialog. */
  function reviewWorld(on: On, reviews: unknown[], answers: string[]): World {
    const w = readyWorld(on)
    w.answers = [...answers]
    w.routes.set('/candidates/reviews', reviews)
    w.routes.set('/candidates/resolve', { decision: 'keep', applied: true })
    w.routes.set('/memory/delete', { deleted: true })
    w.routes.set('/memory/update', { memory: NEWER, superseded: [] })
    w.routes.set('/memory/stats', { project: EMPTY, global: EMPTY, skipped: [], reviews: reviews.length })
    return w
  }

  async function reviewed($: Engine, w: World): Promise<void> {
    await $.session.start(START)
    await $.command.run(run('review'))
    await w.clock.settle()
  }

  /** What the review wrote: each writing route with the id and what it said about it. */
  const writes = (w: World) =>
    w.fetches
      .filter(f => ['/candidates/resolve', '/memory/delete', '/memory/update'].includes(f.url))
      .map(f => [f.url, f.body.id, f.body.decision ?? f.body.force ?? (f.body.patch as { status?: string }).status])

  withSidebar('history lists the versions from the oldest to the newest with their dates, and marks the asked one', async ($, on) => {
    const w = readyWorld(on)
    const at = (id: string, day: string, status: Memory['status']) => memory(id, `Version ${id}`, { createdAt: `2026-09-${day}T00:00:00.000Z`, status })
    const found = { memory: at('v2', '02', 'superseded'), older: [at('v1', '01', 'superseded')], newer: [at('v3', '03', 'active')] }
    w.routes.set('/memory/history', (body: Record<string, unknown>) => (body.id === 'v2' ? found : null))
    await $.session.start(START)
    const lines = String((await $.command.run(run('history v2'))).text).split('\n')
    const versions = lines.filter(line => line.includes('Version v'))
    expect(versions.map(line => /Version (v\d)/.exec(line)?.[1])).toEqual(['v1', 'v2', 'v3'])
    expect(versions.map(line => /2026-09-\d\d/.exec(line)?.[0])).toEqual(['2026-09-01', '2026-09-02', '2026-09-03'])
    expect(versions.map(line => line.startsWith('>'))).toEqual([false, true, false])
    expect((await $.command.run(run('history nope'))).text).toBe('no memory nope')
    expect((await $.command.run(run('history'))).text).toBe('expects history <id>')
  })

  withSidebar('unreachable names each memory with its reason, and says so when there is none', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/unreachable', [{ memory: PNPM, reason: 'importance 0.4 is below 0.5' }])
    await $.session.start(START)
    const text = String((await $.command.run(run('unreachable'))).text)
    expect(text).toContain('m1')
    expect(text).toContain('importance 0.4 is below 0.5')
    w.routes.set('/memory/unreachable', [])
    expect((await $.command.run(run('unreachable'))).text).toBe('every memory can reach the model')
  })

  withSidebar('the section shows the waiting reviews with a button that asks them, and no such line without one', async ($, on) => {
    const w = reviewWorld(on, [PAIR, DOUBT], [])
    await $.session.start(START)
    const buttons = () => (w.byKey.get('state') ?? []).filter(line => line.button !== undefined)
    expect(buttons().at(-1)).toMatchObject({ text: '2 reviews wait for your decision', button: { command: 'sage-memory', args: 'review' } })
    const drawn = buttons().length
    w.routes.set('/memory/stats', { project: EMPTY, global: EMPTY, skipped: [], reviews: 0 })
    await w.clock.advance(60_000)
    expect(buttons()).toHaveLength(drawn)
  })

  withSidebar('a contradiction shows both texts, and keeping the first closes the review, deletes the second and wakes the first', async ($, on) => {
    const w = reviewWorld(on, [PAIR], ['Keep the first'])
    await reviewed($, w)
    expect(w.questions).toHaveLength(1)
    expect(w.questions[0]?.question).toContain('The port is 9090.')
    expect(w.questions[0]?.question).toContain('The port is 8080.')
    expect(w.questions[0]?.options).toEqual(['Keep the first', 'Keep the second', 'Keep both', 'Delete both'])
    expect(w.questions[0]?.question).toContain('To decide later, type anything')
    expect(writes(w)).toEqual([['/candidates/resolve', 'c1', 'keep'], ['/memory/delete', 'o1', true], ['/memory/update', 'n1', 'active']])
  })

  withSidebar('deleting both of a contradiction deletes each one, also a permanent one, and wakes neither', async ($, on) => {
    const w = reviewWorld(on, [PAIR], ['Delete both'])
    w.routes.set('/candidates/resolve', { decision: 'delete', applied: true })
    await reviewed($, w)
    expect(writes(w)).toEqual([['/candidates/resolve', 'c1', 'delete'], ['/memory/delete', 'o1', true]])
    w.fetches.length = 0
    w.answers.push('Delete both')
    w.routes.set('/candidates/reviews', [{ ...PAIR, memory: { ...NEWER, persistence: 'permanent' } }])
    w.routes.set('/candidates/resolve', { decision: 'delete', applied: false })
    await $.command.run(run('review'))
    await w.clock.settle()
    expect(writes(w)).toEqual([['/candidates/resolve', 'c1', 'delete'], ['/memory/delete', 'n1', true], ['/memory/delete', 'o1', true]])
  })

  withSidebar('the recommended option carries its mark on the memory the model chose, wherever it stands, and choosing it decides', async ($, on) => {
    const w = reviewWorld(on, [PAIR, { candidate: { id: 'c9' }, memory: OLDER, other: NEWER }, DOUBT], ['Keep the first (Recommended)', 'Keep the second (Recommended)', 'Delete it (Recommended)'])
    // The model chooses the port 9090, so its word follows the order of the prompt.
    w.advice = prompt => (prompt.includes('Redis') ? 'Only a guess. | DELETE' : `The later one\u0007 holds. | ${prompt.indexOf('9090') < prompt.indexOf('8080') ? 'FIRST' : 'SECOND'}`)
    await reviewed($, w)
    expect(w.questions.map(q => q.options)).toEqual([
      ['Keep the first (Recommended)', 'Keep the second', 'Keep both', 'Delete both'],
      ['Keep the first', 'Keep the second (Recommended)', 'Keep both', 'Delete both'],
      ['Keep it', 'Delete it (Recommended)', 'Ask later'],
    ])
    expect(w.questions[0]?.question).toContain('Keep the first. The later one holds.')
    expect(writes(w)).toEqual([
      ['/candidates/resolve', 'c1', 'keep'], ['/memory/delete', 'o1', true], ['/memory/update', 'n1', 'active'],
      ['/candidates/resolve', 'c9', 'delete'], ['/memory/update', 'n1', 'active'],
      ['/candidates/resolve', 'c2', 'delete'],
    ])
  })

  withSidebar('a reply that names no single option marks none, and a protected memory is never recommended for deletion', async ($, on) => {
    const replies = ['The second is wrong. | DROP', 'One. | FIRST\nOther. | SECOND', 'I would keep the FIRST one', 'Nothing shows it. | UNSURE', 'Ask. | LATER', undefined]
    const shielded = [{ persistence: 'permanent' }, { importance: 0.9 }, { anchors: [{ type: 'trigger', on: 'prompt' }] }]
    const plain = replies.map((_, i) => ({ ...PAIR, candidate: { id: `p${i}` } }))
    // Each protected kind on each side a verdict deletes: the second, the first, either of both, and a single memory.
    const guarded = shielded.flatMap((change, i) => [
      { verdict: 'FIRST', review: { candidate: { id: `a${i}` }, memory: NEWER, other: { ...OLDER, ...change } } },
      { verdict: 'SECOND', review: { candidate: { id: `b${i}` }, memory: { ...NEWER, ...change }, other: OLDER } },
      { verdict: 'NEITHER', review: { candidate: { id: `c${i}` }, memory: NEWER, other: { ...OLDER, ...change } } },
      { verdict: 'NEITHER', review: { candidate: { id: `d${i}` }, memory: { ...NEWER, ...change }, other: OLDER } },
      { verdict: 'DELETE', review: { candidate: { id: `e${i}` }, memory: { ...DOUBT.memory, ...change } } },
    ])
    const reviews = [...plain, ...guarded.map(({ review }) => review)]
    const w = reviewWorld(on, reviews, reviews.map(() => 'later'))
    const given = [...replies, ...guarded.map(({ verdict }) => `The later one holds. | ${verdict}`)]
    w.advice = () => given.shift()
    await reviewed($, w)
    expect(given).toEqual([])
    expect(w.questions).toHaveLength(reviews.length)
    expect(w.questions.flatMap(q => q.options).filter(option => option.includes('Recommended'))).toEqual([])
    expect(w.questions.every(q => q.question.includes('No recommendation'))).toBe(true)
    expect(writes(w)).toEqual([])
  })

  withSidebar('a job model that fails is named in one red line, each question still opens, and an oversized reason is cut', async ($, on) => {
    const w = reviewWorld(on, [PAIR, { ...PAIR, candidate: { id: 'c8' } }, DOUBT], ['later', 'later', 'Ask later'])
    w.noAnswer = { reason: 'api-error', times: 2, status: 429, error: 'rate limited' }
    w.advice = () => `${'long '.repeat(2000)}| KEEP`
    await reviewed($, w)
    expect(streamOf(w, 'error')).toEqual(['the recommendation: no answer (api-error 429 rate limited)'])
    expect(w.questions.map(q => q.question.includes('No recommendation'))).toEqual([true, true, false])
    expect(w.questions[2]?.options[0]).toBe('Keep it (Recommended)')
    expect((w.questions[2]?.question ?? '').length).toBeLessThan(600)
    expect(writes(w)).toEqual([])
  })

  withSidebar('a mod turned off in another window while the recommendation is made asks and writes nothing', async ($, on) => {
    const w = reviewWorld(on, [PAIR], ['Keep the first'])
    w.advice = () => { w.store.set('enabled', false); return 'The later one holds. | FIRST' }
    await reviewed($, w)
    expect(w.asked.some(call => call.system.includes('Advise the person'))).toBe(true)
    expect(w.questions).toEqual([])
    expect(writes(w)).toEqual([])
    expect(w.logs.filter(line => line.startsWith('reviews:'))).toEqual([])
  })

  withSidebar('keeping the second deletes the first through its review, and keeping both deletes nothing', async ($, on) => {
    const w = reviewWorld(on, [PAIR], ['Keep the second', 'Keep both'])
    await reviewed($, w)
    expect(writes(w)).toEqual([['/candidates/resolve', 'c1', 'delete'], ['/memory/update', 'o1', 'active']])
    w.fetches.length = 0
    await $.command.run(run('review'))
    await w.clock.settle()
    expect(writes(w)).toEqual([['/candidates/resolve', 'c1', 'keep'], ['/memory/update', 'n1', 'active'], ['/memory/update', 'o1', 'active']])
  })

  withSidebar('a permanent memory the person does not keep is deleted, although a review alone leaves it', async ($, on) => {
    const w = reviewWorld(on, [{ ...DOUBT, memory: { ...DOUBT.memory, persistence: 'permanent' } }], ['Delete it'])
    w.routes.set('/candidates/resolve', { decision: 'delete', applied: false })
    await reviewed($, w)
    expect(writes(w)).toEqual([['/candidates/resolve', 'c2', 'delete'], ['/memory/delete', 'd1', true]])
  })

  withSidebar('a review another window decided first deletes nothing here', async ($, on) => {
    const w = reviewWorld(on, [PAIR], ['Keep the first'])
    w.routes.set('/candidates/resolve', { decision: 'keep', applied: false, alreadyResolved: true })
    w.routes.set('/candidates/reviews', () => (writes(w).length > 0 ? [] : [PAIR]))
    await reviewed($, w)
    expect(writes(w)).toEqual([['/candidates/resolve', 'c1', 'keep']])
    expect(w.logs.filter(line => line.startsWith('reviews:'))).toEqual(['reviews: 0 decided, 0 still open'])
  })

  withSidebar('ask later and a typed text leave a review open, and a closed dialog ends the asking with nothing written', async ($, on) => {
    const again = (review: { candidate: object }, id: string) => ({ ...review, candidate: { ...review.candidate, id } })
    const w = reviewWorld(on, [DOUBT, PAIR, again(PAIR, 'c3'), again(DOUBT, 'c4')], ['Ask later', 'no idea'])
    await reviewed($, w)
    expect(w.questions).toHaveLength(3)
    expect(writes(w)).toEqual([])
    expect(w.logs.filter(line => line.startsWith('reviews:'))).toHaveLength(1)
    // The next run asks again, so the closed dialog left no run behind.
    await $.command.run(run('review'))
    await w.clock.settle()
    expect(w.questions).toHaveLength(4)
  })

  withSidebar('a mod turned off in another window while a question is open writes nothing', async ($, on) => {
    const w = reviewWorld(on, [PAIR], [])
    w.answers = { shift: () => { w.store.set('enabled', false); return 'Keep the first' } } as unknown as string[]
    await reviewed($, w)
    expect(w.questions).toHaveLength(1)
    expect(writes(w)).toEqual([])
    expect(w.logs.filter(line => line.startsWith('reviews:'))).toEqual([])
  })

  withSidebar('an answer that deletes the memory of a later review takes that review out of the questions', async ($, on) => {
    const later = { candidate: { id: 'c3', reviewReason: 'confidence_low' }, memory: OLDER }
    const w = reviewWorld(on, [PAIR, later], ['Keep the first', 'Delete it'])
    w.routes.set('/candidates/reviews', () => (writes(w).some(([url]) => url === '/memory/delete') ? [] : [PAIR, later]))
    await reviewed($, w)
    expect(w.questions).toHaveLength(1)
    expect(writes(w).map(([, id]) => id)).toEqual(['c1', 'o1', 'n1'])
    expect(w.logs.filter(line => line.startsWith('reviews:'))).toEqual(['reviews: 1 decided, 0 still open'])
  })

  withSidebar('a contradiction whose other memory is gone asks about the one that is left, without naming the gone id', async ($, on) => {
    const w = reviewWorld(on, [{ candidate: PAIR.candidate, memory: NEWER }], ['Keep it'])
    await reviewed($, w)
    expect(w.questions[0]?.options).toEqual(['Keep it', 'Delete it', 'Ask later'])
    expect(w.questions[0]?.question).toContain('the memory it contradicted is gone')
    expect(w.questions[0]?.question).not.toContain('o1')
    expect(writes(w)).toEqual([['/candidates/resolve', 'c1', 'keep'], ['/memory/update', 'n1', 'active']])
  })

  withSidebar('with the pane closed the transcript says once that reviews wait and names the command', async ($, on) => {
    const w = reviewWorld(on, [PAIR], [])
    w.paneClosed = true
    await $.session.start(START)
    await w.clock.advance(180_000)
    const said = w.logs.filter(line => line.includes('1 review waits for your decision'))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('/sage-memory review')
  })

  withSidebar('without an open review the command says so and asks nothing', async ($, on) => {
    const w = reviewWorld(on, [], [])
    await $.session.start(START)
    expect((await $.command.run(run('review'))).text).toBe('no review waits for a decision')
    await w.clock.settle()
    expect(w.questions).toEqual([])
  })

  withSidebar("the mod's own question after a compaction leaves the global rules to the model's next tool", async ($, on) => {
    const w = reviewWorld(on, [DOUBT], ['Ask later'])
    w.routes.set('/remind/global', globalRoute(w, () => [memory('g1', 'Never commit secrets.', { scope: 'global' })]))
    await $.session.start(START)
    await $.prompt.submit(typed('first'))
    await $.classic.SessionStart({ source: 'compact', session_id: 'sess-1' } as never)
    await $.command.run(run('review'))
    await w.clock.settle()
    expect(w.questions).toHaveLength(1)
    expect(contextOf(await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).join('\n')).toContain('<memory id="g1"')
  })
})

describe('triage, compact and capture', () => {
  const GRAY = memory('g1', 'The build writes its bundle into the dist folder before the tests run.')
  const WIP = memory('w1', 'wip: try the other parser', { importance: 0.3 })
  const KEEPER = memory('k1', 'The server file holds the idle timer and the socket path.', { anchors: [{ type: 'file', path: 'a.ts' }], persistence: 'permanent' })
  const TWIN = memory('t1', 'The server file holds the idle timer and the socket.', { anchors: [{ type: 'file', path: 'a.ts' }, { type: 'command', command: 'make serve' }], kind: 'decision' })

  function triageWorld(on: On): World {
    const w = readyWorld(on)
    w.routes.set('/memory/list', { memories: [GRAY, WIP, KEEPER, TWIN], nextCursor: null, total: 4, statusCounts: {} })
    w.routes.set('/candidates/list', [])
    w.routes.set('/memory/get', KEEPER)
    w.routes.set('/memory/update', { memory: KEEPER, superseded: [] })
    w.routes.set('/candidates/propose', { id: 'c1' })
    w.routes.set('/memory/delete', { deleted: true })
    w.rateText = '2 | a build detail that changes often'
    w.mergeText = 'YES'
    return w
  }

  /** Starts a triage, lets its timer run, and answers the report it logged. */
  async function triaged($: Parameters<TestBody>[0], w: World, args: string): Promise<string> {
    const started = String((await $.command.run(run(args))).text)
    expect(started).toStartWith('triage started')
    await settled(w)
    return w.logs.filter(line => line.startsWith('triage of')).at(-1) ?? ''
  }

  withSidebar('a triage answers at once, refuses a second start while it runs, and logs its report when it ends', async ($, on) => {
    const w = triageWorld(on)
    await $.session.start(START)
    expect(String((await $.command.run(run('triage'))).text)).toBe('triage started (dry run): 4 questions at a time go to the job model; the report comes when it ends')
    expect(String((await $.command.run(run('triage'))).text)).toBe('a triage runs already; its report comes when it ends')
    expect(w.logs.some(line => line.startsWith('triage of'))).toBe(false)
    await settled(w)
    expect(w.logs.filter(line => line.startsWith('triage of'))).toHaveLength(1)
    expect(streamOf(w, 'triage')).toEqual(['triage of 4 memories ended; the report is in the transcript'])
    expect(String((await $.command.run(run('triage'))).text)).toStartWith('triage started')
  })

  withSidebar("a triage rates no session memory of another session, which this one may not change", async ($, on) => {
    const w = triageWorld(on)
    await $.session.start(START)
    await triaged($, w, 'triage')
    const lists = bodiesOf(w, '/memory/list')
    expect(lists.length).toBeGreaterThan(0)
    expect(lists.filter(body => body.allSessions === true)).toEqual([])
  })

  withSidebar('a triage dry run lists every deletion, merge and patch it would make, and writes nothing', async ($, on) => {
    const w = triageWorld(on)
    await $.session.start(START)
    const text = await triaged($, w, 'triage')
    expect(text).toContain('triage of 4 memories: 2 kept by rule, 1 discarded by rule or score, 1 in the gray band (1 rated, 0 without a rating)')
    expect(text).toContain('2 deletion(s), 0 patch(es), 0 review proposal(s), 1 merge(s) and 0 overlap(s) from 1 compared pair(s)')
    expect(text).toContain('  delete: w1: "wip: try the other parser" (triage discard: text starts with a transient marker;')
    expect(text).toContain('  delete: g1: "The build writes its bundle into the dist folder before the " (triage: rated 2 (a build detail that changes often))')
    expect(text).toContain('merge: t1 into k1')
    expect(text).toContain('dry run: nothing was written')
    expect(bodiesOf(w, '/memory/list')[0]).toMatchObject({ statuses: ['active', 'stale'] })
    expect(bodiesOf(w, '/memory/update').length + bodiesOf(w, '/memory/delete').length + bodiesOf(w, '/candidates/propose').length).toBe(0)
  })

  withSidebar('a triage question whose first answer is empty is asked again with twice the budget, and its verdict counts', async ($, on) => {
    const w = triageWorld(on)
    w.emptyReplies = 1
    await $.session.start(START)
    const text = await triaged($, w, 'triage')
    // Two questions (the gray rating and the merge pair), one of them asked twice.
    expect(w.asked).toHaveLength(3)
    expect(w.asked.map(a => a.maxTokens)).toContain(1024)
    expect(text).toContain('(1 rated, 0 without a rating)')
    expect(text).toContain('1 merge(s)')
    expect(text).not.toContain('questions without an answer')
  })

  withSidebar('a triage question unanswered twice counts as a miss and changes nothing', async ($, on) => {
    const w = triageWorld(on)
    w.noAnswer = { reason: 'api-error', times: 4, status: 429, error: 'rate limited' }
    await $.session.start(START)
    const text = await triaged($, w, 'triage apply')
    expect(w.asked).toHaveLength(4)
    expect(text).toContain('(0 rated, 1 without a rating)')
    expect(text).toContain('questions without an answer: api-error 429 rate limited 2')
    // Only the rule discard runs; the unrated memory and the unjudged pair stay as they are.
    expect(bodiesOf(w, '/memory/delete').map(b => b.id)).toEqual(['w1'])
    expect(bodiesOf(w, '/memory/update')).toEqual([])
  })

  withSidebar('triage apply deletes what it rated as noise and lets the permanent keeper supersede its twin and take its anchors', async ($, on) => {
    const w = triageWorld(on)
    await $.session.start(START)
    const text = await triaged($, w, 'triage apply')
    expect(bodiesOf(w, '/memory/delete').map(b => ({ id: b.id, force: b.force }))).toEqual([
      { id: 'w1', force: true },
      { id: 'g1', force: true },
    ])
    // The twin was found through `make serve` too; after the merge the keeper is found there.
    const anchors = [{ type: 'file', path: 'a.ts' }, { type: 'command', command: 'make serve' }]
    expect(bodiesOf(w, '/memory/update').map(b => ({ id: b.id, patch: b.patch }))).toEqual([{ id: 'k1', patch: { supersedes: ['t1'], anchors } }])
    expect(bodiesOf(w, '/candidates/propose')).toEqual([])
    expect(text).toContain('applied: 2 deletion(s), 0 patch(es), 1 merge(s), 0 review proposal(s) filed')
  })

  withSidebar('triage asks the containment question both ways about a pair the embeddings found, and the memory the other states whole loses to it', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/close-pairs', [{ a: GRAY.id, b: KEEPER.id, cosine: 0.81 }])
    w.rateText = '4 | a build fact a later session needs'
    w.mergeText = 'NO'
    w.contains = prompt => (prompt.startsWith(`A: "${GRAY.text}"`) ? 'YES' : 'NO')
    await $.session.start(START)
    const text = await triaged($, w, 'triage')
    expect(w.asked.filter(a => a.system.startsWith('Two project memories')).map(a => a.prompt)).toEqual([
      `A: "${GRAY.text}"\nB: "${KEEPER.text}"`,
      `A: "${KEEPER.text}"\nB: "${GRAY.text}"`,
    ])
    expect(text).toContain(`merge: ${GRAY.id} into ${KEEPER.id}`)
    expect(text).toContain('from 2 compared pair(s)')
  })

  withSidebar('a close pair neither memory states whole asks whether both can hold, and a conflict files a review of the newer one', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/close-pairs', [{ a: GRAY.id, b: TWIN.id, cosine: 0.78 }])
    w.rateText = '4 | a build fact a later session needs'
    w.mergeText = 'NO'
    w.contains = () => 'NO'
    w.conflictText = 'YES'
    await $.session.start(START)
    const text = await triaged($, w, 'triage apply')
    expect(w.asked.filter(a => a.system.startsWith('Two project memories, A and B, follow. Do they give')).map(a => a.prompt)).toEqual([`A: "${GRAY.text}"\nB: "${TWIN.text}"`])
    expect(bodiesOf(w, '/candidates/propose').map(b => b.input)).toMatchObject([{ kind: 'memory_review', targetMemoryId: GRAY.id }])
    expect(text).toContain('1 review proposal(s) filed')
  })

  withSidebar('a rating the model does not give changes nothing', async ($, on) => {
    const w = triageWorld(on)
    w.rateText = undefined
    w.mergeText = undefined
    await $.session.start(START)
    const text = await triaged($, w, 'triage apply')
    expect(text).toContain('(0 rated, 1 without a rating)')
    expect(text).toContain('1 pair(s) without a verdict')
    // The reason the engine gave for each unanswered question is counted, so a run that lost answers says why.
    expect(text).toContain('questions without an answer: empty-reply 2')
    expect(bodiesOf(w, '/memory/update')).toEqual([])
  })

  withSidebar('triage rates the memory judged longest ago first and stores its progress only when it applies', async ($, on) => {
    const w = triageWorld(on)
    const other = memory('g2', 'The release job uploads the archive after the checksum step passes.')
    w.routes.set('/memory/list', { memories: [GRAY, other, WIP, KEEPER, TWIN], nextCursor: null, total: 5, statusCounts: {} })
    w.rateText = '4 | a build fact a later session needs'
    await $.session.start(START)
    const own = (): string => [...w.store.keys()].find(k => k.startsWith('triaged:')) ?? ''
    await triaged($, w, 'triage')
    expect(own()).toBe('')
    // The first apply writes the progress under the project's own key.
    await triaged($, w, 'triage apply')
    const stored = own()
    expect(stored).not.toBe('')
    // g1 was rated an hour ago and g2 never, so g2 goes first although the list holds g1 first.
    const earlier = Date.parse('2026-09-28T11:00:00Z')
    w.store.set(stored, { notes: { g1: earlier, gone: earlier }, pairs: {} })
    w.asked = []
    await triaged($, w, 'triage apply')
    const rated = w.asked.filter(a => a.system.startsWith('Rate one memory')).map(a => /TEXT: "([^"]+)"/.exec(a.prompt)?.[1] ?? '')
    expect(rated[0]).toBe(other.text)
    const progress = w.store.get(stored) as { notes: Record<string, number>; pairs: Record<string, number> }
    // Both are rated now, and a memory that is gone leaves the record.
    // The background run reads the clock after the timers ran, so the time is that run's, after the earlier rating.
    const at = progress.notes.g2 ?? 0
    expect(at).toBeGreaterThan(earlier)
    expect(progress.notes).toEqual({ g1: at, g2: at })
    expect(Object.keys(progress.pairs)).toEqual(['k1|t1'])
  })

  withSidebar('compact proposes, touches only shown ids, keeps a permanent memory, and applies the proposal', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/get', (body: Record<string, unknown>) => (body.id === 'g1' ? GRAY : { ...WIP, revision: 2 }))
    w.routes.set('/memory/delete', { deleted: true })
    w.modelText = JSON.stringify({
      operations: [
        { action: 'rewrite', targets: ['g1'], newText: 'The build writes its bundle into dist.', reason: 'shorter' },
        { action: 'delete', targets: ['k1', 'w1', 'nope'], reason: 'noise' },
      ],
    })
    await $.session.start(START)
    const proposal = String((await $.command.run(run('compact'))).text)
    expect(proposal).toContain('compact proposal over 4 memories: 3 would stay (2 untouched), 1 would leave')
    expect(proposal).toContain('skipped: nope was not in the list')
    expect(proposal).toContain('skipped: k1 is permanent and is not deleted')
    expect(bodiesOf(w, '/memory/update')).toEqual([])
    const applied = String((await $.command.run(run('compact apply'))).text)
    expect(bodiesOf(w, '/memory/update').map(b => b.patch)).toEqual([{ text: 'The build writes its bundle into dist.' }])
    expect(applied).toContain('compact applied: 1 of 2 change(s)')
    expect(applied).toContain('failed: delete w1: w1 changed since the proposal')
  })

  withSidebar('compact shows the model project memories only, never a session memory of any session', async ($, on) => {
    const w = triageWorld(on)
    const note = memory('s1', 'Deploys go out from the hotfix branch this week.', { scope: 'session', ownerSessionId: 'other-session' })
    w.routes.set('/memory/list', { memories: [GRAY, note], nextCursor: null, total: 2, statusCounts: {} })
    w.modelText = JSON.stringify({ operations: [] })
    await $.session.start(START)
    expect(String((await $.command.run(run('compact'))).text)).toContain('compact proposal over 1 memories')
    expect(w.asked[0]?.system).toContain(GRAY.text)
    expect(w.asked[0]?.system).not.toContain(note.text)
    w.routes.set('/memory/list', { memories: [note], nextCursor: null, total: 1, statusCounts: {} })
    w.asked = []
    expect(String((await $.command.run(run('compact'))).text)).toBe('no active or stale project memory to compact')
    expect(w.asked).toEqual([])
  })
  withSidebar('a compact answer cut inside its JSON is asked once more with twice the budget, and the second answer is proposed', async ($, on) => {
    const w = triageWorld(on)
    w.replies = ['{"operations":[{"action":"rewrite","targets":["g1"],"newText":"The build writes']
    w.modelText = JSON.stringify({ operations: [{ action: 'rewrite', targets: ['g1'], newText: 'The build writes its bundle into dist.', reason: 'shorter' }] })
    await $.session.start(START)
    const proposal = String((await $.command.run(run('compact'))).text)
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]?.maxTokens).toBe((w.asked[0]?.maxTokens ?? 0) * 2)
    expect(proposal).toContain('compact proposal over 4 memories')
    expect(bodiesOf(w, '/memory/update')).toEqual([])
  })

  withSidebar('a failed compact proposal drops the older plan, so compact apply writes nothing', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/get', (body: Record<string, unknown>) => (body.id === 'g1' ? GRAY : WIP))
    w.routes.set('/memory/delete', { deleted: true })
    w.modelText = JSON.stringify({ operations: [{ action: 'rewrite', targets: ['g1'], newText: 'The build writes its bundle into dist.', reason: 'shorter' }] })
    await $.session.start(START)
    expect(String((await $.command.run(run('compact'))).text)).toContain('compact proposal over 4 memories')
    w.modelText = 'Every entry looks fine to me.'
    expect(String((await $.command.run(run('compact'))).text)).toContain('nothing was proposed')
    expect(String((await $.command.run(run('compact apply'))).text)).toBe('no compact proposal in this window; /sage-memory compact makes one')
    expect(bodiesOf(w, '/memory/update').length + bodiesOf(w, '/memory/delete').length).toBe(0)
  })

  withSidebar('a compact answer cut after an empty reply is asked again with twice the budget it was cut at', async ($, on) => {
    const w = triageWorld(on)
    w.emptyReplies = 1
    w.replies = ['{"operations":[{"action":"rewrite","targets":["g1"],"newText":"The build writes']
    w.modelText = JSON.stringify({ operations: [{ action: 'rewrite', targets: ['g1'], newText: 'The build writes its bundle into dist.', reason: 'shorter' }] })
    await $.session.start(START)
    const proposal = String((await $.command.run(run('compact'))).text)
    const budget = w.asked[0]?.maxTokens ?? 0
    expect(w.asked.map(a => a.maxTokens)).toEqual([budget, budget * 2, budget * 4])
    expect(proposal).toContain('compact proposal over 4 memories')
  })

  withSidebar('an api-error that survives the compact retry names its status and proposes nothing', async ($, on) => {
    const w = triageWorld(on)
    w.noAnswer = { reason: 'api-error', times: 2, status: 429, error: 'rate limited' }
    await $.session.start(START)
    const proposal = String((await $.command.run(run('compact'))).text)
    expect(w.asked).toHaveLength(2)
    expect(proposal).toBe('the model gave no answer (api-error 429 rate limited); nothing was proposed')
  })

  withSidebar('a compact answer without usable JSON twice proposes nothing', async ($, on) => {
    const w = triageWorld(on)
    w.modelText = 'Every entry looks fine to me.'
    await $.session.start(START)
    const proposal = String((await $.command.run(run('compact'))).text)
    expect(w.asked).toHaveLength(2)
    expect(proposal).toBe("the model's answer is not usable JSON (no JSON object in it); nothing was proposed")
    expect(String((await $.command.run(run('compact apply'))).text)).toBe('no compact proposal in this window; /sage-memory compact makes one')
    expect(bodiesOf(w, '/memory/update').length + bodiesOf(w, '/memory/delete').length).toBe(0)
  })

  withSidebar('the daily cleanup is on after an install, runs an hour after a start once a day and applies the triage', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/hygiene', { project: { state: 'started' } })
    // Another project ran its cleanup a minute ago; that run does not stand for this project's.
    w.store.set('dailyAt', Date.parse('2026-09-28T11:59:00Z'))
    w.store.set('dailyAt:other-0000aaaa', Date.parse('2026-09-28T11:59:00Z'))
    await $.session.start(START)
    expect((await $.command.run(run('daily'))).text).toBe('the daily cleanup is on')
    await w.clock.advance(59 * 60 * 1000)
    expect(bodiesOf(w, '/memory/hygiene')).toEqual([])
    await w.clock.advance(60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toHaveLength(1)
    expect(bodiesOf(w, '/memory/delete')).toHaveLength(2)
    const own = [...w.store.keys()].filter(key => key.startsWith('dailyAt:') && key !== 'dailyAt:other-0000aaaa')
    expect(own).toHaveLength(1)
    expect(w.store.get(own[0] ?? '')).toBe(Date.parse('2026-09-28T13:00:00Z'))
    // The 60 s section redraw can land after the cleanup's line, so the line is looked up, not taken last.
    expect(w.lines.find(line => line.startsWith('daily cleanup'))).toMatch(/^daily cleanup of 4 memories: applied: 2 deletion\(s\)/)
  })

  withSidebar('the daily cleanup the person turned off runs no more', async ($, on) => {
    const w = triageWorld(on)
    await $.session.start(START)
    expect((await $.command.run(run('daily off'))).text).toBe('the daily cleanup off')
    await w.clock.advance(2 * 60 * 60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toEqual([])
  })

  withSidebar('a daily cleanup that finds the daemon not ready tries again an hour later', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/hygiene', { project: { state: 'started' } })
    await $.session.start(START)
    await $.command.run(run('off'))
    await w.clock.advance(60 * 60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toEqual([])
    await $.command.run(run('on'))
    await w.clock.advance(60 * 60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toHaveLength(1)
  })

  withSidebar('a daily cleanup that fails runs again a day after it started', async ($, on) => {
    const w = triageWorld(on)
    // No hygiene route: the daemon answers the first step of the cleanup with an error.
    await $.session.start(START)
    await w.clock.advance(60 * 60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toHaveLength(1)
    expect(streamOf(w, 'error').some(line => line.startsWith('the daily triage failed'))).toBe(true)
    await w.clock.advance(24 * 60 * 60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toHaveLength(2)
  })

  /** Holds every job model question until the returned function is called. */
  function holdJobs(w: World): () => void {
    let release = (): void => undefined
    w.gate = new Promise<void>(resolve => { release = resolve })
    return () => {
      w.gate = undefined
      release()
    }
  }

  withSidebar('the daily cleanup steps aside while a triage the person started runs, and runs an hour later', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/hygiene', { project: { state: 'started' } })
    await $.session.start(START)
    await w.clock.advance(59 * 60 * 1000)
    const release = holdJobs(w)
    expect(String((await $.command.run(run('triage apply'))).text)).toStartWith('triage started (apply)')
    await settled(w)
    expect(w.asked.length).toBeGreaterThan(0)
    await w.clock.advance(60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toEqual([])
    release()
    await settled(w)
    expect(w.logs.filter(line => line.startsWith('triage of'))).toHaveLength(1)
    await w.clock.advance(60 * 60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toHaveLength(1)
  })

  withSidebar('a triage the person starts while the daily cleanup runs is refused with the cleanup named', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/hygiene', { project: { state: 'started' } })
    await $.session.start(START)
    const release = holdJobs(w)
    await w.clock.advance(60 * 60 * 1000)
    await settled(w)
    expect(bodiesOf(w, '/memory/hygiene')).toHaveLength(1)
    expect(String((await $.command.run(run('triage'))).text)).toBe('the daily cleanup runs a triage now; start one when its line in the sidebar says it ended')
    release()
    await settled(w)
    expect(String((await $.command.run(run('triage'))).text)).toStartWith('triage started')
  })

  withSidebar('outcome capture writes a failed command once an hour while the person turned it on', async ($, on) => {
    const w = triageWorld(on)
    w.routes.set('/memory/remember', { memory: GRAY, outcome: 'added' })
    await $.session.start(START)
    w.toolFails = true
    await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
    expect(bodiesOf(w, '/memory/remember')).toEqual([])
    expect((await $.command.run(run('capture errors on'))).text).toBe('capturing failed commands on')
    await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
    await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
    const inputs = bodiesOf(w, '/memory/remember').map(b => b.input as Record<string, unknown>)
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toMatchObject({ kind: 'error_pattern', anchors: [{ type: 'command', command: 'npm test' }] })
  })

  // The user's rule: capture writes text it generated, so only the part no stored memory covers is written.
  withSidebar('a captured failure that only partly adds to the stored memories writes only the new part', async ($, on) => {
    const w = triageWorld(on)
    const PART = 'npm test fails when the cache is on.'
    w.routes.set('/memory/remember', (body: Record<string, unknown>) => {
      const input = body.input as { text: string; distinct?: boolean }
      return input.distinct === true ? { memory: memory('m9', input.text), outcome: 'added' } : { outcome: 'similar', similar: [{ id: 'm1', kind: 'error_pattern', text: 'npm test fails.', cosine: 0.8 }] }
    })
    w.routes.set('/memory/get', { ...memory('m1', 'npm test fails.'), revision: 1 })
    w.rule = () => `NEWPART: ${PART}`
    await $.session.start(START)
    w.toolFails = true
    await $.command.run(run('capture errors on'))
    await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
    const inputs = bodiesOf(w, '/memory/remember').map(b => b.input as { text: string; distinct?: boolean })
    expect(inputs[0]?.text).toStartWith('Error pattern from Bash: ')
    expect(inputs.slice(1)).toMatchObject([{ text: PART, distinct: true }])
  })
})

describe('commands', () => {
  withSidebar('remember reads its flags: a session memory is owned by this session, the person is its source', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: PNPM, outcome: 'added' })
    await $.session.start(START)
    const r = await $.command.run(run('remember --kind convention --scope session --tag build,tools --symbol "src/a b.ts#run" --importance 0.9 Use pnpm here'))
    expect(String(r.text)).toMatch(/^added m1 \[convention · project · active\]/)
    expect(bodiesOf(w, '/memory/remember')[0]?.input).toEqual({
      text: 'Use pnpm here', kind: 'convention', scope: 'session', tags: ['build', 'tools'], anchors: [{ type: 'symbol', path: 'src/a b.ts', symbol: 'run' }],
      importance: 0.9, ownerSessionId: 'sess-1', sources: [{ type: 'user', sessionId: 'sess-1' }],
    })
    expect(String((await $.command.run(run('remember --importance 2 x'))).text)).toBe('--importance must be a number from 0 to 1 (got "2")')
    await $.command.run(run('remember --persistence short_lived --expires 2026-12-01 The staging server runs 3.4.1'))
    expect(bodiesOf(w, '/memory/remember')[1]?.input).toMatchObject({ persistence: 'short_lived', expiresAt: '2026-12-01' })
    expect(String((await $.command.run(run('remember --expires soon x'))).text)).toBe('--expires must be an ISO date such as 2026-12-01 (got "soon")')
  })

  withSidebar('update, delete, forget and recover reach their routes; the person authorizes a delete', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/update', { memory: PNPM, superseded: [] })
    w.routes.set('/memory/delete', { deleted: true })
    w.routes.set('/memory/forget', { removed: ['a', 'b'], skippedPermanent: ['c'] })
    w.routes.set('/memory/recover', { memory: PNPM })
    await $.session.start(START)
    await $.command.run(run('update m1 --policy never --freshness 0.5'))
    expect(bodiesOf(w, '/memory/update')[0]).toMatchObject({ id: 'm1', patch: { contextPolicy: 'never', freshness: 0.5 } })
    await $.command.run(run('update m1 --scope global'))
    expect(bodiesOf(w, '/memory/update')[1]).toMatchObject({ id: 'm1', patch: { scope: 'global' } })
    expect((await $.command.run(run('delete m1 obsolete rule'))).text).toBe('deleted m1; /sage-memory recover m1 brings it back')
    expect(bodiesOf(w, '/memory/delete')[0]).toMatchObject({ id: 'm1', force: true, reason: 'obsolete rule' })
    expect((await $.command.run(run('forget ab'))).text).toBe('expects forget <query of at least 3 characters> [--scope project|global|session]')
    expect((await $.command.run(run('forget pnpm --scope global'))).text).toBe('forgot 2 memory(ies): a, b\nkept 1 permanent: c')
    expect(String((await $.command.run(run('recover m1'))).text)).toMatch(/^recovered m1/)
  })

  withSidebar('a forget with a flag it cannot read or does not use deletes nothing', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/forget', { removed: ['a'], skippedPermanent: [] })
    await $.session.start(START)
    // Each of these once dropped its flag and deleted every memory that matched the bare query, with force.
    expect((await $.command.run(run('forget cargo --unused'))).text).toBe('unknown flag --unused (a text that holds it goes after --)')
    expect((await $.command.run(run('forget pnpm --scope projct'))).text).toBe('--scope must be one of: project, global, session')
    expect((await $.command.run(run('forget pnpm --kind fact'))).text).toBe('forget takes no flag but --scope')
    expect(bodiesOf(w, '/memory/forget').length).toBe(0)
  })

  withSidebar('a lone -- ends the flags, so a memory text can hold a --word; a mistyped flag is still refused', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: PNPM, outcome: 'added' })
    await $.session.start(START)
    expect((await $.command.run(run('remember --scop global use pnpm'))).text).toBe('unknown flag --scop (a text that holds it goes after --)')
    expect((await $.command.run(run('remember --scope global --'))).text).toBe('expects remember [flags] [--] <text>')
    expect(bodiesOf(w, '/memory/remember').length).toBe(0)
    await $.command.run(run('remember --scope global -- use pnpm install --frozen-lockfile --scope project'))
    expect(bodiesOf(w, '/memory/remember')[0]).toMatchObject({ input: { text: 'use pnpm install --frozen-lockfile --scope project', scope: 'global' } })
  })

  withSidebar('import writes each bullet of one section as a memory, trusted enough for a reminder', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: PNPM, outcome: 'added' })
    w.files.set('/notes/MEMORY.md', '# Project\n\n## CRITICAL RULES\n\n- Use pnpm.\n- Run the tests\n  with the cache off.\n\n## Other\n\n- Not this one.\n')
    await $.session.start(START)
    const r = await $.command.run(run('import /notes/MEMORY.md --section "CRITICAL RULES" --scope global --policy never --tag rules'))
    expect(r.text).toBe('imported 2 of 2 bullet(s) from /notes/MEMORY.md: 2 added, 0 added to a memory, 0 already there, 0 stated by a memory, 0 not judged, 0 refused')
    const source = [{ type: 'legacy_memory', path: '/notes/MEMORY.md', sessionId: 'sess-1' }]
    expect(bodiesOf(w, '/memory/remember').map(b => b.input)).toEqual([
      { text: 'Use pnpm.', scope: 'global', kind: 'convention', persistence: 'long_lived', contextPolicy: 'never', tags: ['rules'], importance: 0.8, confidence: 0.9, sources: source },
      { text: 'Run the tests with the cache off.', scope: 'global', kind: 'convention', persistence: 'long_lived', contextPolicy: 'never', tags: ['rules'], importance: 0.8, confidence: 0.9, sources: source },
    ])
    expect((await $.command.run(run('import /notes/MEMORY.md --section Missing'))).text).toBe('/notes/MEMORY.md has no heading "Missing"')
  })

  withSidebar('a whole-file import leaves out retired sections and names every bullet held back or refused', async ($, on) => {
    const w = readyWorld(on)
    // The daemon adds the first bullet, folds the second into the same text, holds the third back for
    // a close memory and refuses the fourth.
    w.files.set('/notes/history.md', '# History\n\n- Kept one.\n\n## Retired CRITICAL RULES\n\n- Old rule.\n\n### Detail\n\n- Old detail.\n\n## Later\n\n- Kept two.\n- Kept two and a half.\n- Kept three.\n')
    const answers = [
      { memory: PNPM, outcome: 'added' },
      { memory: PNPM, outcome: 'merged' },
      { outcome: 'similar', similar: [{ id: 'm7', kind: 'fact', text: 'Kept 2.5.', cosine: 0.91 }] },
      undefined,
    ]
    w.routes.set('/memory/remember', () => answers.shift())
    w.rule = () => 'SAME m7'
    await $.session.start(START)
    const text = String((await $.command.run(run('import /notes/history.md'))).text)
    expect(text.split('\n')[0]).toBe('imported 2 of 4 bullet(s) from /notes/history.md: 1 added, 0 added to a memory, 1 already there, 1 stated by a memory, 0 not judged, 1 refused')
    expect(text).toContain('not written: "Kept two and a half." is stated by m7')
    expect(text).toMatch(/refused: Kept three\.: .*no such route/)
    expect(text).not.toContain('Old')
  })

  withSidebar('a reminder the person turned off is not asked for, and a setting answers while the daemon is down', async ($, on) => {
    const w = readyWorld(on)
    await $.session.start(START)
    expect((await $.command.run(run('remind prompt off'))).text).toBe('reminders with a prompt off')
    await $.prompt.submit(typed('which package manager do we use?'))
    expect(bodiesOf(w, '/remind/prompt')).toEqual([])
    expect((await $.command.run(run('model sonnet'))).text).toBe('the LLM jobs use sonnet from now on')
    expect(w.store.get('model')).toBe('sonnet')
  })
})

describe('web ui command', () => {
  const URL = 'http://127.0.0.1:54321'

  function webWorld(on: On): World {
    const w = readyWorld(on)
    w.routes.set('/webui/start', { port: 54321 })
    return w
  }

  withSidebar('the sidebar section carries the manage button that opens the browser ui', async ($, on) => {
    const w = webWorld(on)
    await $.session.start(START)
    expect(w.buttons[0]).toEqual([{ label: 'manage', command: 'sage-memory', args: 'webui' }])
  })

  withSidebar('webui asks the daemon to open its listener and launches the first opener that runs', async ($, on) => {
    const w = webWorld(on)
    await $.session.start(START)
    const text = String((await $.command.run(run('webui'))).text)
    expect(bodiesOf(w, '/webui/start')).toHaveLength(1)
    expect(w.argvs.find(a => a[0] === 'open')).toEqual(['open', URL])
    expect(text).toBe(`web ui at ${URL}`)
  })

  withSidebar('when no opener runs, each opener is tried in turn and the url is still returned', async ($, on) => {
    const w = webWorld(on)
    w.openerFails = true
    await $.session.start(START)
    const text = String((await $.command.run(run('webui'))).text)
    const tried = w.argvs.map(a => a[0]).filter(name => name === 'open' || name === 'xdg-open' || name === 'cmd')
    expect(tried).toEqual(['open', 'xdg-open', 'cmd'])
    expect(text).toBe(`web ui at ${URL}, open it in your browser`)
  })
})

describe('the write day in a memory text', () => {
  const OLD = memory('m8', 'The team chose (2026-11-16): migrations use Flyway, and the vendor key expires on 2026-12-31.', { revision: 2, createdAt: '2026-11-16T07:30:00.000Z' })
  const CLEAN = 'The team chose: migrations use Flyway, and the vendor key expires on 2026-12-31.'

  /** A daemon that hands out `OLD` once, then no more dated memories. */
  function datedWorld(on: On): World {
    const w = readyWorld(on)
    let handed = false
    w.routes.set('/memory/dated', () => (handed ? [] : ((handed = true), [OLD])))
    w.routes.set('/memory/redate', { memory: { ...OLD, text: CLEAN } })
    w.routes.set('/memory/redate-failed', { recorded: true })
    return w
  }

  withSidebar('a memory that holds its write day is rewritten without it, the job model told which date to drop', async ($, on) => {
    const w = datedWorld(on)
    w.redate = () => JSON.stringify({ text: CLEAN })
    await $.session.start(START)
    await settled(w)
    expect(w.asked[0]?.prompt).toContain('Dates to remove: 2026-11-16')
    expect(w.asked[0]?.prompt).toContain(OLD.text)
    expect(bodiesOf(w, '/memory/redate')).toEqual([expect.objectContaining({ id: 'm8', revision: 2, text: CLEAN })])
    expect(streamOf(w, 'redate').at(-1)).toBe('took the record day and who decided out of 1 memories; done')
  })

  withSidebar('an answer that keeps the write day is asked again, and a second one records the failure and writes nothing', async ($, on) => {
    const w = datedWorld(on)
    w.redate = () => JSON.stringify({ text: OLD.text })
    await $.session.start(START)
    await settled(w)
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]?.prompt).toContain('the text still holds 2026-11-16')
    expect(bodiesOf(w, '/memory/redate')).toEqual([])
    expect(String(bodiesOf(w, '/memory/redate-failed')[0]?.reason)).toContain('refused twice')
  })

  withSidebar('a rate-limited answer is not recorded as a failure, so it is retried under the next version', async ($, on) => {
    const w = datedWorld(on)
    w.redate = () => undefined
    await $.session.start(START)
    await settled(w)
    expect(bodiesOf(w, '/memory/redate')).toEqual([])
    expect(bodiesOf(w, '/memory/redate-failed')).toEqual([])
    expect(streamOf(w, 'redate').at(-1)).toBe('took the record day and who decided out of 1 memories, 1 failed; done')
  })

  withSidebar('an answer over 250 characters is asked again to shorten, then written', async ($, on) => {
    const w = datedWorld(on)
    let n = 0
    w.redate = () => (n++ === 0 ? JSON.stringify({ text: 'A'.repeat(260) }) : JSON.stringify({ text: CLEAN }))
    await $.session.start(START)
    await settled(w)
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]?.prompt).toContain('250')
    expect(bodiesOf(w, '/memory/redate')).toEqual([expect.objectContaining({ id: 'm8', text: CLEAN })])
  })

  withSidebar('a rewrite that keeps the write day only inside a path is accepted, not read as still holding it', async ($, on) => {
    const w = readyWorld(on)
    const OLD_MIXED = memory('m9', 'Chose on 2026-11-16: dumps in /srv/backups/2026-11-16-cutover.', { revision: 3, createdAt: '2026-11-16T07:30:00.000Z' })
    const KEPT_PATH = 'Dumps in /srv/backups/2026-11-16-cutover.'
    let handed = false
    w.routes.set('/memory/dated', () => (handed ? [] : ((handed = true), [OLD_MIXED])))
    w.routes.set('/memory/redate', { memory: { ...OLD_MIXED, text: KEPT_PATH } })
    w.routes.set('/memory/redate-failed', { recorded: true })
    w.redate = () => JSON.stringify({ text: KEPT_PATH })
    await $.session.start(START)
    await settled(w)
    expect(bodiesOf(w, '/memory/redate')).toEqual([expect.objectContaining({ id: 'm9', text: KEPT_PATH })])
    expect(bodiesOf(w, '/memory/redate-failed')).toEqual([])
  })
})

describe('the 250-character limit', () => {
  const OLD = memory('m9', `${'The release pipeline runs make check before each deploy and stops on a failure. '.repeat(3)}The rollback script is src/rollback.sh, measured on 2026-11-15.`, { revision: 3 })
  const PARTS = [
    'The release pipeline runs make check before each deploy and stops the deploy on a failure.',
    'The deploy rollback script is src/rollback.sh, measured on 2026-11-15.',
  ]
  const answer = (notes: string[]) => JSON.stringify({ notes })

  /** A daemon that hands out `OLD` once, then no more long memories. */
  function longWorld(on: On): World {
    const w = readyWorld(on)
    let handed = false
    w.routes.set('/memory/long', () => (handed ? [] : ((handed = true), [OLD])))
    w.routes.set('/memory/replace', { replaced: OLD.id, parts: [] })
    w.routes.set('/memory/shorten-failed', { recorded: true })
    return w
  }

  withSidebar('a memory written before the limit is rewritten as short ones in its place, and the sidebar counts it', async ($, on) => {
    const w = longWorld(on)
    w.shorten = () => answer(PARTS)
    await $.session.start(START)
    await settled(w)
    expect(w.asked[0]?.system).toContain(`at most 250 characters`)
    expect(w.asked[0]?.prompt).toContain(OLD.text)
    expect(bodiesOf(w, '/memory/replace')).toEqual([expect.objectContaining({ id: 'm9', revision: 3, texts: PARTS })])
    expect(streamOf(w, 'shorten').at(-1)).toBe('rewrote 1 memories longer than 250 characters as short ones; done')
  })

  withSidebar('a rewrite that loses a name is asked again with what it lost; a second loss records the failure and replaces nothing', async ($, on) => {
    const w = longWorld(on)
    w.shorten = () => answer([PARTS[0]!, 'The deploy rollback script is src/rollback.sh.'])
    await $.session.start(START)
    await settled(w)
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]?.prompt).toContain('the notes leave out 2026-11-15')
    expect(bodiesOf(w, '/memory/replace')).toEqual([])
    expect(String(bodiesOf(w, '/memory/shorten-failed')[0]?.reason)).toContain('refused twice')
    expect(w.byKey.get('shorten')?.at(-1)?.kind).toBe('error')
  })

  withSidebar('an answer that is not JSON or holds a note over the limit is never sent as a replacement', async ($, on) => {
    const w = longWorld(on)
    const answers = ['Sure! Here are the notes.', answer([`${PARTS[1]} ${'x'.repeat(200)}`, PARTS[0]!])]
    w.shorten = () => answers.shift()
    await $.session.start(START)
    await settled(w)
    expect(w.asked[1]?.prompt).toContain('was not {"notes":[...]} JSON')
    expect(bodiesOf(w, '/memory/replace')).toEqual([])
    expect(String(bodiesOf(w, '/memory/shorten-failed')[0]?.reason)).toContain('longer than 250 characters')
  })

  withSidebar('a -p session takes no rewrite job', async ($, on) => {
    const w = longWorld(on)
    await $.session.start({ ...START, isInteractive: false })
    await settled(w)
    expect(bodiesOf(w, '/memory/long')).toEqual([])
  })

  withSidebar('a consolidator memory longer than the limit is written as the parts the job model gives', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.modelText = JSON.stringify({ candidates: [{ text: 'The deploy rules', is: 'keep', memory: { text: OLD.text, kind: 'fact' } }] })
    w.shorten = () => answer(PARTS)
    await $.session.start(START)
    await $.turn.start({ text: 'x', turnId: 't' } as never)
    await $.classic.PostToolBatch({ tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '/src/my app/src/rollback.sh' }, tool_use_id: 't1', tool_response: '' }] } as never)
    await $.turn.complete(answered('The deploy rules are set.'))
    await settled(w)
    expect(bodiesOf(w, '/memory/remember').map(body => (body.input as { text: string }).text)).toEqual(PARTS)
  })

  test('a captured command and its output fit in a memory, however long they are', () => {
    const command = `npm run build -- ${'--flag '.repeat(40)}`
    const output = 'y'.repeat(2000)
    for (const failed of [false, true]) {
      const text = captureOf(command, output, failed, 's')?.text ?? ''
      expect(text.length).toBeLessThanOrEqual(250)
      expect(text.length).toBeGreaterThan(200)
    }
  })
})

const NEW_FACT = JSON.stringify({ candidates: [{ text: 'The daemon closes after five idle minutes', is: 'keep', memory: { text: 'The daemon closes itself five minutes after its last request.', kind: 'fact', anchors: [{ type: 'file', path: 'daemon/server.ts' }] } }] })

/** Holds every job model call until the returned function runs. */
function gated(w: World): () => void {
  let open = (): void => undefined
  w.gate = new Promise(resolve => { open = resolve })
  return () => {
    w.gate = undefined
    open()
  }
}

const readOf = (path: string) => ({ tool_calls: [{ tool_name: 'Read', tool_input: { file_path: path }, tool_use_id: 't1', tool_response: 'ok' }] }) as never

describe('a mod turned off while its work runs', () => {
  withSidebar('what happened while the mod was off is never consolidated', async ($, on) => {
    const w = readyWorld(on)
    w.modelText = NEW_FACT
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    await $.session.start(START)
    await $.command.run(run('off'))
    await $.prompt.submit(typed('why does the daemon close?'))
    await $.classic.PostToolBatch(readOf('/src/my app/daemon/server.ts'))
    await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
    await settled(w)
    await $.command.run(run('on'))
    await $.prompt.submit(typed('and what wakes it again?'))
    await $.turn.complete(answered('A request wakes the daemon; the timer closes it five minutes later.'))
    await settled(w)
    expect(w.asked).toHaveLength(1)
    expect(w.asked[0]?.prompt).toContain('and what wakes it again?')
    expect(w.asked[0]?.prompt).not.toContain('why does the daemon close?')
    expect(w.asked[0]?.prompt).not.toContain('daemon/server.ts')
  })

  withSidebar('a consolidation whose answer comes after an off writes no memory and no line', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.modelText = NEW_FACT
    await $.session.start(START)
    const open = gated(w)
    await $.prompt.submit(typed('why does the daemon close?'))
    await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
    await settled(w)
    expect(w.asked).toHaveLength(1)
    await $.command.run(run('off'))
    const before = [w.lines.length, w.logs.length]
    open()
    await settled(w)
    expect(bodiesOf(w, '/memory/remember')).toEqual([])
    expect([w.lines.length, w.logs.length]).toEqual(before)
  })

  withSidebar('an off another window stored ends a triage at its next answer: no question, no deletion, no line', async ($, on) => {
    const w = readyWorld(on)
    const wip = memory('w1', 'wip: try the other parser', { importance: 0.3 })
    const gray = Array.from({ length: 6 }, (_, i) => memory(`g${i}`, `The build writes bundle ${i} into the dist folder before the tests run.`))
    w.routes.set('/memory/list', { memories: [wip, ...gray], nextCursor: null, total: 7, statusCounts: {} })
    w.routes.set('/candidates/list', [])
    w.routes.set('/memory/delete', { deleted: true })
    w.routes.set('/memory/update', { memory: gray[0] })
    w.rateText = '1 | trivial'
    await $.session.start(START)
    const open = gated(w)
    await $.command.run(run('triage apply'))
    await settled(w)
    const asked = w.asked.length
    expect(asked).toBeGreaterThan(0)
    w.store.set('enabled', false)
    const before = [w.lines.length, w.logs.length]
    open()
    await settled(w)
    expect(w.asked).toHaveLength(asked)
    expect(bodiesOf(w, '/memory/delete')).toEqual([])
    expect([w.lines.length, w.logs.length]).toEqual(before)
    expect(w.cleared).toEqual(['state'])
  })

  withSidebar('a rewrite of a long memory that ends after an off replaces nothing and spends no try', async ($, on) => {
    const w = readyWorld(on)
    const long = memory('l1', `The build writes its bundle. ${'It keeps the maps beside it. '.repeat(12)}`)
    let handed = 0
    w.routes.set('/memory/long', () => (handed++ === 0 ? [long] : []))
    w.routes.set('/memory/replace', { parts: [] })
    w.routes.set('/memory/shorten-failed', {})
    w.shorten = () => JSON.stringify({ notes: ['The build writes its bundle and keeps the maps beside it.'] })
    const open = gated(w)
    await $.session.start(START)
    await settled(w)
    expect(w.asked).toHaveLength(1)
    await $.command.run(run('off'))
    const before = [w.lines.length, w.logs.length]
    open()
    await settled(w)
    expect(bodiesOf(w, '/memory/replace')).toEqual([])
    expect(bodiesOf(w, '/memory/shorten-failed')).toEqual([])
    expect([w.lines.length, w.logs.length]).toEqual(before)
  })

  withSidebar('a connection that ends after an off leaves the mod off and starts no daemon', async ($, on) => {
    const w = readyWorld(on)
    let answer = (): void => undefined
    w.nodeGate = new Promise(resolve => { answer = resolve })
    const starting = $.session.start(START)
    await settled(w)
    w.store.set('enabled', false)
    await $.turn.start({ text: 'x', turnId: 't' } as never)
    answer()
    await starting
    await w.clock.advance(120_000)
    expect((await $.command.run(run(''))).text).toBe('off · off · /sage-memory on turns it on')
    expect(w.argvs.filter(argv => argv.includes('--dir'))).toEqual([])
    expect(w.fetches).toEqual([])
  })
})

describe('another conversation in the same window', () => {
  withSidebar('a resumed conversation gets a memory the left one was shown, asked for under its own id', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/remind/tools', { candidates: [ranked(DAEMON, ['anchor:file'])], rejected: [] })
    await $.session.start(START)
    const read = async () => JSON.stringify(await $.tool.call({ tool: 'Read', file_path: '/src/my app/daemon/server.ts' } as never))
    expect(await read()).toContain('five minutes after its last request')
    expect(await read()).not.toContain('five minutes after its last request')
    await $.classic.SessionStart({ source: 'resume', session_id: 'sess-2' } as never)
    w.sid = 'sess-2'
    expect(await read()).toContain('five minutes after its last request')
    expect(bodiesOf(w, '/remind/tools').at(-1)).toMatchObject({ sessionId: 'sess-2' })
  })

  for (const source of ['clear', 'resume'] as const) {
    withSidebar(`after a ${source} the counts start at zero, and the left conversation's prompts are not consolidated`, async ($, on) => {
      const w = readyWorld(on)
      w.modelText = '{"candidates":[]}'
      w.routes.set('/remind/prompt', { candidates: [ranked(PNPM)], rejected: [] })
      await $.session.start(START)
      await $.prompt.submit(typed('which package manager do we use here?'))
      w.routes.set('/remind/prompt', { candidates: [], rejected: [] })
      await $.classic.SessionStart({ source, session_id: 'sess-2' } as never)
      await w.clock.advance(1000)
      expect(w.lines.at(-1)).toContain('reminded 0')
      await $.prompt.submit(typed('what closes the daemon?'))
      await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
      await settled(w)
      expect(w.asked).toHaveLength(1)
      expect(w.asked[0]?.prompt).toContain('what closes the daemon?')
      expect(w.asked[0]?.prompt).not.toContain('which package manager')
    })
  }

  withSidebar('a consolidation that ends after a /clear saves its memory and leaves the new counts at zero', async ($, on) => {
    const w = readyWorld(on)
    w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
    w.modelText = NEW_FACT
    await $.session.start(START)
    const open = gated(w)
    await $.prompt.submit(typed('why does the daemon close?'))
    await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
    await settled(w)
    await $.classic.SessionStart({ source: 'clear', session_id: 'sess-2' } as never)
    w.sid = 'sess-2'
    open()
    await settled(w)
    await w.clock.advance(1000)
    expect(bodiesOf(w, '/memory/remember')[0]?.input).toMatchObject({ sources: [{ sessionId: 'sess-1' }] })
    expect(w.lines.filter(line => line.startsWith('daemon ready')).at(-1)).toContain('added 0')
  })
})

withSidebar('a git that fails for another reason than a missing repository chooses no store, and says why', async ($, on) => {
  const w = readyWorld(on)
  w.gitFails = "fatal: detected dubious ownership in repository at '/src/my app'"
  await $.session.start(START)
  expect((await $.command.run(run(''))).text).toContain('dubious ownership')
  expect(w.fetches).toEqual([])
})

describe('the prompts that carry the rules', () => {
  const TURKISH = memory('g1', 'All text the user reads must be in Turkish.', { scope: 'global', kind: 'preference' })

  withSidebar('the global rules of a dropped prompt come with the next one, and its text is not consolidated', async ($, on) => {
    const w = readyWorld(on)
    w.modelText = '{"candidates":[]}'
    w.routes.set('/remind/global', globalRoute(w, () => [TURKISH]))
    await $.session.start(START)
    w.dropsPrompt = true
    await $.prompt.submit(typed('first question'))
    w.dropsPrompt = false
    const r = await $.prompt.submit(typed('second question'))
    expect(r.context?.join('\n') ?? '').toContain('must be in Turkish')
    await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
    await settled(w)
    expect(w.asked[0]?.prompt).toContain('second question')
    expect(w.asked[0]?.prompt).not.toContain('first question')
  })

  for (const [name, text, origin, isAsked] of [
    ['typed with a path at its start', '/Users/k/notes.md dosyasını oku', { kind: 'composer' }, true],
    ['a script sends', 'which package manager?', { kind: 'sdk' }, true],
    ['a press in prompt-deck sends', 'which package manager?', { kind: 'plugin', name: 'prompt-deck', asUser: true }, true],
    ['another mod sends', 'Continue with the open tasks.', { kind: 'plugin', name: 'task-poke', asUser: true }, false],
    ['a finished background task starts', 'The task ended.', { kind: 'task-notification' }, false],
  ] as const) {
    withSidebar(`a prompt ${name} carries the global rules${isAsked ? ' and its own reminder' : ' alone'}`, async ($, on) => {
      const w = readyWorld(on)
      w.routes.set('/remind/global', globalRoute(w, () => [TURKISH]))
      w.routes.set('/remind/prompt', { candidates: [ranked(PNPM)], rejected: [] })
      await $.session.start(START)
      const context = (await $.prompt.submit({ text, origin, wait: false } as never)).context?.join('\n') ?? ''
      expect(context).toContain('must be in Turkish')
      expect(context.includes('Install packages with pnpm')).toBe(isAsked)
    })
  }
})

withSidebar("a subagent's turn leaves the main loop's evidence in place", async ($, on) => {
  const w = readyWorld(on)
  w.modelText = '{"candidates":[]}'
  await $.session.start(START)
  await $.prompt.submit(typed('why does the daemon close?'))
  await $.classic.PostToolBatch(readOf('/src/my app/daemon/server.ts'))
  await $.turn.start({ text: 'x', turnId: 't2', agentId: 'agent-7' } as never)
  await $.turn.complete(answered('The daemon closes itself five minutes after its last request.'))
  await settled(w)
  expect(w.asked[0]?.prompt).toContain('daemon/server.ts')
})

withSidebar('a word every object carries is no setting, flag or field', async ($, on) => {
  const w = readyWorld(on)
  await $.session.start(START)
  expect((await $.command.run(run('remind constructor off'))).text).toBe('expects remind tools|prompt|subagent|guard [on|off]')
  expect((await $.command.run(run('capture constructor on'))).text).toBe('expects capture outcomes|errors [on|off]')
  expect((await $.command.run(run('remember --constructor x Use pnpm here'))).text).toContain('unknown flag --constructor')
  expect(await $.tool.call({ tool: TOOL('search'), query: 'pnpm', constructor: 'x' } as never)).toMatchObject({ isError: true })
  expect([...w.store.keys()]).toEqual([])
  expect(bodiesOf(w, '/memory/remember')).toEqual([])
})

withSidebar('only the person turns the mod off or changes a setting; another caller reads the state and the memories', async ($, on) => {
  const w = readyWorld(on)
  w.routes.set('/memory/search', [PNPM])
  await $.session.start(START)
  const from = async (origin: object, args: string) => String((await $.command.run({ ...run(args), origin } as never)).text)
  const refused = 'ignored: only an off or a setting you change yourself works, not one from another plugin or an automated caller'
  for (const origin of [{ kind: 'plugin', name: 'self-command' }, { kind: 'plugin', name: 'slash-chain', asUser: true }, { kind: 'sdk' }, { kind: 'scheduled-trigger' }]) {
    for (const args of ['off', ' OFF\n', 'remind guard off', 'remind\tguard\toff', 'consolidate off', 'curate on', 'daily off', 'capture errors on', 'model haiku']) expect(await from(origin, args)).toBe(refused)
    expect(await from(origin, '')).toContain('daemon ready')
    expect(await from(origin, 'remind guard')).toBe('the rule checks before an edit or a command on')
    expect(await from(origin, 'model')).toContain('the LLM jobs use')
    expect(await from(origin, 'search pnpm')).toContain('m1')
  }
  expect([...w.store.keys()]).toEqual([])
  expect(await from({ kind: 'bridge' }, 'remind guard off')).toBe('the rule checks before an edit or a command off')
  expect(await from({ kind: 'plugin', name: 'slash-chain' }, 'on')).toMatch(/^on · daemon ready/)
})

withSidebar('a typed text keeps its quotes, and an import path in quotes keeps its spaces', async ($, on) => {
  const w = readyWorld(on)
  w.routes.set('/memory/remember', { memory: PNPM, outcome: 'added' })
  w.routes.set('/memory/update', { memory: PNPM, superseded: [] })
  w.files.set('/Users/k/my notes/rules.md', '- Use pnpm here')
  await $.session.start(START)
  const text = async (args: string) => {
    await $.command.run(run(args))
    return (bodiesOf(w, '/memory/remember').at(-1)?.input as { text: string }).text
  }
  expect(await text(`remember --tag build The flag is "--if-present", not '--silent'`)).toBe(`The flag is "--if-present", not '--silent'`)
  expect(await text('remember Set {"type":"module"} in package.json')).toBe('Set {"type":"module"} in package.json')
  expect(await text('remember "Use pnpm here"')).toBe('Use pnpm here')
  expect(await text('audience remember --role Explore Read "AGENTS.md" first')).toBe('Read "AGENTS.md" first')
  await $.command.run(run('update m1 Run "make check" first'))
  expect(bodiesOf(w, '/memory/update')[0]).toMatchObject({ id: 'm1', patch: { text: 'Run "make check" first' } })
  expect(await text('import "/Users/k/my notes/rules.md" --kind convention')).toBe('Use pnpm here')
  const written = bodiesOf(w, '/memory/remember').length
  for (const args of ['import /Users/k/my notes/rules.md', 'import /Users/k/a.md "b"', 'import']) expect(String((await $.command.run(run(args))).text)).toContain('import takes one file path, in quotes when it holds a space')
  expect(bodiesOf(w, '/memory/remember')).toHaveLength(written)
})

withSidebar('a memory the job model anchored to a path without its leading directories is written on the touched file, one that exists stays', async ($, on) => {
  const w = readyWorld(on)
  w.routes.set('/memory/remember', { memory: DAEMON, outcome: 'added' })
  w.files.set('/src/my app/README.md', 'the root one')
  const named = (path: string) => ({ text: `About ${path}`, is: 'keep', memory: { text: `A fact about ${path}.`, kind: 'fact', anchors: [{ type: 'file', path }] } })
  w.modelText = JSON.stringify({ candidates: [named('hooks/link.ts'), named('README.md'), named('hooks/gone.ts'), named('plugins/a/README.md'), named('lib/out.ts')] })
  await $.session.start(START)
  await $.prompt.submit(typed('what does the link file hold?'))
  for (const path of ['/src/my app/plugins/a/hooks/link.ts', '/src/my app/plugins/a/README.md', '/other/lib/out.ts']) await $.classic.PostToolBatch(readOf(path))
  await $.turn.complete(answered('The link file holds the texts of the daemon state.'))
  await settled(w)
  const paths = () => bodiesOf(w, '/memory/remember').map(body => (body.input as { anchors: { path: string }[] }).anchors[0]?.path)
  expect(paths()).toEqual(['plugins/a/hooks/link.ts', 'README.md', 'hooks/gone.ts', 'plugins/a/README.md', 'lib/out.ts'])
  // A look that fails leaves the named path, and the turn's other memories are still written.
  w.lookFails = true
  await $.prompt.submit(typed('and once more?'))
  await $.classic.PostToolBatch(readOf('/src/my app/plugins/a/hooks/link.ts'))
  await $.turn.complete(answered('The link file holds the texts of the daemon state.'))
  await settled(w)
  expect(paths().slice(5)).toEqual(['hooks/link.ts', 'README.md', 'hooks/gone.ts', 'plugins/a/README.md', 'lib/out.ts'])
})
