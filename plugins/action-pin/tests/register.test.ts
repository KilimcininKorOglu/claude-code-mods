import { describe, expect, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'
import { sectionKey } from '../hooks/pin'

tier('user')

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the hooks of `seatSidebar` answer. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

/** The open flag, each section written, and, when asked for, each line's colour. */
type Bar = { open: boolean; sections: { key: string; lines: string[] }[]; kinds?: string[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; lines: { text: string; kind?: string }[] }
    if (bar.open) bar.sections.push({ key: s.key, lines: s.lines.map(l => l.text) })
    if (bar.open) bar.kinds?.push(...s.lines.map(l => l.kind ?? ''))
    return { value: bar.open }
  })
}

const ROOT = '/Users/u/app'

const SHA = '08c6903cd8c0fde910a37f88322edcfb5dd907a8'

const run = (args: string): CommandRunInput => ({
  command: 'action-pin', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/**
 * `fails` makes api.github.com answer HTTP 403; `body`, when set, is the text of its 200 answer; `holdUntil`
 * holds every answer until that many requests are open at once, then lets them all go; `urls` holds every URL
 * asked; `store` is the store every window shares, which a test writes as another window.
 */
type World = {
  urls: string[]; logs: string[]; fails: boolean; body?: string; holdUntil: number; held: (() => void)[]
  readFails: boolean; storeFails: boolean; files: Map<string, string>; store: Map<string, unknown>
  /** The Edit and Write tools themselves fail; the test engine reports that as `no implementation for tool.call`. */
  toolFails: boolean
  /** The command registry refuses the mod's command; `commands` holds every name it took. */
  registerFails: boolean; commands: string[]
  /** The session start fails beneath the mod. */
  startFails: boolean
  /** The store refuses a write. */
  setFails: boolean
  /** Bash fails beneath the mod. */
  bashFails: boolean
  /** Every path `$.fs.stat` was asked; `statDown` makes it fail, `statWithheld` answers no real path. */
  stats: string[]; statDown: boolean; statWithheld: boolean
  /** The request to api.github.com fails before any answer, as a network error does. */
  fetchRejects: boolean
  /** `$.fs.exists` fails, so whether a workflow is there is not measured. */
  existsFails: boolean
  /** How many `$.fs.exists` looks still answer before the volume stops answering; unset, every look answers. */
  existsLeft?: number
  /** The directory the session started in, which `$.session.root()` answers; the last start's directory when unset. */
  root?: string; startedIn?: string
  /** How git answers each `$.process.run`; a test that needs another answer replaces it. */
  git: (e: { argv: readonly string[]; init?: { cwd?: string } }) => unknown
  /** Called when a request to api.github.com waits for its answer. */
  reached?: () => void
  /** The time limit of every request to api.github.com; the engine's own is 30 s when a request names none. */
  limits: (number | undefined)[]
  /** What happens between a file read and its answer. */
  duringRead?: () => Promise<unknown>
}

/** macOS reaches /tmp through a link to /private/tmp. */
const realPath = (p: string) => p.replace(/^\/tmp\//, '/private/tmp/')

/** `$.fs.stat(dir, { resolve: true })`: where the directory lands, a look that fails, or one with no real path. */
function statAnswer(w: World, path: string, resolve: boolean) {
  w.stats.push(path)
  if (w.statDown) throw new Error('EIO: the volume did not answer')
  // A real path ends in no `/`.
  const real = realPath(path).replace(/\/+$/, '')
  return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, ...(resolve && !w.statWithheld ? { realPath: real } : {}) } } as never
}

/** `$.fs.exists` as the world answers it: whether the file is there, or a look that fails. */
function existsAnswer(w: World, path: string) {
  if (w.existsFails || w.existsLeft === 0) throw new Error('EIO: the volume did not answer')
  if (w.existsLeft !== undefined) w.existsLeft -= 1
  return { value: w.files.has(realPath(path)) }
}

/** `$.fs.read` as the world answers it: the text, a read that fails, or a file that is not there. */
function readAnswer(w: World, path: string) {
  const text = w.files.get(realPath(path))
  if (w.readFails) throw new Error('EACCES')
  if (text === undefined) throw new Error('ENOENT')
  return { value: text } as never
}

/** What an Edit leaves in the file: `old_string` replaced, or `new_string` added as new lines when it is empty. */
function edited(text: string, before: string, after: string): string {
  if (before !== '') return text.replace(before, after)
  const head = text === '' || text.endsWith('\n') ? text : `${text}\n`
  return `${head}${after}\n`
}

function bashTool(w: World) {
  if (w.bashFails) throw new Error('bash failed beneath')
  return { result: 'ok' } as never
}

/** A store write as the world answers it: kept, or refused. */
function setAnswer(w: World, key: string, value: unknown) {
  if (w.setFails) throw new Error('the store is not writable')
  w.store.set(key, value)
  return { value: undefined }
}

/** The session start as the world answers it: the directory, or a failure beneath the mod. */
function startAnswer(w: World, cwd: string) {
  if (w.startFails) throw new Error('the session start failed beneath')
  w.startedIn = cwd
  return { cwd }
}

/** The command registry as the world answers it. */
function registerAnswer(w: World, name: string) {
  if (w.registerFails) throw new Error('the registry is not writable')
  w.commands.push(name)
  return { value: { command: name } }
}

/** The Edit or Write tool as the world runs it: the file written, or the tool failed on its own. */
function editTool(w: World, e: { file_path: string; old_string?: string; new_string?: string; content?: string }) {
  if (w.toolFails) throw new Error('the tool failed beneath')
  const path = realPath(e.file_path)
  const text = e.content ?? edited(w.files.get(path) ?? '', e.old_string ?? '', e.new_string ?? '')
  w.files.set(path, text)
  return { result: 'ok' } as never
}

/** api.github.com as the world answers it, once `holdUntil` requests are open at once. */
async function githubAnswer(w: World, url: string) {
  w.urls.push(url)
  if (w.fetchRejects) throw new Error('ECONNREFUSED')
  const open = new Promise<void>(resolve => w.held.push(resolve))
  w.reached?.()
  if (w.held.length >= w.holdUntil) for (const go of w.held.splice(0)) go()
  await open
  const answer = w.fails ? { status: 403, ok: false, text: 'rate limit exceeded' } : { status: 200, ok: true, text: w.body ?? `${SHA}\n` }
  return { value: { ...answer, headers: {}, url } } as never
}

function world(on: On): World {
  const w: World = { urls: [], limits: [], logs: [], fails: false, holdUntil: 1, held: [], readFails: false, storeFails: false, files: new Map(), store: new Map(), toolFails: false, registerFails: false, commands: [], startFails: false, setFails: false, bashFails: false, stats: [], statDown: false, statWithheld: false, fetchRejects: false, existsFails: false, git: e => gitAnswer(e.argv, e.init?.cwd) }
  on('process.run', (_, e) => w.git(e) as never)
  on('store.get', (_, e) => {
    if (w.storeFails) throw new Error('the store is not readable')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => setAnswer(w, e.key, e.value))
  on('session.start', (_, e) => startAnswer(w, e.cwd))
  on('session.root', () => ({ value: w.root ?? w.startedIn ?? ROOT }))
  on('command.register', (_, e) => registerAnswer(w, e.name))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('http.fetch', (_, e) => {
    w.limits.push(e.init?.timeoutMs)
    return githubAnswer(w, e.url)
  })
  on('fs.exists', (_, e) => existsAnswer(w, e.path))
  on('fs.stat', (_, e) => statAnswer(w, e.path, e.resolve === true))
  on('fs.read', async (_, e) => {
    const answer = readAnswer(w, e.path)
    await w.duringRead?.()
    return answer
  })
  on('tool.call', { tool: 'Bash' }, () => bashTool(w))
  on('tool.call', { tool: 'Edit' }, (_, e) => editTool(w, e as never))
  on('tool.call', { tool: 'Write' }, (_, e) => editTool(w, e as never))
  return w
}

/** git as the world answers it: the repository top for `rev-parse`, and an empty index for anything else. */
function gitAnswer(argv: readonly string[], top = ROOT) {
  const stdout = argv.includes('--show-toplevel') ? `${top}\n` : ''
  return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout, stderr: '' } }
}

/** How git answers `rev-parse --show-toplevel` where it gives no repository root. */
type GitFault = { mode: 'throws' | 'exit' | 'empty' }

/** git that fails to run, exits non-zero with text on stdout, or answers no path. */
function faultyGit(fault: GitFault) {
  if (fault.mode === 'throws') throw new Error('git: command not found')
  const exitCode = fault.mode === 'exit' ? 128 : 0
  const stdout = fault.mode === 'exit' ? '/Users/u\n' : ''
  return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode, stdout, stderr: '' } }
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
}

const edit = ($: Engine, file: string, before: string, after: string) =>
  $.tool.call({ tool: 'Edit', file_path: `${ROOT}/${file}`, old_string: before, new_string: after } as never)

const WORKFLOW = '.github/workflows/ci.yml'

describe('action-pin', () => {
  test('an edit that uses an action by a tag gets the note with the commit SHA', async ($, on) => {
    const w = world(on)
    await started($)
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - run: npm ci\n')
    const r = await edit($, WORKFLOW, '  - run: npm ci', '  - uses: actions/checkout@v4\n  - run: npm ci')
    expect(r.context?.[0]).toContain(`actions/checkout@v4 → ${SHA}`)
    expect(r.context?.[0]).toContain(`for example: uses: actions/checkout@${SHA} # v4`)
    expect(w.urls).toEqual(['https://api.github.com/repos/actions/checkout/commits/v4'])
    expect(w.logs).toEqual([`${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`])
    // The same action is not asked again in this session.
    await edit($, '.github/workflows/release.yml', '', '  - uses: actions/checkout@v4')
    expect(w.urls).toHaveLength(1)
  })

  withSidebar('an open sidebar takes the actions and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    expect(bar.sections).toEqual([{ key: sectionKey(WORKFLOW), lines: [WORKFLOW, `actions/checkout@v4 → ${SHA}`] }])
    expect(w.logs).toEqual([])
  })

  test('a workflow reached through a link and by its real path is one finding, shown against the root', async ($, on) => {
    const w = world(on)
    // macOS reaches /tmp through a link to /private/tmp; the session's directory is the real path.
    await $.session.start({ surface: null, isInteractive: true, cwd: '/private/tmp/proj' })
    const real = `/private/tmp/proj/${WORKFLOW}`
    const r = await $.tool.call({ tool: 'Write', file_path: `/tmp/proj/${WORKFLOW}`, content: '  - uses: actions/checkout@v4' } as never)
    expect(r.context?.[0]).toContain(`actions/checkout@v4 → ${SHA}`)
    expect(w.logs).toEqual([`${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`])
    await $.tool.call({ tool: 'Edit', file_path: real, old_string: '', new_string: '  - uses: actions/cache@v4' } as never)
    expect(w.logs).toHaveLength(2)
    expect((await $.command.run(run(''))).text).toBe('on · mode note · 1 workflow(s) still use a moving ref')
    // Pinned through the link, the one finding closes.
    await $.tool.call({ tool: 'Write', file_path: `/tmp/proj/${WORKFLOW}`, content: `  - uses: actions/checkout@${SHA} # v4` } as never)
    expect(w.logs.slice(2)).toEqual([`every action of ${WORKFLOW} is pinned to a commit now: actions/checkout@v4 · actions/cache@v4`])
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no workflow is open')
  })

  test('a directory that cannot be resolved leaves the path as the tool gave it, and the finding still opens', async ($, on) => {
    const w = world(on)
    await started($)
    w.statDown = true
    expect((await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')).context?.[0]).toContain('actions/checkout@v4')
    // A look that answers no real path.
    w.statDown = false
    w.statWithheld = true
    expect((await edit($, '.github/workflows/lint.yml', '', '  - uses: actions/cache@v4')).context?.[0]).toContain('actions/cache@v4')
    expect(w.logs).toEqual([
      `${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`,
      `.github/workflows/lint.yml uses actions by a moving ref: actions/cache@v4 → ${SHA}`,
    ])
    expect((await $.command.run(run(''))).text).toBe('on · mode note · 2 workflow(s) still use a moving ref')
  })

  test('no directory is resolved for a file that is not a workflow, an edit that adds no moving ref, or while the mod is off', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, 'src/ci.yml', '', '  - uses: actions/checkout@v4')
    await edit($, WORKFLOW, '', `  - uses: actions/checkout@${SHA} # v4`)
    await $.command.run(run('off'))
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    expect(w.stats).toEqual([])
    // Once on, the workflow's directory is resolved, not the file: a workflow that is a link keeps its own name.
    await $.command.run(run('on'))
    await edit($, WORKFLOW, '', '  - uses: actions/cache@v4')
    expect(w.stats).toEqual([`${ROOT}/.github/workflows`])
  })

  withSidebar('two workflows under a long directory keep one sidebar key each', async ($, on) => {
    world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    // Inside the root each workflow is shown by its short relative path, so the two keep distinct keys.
    const long = '/Users/someone/Desktop/repositories/long-example-project.example.com'
    await $.session.start({ surface: null, isInteractive: true, cwd: long })
    await $.tool.call({ tool: 'Edit', file_path: `${long}/.github/workflows/ci.yml`, old_string: '', new_string: '  - uses: actions/checkout@v4' } as never)
    await $.tool.call({ tool: 'Edit', file_path: `${long}/.github/workflows/release.yml`, old_string: '', new_string: '  - uses: actions/checkout@v4' } as never)
    expect(bar.sections.map(s => s.key)).toEqual([sectionKey('.github/workflows/ci.yml'), sectionKey('.github/workflows/release.yml')])
    // Outside the root a workflow keeps its whole path, so each of these is longer than a key may be.
    const outside = ['/Users/someone/Desktop/repositories/other-repo/.github/workflows/ci.yml', '/Users/someone/Desktop/repositories/other-repo/.github/workflows/release.yml', '/Users/someone/Desktop/elsewhere/other-repo/.github/workflows/ci.yml']
    for (const file of outside) await $.tool.call({ tool: 'Edit', file_path: file, old_string: '', new_string: '  - uses: actions/checkout@v4' } as never)
    const keys = bar.sections.map(s => s.key)
    expect(new Set(keys).size).toBe(5)
    for (const key of keys) expect(key.length).toBeLessThanOrEqual(64)
  })

  test('a workflow outside the session directory is shown against the git repository the session started in', async ($, on) => {
    const w = world(on)
    w.git = e => ({ value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: e.argv.includes('--show-toplevel') ? '/Users/u\n' : '', stderr: '' } })
    await started($)
    await $.tool.call({ tool: 'Edit', file_path: '/Users/u/infra/.github/workflows/ci.yml', old_string: '', new_string: '  - uses: actions/checkout@v4' } as never)
    expect(w.logs).toEqual([`infra/.github/workflows/ci.yml uses actions by a moving ref: actions/checkout@v4 → ${SHA}`])
  })

  test('where git gives no repository root, a workflow is shown against the session directory', async ($, on) => {
    const w = world(on)
    const fault: GitFault = { mode: 'exit' }
    w.git = () => faultyGit(fault)
    for (const [mode, name] of [['exit', 'ci'], ['empty', 'release'], ['throws', 'lint'], ['throws', 'deploy']] as const) {
      fault.mode = mode
      await started($)
      await edit($, `.github/workflows/${name}.yml`, '', '  - uses: actions/checkout@v4')
    }
    expect(w.logs.filter(l => l.includes(' uses actions by a moving ref: '))).toEqual(['ci', 'release', 'lint', 'deploy'].map(n => `.github/workflows/${n}.yml uses actions by a moving ref: actions/checkout@v4 → ${SHA}`))
    // A git that did not run is said, once across starts; one that answered no repository is no failure.
    expect(w.logs.filter(l => !l.includes(' uses actions by a moving ref: '))).toEqual([`git did not run, so workflows are shown against ${ROOT}: no implementation for process.run`])
  })

  test('a reload after a cd keeps showing workflows against the directory the session started in', async ($, on) => {
    const w = world(on)
    // A reload runs the session start again at the shell's directory, here a repository nested in the one the session
    // started in; git answers each directory with its own top, none where `git` stands for a folder outside git, and
    // does not run at all in the last arm.
    const nested = `${ROOT}/vendor/lib`
    const git: { state: 'repo' | 'none' | 'fails' } = { state: 'repo' }
    on('session.cwd', () => ({ value: nested }))
    w.git = e => {
      if (git.state === 'fails') throw new Error('git does not run')
      const top = e.init?.cwd === ROOT ? ROOT : nested
      const repo = git.state === 'repo'
      return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: repo ? 0 : 128, stdout: repo ? `${top}\n` : '', stderr: '' } }
    }
    w.root = ROOT
    for (const state of ['repo', 'none', 'fails'] as const) {
      git.state = state
      // Each round adds the moving ref to a workflow that does not hold it yet.
      w.files.delete(`${ROOT}/${WORKFLOW}`)
      await $.session.start({ surface: null, isInteractive: true, cwd: nested })
      await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    }
    expect(w.logs.filter(l => l.includes(' uses actions by a moving ref: '))).toEqual([
      `${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`,
      `${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`,
      `${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`,
    ])
  })

  test('a GitHub that does not answer holds an edit for ten seconds at most', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4\n  - uses: actions/cache@v4')
    expect(w.limits).toHaveLength(2)
    for (const limit of w.limits) expect(limit ?? Infinity).toBeLessThanOrEqual(10_000)
  })

  test('a lookup whose request fails is logged once, and the note still asks for a pin', async ($, on) => {
    const w = world(on)
    w.fetchRejects = true
    await started($)
    const r = await edit($, WORKFLOW, '', '  - uses: actions/cache@v4')
    expect(r.context?.[0]).toContain('actions/cache@v4. A tag or a branch can be moved')
    expect(r.context?.[0]).toContain('Pin each to the commit SHA of that tag')
    await edit($, '.github/workflows/release.yml', '', '  - uses: actions/cache@v4')
    expect(w.urls).toEqual(['https://api.github.com/repos/actions/cache/commits/v4', 'https://api.github.com/repos/actions/cache/commits/v4'])
    expect(w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))).toEqual(['a commit SHA was not resolved: no implementation for http.fetch'])
  })

  test('a workflow whose presence cannot be measured keeps its finding, and closes once it is measured gone', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    await $.command.run(run('mode deny'))
    // The workflow is gone, but the look at it fails: nothing is proven, so the gate holds.
    w.files.delete(`${ROOT}/${WORKFLOW}`)
    w.existsFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).deny).toContain('actions/checkout@v4')
    w.existsFails = false
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).result).toBe('ok')
    expect(w.logs.at(-1)).toBe(`${WORKFLOW} is no longer there: actions/checkout@v4`)
  })

  // The closing line says what closed the finding: a workflow measured gone is named gone, whatever a later look answers.
  test('a workflow measured gone is said gone when a later look at it fails', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.delete(`${ROOT}/${WORKFLOW}`)
    w.existsLeft = 1
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs.at(-1)).toBe(`${WORKFLOW} is no longer there: actions/checkout@v4`)
  })

  test('a ref pinned earlier is not named again by a later edit or by the gate', async ($, on) => {
    world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4\n  - uses: actions/cache@v4')
    await $.command.run(run('mode deny'))
    await edit($, WORKFLOW, '  - uses: actions/checkout@v4', `  - uses: actions/checkout@${SHA} # v4`)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    // The edit names the ref it added, and the gate the refs that still move: neither names the pinned one.
    const r = await edit($, WORKFLOW, '', '  - uses: actions/setup-node@v4')
    expect(r.context?.[0]).toContain('actions/setup-node@v4')
    expect(r.context?.[0]).not.toContain('actions/checkout@v4')
    const denied = (await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).deny ?? ''
    expect(denied).toContain('actions/cache@v4')
    expect(denied).toContain('actions/setup-node@v4')
    expect(denied).not.toContain('actions/checkout@v4')
  })

  withSidebar('a closed sidebar leaves the finding to the transcript line', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: false, sections: [] }
    seatSidebar(on, bar)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    expect(bar.sections).toEqual([])
    expect(w.logs).toEqual([`${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`])
  })

  // A subagent edits while the main loop works: a gate that read the workflow before that edit knows less.
  test('a ref another edit reports while the gate reads the workflow stops the command', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    await $.command.run(run('mode deny'))
    w.files.set(`${ROOT}/${WORKFLOW}`, `  - uses: actions/checkout@${SHA} # v4\n`)
    w.duringRead = async () => {
      w.duringRead = undefined
      await edit($, WORKFLOW, '', '  - uses: actions/cache@v4')
    }
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).deny).toContain('actions/cache@v4')
    expect(w.logs.filter(line => line.includes('is pinned to a commit now'))).toEqual([])
    expect((await $.command.run(run(''))).text).toContain('1 workflow(s) still use a moving ref')
  })

  test('two checks that run at once say a pinned workflow once', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, `  - uses: actions/checkout@${SHA} # v4\n`)
    w.duringRead = async () => {
      w.duringRead = undefined
      await edit($, 'src/other.ts', '', 'const z = 1')
    }
    await edit($, 'src/clean.ts', '', 'const y = 1')
    expect(w.logs.filter(line => line.includes('is pinned to a commit now'))).toHaveLength(1)
  })

  test('no note for a pinned, local or container use, another file, or when off', async ($, on) => {
    const w = world(on)
    await started($)
    const clean = `  - uses: actions/checkout@${'a'.repeat(40)}\n  - uses: ./.github/actions/setup\n  - uses: docker://alpine:3.20`
    expect((await edit($, WORKFLOW, '', clean)).context).toBe(undefined)
    expect((await edit($, 'docker-compose.yml', '', '  - uses: actions/checkout@v4')).context).toBe(undefined)
    expect(w.urls).toEqual([])
    expect((await $.command.run(run('off'))).text).toBe('off: workflow edits are not checked')
    expect((await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no workflow is open')
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
  })

  test('in deny mode a commit stops while a ref moves, and runs once the workflow pins it', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    expect((await $.command.run(run('mode deny'))).text).toBe('mode deny: git commit, push and merge stop while an action is used by a moving ref')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    const denied = await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)
    expect(denied.deny).toBe('stopped: 1 action(s) are used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, with the ref as a trailing comment, then run the command again; there is no way around this gate.')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · 1 workflow(s) still use a moving ref')
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' } as never)).result).toBe('ok')
    // The workflow names the commit now: the gate reads the file again and opens.
    w.files.set(`${ROOT}/${WORKFLOW}`, `  - uses: actions/checkout@${SHA} # v4\n`)
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).result).toBe('ok')
    expect(w.logs.at(-1)).toBe(`every action of ${WORKFLOW} is pinned to a commit now: actions/checkout@v4`)
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
  })

  test('only the person turns the mod off or changes its mode; another caller reads the status', async ($, on) => {
    const w = world(on)
    await started($)
    const from = async (args: string, origin: unknown) => (await $.command.run({ ...run(args), origin } as never)).text
    for (const origin of [{ kind: 'plugin', name: 'self-command' }, { kind: 'plugin', name: 'x', asUser: true }, { kind: 'sdk' }, { kind: 'scheduled-trigger' }]) {
      for (const args of ['off', ' off\n', 'mode note', 'mode\tdeny', 'mode\ndeny']) expect(await from(args, origin), args).toContain('ignored: only an off or a mode you run yourself works')
      expect(await from('', origin)).toBe('on · mode note · no workflow is open')
    }
    expect([...w.store.keys()]).toEqual([])
    expect(await from('mode deny', { kind: 'bridge' })).toContain('mode deny:')
    expect(await from('on', { kind: 'plugin', name: 'x' })).toContain('on:')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    // Every window shares the store: another one turned deny mode on, and this one never ran the command.
    w.store.set('mode', 'deny')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).deny).toContain('actions/checkout@v4')
    w.store.set('enabled', false)
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).result).toBe('ok')
    expect((await edit($, '.github/workflows/release.yml', '', '  - uses: actions/cache@v4')).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · 1 workflow(s) still use a moving ref')
  })

  test('a workflow the code deleted closes its finding, and an unreadable one keeps it', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    await $.command.run(run('mode deny'))
    // The workflow is there and unreadable: nothing is proven, so the gate holds.
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    w.readFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).deny).toContain('actions/checkout@v4')
    w.files.delete(`${ROOT}/${WORKFLOW}`)
    w.readFails = false
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).result).toBe('ok')
    expect(w.logs.at(-1)).toBe(`${WORKFLOW} is no longer there: actions/checkout@v4`)
  })

  // A setting the store refused is not the setting: the copy the gate falls back on keeps what the store holds.
  test('a mode change the store refuses fails, and the gate keeps the mode the store last held', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    w.setFails = true
    await expect($.command.run(run('mode deny'))).rejects.toThrow(/no implementation for command\.run/)
    expect(w.store.has('mode')).toBe(false)
    // The store cannot be read now: the gate falls back on the copy, which still says note.
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m wip' } as never)).result).toBe('ok')
  })

  test('an off the store refuses fails, and the gate keeps the mod on', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.command.run(run('mode deny'))
    w.setFails = true
    await expect($.command.run(run('off'))).rejects.toThrow(/no implementation for command\.run/)
    expect(w.store.has('enabled')).toBe(false)
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m wip' } as never)).deny).toMatch(/^stopped: the gate could not measure the open workflows/)
  })

  test('a gate that fails while the mod is off lets the command run', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.command.run(run('mode deny'))
    await $.command.run(run('off'))
    // The store cannot be read now: the copy says off, and an off mod stops nothing.
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m wip' } as never)).result).toBe('ok')
  })

  test('a command that Bash fails on its own reaches the caller as it came, with no deny from the gate', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.command.run(run('mode deny'))
    // The gate lets a command it does not guard go to Bash, which fails beneath.
    w.bashFails = true
    await expect($.tool.call({ tool: 'Bash', command: 'git status' } as never)).rejects.toThrow(/^no implementation for tool\.call/)
  })

  test('a status the store cannot read fails, and changes nothing', async ($, on) => {
    const w = world(on)
    await started($)
    w.storeFails = true
    await expect($.command.run(run(''))).rejects.toThrow(/no implementation for command\.run/)
    w.storeFails = false
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no workflow is open')
    expect([...w.store.keys()]).toEqual([])
  })

  test('a commit stops while a ref moves whatever files it holds, and the gate reads no index', async ($, on) => {
    const w = world(on)
    const argv: (readonly string[])[] = []
    on('session.cwd', () => ({ value: ROOT }))
    w.git = e => {
      argv.push(e.argv)
      return gitAnswer(e.argv)
    }
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.command.run(run('mode deny'))
    // The person's decision: no command is let through by what it seems to hold, and the deny gives no way around.
    const deny = 'stopped: 1 action(s) are used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, with the ref as a trailing comment, then run the command again; there is no way around this gate.'
    const commands = ['git commit -m other', 'git commit -am wip', `git add ${WORKFLOW} && git commit -m ci`, `git commit -m ci ${WORKFLOW}`, 'git commit # --dry-run', 'git push --dry-run']
    for (const command of commands) {
      expect([command, (await $.tool.call({ tool: 'Bash', command } as never)).deny]).toEqual([command, deny])
    }
    // The only git the mod runs asks which repository a directory lies in.
    expect([...new Set(argv.map(a => a.join(' ')))]).toEqual(['git rev-parse --show-toplevel'])
  })

  // The person's decision: a workflow in no git repository can be in no commit, so it is reported and stops none.
  test('a workflow in no git repository is reported and stops no commit, until git cannot say so', async ($, on) => {
    const w = world(on)
    const gitSays = (exitCode: number, stdout: string, stderr: string) => ({ value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode, stdout, stderr } })
    const scratch: { answer: () => unknown } = { answer: () => gitSays(128, '', 'fatal: not a git repository (or any of the parent directories): .git\n') }
    w.git = e => (e.init?.cwd?.startsWith('/private/tmp/try/') === true ? scratch.answer() : gitSays(0, `${ROOT}\n`, ''))
    await started($)
    await $.command.run(run('mode deny'))
    const r = await $.tool.call({ tool: 'Write', file_path: `/private/tmp/try/${WORKFLOW}`, content: '  - uses: actions/cache@v4\n' } as never)
    expect(r.context?.[0]).toContain('actions/cache@v4')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · 1 workflow(s) still use a moving ref')
    const commit = () => $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)
    expect((await commit()).result).toBe('ok')
    // A workflow of a repository beside it still stops the commit, and is named alone.
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    expect((await commit()).deny).toContain('stopped: 1 action(s) are used by a moving ref: actions/checkout@v4.')
    // git refuses a repository another user owns, which is a repository all the same, whatever its path is named.
    scratch.answer = () => gitSays(128, '', "fatal: detected dubious ownership in repository at '/private/tmp/try/x\nfatal: not a git repository (or any y'\n")
    expect((await commit()).deny).toContain('stopped: 2 action(s)')
    scratch.answer = () => { throw new Error('git did not finish in time') }
    expect((await commit()).deny).toContain('stopped: 2 action(s)')
    await commit()
    expect(w.logs.filter(l => l.startsWith('git did not say'))).toHaveLength(1)
  })

  test('the turn end reads the open workflow again and the next prompt carries the note', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    // No turn has ended yet, so the model is owed nothing.
    await prompt('first')
    expect(notes[0]).toEqual([])
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await prompt('second')
    expect(notes[1]?.[0]).toBe('action-pin: 1 action(s) are still used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, or take the step out.')
    // One note per turn: the next prompt without a turn in between carries none.
    await prompt('third')
    expect(notes[2]).toEqual([])
    // The workflow names the commit now: the turn's end closes the finding and owes no note.
    w.files.set(`${ROOT}/${WORKFLOW}`, `  - uses: actions/checkout@${SHA} # v4\n`)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect(w.logs.at(-1)).toBe(`every action of ${WORKFLOW} is pinned to a commit now: actions/checkout@v4`)
    await prompt('fourth')
    expect(notes[3]).toEqual([])
  })

  test('a gate hook that fails stops the command in deny mode, and an edit whose check fails says so', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    await $.command.run(run('mode deny'))
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    // The settings cannot be read: the gate cannot measure, so the guarded command waits instead of running.
    w.storeFails = true
    const denied = await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)
    // The engine already names the mod in front of the deny, so the failure is said without its prefixes.
    expect(denied.deny).toBe('stopped: the gate could not measure the open workflows (no implementation for store.get). Run the command again; there is no way around this gate.')
    // A command the gate does not guard still runs.
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' } as never)).result).toBe('ok')
    // The edit itself stands; the person reads that it was not checked.
    const r = await edit($, '.github/workflows/release.yml', '', '  - uses: actions/cache@v4')
    expect(r.result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the edit was not checked: no implementation for store.get')
    // The same failure again, from an Edit or a Write, writes no second line.
    await edit($, '.github/workflows/release.yml', '', '  - uses: actions/setup-node@v4')
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/.github/workflows/lint.yml`, content: '  - uses: actions/cache@v4' } as never)
    expect(w.logs.filter(l => l.startsWith('the edit was not checked'))).toHaveLength(1)
  })

  test('a write whose check fails stands, and the person reads that it was not checked', async ($, on) => {
    const w = world(on)
    await started($)
    w.storeFails = true
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: '  - uses: actions/checkout@v4' } as never)
    expect(r.result).toBe('ok')
    expect(w.logs).toEqual(['the edit was not checked: no implementation for store.get'])
  })

  test('a lookup and an edit check that fail in turn write one line each', async ($, on) => {
    const w = world(on)
    w.fails = true
    await started($)
    // Each write adds the same moving ref to a workflow that did not have it, so its lookup runs again.
    const write = (i: number) => $.tool.call({ tool: 'Write', file_path: `${ROOT}/.github/workflows/w${i}.yml`, content: '  - uses: actions/cache@main' } as never)
    const unchecked = async () => {
      w.storeFails = true
      await edit($, '.github/workflows/release.yml', '', '  - uses: actions/cache@v4')
      w.storeFails = false
    }
    for (let i = 0; i < 2; i++) {
      await write(i)
      await unchecked()
    }
    expect(w.urls).toEqual(['https://api.github.com/repos/actions/cache/commits/main', 'https://api.github.com/repos/actions/cache/commits/main'])
    expect(w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))).toHaveLength(1)
    expect(w.logs.filter(l => l.startsWith('the edit was not checked'))).toHaveLength(1)
  })

  test('an edit or a write that fails on its own reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = world(on)
    await started($)
    w.toolFails = true
    const editing = $.tool.call({ tool: 'Edit', file_path: `${ROOT}/${WORKFLOW}`, old_string: '', new_string: '  - uses: actions/checkout@v4' } as never)
    await expect(editing).rejects.toThrow(/^no implementation for tool\.call/)
    const writing = $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: '  - uses: actions/checkout@v4' } as never)
    await expect(writing).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs.filter(l => l.startsWith('the edit was not checked'))).toEqual([])
  })

  test('a failed lookup keeps the note without the SHA and is logged once', async ($, on) => {
    const w = world(on)
    w.fails = true
    await started($)
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: '  - uses: actions/cache@main' } as never)
    expect(r.context?.[0]).toContain('actions/cache@main. A tag or a branch can be moved')
    expect(r.context?.[0]).toContain('Pin each to the commit SHA of that tag')
    await edit($, '.github/workflows/release.yml', '', '  - uses: actions/cache@main')
    expect(w.urls).toHaveLength(2)
    const failures = w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))
    expect(failures).toEqual(['a commit SHA was not resolved: api.github.com answered HTTP 403 for actions/cache@main'])
  })

  test('two lookups that fail in one edit are each logged once across edits', async ($, on) => {
    const w = world(on)
    w.fails = true
    await started($)
    const both = '  - uses: actions/checkout@v4\n  - uses: actions/cache@main'
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: both } as never)
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/.github/workflows/release.yml`, content: both } as never)
    expect(w.urls).toHaveLength(4)
    expect(w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))).toEqual([
      'a commit SHA was not resolved: api.github.com answered HTTP 403 for actions/checkout@v4',
      'a commit SHA was not resolved: api.github.com answered HTTP 403 for actions/cache@main',
    ])
  })

  test('a lookup that fails beside one that resolves is still logged once', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    // checkout@v4 is known now and resolves from the session's own answers; cache@main asks GitHub and fails.
    w.fails = true
    const both = '  - uses: actions/checkout@v4\n  - uses: actions/cache@main'
    const write = (name: string, content: string) => $.tool.call({ tool: 'Write', file_path: `${ROOT}/.github/workflows/${name}.yml`, content } as never)
    await write('release', both)
    await write('lint', both)
    const line = 'a commit SHA was not resolved: api.github.com answered HTTP 403 for actions/cache@main'
    expect(w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))).toEqual([line])
    // An edit whose every lookup resolves forgets the error, so the next failure is logged again.
    await write('deploy', '  - uses: actions/checkout@v4')
    await write('pages', both)
    expect(w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))).toEqual([line, line])
  })

  test('a 200 answer that is not one commit SHA is not taken as the commit', async ($, on) => {
    const w = world(on)
    await started($)
    for (const body of ['<html>Sign in</html>', `${SHA}a`, `${SHA}\n${SHA}`]) {
      w.body = body
      const ref = `v${w.urls.length + 1}`
      const r = await edit($, WORKFLOW, '', `  - uses: actions/cache@${ref}`)
      expect(r.context?.[0], body).not.toContain(SHA)
      expect(w.logs, body).toContain(`a commit SHA was not resolved: api.github.com answered no commit for actions/cache@${ref}`)
    }
  })

  test('the lookups of one edit run at the same time, and each failure is reported in the order of the file', async ($, on) => {
    const w = world(on)
    // The API answers only once both lookups are open at once: one after the other, the first waits forever.
    w.holdUntil = 2
    await started($)
    const r = await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4\n  - uses: bad/..@v1\n  - uses: actions/cache@v4\n  - uses: also/..@v2')
    expect(w.urls).toHaveLength(2)
    expect(r.context?.[0]).toContain(`actions/checkout@v4 → ${SHA}`)
    expect(r.context?.[0]).toContain(`actions/cache@v4 → ${SHA}`)
    const failures = w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))
    expect(failures).toEqual(['a commit SHA was not resolved: bad/..@v1 is not a ref of a GitHub repository', 'a commit SHA was not resolved: also/..@v2 is not a ref of a GitHub repository'])
  })

  test('a lookup that answers after the mod was turned off writes nothing and opens no finding', async ($, on) => {
    const w = world(on)
    // The one lookup waits until the test lets it answer.
    w.holdUntil = 2
    await started($)
    const parked = new Promise<void>(resolve => { w.reached = resolve })
    const pending = edit($, WORKFLOW, '', '  - uses: actions/checkout@v4\n  - uses: bad/..@v1')
    await parked
    await $.command.run(run('off'))
    for (const go of w.held.splice(0)) go()
    const r = await pending
    expect(r.context).toBe(undefined)
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no workflow is open')
  })

  test('an action that names no GitHub repository is never asked of the API', async ($, on) => {
    const w = world(on)
    await started($)
    const r = await edit($, WORKFLOW, '', '  - uses: evil/..@v1')
    expect(w.urls).toEqual([])
    expect(r.context?.[0]).toContain('evil/..@v1')
    expect(w.logs).toContain('a commit SHA was not resolved: evil/..@v1 is not a ref of a GitHub repository')
  })

  test('a ref of `..` is never asked of the API, and the note still asks for a pin', async ($, on) => {
    const w = world(on)
    await started($)
    // `commits/..` would ask GitHub for the repository itself, not for a commit.
    const r = await edit($, WORKFLOW, '', '  - uses: actions/checkout@..')
    expect(w.urls).toEqual([])
    expect(r.context?.[0]).toContain('actions/checkout@..')
    const failures = w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))
    expect(failures).toEqual(['a commit SHA was not resolved: actions/checkout@.. is not a ref of a GitHub repository'])
  })

  // A step of the mod's own that failed lets the event go on as it would without the mod, with one line per
  // step, said again only when the step fails another way.
  test('a session start whose step fails goes on, with one line, and a failure of another kind is said at once', async ($, on) => {
    const w = world(on)
    w.storeFails = true
    await started($)
    // The command is in place although the store read after it failed.
    expect(w.commands).toEqual(['action-pin'])
    expect(w.logs).toEqual(['the session start step failed, no implementation for store.get'])
    await started($)
    expect(w.logs).toHaveLength(1)
    w.storeFails = false
    w.registerFails = true
    await started($)
    expect(w.logs).toHaveLength(2)
    expect(w.logs[1]).toBe('the session start step failed, no implementation for command.register')
    // Two steps that fail together are both named: neither failure is dropped for the other.
    w.storeFails = true
    await started($)
    expect(w.logs[2]).toBe('the session start step failed, no implementation for command.register; no implementation for store.get')
    // A mod that is off writes no line, also for a step that fails and a git that does not run.
    w.storeFails = false
    w.store.set('enabled', false)
    w.git = () => { throw new Error('git does not run') }
    await started($)
    expect(w.logs).toHaveLength(3)
  })

  // AGENTS.md rules 2 and 8: the line of a failed step goes to the sidebar while it takes it, once per step.
  withSidebar('an open sidebar takes the line of a failed step once, in yellow, and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], kinds: [] }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    w.storeFails = true
    await end('t1')
    await end('t2')
    expect(bar.sections.slice(1)).toEqual([{ key: 'failed', lines: ['the turn end step failed, no implementation for store.get'] }])
    expect(bar.kinds?.at(-1)).toBe('warn')
    expect(w.logs).toEqual([])
  })

  withSidebar('an open sidebar takes a commit lookup that failed, in yellow, and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], kinds: [] }
    seatSidebar(on, bar)
    w.fails = true
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    expect(bar.sections[0]).toEqual({ key: 'failed', lines: ['a commit SHA was not resolved: api.github.com answered HTTP 403 for actions/checkout@v4'] })
    expect(bar.kinds?.[0]).toBe('warn')
    expect(w.logs).toEqual([])
  })

  test('a turn end whose step fails keeps its answer, says so once, and measures again once the store answers', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    const said = w.logs.length
    w.storeFails = true
    expect((await end('t1')).text).toBe('done')
    await end('t2')
    expect(w.logs.slice(said)).toEqual(['the turn end step failed, no implementation for store.get'])
    w.storeFails = false
    await end('t3')
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes.at(-1)).toEqual(['action-pin: 1 action(s) are still used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, or take the step out.'])
  })

  // A finding the turn end could not measure still stands, so the model still reads it at the next prompt.
  test('a turn end that cannot read the store still owes the note of an open workflow', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    w.storeFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = false
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await prompt('first')
    await prompt('second')
    expect(notes).toEqual([
      ['action-pin: 1 action(s) are still used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, or take the step out.'],
      [],
    ])
  })

  test('a turn that ends while the mod is off owes nothing, also once it is on again', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.command.run(run('off'))
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.command.run(run('on'))
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[]])
  })

  test('two steps that fail in turn write one line each', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await started($)
    w.storeFails = true
    for (let i = 0; i < 2; i++) {
      await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
      await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: `t${i}`, reason: 'answer' })
    }
    expect(w.logs).toEqual(['the edit was not checked: no implementation for store.get', 'the turn end step failed, no implementation for store.get'])
  })

  test('a session start, a turn end or a prompt that fails beneath the mod reaches the caller as it came, with no line', async ($, on) => {
    const w = world(on)
    let beneath = false
    on('turn.complete', (_, e) => {
      if (beneath) throw new Error('the turn end failed beneath')
      return { text: e.answer ?? '' }
    })
    on('prompt.submit', (_, e) => {
      if (beneath) throw new Error('the prompt failed beneath')
      return { text: e.text }
    })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    const said = w.logs.length
    beneath = true
    w.startFails = true
    await expect(started($)).rejects.toThrow(/^no implementation for session\.start/)
    await expect($.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })).rejects.toThrow(/^no implementation for turn\.complete/)
    await expect($.prompt.submit({ text: 'x', origin: { kind: 'composer' }, wait: false })).rejects.toThrow(/^no implementation for prompt\.submit/)
    expect(w.logs).toHaveLength(said)
  })

  // The note is owed until a prompt carries it to the model; one that failed beneath never got there.
  test('a prompt that fails beneath the mod leaves the note owed, so the next prompt carries it, and only that one', async ($, on) => {
    const w = world(on)
    let beneath = false
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      if (beneath) throw new Error('the prompt failed beneath')
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    beneath = true
    await expect(prompt('lost')).rejects.toThrow(/^no implementation for prompt\.submit/)
    beneath = false
    await prompt('again')
    expect(notes).toEqual([['action-pin: 1 action(s) are still used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, or take the step out.']])
    await prompt('after')
    expect(notes.at(-1)).toEqual([])
  })

  // plan-split drops a prompt, and one it dropped never reached the model.
  test('a prompt dropped beneath the mod leaves the note owed for the next one', async ($, on) => {
    const w = world(on)
    let isDropped = true
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      if (isDropped) return { drop: 'stopped by another mod' }
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.prompt.submit({ text: 'dropped', origin: { kind: 'composer' }, wait: false })
    isDropped = false
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toHaveLength(1)
    expect(notes[0]?.[0]).toContain('1 action(s) are still used by a moving ref')
  })

  // The gate let the command through, so a failure beneath it is the command's own, not a gate that could not measure.
  test('a command the gate let through that fails beneath the mod reaches the caller as it came, in deny mode with a finding open', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.bashFails = true
    await expect($.tool.call({ tool: 'Bash', command: 'ls' } as never)).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toHaveLength(said)
  })

  test('an edit that changes only the ref inside a uses line gets the note', async ($, on) => {
    const w = world(on)
    await started($)
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v3\n')
    const r = await edit($, WORKFLOW, 'checkout@v3', 'checkout@v4')
    expect(r.context?.[0]).toContain(`actions/checkout@v4 → ${SHA}`)
    expect(w.logs).toEqual([`${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`])
  })

  test('a write over a workflow names only the moving refs the workflow did not have', async ($, on) => {
    const w = world(on)
    await started($)
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/cache@v4\n')
    const content = '  - uses: actions/cache@v4\n  - uses: actions/checkout@v4\n'
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content } as never)
    expect(r.context?.[0]).toContain('actions/checkout@v4')
    expect(r.context?.[0]).not.toContain('actions/cache@v4')
    expect(w.urls).toEqual(['https://api.github.com/repos/actions/checkout/commits/v4'])
  })

  test('an edit whose workflow cannot be read before it runs stands, and the person reads that it was not checked', async ($, on) => {
    const w = world(on)
    await started($)
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - run: npm ci\n')
    w.existsFails = true
    const r = await edit($, WORKFLOW, '  - run: npm ci', '  - uses: actions/checkout@v4')
    expect(r.result).toBe('ok')
    expect(w.files.get(`${ROOT}/${WORKFLOW}`)).toBe('  - uses: actions/checkout@v4\n')
    expect(w.logs).toEqual(['the edit was not checked: no implementation for fs.exists'])
  })

  test('a note owed while on is not sent once the mod is off', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    // Another window turned the mod off after this turn ended.
    w.store.set('enabled', false)
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[]])
  })

  test('a session start whose store read fails still shows workflows against the repository root', async ($, on) => {
    const w = world(on)
    w.storeFails = true
    await started($)
    w.storeFails = false
    const long = `${ROOT}/${WORKFLOW}`
    await $.tool.call({ tool: 'Write', file_path: long, content: '  - uses: actions/checkout@v4' } as never)
    expect(w.logs.at(-1)).toBe(`${WORKFLOW} uses actions by a moving ref: actions/checkout@v4 → ${SHA}`)
  })

  test('a mode word glued to its value is no mode, and the store keeps what it held', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('modedeny'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect(w.store.has('mode')).toBe(false)
  })
})
