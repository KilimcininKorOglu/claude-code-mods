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

/** The open flag, each section written, the keys cleared, and, when asked for, each line's colour. */
type Bar = { open: boolean; sections: { key: string; title: string; lines: string[] }[]; cleared: string[]; kinds?: string[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; title: string; lines: { text: string; kind?: string }[] }
    if (bar.open) bar.sections.push({ key: s.key, title: s.title, lines: s.lines.map(l => l.text) })
    if (bar.open) bar.kinds?.push(...s.lines.map(l => l.kind ?? ''))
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
 * The text every read answers with, what python answers, the lines logged, the repository root git answers,
 * the session's current directory, and the store every window shares, which a test writes as another window.
 */
type World = {
  file: string
  gone?: true
  unreadable?: true
  python: { exitCode: number; stderr: string }
  /** What happens while python runs, before it answers. */
  duringPython?: () => Promise<unknown>
  pythonDown?: true
  gitDown?: true
  /** What git says instead of naming a repository. */
  gitRefuses?: string
  existsFails?: true
  storeFails?: true
  storeSetFails?: true
  rootFails?: true
  toolFails?: true
  bashFails?: true
  statDown?: true
  statWithheld?: true
  startFails?: true
  registerFails?: true
  commands: string[]
  /** The `Chart.yaml` files on the disk. */
  charts: Set<string>
  links: Map<string, string>
  stats: string[]
  pythonCwd: (string | undefined)[]
  argv: (readonly string[])[]
  logs: string[]
  top: string
  /** The directory the session started in, which `$.session.root()` answers; `cwd` when unset. */
  root?: string
  cwd: string
  store: Map<string, unknown>
}

/** git's own path resolution on macOS, where `/tmp` is a link to `/private/tmp`. */
const realPath = (p: string) => p.replace(/^\/tmp\//, '/private/tmp/')

const gitOut = (exitCode: number, stdout: string, stderr = '') =>
  ({ value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode, stdout, stderr } })

/** What `git rev-parse --show-toplevel` answers: the root of the repository the directory is in, through the real path. */
function gitAnswer(w: World, cwd: string) {
  if (w.gitRefuses !== undefined) return gitOut(128, '', w.gitRefuses)
  return realPath(`${cwd}/`).startsWith(`${w.top}/`)
    ? gitOut(0, `${w.top}\n`)
    : gitOut(128, '', 'fatal: not a git repository (or any of the parent directories): .git')
}

/** What python answers: a run cut at its limit, or the exit; the directory it ran in is kept. */
async function pythonAnswer(w: World, cwd: string | undefined) {
  w.pythonCwd.push(cwd)
  await w.duringPython?.()
  if (w.pythonDown === true) throw new Error('python3 did not finish in time')
  return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: w.python.exitCode, stdout: '', stderr: w.python.stderr } }
}

/**
 * `$.fs.stat(path, { resolve: true })`: where the path lands, through `/tmp` and the file links the world
 * holds; a look that fails, or one a rule withheld the real path from.
 */
function statAnswer(w: World, path: string, resolve: boolean) {
  w.stats.push(path)
  if (w.statDown === true) throw new Error('EIO: the volume did not answer')
  // A real path ends in no `/`, but for the disk's root itself.
  const real = w.links.get(path) ?? realPath(path).replace(/(.)\/+$/, '$1')
  return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: real !== path, ...(resolve && w.statWithheld !== true ? { realPath: real } : {}) } } as never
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
  const w: World = { file: '', python: { exitCode: 0, stderr: '' }, pythonCwd: [], argv: [], logs: [], top: ROOT, cwd: ROOT, commands: [], charts: new Set(), links: new Map(), stats: [], store: new Map() }
  on('store.get', (_, e) => {
    if (w.storeFails === true) throw new Error('the store file is locked')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    if (w.storeSetFails === true) throw new Error('the store file is read-only')
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => {
    if (w.startFails === true) throw new Error('the session start failed beneath')
    return { cwd: e.cwd }
  })
  on('session.root', () => {
    if (w.rootFails === true) throw new Error('the session directory is gone')
    return { value: w.root ?? w.cwd }
  })
  // The shell's directory, which a Bash `cd` moves; the mod must not take its root from it.
  on('session.cwd', () => ({ value: w.cwd }))
  on('command.register', (_, e) => {
    if (w.registerFails === true) throw new Error('the command table is locked')
    w.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('fs.read', () => {
    if (w.unreadable === true) throw new Error('EACCES')
    return { value: w.file } as never
  })
  on('fs.exists', (_, e) => {
    if (w.existsFails === true) throw new Error('EIO: the volume did not answer')
    return { value: e.path.endsWith('/Chart.yaml') ? w.charts.has(e.path) : w.gone !== true } as never
  })
  on('fs.stat', (_, e) => statAnswer(w, e.path, e.resolve))
  on('process.run', (_, e) => {
    w.argv.push(e.argv)
    if (e.argv[0] === 'git') {
      if (w.gitDown === true) throw new Error('git did not finish in time')
      return gitAnswer(w, e.init?.cwd ?? w.cwd)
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

  test('a file reached through a link and by its real path is one finding, shown against the root', async ($, on) => {
    const w = world(on)
    // macOS reaches /tmp through a link to /private/tmp; the session's directory and git's root are the real path.
    w.top = '/private/tmp/proj'
    w.cwd = '/private/tmp/proj'
    await $.session.start({ surface: null, isInteractive: true, cwd: '/private/tmp/proj' })
    w.file = '{"a": 1,}'
    const r = await $.tool.call({ tool: 'Write', file_path: '/tmp/proj/a.json', content: w.file } as never)
    expect(r.context?.[0]).toMatch(/^config-parse: a\.json does not parse as JSON after this edit: /)
    expect(w.logs[0]).toMatch(/^a\.json does not parse as JSON: /)
    await $.tool.call({ tool: 'Edit', file_path: '/private/tmp/proj/a.json', old_string: 'a', new_string: 'b' } as never)
    expect((await $.command.run(run(''))).text).toBe('on · mode note · a.json does not parse')
    // Fixed through the link, the one finding closes.
    w.file = '{"a": 1}'
    await $.tool.call({ tool: 'Edit', file_path: '/tmp/proj/a.json', old_string: ',', new_string: '' } as never)
    expect(w.logs.at(-1)).toBe('a.json parses as JSON again')
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
  })

  test('a directory that cannot be resolved leaves the path as the tool gave it, and the finding still opens', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    w.statDown = true
    expect((await edit($, 'package.json')).context?.[0]).toMatch(/^config-parse: package\.json does not parse as JSON/)
    // A rule withheld where the directory lands.
    w.statDown = undefined
    w.statWithheld = true
    expect((await edit($, 'app.json')).context?.[0]).toMatch(/^config-parse: app\.json does not parse as JSON/)
    expect(w.logs.filter(l => l.includes('was not checked'))).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('on · mode note · package.json · app.json does not parse')
  })

  test('a file at the root of the disk is shown with one slash', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await $.tool.call({ tool: 'Edit', file_path: '/settings.json', old_string: 'a', new_string: 'b' } as never)
    expect(w.logs[0]).toMatch(/^\/settings\.json does not parse as JSON: /)
  })

  test('no directory is resolved for a file that is not configuration, or while the mod is off', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, 'src/main.ts')
    await $.command.run(run('off'))
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    expect(w.stats).toEqual([])
  })

  test('a config file that is itself a link keeps its own name, so its kind is read from that name', async ($, on) => {
    const w = world(on)
    w.links.set(`${ROOT}/tsconfig.json`, '/Users/u/shared/base.json')
    await started($)
    w.file = '{\n  // the build\n  "compilerOptions": { "strict": true, },\n}\n'
    expect((await edit($, 'tsconfig.json')).context).toBe(undefined)
    w.file = '{"a": '
    await edit($, 'tsconfig.json')
    expect(w.logs[0]).toMatch(/^tsconfig\.json does not parse as JSON: /)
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

  // ESLint reads this file with `JSON.parse(stripComments(text))`, so a comment passes and a trailing comma fails there.
  test('a trailing comma in .eslintrc.json is reported, a comment in it is not, and a tsconfig may hold both', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{\n  // the team rules\n  "root": true\n}'
    expect((await edit($, '.eslintrc.json')).context).toBe(undefined)
    w.file = '{\n  // the team rules\n  "root": true,\n}'
    expect((await edit($, 'tsconfig.json')).context).toBe(undefined)
    expect((await edit($, '.eslintrc.json')).context?.[0]).toContain('.eslintrc.json does not parse as JSON')
  })

  // Helm's chart layout: every file under `templates/` beside a Chart.yaml is a Go template, no YAML until Helm renders it.
  test('a template of a Helm chart is not parsed, and one written before its Chart.yaml closes once the chart is there', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await started($)
    w.python = { exitCode: 1, stderr: 'yaml.scanner.ScannerError: while scanning for the next token' }
    w.charts.add(`${ROOT}/charts/web/Chart.yaml`)
    for (const file of ['charts/web/templates/service.yaml', 'charts/web/templates/tests/ping.yaml']) {
      expect((await edit($, file)).context, file).toBe(undefined)
    }
    expect(python(w)).toEqual([])
    // The chart's own files, and a `templates` directory of no chart, are configuration.
    expect((await edit($, 'charts/web/values.yaml')).context?.[0]).toContain('does not parse as YAML')
    expect((await edit($, 'charts/api/templates/service.yaml')).context?.[0]).toContain('does not parse as YAML')
    w.charts.add(`${ROOT}/charts/api/Chart.yaml`)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('charts/api/templates/service.yaml is a Helm template, so it is not parsed')
    expect((await $.command.run(run(''))).text).toBe('on · mode note · charts/web/values.yaml does not parse')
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

  // README 3 and 5: only a parse error is a finding, and a file that was not parsed keeps the finding it has.
  test('a python that parsed nothing opens no finding, closes none, and says the file was not checked', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    // The file does not open, python was killed, and the macOS stub that stands in for a python3 not installed.
    const nothingParsed = [
      ['a.yml', "PermissionError: [Errno 13] Permission denied: 'a.yml'"],
      ['b.yml', ''],
      ['c.yml', 'xcode-select: note: No developer tools were found, requesting install.'],
    ] as const
    for (const [file, stderr] of nothingParsed) {
      w.python = { exitCode: 1, stderr }
      expect((await edit($, file)).context, file).toBe(undefined)
      expect(w.logs.at(-1), file).toMatch(new RegExp(`^YAML file .*/${file} was not checked: `))
    }
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
    w.python = { exitCode: 1, stderr: 'yaml.scanner.ScannerError: mapping values are not allowed here' }
    await edit($, 'ci.yml')
    // PyYAML goes away with the finding open: the file is unmeasured, so the finding stands and never reads as fixed.
    w.python = { exitCode: 1, stderr: "ModuleNotFoundError: No module named 'yaml'" }
    await end('t1')
    await end('t2')
    expect(w.logs.slice(4)).toEqual(["YAML files are not checked on this machine: No module named 'yaml'"])
    expect((await $.command.run(run(''))).text).toBe('on · mode note · ci.yml does not parse')
    // PyYAML is back and the file parses: the finding closes.
    w.python = { exitCode: 0, stderr: '' }
    await end('t3')
    expect(w.logs.at(-1)).toBe('ci.yml parses as YAML again')
  })

  test('python runs in a directory that always exists, so a spawn that finds nothing names python3', async ($, on) => {
    const w = world(on)
    await started($)
    await edit($, 'a.yml')
    await edit($, 'Cargo.toml')
    expect(w.pythonCwd).toEqual(['/', '/'])
  })

  // shownRootOf: where git does not answer, paths are shown against the session's own directory.
  test('a session outside a repository, or where git fails, shows paths against its own directory', async ($, on) => {
    const w = world(on)
    w.top = '/Users/other'
    w.cwd = `${ROOT}/web`
    await $.session.start({ surface: null, isInteractive: true, cwd: w.cwd })
    w.file = '{"a": 1,}'
    await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/web/a.json`, old_string: 'a', new_string: 'b' } as never)
    expect(w.logs.at(-1)).toMatch(/^a\.json does not parse as JSON: /)
    w.gitDown = true
    await $.session.start({ surface: null, isInteractive: true, cwd: w.cwd })
    await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/web/b.json`, old_string: 'a', new_string: 'b' } as never)
    expect(w.logs.at(-1)).toMatch(/^b\.json does not parse as JSON: /)
    expect(w.logs.filter(l => l.includes('failed'))).toEqual([])
  })

  // A reload runs the session start again at the shell's directory, which a Bash `cd` moved: into a repository
  // of its own, or into a folder outside any.
  test('a reload after a cd keeps showing paths against the directory the session started in', async ($, on) => {
    const w = world(on)
    const nested = `${ROOT}/vendor/lib`
    w.root = ROOT
    w.cwd = nested
    w.file = '{"a": 1,}'
    for (const [top, name] of [[nested, 'a'], ['/Users/other', 'b']] as const) {
      w.top = top
      await $.session.start({ surface: null, isInteractive: true, cwd: nested })
      await $.tool.call({ tool: 'Edit', file_path: `${nested}/${name}.json`, old_string: 'a', new_string: 'b' } as never)
      expect(w.logs.at(-1)).toMatch(new RegExp(`^vendor/lib/${name}\\.json does not parse as JSON: `))
    }
    // Once more where git does not run at all.
    w.gitDown = true
    await $.session.start({ surface: null, isInteractive: true, cwd: nested })
    await $.tool.call({ tool: 'Edit', file_path: `${nested}/c.json`, old_string: 'a', new_string: 'b' } as never)
    expect(w.logs.at(-1)).toMatch(/^vendor\/lib\/c\.json does not parse as JSON: /)
    expect(w.logs.filter(l => l.includes('failed'))).toEqual([])
  })

  // Rule 8: the root lookup only adds to the main work, so a git that cannot run is said once and the mod
  // falls back to the session's own directory. Rule 1: an off mod says nothing, that line included.
  test('a git that cannot run at the session start is said once, naming the fallback directory, unless the mod is off', async ($, on) => {
    const w = world(on)
    w.gitDown = true
    // Off from the first start: the root-lookup failure is not written.
    w.store.set('enabled', false)
    await started($)
    expect(w.logs).toEqual([])
    // On: the failure is said once, naming the directory files are shown against.
    w.store.set('enabled', true)
    await started($)
    expect(w.logs).toEqual([`git did not run, so files are shown against ${ROOT}: no implementation for process.run`])
    // The same failure again says nothing new.
    await started($)
    expect(w.logs).toEqual([`git did not run, so files are shown against ${ROOT}: no implementation for process.run`])
  })

  // Rule 1: a mod that is off writes no line, a failure of its own steps included.
  test('an off mod writes no failure line at the session start, an edit or a turn end', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await started($)
    await $.command.run(run('off'))
    w.registerFails = true
    w.rootFails = true
    await started($)
    w.storeFails = true
    await edit($, 'package.json')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs).toEqual([])
    // On again, the same failure is said.
    w.storeFails = undefined
    await $.command.run(run('on'))
    w.storeFails = true
    await edit($, 'package.json')
    expect(w.logs).toEqual(['the edit was not checked: no implementation for store.get'])
  })

  // Rule 3: a check that ends after the mod was turned off writes nothing and opens, closes or stops nothing.
  test('a mod turned off while python runs says nothing about what python found, and its gate opens', async ($, on) => {
    const w = world(on)
    await started($)
    const off = async () => { await $.command.run(run('off')) }
    w.python = { exitCode: 1, stderr: 'yaml.scanner.ScannerError: mapping values are not allowed here' }
    w.duringPython = off
    expect((await edit($, 'late.yml')).context).toBe(undefined)
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no file is open')
    w.duringPython = undefined
    await $.command.run(run('on'))
    await $.command.run(run('mode deny'))
    await edit($, 'ci.yml')
    const said = w.logs.length
    w.duringPython = off
    expect((await bash($, 'git commit -m wip')).result).toBe('ran')
    expect(w.logs).toHaveLength(said)
  })

  // A subagent edits while the main loop works: a check that parsed the file before that edit knows less.
  test('a file another edit breaks while an older check parses it stays open', async ($, on) => {
    const w = world(on)
    await started($)
    const broken = { exitCode: 1, stderr: 'yaml.scanner.ScannerError: mapping values are not allowed here' }
    const breaksMeanwhile = async () => {
      w.duringPython = undefined
      w.python = broken
      await edit($, 'ci.yml')
      w.python = { exitCode: 0, stderr: '' }
    }
    w.python = broken
    await edit($, 'ci.yml')
    await $.command.run(run('mode deny'))
    // The gate's own check, then the check of an edit to the same file.
    w.duringPython = breaksMeanwhile
    expect((await bash($, 'git commit -m wip')).deny).toContain('1 file(s) do not parse: ci.yml')
    w.duringPython = breaksMeanwhile
    await edit($, 'ci.yml')
    expect((await $.command.run(run(''))).text).toContain('ci.yml')
    expect(w.logs.filter(line => line.includes('again'))).toEqual([])
  })

  // AGENTS.md "sidebar": a pane that does not take the line leaves it to the transcript.
  withSidebar('a closed pane leaves the finding to the transcript line', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: false, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    expect(bar.sections).toEqual([])
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toMatch(/^package\.json does not parse as JSON: /)
  })

  // README "What it does" 5: a path that could not be measured is not gone, so its finding is measured again.
  test('a file whose presence cannot be measured is not closed as gone, and closes once it parses', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    w.existsFails = true
    await end('t1')
    expect((await $.command.run(run(''))).text).toBe('on · mode note · package.json does not parse')
    w.file = '{"a": 1}'
    await end('t2')
    expect(w.logs.at(-1)).toBe('package.json parses as JSON again')
    expect(w.logs.filter(l => l.includes('is gone'))).toEqual([])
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

  // The gate has no exception: reading a command's words again as the shell would missed braces, globs,
  // `$X`, backquotes and backslashes, and each of those made a real commit in zsh and bash.
  test('a commit, push or merge that only asks git stops too while a file does not parse', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    const stopped = 'stopped: 1 file(s) do not parse: package.json. Fix them and run the command again; there is no way around this gate.'
    const asks = [
      'git commit --dry-run', 'git commit -m "a b" --dry-run', 'git commit --help -m x', 'git commit -qh',
      'git push --dry-run origin main', 'git merge -h', 'git merge --dry-run main', 'GIT_TRACE=1 git push --dry-run',
    ]
    for (const command of asks) expect([command, (await bash($, command)).deny]).toEqual([command, stopped])
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · package.json does not parse')
  })

  test('a commit stops while a file does not parse whatever files it holds, and the gate reads no index', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    for (const command of ['git commit -m other', 'git commit -am wip', 'git commit -m fix package.json']) {
      expect([command, (await bash($, command)).deny]).toEqual([command, 'stopped: 1 file(s) do not parse: package.json. Fix them and run the command again; there is no way around this gate.'])
    }
    // The only git the mod runs asks which repository a directory lies in.
    expect([...new Set(w.argv.filter(a => a[0] === 'git').map(a => a.join(' ')))]).toEqual(['git rev-parse --show-toplevel'])
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · package.json does not parse')
  })

  // The person's decision: a file in no git repository can be in no commit, so it is reported and stops none.
  test('a file in no git repository is reported and stops no commit, until git cannot say so', async ($, on) => {
    const w = world(on)
    await started($)
    await $.command.run(run('mode deny'))
    w.file = '{"a": 1,}'
    const r = await $.tool.call({ tool: 'Write', file_path: '/private/tmp/try/a.json', content: w.file } as never)
    expect(r.context?.[0]).toContain('/private/tmp/try/a.json does not parse as JSON')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · /private/tmp/try/a.json does not parse')
    expect((await bash($, 'git commit -m x')).result).toBe('ran')
    // A file of a repository beside it still stops the commit, and is named alone.
    await edit($, 'package.json')
    expect((await bash($, 'git commit -m x')).deny).toContain('stopped: 1 file(s) do not parse: package.json.')
    // git refuses a repository another user owns, which is a repository all the same, whatever its path is named.
    w.gitRefuses = "fatal: detected dubious ownership in repository at '/private/tmp/try/x\nfatal: not a git repository (or any y'\n"
    expect((await bash($, 'git commit -m x')).deny).toContain('stopped: 2 file(s)')
    w.gitDown = true
    expect((await bash($, 'git commit -m x')).deny).toContain('stopped: 2 file(s)')
    await bash($, 'git commit -m x')
    // One line for each of the two files, not one per command.
    expect(w.logs.filter(l => l.startsWith('git did not say'))).toHaveLength(2)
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

  // A setting the store did not take is no setting: the person reads the failure, and the copy the gate falls
  // back on when the store cannot be read keeps what the store last held.
  test('a mode change the store refuses fails, and the gate keeps the mode the store last held', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    w.storeSetFails = true
    await expect($.command.run(run('mode deny'))).rejects.toThrow(/no implementation for command\.run/)
    expect(w.store.has('mode')).toBe(false)
    // The store cannot be read now: the gate falls back on the copy, which still says note.
    w.storeFails = true
    expect((await bash($, 'git commit -m wip')).result).toBe('ran')
  })

  test('an off the store refuses fails, and the gate keeps the mod on', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    w.storeSetFails = true
    await expect($.command.run(run('off'))).rejects.toThrow(/no implementation for command\.run/)
    expect(w.store.has('enabled')).toBe(false)
    w.storeFails = true
    expect((await bash($, 'git commit -m wip')).deny).toMatch(/^stopped: the gate could not measure the open files/)
  })

  test('a status the store cannot read fails, and changes nothing', async ($, on) => {
    const w = world(on)
    await started($)
    w.storeFails = true
    await expect($.command.run(run(''))).rejects.toThrow(/no implementation for command\.run/)
    w.storeFails = undefined
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
    expect([...w.store.keys()]).toEqual([])
  })

  test('a command that Bash fails on its own reaches the caller as it came, with no deny from the gate', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    // The gate lets a command it does not guard go to Bash, which fails beneath.
    w.bashFails = true
    await expect(bash($, 'git status')).rejects.toThrow(/^no implementation for tool\.call/)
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
    w.rootFails = true
    await edit($, 'package.json')
    await edit($, 'package.json')
    expect(w.logs).toEqual([
      'the edit was not checked: no implementation for store.get',
      'the edit was not checked: no implementation for session.root',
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

  // A step of the mod's own that failed lets the event go on as it would without the mod, with one line per
  // step, said again only when the step fails another way.
  test('a session start whose step fails goes on, with one line, and a failure of another kind is said at once', async ($, on) => {
    const w = world(on)
    w.storeFails = true
    await started($)
    // The command is in place although the store read after it failed.
    expect(w.commands).toEqual(['config-parse'])
    expect(w.logs).toEqual([expect.stringMatching(/^the session start step failed, no implementation for store\.get/)])
    await started($)
    expect(w.logs).toHaveLength(1)
    w.storeFails = undefined
    w.rootFails = true
    await started($)
    expect(w.logs).toHaveLength(2)
    expect(w.logs[1]).toMatch(/^the session start step failed, no implementation for session\.root/)
    // Two steps that fail together are both named: neither failure is dropped for the other.
    w.rootFails = undefined
    w.registerFails = true
    w.storeFails = true
    await started($)
    expect(w.logs[2]).toBe('the session start step failed, no implementation for command.register; no implementation for store.get')
  })

  // A step that fails does not keep the others from running: the root git answers is still read.
  test('a session start whose store read fails still reads the root files are shown against', async ($, on) => {
    const w = world(on)
    w.top = '/Users/u'
    w.storeFails = true
    await started($)
    w.storeFails = undefined
    w.file = '{"a": 1,}'
    await $.tool.call({ tool: 'Edit', file_path: '/Users/u/lib/a.json', old_string: 'a', new_string: 'b' } as never)
    expect(w.logs.at(-1)).toMatch(/^lib\/a\.json does not parse as JSON: /)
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
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.store.set('enabled', false)
    await prompt('off')
    // Turned on again, the mod still owes nothing until a turn ends.
    w.store.set('enabled', true)
    await prompt('on')
    expect(notes).toEqual([[], []])
  })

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
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    w.storeFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = undefined
    await prompt('next')
    await prompt('again')
    expect(notes).toEqual([['config-parse: 1 file(s) still do not parse: package.json. Fix them.'], []])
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
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.command.run(run('off'))
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    await $.command.run(run('on'))
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[]])
  })

  test('a mode word with more after it is no mode, and the store keeps what it held', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('mode deny now'))).text).toBe('mode expects note or deny')
    expect(w.store.has('mode')).toBe(false)
  })

  // AGENTS.md rules 2 and 8: the line of a failed step goes to the sidebar while it takes it, once per step.
  withSidebar('an open sidebar takes the line of a failed step once, in yellow, and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [], kinds: [] }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    w.storeFails = true
    await end('t1')
    await end('t2')
    expect(bar.sections.slice(1)).toEqual([{ key: 'failed', title: 'a step failed', lines: ['the turn end step failed, no implementation for store.get'] }])
    expect(bar.kinds?.at(-1)).toBe('warn')
    expect(w.logs).toEqual([])
  })

  // The person's choice: a kind this machine cannot check is skipped, which is no failed step and no finding.
  withSidebar('a kind this machine cannot check is said in the transcript, also with the sidebar open', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await started($)
    w.python = { exitCode: 1, stderr: "ModuleNotFoundError: No module named 'yaml'" }
    await edit($, 'compose.yaml')
    expect(bar.sections).toEqual([])
    expect(w.logs).toEqual([expect.stringMatching(/^YAML files are not checked on this machine: /)])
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
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    w.storeFails = true
    expect((await end('t1')).text).toBe('done')
    await end('t2')
    expect(w.logs.slice(1)).toEqual([expect.stringMatching(/^the turn end step failed, no implementation for store\.get/)])
    w.storeFails = undefined
    await end('t3')
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes.at(-1)).toEqual(['config-parse: 1 file(s) still do not parse: package.json. Fix them.'])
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
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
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
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    beneath = true
    await expect(prompt('lost')).rejects.toThrow(/^no implementation for prompt\.submit/)
    beneath = false
    await prompt('again')
    expect(notes).toEqual([['config-parse: 1 file(s) still do not parse: package.json. Fix them.']])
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
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.prompt.submit({ text: 'dropped', origin: { kind: 'composer' }, wait: false })
    isDropped = false
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toHaveLength(1)
    expect(notes[0]?.[0]).toContain('1 file(s) still do not parse')
  })

  // The gate let the command through, so a failure beneath it is the command's own, not a gate that could not measure.
  test('a command the gate let through that fails beneath the mod reaches the caller as it came, in deny mode with a finding open', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = '{"a": 1,}'
    await edit($, 'package.json')
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.bashFails = true
    await expect(bash($, 'ls')).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toHaveLength(said)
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
    // A YAML file that is gone closes too, and says why.
    w.unreadable = undefined
    w.python = { exitCode: 1, stderr: 'yaml.scanner.ScannerError: mapping values are not allowed here' }
    await edit($, 'ci.yml')
    w.gone = true
    await end('t2')
    expect(w.logs.slice(-2).sort()).toEqual(['ci.yml is gone, and its parse error with it', 'package.json is gone, and its parse error with it'])
    expect((await $.command.run(run(''))).text).toContain('no file is open')
  })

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
