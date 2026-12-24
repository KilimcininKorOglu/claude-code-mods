import { describe, expect, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { PARAMETER, TABLE_NAME, TAGGED, UNTAGGED } from './shapes.mts'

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

const run = (args: string): CommandRunInput => ({
  command: 'sql-concat-watch', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

type GitAnswer = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }

const gitSays = (exitCode: number, stdout: string, stderr = ''): GitAnswer => ({ exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false })

/** `git rev-parse --show-toplevel` as git answers it in `dir`: `top` when `dir` lies in it, else exit 128. */
function topAnswer(top: string, dir: string): GitAnswer {
  return `${dir}/`.startsWith(`${top}/`) ? gitSays(0, `${top}\n`) : gitSays(128, '', 'fatal: not a git repository (or any of the parent directories): .git')
}

/** The edit under way: until the tool ran, the file still holds the text the edit replaces. */
let editing: { before: string; after: string } | undefined

/**
 * `file` is the edited file's text after the edit; `readFails` makes the read fail, `gone` deletes it;
 * `cwd` is the shell's directory, which a Bash `cd` moves, `root` the directory the session started in;
 * `store` is the store every window shares, which a test writes as another window; `storeFails` makes
 * every read of it fail; `staged` makes the tools hold an edit for review; `git` answers a git command run in a directory; `duringRead` runs while the mod reads a file after an edit; `startFails` makes the session start beneath the mod fail, `bashFails` a Bash command.
 */
type World = { file: string; readFails: boolean; gone: boolean; reads: number; logs: string[]; cwd: string; root?: string; store: Map<string, unknown>; storeFails?: true; staged?: true; git: (argv: readonly string[], cwd: string) => GitAnswer; duringRead?: (path: string) => Promise<void>; startFails?: true; bashFails?: true; commands: string[] }

function world(on: On): World {
  const w: World = { file: '', readFails: false, gone: false, reads: 0, logs: [], cwd: ROOT, store: new Map(), commands: [], git: (_, cwd) => topAnswer(ROOT, cwd) }
  on('process.run', (_, e) => ({ value: w.git(e.argv, e.init?.cwd ?? w.cwd) }))
  on('store.get', (_, e) => {
    if (w.storeFails === true) throw new Error('the store file is locked')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => {
    if (w.startFails === true) throw new Error('the session start failed beneath')
    return { cwd: e.cwd }
  })
  on('session.root', () => ({ value: w.root ?? w.cwd }))
  // The shell's directory, which a Bash `cd` moves; the mod must not take its root from it.
  on('session.cwd', () => ({ value: w.cwd }))
  on('command.register', (_, e) => {
    w.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('fs.exists', () => ({ value: !w.gone }))
  // `/tmp` is a link to `/private/tmp`, as on macOS.
  on('fs.stat', (_, e) => ({ value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: e.path.replace(/^\/tmp(?=\/|$)/, '/private/tmp').replace(/\/$/, '') } }) as never)
  editing = undefined
  on('fs.read', async (_, e) => {
    w.reads++
    const under = editing
    if (under === undefined) await w.duringRead?.(e.path)
    if (w.readFails) throw new Error('EACCES')
    return { value: under === undefined ? w.file : w.file.replace(under.after, () => under.before) } as never
  })
  on('tool.call', { tool: 'Bash' }, () => {
    if (w.bashFails === true) throw new Error('the command failed beneath')
    return { result: 'ok' } as never
  })
  const written = () => {
    editing = undefined
    return { result: w.staged === true ? { staged: true } : 'ok' } as never
  }
  on('tool.call', { tool: 'Edit' }, written)
  on('tool.call', { tool: 'Write' }, written)
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
}

const QUERY = 'const q = "SELECT * FROM users WHERE id = " + id'

const editAt = ($: Engine, path: string, before: string, after: string) => {
  editing = { before, after }
  return $.tool.call({ tool: 'Edit', file_path: path, old_string: before, new_string: after } as never)
}

const edit = ($: Engine, file: string, before: string, after: string) => editAt($, `${ROOT}/${file}`, before, after)

describe('sql-concat-watch', () => {
  test('an edit that joins SQL gets the note with the line in the file', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `import db from './db'\n\n${QUERY}\nexport const find = (id: string) => db.query(\`SELECT * FROM users WHERE id = \${id}\`)\n`
    expect((await edit($, 'src/users.ts', 'const q = ""', QUERY)).context).toEqual([
      'sql-concat-watch: this edit builds SQL from strings: src/users.ts:3. Pass values as query parameters (?, $1, :name) instead of joining them into the SQL text.',
    ])
    expect(w.logs).toEqual(['SQL built from strings: src/users.ts:3'])
    // The Edit's text is only part of line 4.
    expect((await edit($, 'src/users.ts', "db.query('SELECT 1')", 'db.query(`SELECT * FROM users WHERE id = ${id}`)')).context?.[0]).toContain('src/users.ts:4.')
  })

  withSidebar('an open sidebar takes the places and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    expect(bar.sections).toEqual([{ key: 'src-users.ts-79589d49', lines: ['src/users.ts:1'] }])
    expect(w.logs).toEqual([])
  })

  test('a file outside the session directory is shown against the git repository the session started in', async ($, on) => {
    const w = world(on)
    w.git = (_, cwd) => topAnswer('/Users/u', cwd)
    await started($)
    w.file = `${QUERY}\n`
    await editAt($, '/Users/u/lib/q.ts', 'const q = ""', QUERY)
    expect(w.logs).toEqual(['SQL built from strings: lib/q.ts:1'])
  })

  test('a reload after a cd keeps showing paths against the directory the session started in', async ($, on) => {
    const w = world(on)
    const nested = `${ROOT}/vendor/lib`
    let top = ROOT
    let gitDown = false
    w.git = (_, cwd) => {
      if (gitDown) throw new Error('git did not run')
      return topAnswer(top, cwd)
    }
    w.root = ROOT
    w.cwd = nested
    w.file = `${QUERY}\n`
    // A reload runs the session start again at the shell's directory: once a nested repository, once a
    // folder outside any.
    for (const [repo, name] of [[nested, 'a'], ['/Users/other', 'b']] as const) {
      top = repo
      await $.session.start({ surface: null, isInteractive: true, cwd: nested })
      await edit($, `src/${name}.ts`, 'const q = ""', QUERY)
      expect(w.logs.at(-1), repo).toBe(`SQL built from strings: src/${name}.ts:1`)
    }
    // Once more where git does not run at all.
    gitDown = true
    await $.session.start({ surface: null, isInteractive: true, cwd: nested })
    await edit($, 'src/c.ts', 'const q = ""', QUERY)
    expect(w.logs.at(-1), 'no git').toBe('SQL built from strings: src/c.ts:1')
  })

  test('an edit before any session start shows its path against the directory the session started in', async ($, on) => {
    const w = world(on)
    w.root = ROOT
    w.cwd = `${ROOT}/vendor/lib`
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    expect(w.logs).toEqual(['SQL built from strings: src/users.ts:1'])
  })

  // The model fixes a value with a parameter; a file it opens beside an old query is not its finding.
  test('an edit is measured in the whole file: one line of a query, a tag taken off, and nothing the file already held', async ($, on) => {
    const w = world(on)
    await started($)
    const noted = async (file: string, before: string, after: string) => {
      w.file = file
      return (await edit($, 'src/db.ts', before, after)).context
    }
    expect(await noted(UNTAGGED, 'id = $1', 'id = ${id}')).toEqual([expect.stringContaining('builds SQL from strings: src/db.ts:3.')])
    expect(await noted(PARAMETER, 'id = ${id}', 'id = $1')).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
    expect(await noted(UNTAGGED, 'sql`', '`')).toEqual([expect.stringContaining('src/db.ts:3.')])
    expect(await noted(TAGGED, '= `', '= sql`')).toBe(undefined)
    expect(await noted(`${UNTAGGED}const b = 2\n`, 'const b = 1', 'const b = 2')).toBe(undefined)
    // A Write over the file reports only what the file did not hold either.
    const write = (content: string) => $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/db.ts`, content } as never)
    w.file = UNTAGGED
    expect((await write(`${UNTAGGED}const c = 3\n`)).context).toBe(undefined)
    w.file = PARAMETER
    expect((await write(UNTAGGED)).context).toEqual([expect.stringContaining('src/db.ts:3.')])
  })

  // No parameter can replace a table name, so a finding of one could never be closed.
  test('a joined table name is told to the model once and stops nothing', async ($, on) => {
    const w = world(on)
    await started($)
    await $.command.run(run('mode deny'))
    w.file = TABLE_NAME
    expect((await edit($, 'src/db.ts', 'FROM t', 'FROM ${table}')).context).toEqual([
      'sql-concat-watch: this edit joins a name, a clause or a list into SQL: src/db.ts:2. No query parameter can replace a name or a clause: choose it from names fixed in the code, never from outside input. A list must hold placeholders (?, ?), never the values.',
    ])
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · no file is open')
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).result).toBe('ok')
    w.file = `${TABLE_NAME}const b = 2\n`
    expect((await edit($, 'src/db.ts', 'const b = 1', 'const b = 2')).context).toBe(undefined)
  })

  test('a Write is numbered from its own content, and the file is read before it alone', async ($, on) => {
    const w = world(on)
    await started($)
    const r = await $.tool.call({ tool: 'Write', file_path: '/tmp/q.py', content: 'import db\ncur.execute(f"SELECT * FROM t WHERE a = {a}")\n' } as never)
    expect(r.context?.[0]).toContain('builds SQL from strings: /private/tmp/q.py:2.')
    expect(w.reads).toBe(1)
  })

  test('no note for clean SQL, a non-source file, or when off', async ($, on) => {
    world(on)
    await started($)
    expect((await edit($, 'src/a.ts', 'x', 'db.query("SELECT * FROM t WHERE id = ?", [id])')).context).toBe(undefined)
    expect((await edit($, 'README.md', 'x', QUERY)).context).toBe(undefined)
    expect((await $.command.run(run('off'))).text).toBe('off: edits are not checked')
    expect((await edit($, 'src/a.ts', 'x', QUERY)).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no file is open')
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
  })

  withSidebar('a later edit that drops the joined SQL closes the finding', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    on('sidebar.clear', () => ({ value: undefined }))
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    w.file = 'const q = "SELECT * FROM users WHERE id = ?"\n'
    await edit($, 'src/other.ts', 'x', 'const y = 1')
    expect(bar.sections.at(-1)).toEqual({ key: 'src-users.ts-79589d49', lines: ['src/users.ts', 'src/users.ts:1'] })
  })

  test('a partial fix keeps the finding open with the places the file holds now, and a comment closes it', async ($, on) => {
    const w = world(on)
    await started($)
    const other = 'const r = "DELETE FROM users WHERE id = " + id'
    w.file = `${QUERY}\n${other}\n`
    await edit($, 'src/users.ts', 'x', `${QUERY}\n${other}`)
    await $.command.run(run('mode deny'))
    // The first line took a parameter and the second moved down a line: one place stands, at its new line.
    w.file = 'const q = "SELECT * FROM users WHERE id = ?"\n\n' + `${other}\n`
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).deny).toBe(
      'stopped: 1 place(s) build SQL from strings: src/users.ts:3. Pass the values as query parameters (?, $1, :name), then run the command again; there is no way around this gate.',
    )
    expect(w.logs.some(l => l.startsWith('the SQL built from strings is gone'))).toBe(false)
    // A commented-out line builds nothing: the finding closes.
    w.file = 'const q = "SELECT * FROM users WHERE id = ?"\n\n' + `// ${other}\n`
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the SQL built from strings is gone from src/users.ts: src/users.ts:3')
  })

  test('a file the code deleted closes its finding, and one that cannot be read keeps it', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.command.run(run('mode deny'))
    // The file is there and unreadable: nothing is proven, so the gate holds.
    w.readFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).deny).toContain('src/users.ts:1')
    w.gone = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the SQL built from strings is gone from src/users.ts: src/users.ts:1')
  })

  test('in deny mode a commit stops while a file joins SQL, and runs once the file is fixed', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    expect((await $.command.run(run('mode deny'))).text).toBe('mode deny: git commit, push and merge stop while a file builds SQL from strings')
    const denied = await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)
    expect(denied.deny).toBe('stopped: 1 place(s) build SQL from strings: src/users.ts:1. Pass the values as query parameters (?, $1, :name), then run the command again; there is no way around this gate.')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · 1 file(s) still build SQL from strings')
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' } as never)).result).toBe('ok')
    // The value is a query parameter now: the gate reads the file again and opens.
    w.file = 'const q = "SELECT * FROM users WHERE id = ?"\n'
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the SQL built from strings is gone from src/users.ts: src/users.ts:1')
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
  })

  // A commit's files are known only once it runs: `git add src/users.ts && git commit` stages the file after
  // any read of the index the gate could make, so the gate stops every commit while a finding stands.
  test('every commit stops while a finding stands, also one whose index holds another file', async ($, on) => {
    const w = world(on)
    w.git = argv => gitSays(0, argv.includes('--show-toplevel') ? `${ROOT}\n` : 'src/other.ts\0')
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.command.run(run('mode deny'))
    for (const command of ['git commit -m other', 'git add src/users.ts && git commit -m x', 'git push']) {
      expect((await $.tool.call({ tool: 'Bash', command } as never)).deny, command).toContain('src/users.ts:1')
    }
  })

  // The engine skips a hook that fails and runs the command, so a gate that cannot measure must stop it itself.
  test('a gate that cannot measure stops a guarded command in deny mode, and lets the rest run', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.command.run(run('mode deny'))
    w.storeFails = true
    const denied = await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)
    expect(denied.deny).toMatch(/^stopped: the gate could not measure the open files \(.+\)\. Run the command again; there is no way around this gate\.$/)
    expect(denied.result).toBe(undefined)
    // A command the gate does not guard still runs.
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' } as never)).result).toBe('ok')
    // In note mode nothing is stopped, so a gate that cannot measure stops nothing either.
    w.storeFails = undefined
    await $.command.run(run('mode note'))
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).result).toBe('ok')
  })

  test('a gate that cannot measure stops nothing once the person turned the mod off', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.command.run(run('mode deny'))
    await $.command.run(run('off'))
    w.storeFails = true
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)
    expect(r.deny).toBe(undefined)
    expect(r.result).toBe('ok')
  })

  // The gate let the command through, so a failure beneath it is the command's own, not a gate that could not measure.
  test('a command the gate let through that fails beneath the mod reaches the caller as it came, in deny mode with a finding open', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.bashFails = true
    await expect($.tool.call({ tool: 'Bash', command: 'ls' } as never)).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toHaveLength(said)
  })

  // A step of the mod's own that failed lets the session start go on, with one line said once.
  test('a session start whose store read fails goes on, registers the command and says so once', async ($, on) => {
    const w = world(on)
    w.storeFails = true
    await started($)
    expect(w.commands).toEqual(['sql-concat-watch'])
    expect(w.logs).toEqual([expect.stringMatching(/^the session start step failed, no implementation for store\.get/)])
    await started($)
    expect(w.logs).toHaveLength(1)
  })

  // A step that fails does not keep the others from running: the root git answers is still read.
  test('a session start whose store read fails still reads the root paths are shown against', async ($, on) => {
    const w = world(on)
    w.git = (_, cwd) => topAnswer('/Users/u', cwd)
    w.storeFails = true
    await started($)
    w.storeFails = undefined
    w.file = `${QUERY}\n`
    await editAt($, '/Users/u/lib/q.ts', 'const q = ""', QUERY)
    expect(w.logs.at(-1)).toBe('SQL built from strings: lib/q.ts:1')
  })

  // A note is owed to the mod as it stands at the prompt: one turned off since the turn ended owes nothing.
  test('a note owed at the turn end is not sent once another window turned the mod off', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.store.set('enabled', false)
    await prompt('off')
    // Turned on again, the mod still owes nothing until a turn ends.
    w.store.set('enabled', true)
    await prompt('on')
    expect(notes).toEqual([[], []])
  })

  test('a prompt whose step fails goes through, says so once, and keeps the note owed', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = true
    await prompt('first')
    await prompt('second')
    expect(w.logs.filter(l => l.startsWith('the prompt step failed'))).toEqual([expect.stringMatching(/^the prompt step failed, no implementation for store\.get/)])
    w.storeFails = undefined
    await prompt('third')
    expect(notes).toEqual([[], [], ['sql-concat-watch: 1 place(s) still build SQL from strings: src/users.ts:1. Pass the values as query parameters (?, $1, :name), or take the lines out.']])
  })

  // A turn end that cannot measure leaves an open file as it stood: open files are still owed a note.
  test('a turn end that cannot read the store still owes the note of an open file', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    w.storeFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = undefined
    await prompt('next')
    await prompt('again')
    expect(notes).toEqual([['sql-concat-watch: 1 place(s) still build SQL from strings: src/users.ts:1. Pass the values as query parameters (?, $1, :name), or take the lines out.'], []])
  })

  // An off mod owes nothing; turned on again, it owes a note only after a turn ends.
  test('a turn that ends while the mod is off owes nothing, also once it is on again', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.command.run(run('off'))
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    await $.command.run(run('on'))
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[]])
  })

  // AGENTS.md rules 2 and 8: the line of a failed step goes to the sidebar while it takes it, once per step.
  withSidebar('an open sidebar takes the line of a failed step once, in yellow, and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], kinds: [] }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    w.storeFails = true
    await end('t1')
    await end('t2')
    expect(bar.sections.slice(1)).toEqual([{ key: 'failed', lines: ['the turn end step failed, no implementation for store.get'] }])
    expect(bar.kinds?.at(-1)).toBe('warn')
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
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    w.storeFails = true
    expect((await end('t1')).text).toBe('done')
    await end('t2')
    expect(w.logs.slice(1)).toEqual([expect.stringMatching(/^the turn end step failed, no implementation for store\.get/)])
    w.storeFails = undefined
    await end('t3')
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes.at(-1)).toEqual(['sql-concat-watch: 1 place(s) still build SQL from strings: src/users.ts:1. Pass the values as query parameters (?, $1, :name), or take the lines out.'])
  })

  // A failure beneath the mod is the caller's to see; the mod adds no line of its own to it.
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
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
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
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    beneath = true
    await expect(prompt('lost')).rejects.toThrow(/^no implementation for prompt\.submit/)
    beneath = false
    await prompt('again')
    expect(notes).toEqual([['sql-concat-watch: 1 place(s) still build SQL from strings: src/users.ts:1. Pass the values as query parameters (?, $1, :name), or take the lines out.']])
    await prompt('after')
    expect(notes.at(-1)).toEqual([])
  })

  // A Write is checked by its own hook: its failure is said even when no Edit failed before it.
  test('a write whose check fails stands, and the person reads that it was not checked', async ($, on) => {
    const w = world(on)
    await started($)
    w.storeFails = true
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/other.ts`, content: QUERY } as never)
    expect((r as { result?: string }).result).toBe('ok')
    expect(w.logs).toEqual([expect.stringMatching(/^the edit was not checked: .+/)])
  })

  // A check that fails must not take the edit with it: the edit already ran, so it stands and the person
  // reads once that it went unchecked.
  test('an edit whose check fails stands, and the person reads once that it was not checked', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${QUERY}\n`
    w.storeFails = true
    expect(((await edit($, 'src/users.ts', 'const q = ""', QUERY)) as { result?: string }).result).toBe('ok')
    expect(w.logs).toEqual([expect.stringMatching(/^the edit was not checked: .+/)])
    // The engine words the same store failure apart under a Write and an Edit; neither writes a new line.
    const write = () => $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/other.ts`, content: QUERY } as never)
    expect(((await write()) as { result?: string }).result).toBe('ok')
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    expect(w.logs).toHaveLength(1)
    w.storeFails = undefined
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
  })

  // `mode` is a word of its own, and every word after it is the mode: neither `modedeny` nor `mode deny now`
  // names deny, so the store keeps what it held.
  test('a mode word joined to the next or with more after it is no mode, and the store keeps what it held', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('modedeny'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect((await $.command.run(run('mode deny now'))).text).toBe('mode expects note or deny')
    expect(w.store.has('mode')).toBe(false)
    expect((await $.command.run(run('  mode   deny  '))).text).toBe('mode deny: git commit, push and merge stop while a file builds SQL from strings')
    expect(w.store.get('mode')).toBe('deny')
  })

  test('the turn end reads the open file again and the next prompt carries the note', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    // No turn has ended yet, so the model is owed nothing.
    await prompt('first')
    expect(notes[0]).toEqual([])
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await prompt('second')
    expect(notes[1]?.[0]).toBe('sql-concat-watch: 1 place(s) still build SQL from strings: src/users.ts:1. Pass the values as query parameters (?, $1, :name), or take the lines out.')
    // One note per turn: the next prompt without a turn in between carries none.
    await prompt('third')
    expect(notes[2]).toEqual([])
    // The value is a query parameter now: the turn's end closes the finding and owes no note.
    w.file = 'const q = "SELECT * FROM users WHERE id = ?"\n'
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('the SQL built from strings is gone from src/users.ts: src/users.ts:1')
    await prompt('fourth')
    expect(notes[3]).toEqual([])
  })

  // The model runs commands through other plugins, and the gate holds the model.
  test('only the person turns the mod off or changes its mode; another caller reads the status', async ($, on) => {
    const w = world(on)
    await started($)
    const from = async (args: string, origin: unknown) => (await $.command.run({ ...run(args), origin } as never)).text
    for (const origin of [{ kind: 'plugin', name: 'self-command' }, { kind: 'plugin', name: 'x', asUser: true }, { kind: 'sdk' }, { kind: 'scheduled-trigger' }]) {
      for (const args of ['off', ' off\n', 'mode note', 'mode\tdeny', 'mode\ndeny']) expect(await from(args, origin), args).toContain('ignored: only an off or a mode you run yourself works')
      expect(await from('', origin)).toBe('on · mode note · no file is open')
    }
    expect([...w.store.keys()]).toEqual([])
    expect(await from('mode deny', { kind: 'bridge' })).toContain('mode deny:')
    expect(await from('on', { kind: 'plugin', name: 'x' })).toContain('on:')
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
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.prompt.submit({ text: 'dropped', origin: { kind: 'composer' }, wait: false })
    isDropped = false
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[expect.stringContaining('src/users.ts:1')]])
  })

  // Rule 1: a mod that is off writes no line, a failure of its own steps included.
  test('an off mod writes no failure line at the session start, an edit or a turn end', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await started($)
    await $.command.run(run('off'))
    w.storeFails = true
    await started($)
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs).toEqual([])
    // On again, the same failure is said.
    w.storeFails = undefined
    await $.command.run(run('on'))
    w.storeFails = true
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    expect(w.logs).toEqual([expect.stringMatching(/^the edit was not checked: /)])
  })

  // Rule 3: a check that ends after the mod was turned off writes nothing and opens, closes or stops nothing.
  test('a mod turned off while a file is read says nothing about it, and its gate opens', async ($, on) => {
    const w = world(on)
    await started($)
    const off = async () => { await $.command.run(run('off')) }
    w.file = `${QUERY}\n`
    w.duringRead = off
    expect((await edit($, 'src/late.ts', 'const q = ""', QUERY)).context).toBe(undefined)
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no file is open')
    w.duringRead = undefined
    await $.command.run(run('on'))
    await $.command.run(run('mode deny'))
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    const said = w.logs.length
    w.duringRead = off
    w.file = ''
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)).result).toBe('ok')
    expect(w.logs).toHaveLength(said)
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · 1 file(s) still build SQL from strings')
  })

  // A subagent edits while the main loop works: a check that read the file before the subagent's edit knows less.
  test('a line another edit reports while a check reads the file stays open', async ($, on) => {
    const w = world(on)
    await started($)
    const other = 'const r = "DELETE FROM users WHERE id = " + id'
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    let isFirst = true
    w.duringRead = async path => {
      if (!isFirst || !path.endsWith('users.ts')) return
      isFirst = false
      const held = w.file
      w.file = `${QUERY}\n${other}\n`
      await edit($, 'src/users.ts', 'x', other)
      w.file = held
    }
    await edit($, 'src/clean.ts', 'x', 'const y = 1')
    w.duringRead = undefined
    w.file = `${QUERY}\n${other}\n`
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).deny).toContain('src/users.ts:1 · src/users.ts:2')
  })

  // Rule 8: the root lookup only adds to the main work, so a git that cannot run is said once and the mod falls
  // back to the session's own directory. Rule 1: an off mod says nothing, that line included.
  test('a git that cannot run at the session start is said once, naming the fallback directory, unless the mod is off', async ($, on) => {
    const w = world(on)
    w.git = () => { throw new Error('git did not finish in time') }
    w.store.set('enabled', false)
    await started($)
    expect(w.logs).toEqual([])
    w.store.set('enabled', true)
    await started($)
    await started($)
    expect(w.logs).toEqual([`git did not run, so files are shown against ${ROOT}: no implementation for process.run`])
  })

  // git answers the real path of a repository opened through a link, and one file has one finding.
  test('a file edited through a link and by its real path is one finding, shown against the repository', async ($, on) => {
    const w = world(on)
    w.root = '/tmp/app'
    w.git = () => gitSays(0, '/private/tmp/app\n')
    await started($)
    w.file = `${QUERY}\n`
    for (const dir of ['/tmp/app', '/private/tmp/app']) await editAt($, `${dir}/q.ts`, 'const q = ""', QUERY)
    expect(w.logs).toEqual(['SQL built from strings: q.ts:1', 'SQL built from strings: q.ts:1'])
    expect((await $.command.run(run(''))).text).toBe('on · mode note · 1 file(s) still build SQL from strings')
  })

  // Rule 5: a finding belongs to its repository, and a scratch file outside every repository is in no commit.
  test('a file in no git repository stops no commit, until git cannot say so', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${QUERY}\n`
    await editAt($, '/private/tmp/try/q.ts', 'const q = ""', QUERY)
    await $.command.run(run('mode deny'))
    const commit = () => $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)
    expect((await commit()).result).toBe('ok')
    // A file of a repository beside it still stops the commit, and is named alone.
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    expect((await commit()).deny).toContain('stopped: 1 place(s) build SQL from strings: src/users.ts:1.')
    // git refuses a repository another user owns, which is a repository all the same, whatever its path says.
    w.git = () => gitSays(128, '', "fatal: detected dubious ownership in repository at '/private/tmp/try/x\nfatal: not a git repository (or any y'\n")
    expect((await commit()).deny).toContain('stopped: 2 place(s)')
    w.git = () => { throw new Error('git did not finish in time') }
    expect((await commit()).deny).toContain('stopped: 2 place(s)')
    await commit()
    expect(w.logs.filter(l => l.startsWith('git did not say'))).toHaveLength(2)
  })

  // The tool's result type: a staged edit was held for the machine's owner to review, the file is unchanged.
  test('an edit held for review opens no finding', async ($, on) => {
    const w = world(on)
    await started($)
    w.staged = true
    expect((await edit($, 'src/users.ts', 'const q = ""', QUERY)).context).toBe(undefined)
    expect((await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/b.ts`, content: QUERY } as never)).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
    expect(w.logs).toEqual([])
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${QUERY}\n`
    await edit($, 'src/users.ts', 'const q = ""', QUERY)
    // Every window shares the store: another one turned deny mode on, and this one never ran the command.
    w.store.set('mode', 'deny')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).deny).toContain('src/users.ts:1')
    w.store.set('enabled', false)
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' } as never)).result).toBe('ok')
    expect((await edit($, 'src/other.ts', 'const q = ""', QUERY)).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · 1 file(s) still build SQL from strings')
  })

  test('a failed read leaves the line number out and is said once for each file', async ($, on) => {
    const w = world(on)
    await started($)
    w.readFails = true
    expect((await edit($, 'src/a.ts', 'x', QUERY)).context?.[0]).toContain('from strings: src/a.ts. Pass')
    await edit($, 'src/b.ts', 'x', QUERY)
    // Each check reads the other open file again and fails the same way: nothing new is said.
    expect(w.logs.filter(l => l.includes('was not read'))).toEqual([
      expect.stringMatching(/^the edited file \/Users\/u\/app\/src\/a\.ts was not read: no implementation for fs\.read/),
      expect.stringMatching(/^the edited file \/Users\/u\/app\/src\/b\.ts was not read: no implementation for fs\.read/),
    ])
  })
})
