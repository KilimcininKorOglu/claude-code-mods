import { describe, expect, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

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

type Bar = { open: boolean; sections: { key: string; lines: string[] }[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; lines: { text: string }[] }
    if (bar.open) bar.sections.push({ key: s.key, lines: s.lines.map(l => l.text) })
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
}

/** The Edit or Write tool as the world runs it: done, or failed on its own. */
function editTool(w: World) {
  if (w.toolFails) throw new Error('the tool failed beneath')
  return { result: 'ok' } as never
}

/** api.github.com as the world answers it, once `holdUntil` requests are open at once. */
async function githubAnswer(w: World, url: string) {
  w.urls.push(url)
  const open = new Promise<void>(resolve => w.held.push(resolve))
  if (w.held.length >= w.holdUntil) for (const go of w.held.splice(0)) go()
  await open
  const answer = w.fails ? { status: 403, ok: false, text: 'rate limit exceeded' } : { status: 200, ok: true, text: w.body ?? `${SHA}\n` }
  return { value: { ...answer, headers: {}, url } } as never
}

function world(on: On): World {
  const w: World = { urls: [], logs: [], fails: false, holdUntil: 1, held: [], readFails: false, storeFails: false, files: new Map(), store: new Map(), toolFails: false }
  on('store.get', (_, e) => {
    if (w.storeFails) throw new Error('the store is not readable')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('http.fetch', (_, e) => githubAnswer(w, e.url))
  on('fs.exists', (_, e) => ({ value: w.files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = w.files.get(e.path)
    if (w.readFails) throw new Error('EACCES')
    if (text === undefined) throw new Error('ENOENT')
    return { value: text } as never
  })
  on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
  on('tool.call', { tool: 'Edit' }, () => editTool(w))
  on('tool.call', { tool: 'Write' }, () => editTool(w))
  return w
}

/**
 * What git answers a `git diff --cached --name-only -z` with: the staged paths, from the repository's top;
 * given a path after `--`, only that path when it is staged, and exit 128 for a path outside the repository.
 */
function stagedAnswer(argv: readonly string[], staged: readonly string[]): { exitCode: number; stdout: string; stderr: string } {
  const at = argv.indexOf('--')
  if (at < 0) return { exitCode: 0, stdout: staged.join('\0'), stderr: '' }
  const path = argv[at + 1] ?? ''
  if (!path.startsWith(`${ROOT}/`)) return { exitCode: 128, stdout: '', stderr: `fatal: ${path}: '${path}' is outside repository at '${ROOT}'` }
  return { exitCode: 0, stdout: staged.filter(p => path === `${ROOT}/${p}`).map(p => `${p}\0`).join(''), stderr: '' }
}

/** git as the gate asks it, its repository top spelled `top` (git follows a symlinked directory to its target). */
function gitAnswer(argv: readonly string[], staged: readonly string[], top: string) {
  const answer = argv.includes('--show-toplevel') ? { exitCode: 0, stdout: `${top}\n`, stderr: '' } : stagedAnswer(argv, staged)
  return { value: { isStdoutTruncated: false, isStderrTruncated: false, ...answer } }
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
    expect(bar.sections).toEqual([{ key: '.github-workflows-ci.yml', lines: [WORKFLOW, `actions/checkout@v4 → ${SHA}`] }])
    expect(w.logs).toEqual([])
  })

  withSidebar('two workflows under a long directory keep one sidebar key each', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    // An absolute path this long is cut at 64 characters, so it would give both workflows one key.
    const long = '/Users/someone/Desktop/repositories/long-example-project.example.com'
    for (const name of ['ci', 'release']) w.files.set(`${long}/.github/workflows/${name}.yml`, '  - uses: actions/checkout@v4\n')
    await $.session.start({ surface: null, isInteractive: true, cwd: long })
    await $.tool.call({ tool: 'Edit', file_path: `${long}/.github/workflows/ci.yml`, old_string: '', new_string: '  - uses: actions/checkout@v4' } as never)
    await $.tool.call({ tool: 'Edit', file_path: `${long}/.github/workflows/release.yml`, old_string: '', new_string: '  - uses: actions/checkout@v4' } as never)
    expect(bar.sections.map(s => s.key)).toEqual(['.github-workflows-ci.yml', '.github-workflows-release.yml'])
  })

  test('a workflow outside the session directory is shown against the git repository the session started in', async ($, on) => {
    const w = world(on)
    on('process.run', (_, e) => ({ value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: e.argv.includes('--show-toplevel') ? '/Users/u\n' : '', stderr: '' } }))
    await started($)
    await $.tool.call({ tool: 'Edit', file_path: '/Users/u/infra/.github/workflows/ci.yml', old_string: '', new_string: '  - uses: actions/checkout@v4' } as never)
    expect(w.logs).toEqual([`infra/.github/workflows/ci.yml uses actions by a moving ref: actions/checkout@v4 → ${SHA}`])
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

  test('a commit that holds none of the open workflows runs, and a push still stops', async ($, on) => {
    const w = world(on)
    const staged: string[] = ['src/main.ts']
    on('session.cwd', () => ({ value: ROOT }))
    on('process.run', (_, e) => gitAnswer(e.argv, staged, ROOT))
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.command.run(run('mode deny'))
    // The index holds another file: the finding stands, and the commit runs.
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m other' } as never)).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('1 workflow(s) still use a moving ref, and this command holds none of them')
    // A push holds no index, so every finding stands there.
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).deny).toContain('actions/checkout@v4')
    // The command stages the workflow before it commits: the index read now is not the one the commit takes.
    const chained = (await $.tool.call({ tool: 'Bash', command: `git add ${WORKFLOW} && git commit -m ci` } as never)).deny
    expect(chained).toContain('actions/checkout@v4')
    // The model reads how a commit answers for its own files alone: stage first, then commit with nothing else.
    expect(chained).toContain('stage the files first, then run `git commit` alone')
    expect(chained).toMatch(/there is no way around this gate\.$/)
    // A pathspec commits the workflow from the working tree although the index does not hold it.
    expect((await $.tool.call({ tool: 'Bash', command: `git commit -m ci ${WORKFLOW}` } as never)).deny).toContain('actions/checkout@v4')
    // The index holds the workflow now: the commit stops.
    staged[0] = WORKFLOW
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m ci' } as never)).deny).toContain('actions/checkout@v4')
    // A `git commit -a` stages as it runs, so the index does not say what it holds and nothing is narrowed.
    staged[0] = 'src/main.ts'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -am wip' } as never)).deny).toContain('actions/checkout@v4')
  })

  test('a commit that holds the workflow stops when git spells the repository root another way', async ($, on) => {
    const w = world(on)
    on('session.cwd', () => ({ value: ROOT }))
    // macOS keeps /tmp as a link to /private/tmp: git answers the root the link leads to, the edit names the link.
    on('process.run', (_, e) => gitAnswer(e.argv, [WORKFLOW], `/private${ROOT}`))
    await started($)
    await edit($, WORKFLOW, '', '  - uses: actions/checkout@v4')
    w.files.set(`${ROOT}/${WORKFLOW}`, '  - uses: actions/checkout@v4\n')
    await $.command.run(run('mode deny'))
    const held = (await $.tool.call({ tool: 'Bash', command: 'git commit -m ci' } as never)).deny
    expect(held).toContain('actions/checkout@v4')
    // A lone commit was already measured by its own files: no hint to narrow it.
    expect(held).not.toContain('alone')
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
    expect(denied.deny).toMatch(/^stopped: the gate could not measure the open workflows \(.+\)\. Run the command again; there is no way around this gate\.$/)
    // A command the gate does not guard still runs.
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' } as never)).result).toBe('ok')
    // The edit itself stands; the person reads that it was not checked.
    const r = await edit($, '.github/workflows/release.yml', '', '  - uses: actions/cache@v4')
    expect(r.result).toBe('ok')
    expect(w.logs.at(-1)).toMatch(/^the edit was not checked: /)
    // The same failure again, from an Edit or a Write, writes no second line.
    await edit($, '.github/workflows/release.yml', '', '  - uses: actions/setup-node@v4')
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/.github/workflows/lint.yml`, content: '  - uses: actions/cache@v4' } as never)
    expect(w.logs.filter(l => l.startsWith('the edit was not checked'))).toHaveLength(1)
  })

  test('a lookup and an edit check that fail in turn write one line each', async ($, on) => {
    const w = world(on)
    w.fails = true
    await started($)
    const write = () => $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: '  - uses: actions/cache@main' } as never)
    const unchecked = async () => {
      w.storeFails = true
      await edit($, '.github/workflows/release.yml', '', '  - uses: actions/cache@v4')
      w.storeFails = false
    }
    for (let i = 0; i < 2; i++) {
      await write()
      await unchecked()
    }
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
    await edit($, WORKFLOW, '', '  - uses: actions/cache@main')
    const failures = w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))
    expect(failures).toEqual(['a commit SHA was not resolved: api.github.com answered HTTP 403 for actions/cache@main'])
  })

  test('two lookups that fail in one edit are each logged once across edits', async ($, on) => {
    const w = world(on)
    w.fails = true
    await started($)
    const both = '  - uses: actions/checkout@v4\n  - uses: actions/cache@main'
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: both } as never)
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: both } as never)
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
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: both } as never)
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: both } as never)
    const line = 'a commit SHA was not resolved: api.github.com answered HTTP 403 for actions/cache@main'
    expect(w.logs.filter(l => l.startsWith('a commit SHA was not resolved'))).toEqual([line])
    // An edit whose every lookup resolves forgets the error, so the next failure is logged again.
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: '  - uses: actions/checkout@v4' } as never)
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${WORKFLOW}`, content: both } as never)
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
    expect(failures).toEqual(['a commit SHA was not resolved: bad/..@v1 does not name a GitHub repository', 'a commit SHA was not resolved: also/..@v2 does not name a GitHub repository'])
  })

  test('an action that names no GitHub repository is never asked of the API', async ($, on) => {
    const w = world(on)
    await started($)
    const r = await edit($, WORKFLOW, '', '  - uses: evil/..@v1')
    expect(w.urls).toEqual([])
    expect(r.context?.[0]).toContain('evil/..@v1')
    expect(w.logs).toContain('a commit SHA was not resolved: evil/..@v1 does not name a GitHub repository')
  })
})
