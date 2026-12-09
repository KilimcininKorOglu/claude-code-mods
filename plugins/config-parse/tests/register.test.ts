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

type Bar = { open: boolean; sections: { key: string; title: string; lines: string[] }[]; cleared: string[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; title: string; lines: { text: string }[] }
    if (bar.open) bar.sections.push({ key: s.key, title: s.title, lines: s.lines.map(l => l.text) })
    return { value: bar.open }
  })
  on('sidebar.clear', (_, e) => {
    bar.cleared.push((e as unknown as { key: string }).key)
    return { value: undefined }
  })
}

const ROOT = '/Users/u/app'

const run = (args: string): CommandRunInput => ({
  command: 'config-parse', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/**
 * The text every read answers with, what python answers, what the index holds, the lines logged, the
 * repository root git answers, and the store every window shares, which a test writes as another window.
 */
type World = {
  file: string
  gone?: true
  unreadable?: true
  python: { exitCode: number; stderr: string }
  pythonDown?: true
  storeFails?: true
  cwdFails?: true
  toolFails?: true
  bashFails?: true
  pythonCwd: (string | undefined)[]
  staged: string[]
  argv: (readonly string[])[]
  logs: string[]
  top: string
  store: Map<string, unknown>
}

/** What python answers: a run cut at its limit, or the exit; the directory it ran in is kept. */
function pythonAnswer(w: World, cwd: string | undefined) {
  w.pythonCwd.push(cwd)
  if (w.pythonDown === true) throw new Error('python3 did not finish in time')
  return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: w.python.exitCode, stdout: '', stderr: w.python.stderr } }
}

/** What the Edit or Write tool answers: it made the edit, or it failed on its own. */
function editTool(w: World) {
  if (w.toolFails === true) throw new Error('the tool failed beneath')
  return { result: 'ok' } as never
}

/** What the Bash tool answers: the command ran, or Bash failed on its own. */
function bashTool(w: World) {
  if (w.bashFails === true) throw new Error('bash failed beneath')
  return { result: 'ran' } as never
}

function world(on: On): World {
  const w: World = { file: '', python: { exitCode: 0, stderr: '' }, pythonCwd: [], staged: ['package.json', '.env'], argv: [], logs: [], top: ROOT, store: new Map() }
  on('store.get', (_, e) => {
    if (w.storeFails === true) throw new Error('the store file is locked')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => {
    if (w.cwdFails === true) throw new Error('the session directory is gone')
    return { value: ROOT }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('fs.read', () => {
    if (w.unreadable === true) throw new Error('EACCES')
    return { value: w.file } as never
  })
  on('fs.exists', () => ({ value: w.gone !== true }) as never)
  on('process.run', (_, e) => {
    w.argv.push(e.argv)
    if (e.argv[0] === 'git') {
      const out = e.argv.includes('--show-toplevel') ? `${w.top}\n` : w.staged.join('\0')
      return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: out, stderr: '' } }
    }
    return pythonAnswer(w, e.init?.cwd)
  })
  on('tool.call', { tool: 'Edit' }, () => editTool(w))
  on('tool.call', { tool: 'Write' }, () => editTool(w))
  on('tool.call', { tool: 'Bash' }, () => bashTool(w))
  return w
}

/** The python runs alone: the session's start also runs git, to find the root paths are shown against. */
const python = (w: World) => w.argv.filter(a => a[0] === 'python3')

const bash = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command } as never)

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
}

const edit = ($: Engine, file: string) =>
  $.tool.call({ tool: 'Edit', file_path: `${ROOT}/${file}`, old_string: 'a', new_string: 'b' } as never)

describe('config-parse', () => {
  test('a broken JSON file gets the note and the transcript line, and a good one gets neither', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    const r = await edit($, 'package.json')
    expect(r.context?.[0]).toMatch(/^config-parse: package\.json does not parse as JSON after this edit: /)
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toMatch(/^package\.json does not parse as JSON: /)
    w.file = '{"a": 1}'
    expect((await edit($, 'other.json')).context).toBe(undefined)
  })

  test('a tsconfig with comments and a trailing comma parses, and package.json with the same comma does not', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{\n  // the build\n  "compilerOptions": { "strict": true, },\n}\n'
    expect((await edit($, 'tsconfig.json')).context).toBe(undefined)
    expect((await edit($, '.vscode/settings.json')).context).toBe(undefined)
    expect(w.logs).toEqual([])
    expect((await edit($, 'package.json')).context?.[0]).toMatch(/^config-parse: package\.json does not parse as JSON/)
  })

  test('a file outside the session directory is shown against the git repository the session started in', async ($, on) => {
    const w = world(on)
    w.top = '/Users/u'
    await started($)
    w.file = '{"a": 1,}'
    await $.tool.call({ tool: 'Edit', file_path: '/Users/u/lib/a.json', old_string: 'a', new_string: 'b' } as never)
    expect(w.logs[0]).toMatch(/^lib\/a\.json does not parse as JSON: /)
  })

  test('a YAML file is parsed by python, and its error reaches both channels', async ($, on) => {
    const w = world(on)
    await started($)
    w.python = { exitCode: 1, stderr: 'Traceback\nyaml.scanner.ScannerError: mapping values are not allowed here' }
    const r = await edit($, '.github/workflows/ci.yml')
    expect(python(w)).toHaveLength(1)
    expect(python(w)[0]?.at(-1)).toBe(`${ROOT}/.github/workflows/ci.yml`)
    expect(r.context?.[0]).toContain('does not parse as YAML after this edit: yaml.scanner.ScannerError: mapping values are not allowed here')
    expect(w.logs).toEqual(['.github/workflows/ci.yml does not parse as YAML: yaml.scanner.ScannerError: mapping values are not allowed here'])
  })

  test('a python run that does not finish leaves the edit as it is: no note, no finding, and the reason said', async ($, on) => {
    const w = world(on)
    await started($)
    w.pythonDown = true
    const r = await edit($, 'deploy.yml')
    expect(r.context).toBe(undefined)
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toMatch(/^YAML file .*deploy\.yml was not checked: /)
  })

  test('a python run that fails the same way again is said once, and each file is said on its own', async ($, on) => {
    const w = world(on)
    await started($)
    w.pythonDown = true
    await edit($, 'deploy.yml')
    await edit($, 'deploy.yml')
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toMatch(/^YAML file .*deploy\.yml was not checked: /)
    // Each file is its own step: two files that fail in turn are each said once, not at every edit.
    await edit($, 'ci.yml')
    await edit($, 'deploy.yml')
    await edit($, 'ci.yml')
    expect(w.logs).toHaveLength(2)
    expect(w.logs[1]).toMatch(/^YAML file .*ci\.yml was not checked: /)
  })

  test('a file that cannot be read the same way again is said once, and another file that cannot be read is said too', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    w.unreadable = true
    await end('t1')
    await end('t2')
    expect(w.logs.slice(1)).toHaveLength(1)
    expect(w.logs[1]).toMatch(/^the edited file .*\/package\.json was not read: /)
    // Another file's failure is news: the line that said the first one does not hide it.
    w.unreadable = undefined
    await edit($, 'other.json')
    w.unreadable = true
    await end('t3')
    expect(w.logs.slice(2).filter(l => l.startsWith('the edited file'))).toHaveLength(1)
    expect(w.logs.at(-1)).toMatch(/^the edited file .*\/other\.json was not read: /)
    // Both files fail the same way again at the next turn's end: neither line is said again.
    const said = w.logs.length
    await end('t4')
    expect(w.logs).toHaveLength(said)
    expect((await $.command.run(run(''))).text).toContain('package.json · other.json does not parse')
  })

  test('a missing python module skips that kind, says so once, and sends no note', async ($, on) => {
    const w = world(on)
    await started($)
    w.python = { exitCode: 1, stderr: "ModuleNotFoundError: No module named 'yaml'" }
    expect((await edit($, 'a.yml')).context).toBe(undefined)
    expect((await edit($, 'b.yaml')).context).toBe(undefined)
    expect(w.logs).toEqual(["YAML files are not checked on this machine: No module named 'yaml'"])
    expect(python(w)).toHaveLength(1)
  })

  test('python runs in a directory that always exists, so a spawn that finds nothing names python3', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, 'a.yml')
    await edit($, 'Cargo.toml')
    expect(w.pythonCwd).toEqual(['/', '/'])
  })

  withSidebar('the sidebar takes the finding, and the fix clears it with a green line', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await started($)
    w.file = 'A=1\nthis is prose\n'
    await edit($, '.env')
    expect((await $.command.run(run(''))).text).toBe('on · mode note · .env does not parse')
    w.file = 'A=1\nB=2\n'
    await edit($, '.env')
    expect(bar.sections).toEqual([
      { key: '.env', title: 'config does not parse', lines: ['.env', 'line 2 is not a setting: this is prose'] },
      { key: '.env', title: 'config parses again', lines: ['.env parses again'] },
    ])
    expect(bar.cleared).toEqual(['.env'])
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
  })

  test('a file that is not configuration, and off, are both left alone', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    expect((await edit($, 'src/main.ts')).context).toBe(undefined)
    expect((await $.command.run(run('off'))).text).toBe('off: edited files are not parsed')
    expect((await edit($, 'package.json')).context).toBe(undefined)
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect(w.logs).toEqual([])
  })

  test('in deny mode a commit stops while a file does not parse, and runs once the edit fixes it', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    expect((await bash($, 'git commit -m "wip"')).result).toBe('ran')
    expect((await $.command.run(run('mode deny'))).text).toBe('mode deny: git commit, push and merge stop while a file does not parse')
    const denied = await bash($, 'git commit -m "wip"')
    expect(denied.deny).toContain('1 file(s) do not parse: package.json')
    expect(denied.result).toBe(undefined)
    // The gate leaves every other command alone.
    expect((await bash($, 'git status')).result).toBe('ran')
    // The file parses again: the gate rechecks it and lets the same command through.
    w.file = '{"a": 1}'
    const passed = await bash($, 'git push origin main')
    expect(passed.result).toBe('ran')
    expect(w.logs.at(-1)).toBe('package.json parses as JSON again')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · no file is open')
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
  })

  test('a gate that cannot measure stops a guarded command in deny mode, and lets the rest run', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    w.storeFails = true
    const denied = await bash($, 'git commit -m wip')
    expect(denied.deny).toMatch(/^stopped: the gate could not measure the open files \(.+\)\. Run the command again; there is no way around this gate\.$/)
    expect(denied.result).toBe(undefined)
    // A command the gate does not guard still runs.
    expect((await bash($, 'git status')).result).toBe('ran')
    // In note mode nothing is stopped, so a gate that cannot measure stops nothing either.
    w.storeFails = undefined
    await $.command.run(run('mode note'))
    w.storeFails = true
    expect((await bash($, 'git commit -m wip')).result).toBe('ran')
  })

  test('a gate that cannot measure stops nothing once the person turned the mod off', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    await $.command.run(run('off'))
    w.storeFails = true
    const r = await bash($, 'git commit -m wip')
    expect(r.deny).toBe(undefined)
    expect(r.result).toBe('ran')
  })

  test('a command that Bash fails on its own reaches the caller as it came, with no deny from the gate', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    // The index holds another file, so the gate lets the commit go to Bash, which fails beneath.
    w.staged = ['src/main.ts']
    w.bashFails = true
    await expect(bash($, 'git commit -m other')).rejects.toThrow(/^no implementation for tool\.call/)
  })

  test('an edit whose check fails stands, and the person reads once that it was not checked', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    w.storeFails = true
    const r = await edit($, 'package.json')
    expect((r as { result?: string }).result).toBe('ok')
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toMatch(/^the edit was not checked: .+/)
    // The engine words the same store failure apart under a Write (a `HooksError: ` prefix) and an Edit;
    // Edits and Writes in turn, failing that way again, write no new line.
    const write = () => $.tool.call({ tool: 'Write', file_path: `${ROOT}/other.json`, content: '{}' } as never)
    expect(((await write()) as { result?: string }).result).toBe('ok')
    await edit($, 'package.json')
    await write()
    expect(w.logs).toHaveLength(1)
    w.storeFails = undefined
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
  })

  test('a check that fails another way is said at once, and the same way again is not', async ($, on) => {
    // A hooks reload raises no session start, so the root is read at each edit.
    const w = world(on)
    w.file = '{"a": 1,}'
    w.storeFails = true
    await edit($, 'package.json')
    w.storeFails = undefined
    w.cwdFails = true
    await edit($, 'package.json')
    await edit($, 'package.json')
    expect(w.logs).toEqual([
      'the edit was not checked: no implementation for store.get',
      'the edit was not checked: no implementation for session.cwd',
    ])
  })

  test('a write whose check fails stands, and the person reads that it was not checked', async ($, on) => {
    const w = world(on)
    await started($)
    w.storeFails = true
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/package.json`, content: '{"a": 1,}' } as never)
    expect((r as { result?: string }).result).toBe('ok')
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toMatch(/^the edit was not checked: no implementation for store\.get$/)
  })

  test('an edit or a write that fails on its own reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = world(on)
    await started($)
    w.toolFails = true
    const editing = edit($, 'package.json')
    await expect(editing).rejects.toThrow(/^no implementation for tool\.call/)
    const writing = $.tool.call({ tool: 'Write', file_path: `${ROOT}/package.json`, content: '{}' } as never)
    await expect(writing).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toEqual([])
  })

  test('a commit that holds none of the open files runs, and a push still stops', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    // The index holds another file: the finding stands, and the commit runs.
    w.staged = ['src/main.ts']
    expect((await bash($, 'git commit -m other')).result).toBe('ran')
    expect(w.logs.at(-1)).toBe('1 file(s) still do not parse, and this command holds none of them')
    // A push holds no index, so every finding stands there.
    expect((await bash($, 'git push')).deny).toContain('package.json')
    // The index holds the file now: the commit stops.
    w.staged = ['package.json']
    expect((await bash($, 'git commit -m fix')).deny).toContain('package.json')
    // A `git commit -a` stages as it runs, so the index does not say what it holds and nothing is narrowed.
    w.staged = ['src/main.ts']
    expect((await bash($, 'git commit -am wip')).deny).toContain('package.json')
  })

  test('a commit that stages the broken file as it runs stops, though the index read before it holds none', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    w.staged = ['src/main.ts']
    // The `git add` runs first, so the commit takes the file the index did not hold when the gate read it.
    expect((await bash($, 'git add package.json && git commit -m fix')).deny).toContain('package.json')
    // A pathspec commits the file from the working tree, staged or not.
    expect((await bash($, 'git commit -m fix package.json')).deny).toContain('package.json')
  })

  test('the turn end measures the open file again and the next prompt carries the note', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    // No turn has ended yet, so the model is owed nothing.
    await prompt('first')
    expect(notes[0]).toEqual([])
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await prompt('second')
    expect(notes[1]?.[0]).toBe('config-parse: 1 file(s) still do not parse: package.json. Fix them.')
    // One note per turn: the next prompt without a turn in between carries none.
    await prompt('third')
    expect(notes[2]).toEqual([])
    // The file parses again: the turn's end closes the finding and owes no note.
    w.file = '{"a": 1}'
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('package.json parses as JSON again')
    await prompt('fourth')
    expect(notes[3]).toEqual([])
  })

  test('a deleted file closes as gone, and a file that cannot be read stays open', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    w.unreadable = true
    await end('t1')
    expect(w.logs).toHaveLength(2)
    expect(w.logs[1]).toMatch(/^the edited file .*\/package\.json was not read: /)
    expect((await $.command.run(run(''))).text).toContain('package.json does not parse')
    // A YAML file python cannot open any more is gone, not broken: it closes, and says why.
    w.unreadable = undefined
    w.python = { exitCode: 1, stderr: "FileNotFoundError: [Errno 2] No such file or directory: 'ci.yml'" }
    await edit($, 'ci.yml')
    w.gone = true
    await end('t2')
    expect(w.logs.slice(-2).sort()).toEqual(['ci.yml is gone, and its parse error with it', 'package.json is gone, and its parse error with it'])
    expect((await $.command.run(run(''))).text).toContain('no file is open')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    // Every window shares the store: another one turned deny mode on, and this one never ran the command.
    w.store.set('mode', 'deny')
    expect((await bash($, 'git commit -m "wip"')).deny).toContain('package.json')
    w.store.set('enabled', false)
    expect((await bash($, 'git commit -m "wip"')).result).toBe('ran')
    expect((await edit($, 'other.json')).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · package.json does not parse')
  })

  test('a Write of a broken file is checked too', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = 'not = "toml'
    w.python = { exitCode: 1, stderr: 'TOMLDecodeError: Unterminated string (at line 1)' }
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Cargo.toml`, content: 'not = "toml' } as never)
    expect(r.context?.[0]).toContain('Cargo.toml does not parse as TOML after this edit: Unterminated string (at line 1)')
  })
})
