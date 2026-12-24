import { describe, expect, mock, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'
import { savingText } from '../hooks/text'
import { callRows } from './transcript'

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

/**
 * Whether the pane is open, the sections it took, the stream entries among them with their colours, the keys
 * it was asked to clear, and whether the engine cuts the next draw, as Escape does.
 */
type Bar = { open: boolean; sections: { key: string; title: string; lines: string[] }[]; stream?: { title: string; lines: { text: string; kind?: string }[] }[]; cleared?: string[]; cut?: true }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.clear', (_, e) => {
    bar.cleared = [...(bar.cleared ?? []), (e as unknown as { key: string }).key]
    return { value: undefined }
  })
  on('sidebar.set', (_, e) => {
    if (bar.cut === true) {
      bar.cut = undefined
      return { deny: 'aborted' } as never
    }
    const s = e as unknown as { key: string; title: string; lines: { text: string; kind?: string }[]; until: string }
    if (bar.open) bar.sections.push({ key: s.key, title: s.title, lines: s.lines.map(l => l.text) })
    if (bar.open && s.until === 'stream') bar.stream = [...(bar.stream ?? []), { title: s.title, lines: s.lines }]
    return { value: bar.open }
  })
}

const TMP = '/Users/u/tmp'
const DIR = `${TMP}/bash-diet`

/** The Bash output the world answers with, and what the mod wrote, ran and showed. */
type World = {
  stdout: string
  stderr: string
  exitCode: number
  persisted?: string
  files: Map<string, string>
  ran: string[]
  /** The argv of each process the mod ran. */
  procs: string[][]
  /** The paths the mod asked `fs.stat` about. */
  stats: string[]
  /** The paths the mod wrote with `fs.write`. */
  writes: string[]
  /** A path prefix where a write rejects, as a hook or a permission rule refuses it. */
  refused?: string
  /** Whether a rename rejects, as when something else holds the target. */
  renameRefused?: true
  /** Removes that reject: `gone` as another window removed the file first, `stuck` with the file still there. */
  removeFails: Map<string, 'gone' | 'stuck'>
  /** The log lines but the gain, which goes to `gains`. */
  logs: string[]
  /** The gain lines written to the transcript while no sidebar took them. */
  gains: string[]
  /** What the mod put on the status line; AGENTS.md rule 2 leaves it empty. */
  statuses: (string | undefined)[]
  /** The id the engine names the session by; /clear and a resume change it. */
  sid: string
  decisions: Record<string, 'allow' | 'ask' | 'deny'>
  /** The command of each permission check the mod asked for. */
  checks: string[]
  /** Each file's modification time; a write moves it on. */
  mtimes: Map<string, number>
  /** Whether the session start ran to its end and registered the command. */
  registered: boolean
  /** Whether git does not finish, as when the engine cuts it at its time limit. */
  gitDown?: true
  clock: ReturnType<typeof mock.clock>
  /** The store every window shares, which a test writes as another window. */
  store: Map<string, unknown>
  /** Whether the store cannot be read, which fails the mod's own step. */
  storeFails?: true
  /** Whether the store refuses a write, as when the disk is full. */
  storeSetFails?: true
  /** The one read the world keeps waiting, so a test can act while a hook is in the middle of its step. */
  park?: { at: string; arrive: () => void; gate: Promise<void> }
  /** Whether the engine answers a Bash call with a record whose stdout is not text, which fails the filter after the command ran. */
  malformed?: true
  /** Whether the person stopped the run with Escape: the engine answers exit 137 with its interrupt line above what arrived. */
  stopped?: true
  /** The directory whose renames the engine cuts, as when the person presses Escape while the mod writes there. */
  renameCut?: string
  /** Whether the Bash tool or a session start fails on its own, beneath the mod. */
  failsBeneath?: true
  /** Whether the engine refuses the mod's command, which fails the mod's own session start step. */
  registerFails?: true
  /** Whether a transcript cannot be streamed, which fails the reading of `discover`. */
  spawnFails?: true
  /** The argument vectors of every child the mod started with `$.process.spawn`. */
  spawned: string[][]
  /** Transcripts `cat` stops on after what it wrote of them: what it writes to stderr, and the signal that ended it, if one did. */
  unreadable: Map<string, { stderr: string; signal?: string }>
  /** A directory whose listing fails, as when a file stands where it should be. */
  listFails?: string
  /** Files whose read fails although they are there, as when their permission was taken back. */
  readFails: Set<string>
  /** Whether a file's details cannot be read. */
  statFails?: true
  /** Whether the permission check fails instead of answering. */
  checkFails?: true
  /** Whether the session's spend cannot be read. */
  usageFails?: true
  /** Whether the temporary directory cannot be read from the environment. */
  tmpdirFails?: true
  /** The start value the engine cannot read: the session's root, its id, HOME from the environment, or an unset HOME. */
  startFails?: 'root' | 'id' | 'home' | 'unset'
}

/**
 * `on` with the `env.get` answers guarded, so a test can make the read of TMPDIR or of HOME fail, or leave a
 * variable unset.
 */
function failingEnv(on: On, fails: (name: string) => boolean, unset: (name: string) => boolean): On {
  const register = on as unknown as (...args: unknown[]) => unknown
  return ((event: string, ...rest: unknown[]) => {
    if (event !== 'env.get') return register(event, ...rest)
    const answer = rest.at(-1) as (...args: unknown[]) => unknown
    const guarded = (...args: unknown[]): unknown => {
      const { name } = args[1] as { name: string }
      if (fails(name)) throw new Error('the environment is not readable')
      return unset(name) ? { value: undefined } : answer(...args)
    }
    return register(event, ...rest.slice(0, -1), guarded)
  }) as unknown as On
}

function world(on: On): World {
  const w: World = { stdout: '', stderr: '', exitCode: 0, files: new Map(), ran: [], procs: [], stats: [], writes: [], removeFails: new Map(), logs: [], gains: [], statuses: [], sid: 's1', decisions: {}, checks: [], mtimes: new Map(), registered: false, clock: mock.clock(on, { now: new Date(2026, 8, 25, 14, 30).getTime() }), store: new Map(), spawned: [], unreadable: new Map(), readFails: new Set() }
  on('store.get', async (_, e) => {
    if (w.storeFails === true) throw new Error('the store is not readable')
    await passPark(w, `store:${e.key}`)
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    if (w.storeSetFails === true) throw new Error('the store refused the write')
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  const envOn = failingEnv(on,
    name => (name === 'TMPDIR' && w.tmpdirFails === true) || (name === 'HOME' && w.startFails === 'home'),
    name => name === 'HOME' && w.startFails === 'unset')
  mock.env(envOn, { TMPDIR: `${TMP}/`, HOME: '/Users/u' })
  on('session.start', (_, e) => {
    if (w.failsBeneath === true) throw new Error('the session start failed beneath')
    return { cwd: e.cwd }
  })
  on('command.register', (_, e) => {
    if (w.registerFails === true) throw new Error('the command was not registered')
    w.registered = true
    return { value: { command: e.name } }
  })
  on('ui.log', (_, e) => {
    if (/^\d+ result\(s\) shrunk/.test(e.text)) w.gains.push(e.text)
    else w.logs.push(e.text)
    return { value: undefined }
  })
  on('ui.status', (_, e) => { w.statuses.push(e.text); return { value: undefined } })
  on('session.root', async () => {
    if (w.startFails === 'root') throw new Error('the session root is not readable')
    await passPark(w, 'root')
    return { value: '/Users/u/app' }
  })
  on('session.id', () => {
    if (w.startFails === 'id') throw new Error('the session id is not readable')
    return { value: w.sid }
  })
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => {
    if (w.usageFails === true) throw new Error('the spend is not readable')
    return { value: { startedAt: 0, context: {} as never, rateLimits: [], cost: { usd: 1.5 } } }
  })
  on('fs.list', (_, e) => {
    if (e.path === w.listFails) throw new Error(`ENOTDIR ${e.path}`)
    return { value: childrenOf(w, e.path) }
  })
  on('process.spawn', async function* (_, e) {
    if (w.spawnFails === true) throw new Error('cat did not start')
    w.spawned.push([...e.argv])
    const path = e.argv.at(-1) ?? ''
    const text = w.files.get(path)
    if (e.argv[0] === 'cat' && text !== undefined && text !== '') yield { stream: 'stdout' as const, text }
    const stop = w.unreadable.get(path)
    if (stop === undefined) return { value: { code: text === undefined ? 1 : 0, signal: null } }
    if (stop.stderr !== '') yield { stream: 'stderr' as const, text: stop.stderr }
    return { value: stop.signal === undefined ? { code: 1, signal: null } : { code: null, signal: stop.signal } }
  })
  on('process.run', (_, e) => {
    w.procs.push([...e.argv])
    if (w.gitDown === true && e.argv[0] === 'git') throw new Error('git did not finish in time')
    return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: e.argv.includes('--show-toplevel') ? '/Users/u/app\n' : '', stderr: '' } }
  })
  on('fs.exists', async (_, e) => {
    await passPark(w, `exists:${e.path}`)
    return { value: w.files.has(e.path) || [...w.files.keys()].some(k => k.startsWith(`${e.path}/`)) }
  })
  on('fs.stat', (_, e) => {
    if (w.statFails === true) throw new Error(`EACCES ${e.path}`)
    w.stats.push(e.path)
    return { value: { kind: 'file', size: w.files.get(e.path)?.length ?? 0, mtimeMs: w.mtimes.get(e.path) ?? 1, isLink: false } }
  })
  on('fs.write', (_, e) => {
    if (w.refused !== undefined && e.path.startsWith(w.refused)) throw new Error(`EACCES ${e.path}`)
    w.writes.push(e.path)
    put(w, e.path, e.text)
    return { value: undefined }
  })
  on('fs.rename', (_, e) => {
    const text = w.files.get(e.from)
    if (text === undefined) throw new Error(`ENOENT ${e.from}`)
    if (w.renameRefused === true) throw new Error(`EBUSY ${e.to}`)
    if (w.renameCut !== undefined && e.to.startsWith(w.renameCut)) return { deny: 'aborted' } as never
    w.files.delete(e.from)
    put(w, e.to, text)
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    const fails = w.removeFails.get(e.path)
    if (fails === 'gone') w.files.delete(e.path)
    if (fails !== undefined || !w.files.has(e.path)) throw new Error(`ENOENT ${e.path}`)
    w.files.delete(e.path)
    return { value: undefined }
  })
  on('fs.read', async (_, e) => {
    await passPark(w, `read:${e.path}`)
    const text = w.files.get(e.path)
    if (text === undefined || w.readFails.has(e.path)) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('tool.check', (_, e) => {
    if (w.checkFails === true) throw new Error('the permission check did not answer')
    const command = (e.input as { command: string }).command
    w.checks.push(command)
    return { decision: w.decisions[command] ?? 'allow' }
  })
  on('classic.SessionStart', () => {
    if (w.failsBeneath === true) throw new Error('the session start failed beneath')
    return {}
  })
  // A non-zero exit is an error result whose text is `Exit code N` and the output, as the engine answers.
  on('tool.call', { tool: 'Bash' }, async (_, e) => {
    w.ran.push(e.command)
    await passPark(w, `run:${e.command}`)
    if (w.failsBeneath === true) throw new Error('the command failed beneath')
    if (w.malformed === true) return { result: { stdout: null, stderr: 'warning: noise', interrupted: false }, text: 'warning: noise' } as never
    if (w.stopped === true) return stoppedAnswer(w.stdout) as never
    if (w.exitCode !== 0) {
      const text = `Exit code ${w.exitCode}\n${w.stdout}`
      return { result: `Error: ${text}`, text, isError: true } as never
    }
    const result = { stdout: w.stdout, stderr: w.stderr, interrupted: false, ...(w.persisted === undefined ? {} : { persistedOutputPath: w.persisted }) }
    return { result, text: w.stdout } as never
  })
  return w
}

/** The interrupt line Claude Code puts under the exit code of a run the person stopped (measured live). */
const STOP_LINE = '[Request interrupted by user for tool use]'

/** The engine's answer for a run the person stopped with Escape: exit 137, its interrupt line, then what arrived. */
function stoppedAnswer(arrived: string): { result: string; text: string; isError: true } {
  const text = `Exit code 137\n${STOP_LINE}${arrived === '' ? '' : `\n${arrived}`}`
  return { result: `Error: ${text}`, text, isError: true }
}

/** The entries right under a directory of the world's files: a file, or a directory holding more. */
function childrenOf(w: World, dir: string): { name: string; kind: 'file' | 'dir'; size: number; mtimeMs: number; isLink: boolean }[] {
  const names = new Map<string, 'file' | 'dir'>()
  for (const k of w.files.keys()) {
    if (!k.startsWith(`${dir}/`)) continue
    const rest = k.slice(dir.length + 1)
    names.set(rest.split('/')[0] ?? rest, rest.includes('/') ? 'dir' : 'file')
  }
  return [...names].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: w.mtimes.get(`${dir}/${name}`) ?? 1, isLink: false }))
}

/** Keeps the next call at `at` waiting until the test releases it; `reached` settles once a hook is held there. */
function park(w: World, at: string): { reached: Promise<void>; release: () => void } {
  let arrive = (): void => undefined
  let release = (): void => undefined
  const reached = new Promise<void>(r => { arrive = r })
  const gate = new Promise<void>(r => { release = r })
  w.park = { at, arrive, gate }
  return { reached, release }
}

/** Holds a call at the parked point once; every other call passes at once. */
async function passPark(w: World, at: string): Promise<void> {
  const p = w.park
  if (p === undefined || p.at !== at) return
  w.park = undefined
  p.arrive()
  await p.gate
}

/** What a command answered, or the error it failed with, so a test can release a held call before it asserts. */
const outcomeOf = ($: Engine, args: string): Promise<unknown> => $.command.run(run(args)).then(r => r.text, (err: unknown) => err)

/** Writes a file as the person would, moving its modification time on. */
function put(w: World, path: string, text: string): void {
  w.files.set(path, text)
  w.mtimes.set(path, (w.mtimes.get(path) ?? 1) + 1)
}

const GAIN_DIR = '/Users/u/.claude/bash-diet/gain'
const PROJECT_RULES = '/Users/u/app/.bash-diet/filters.json'
const GLOBAL_RULES = '/Users/u/.claude/bash-diet/filters.json'
const PROJECTS = '/Users/u/.claude/projects'

/** The start values the engine may fail to read, with the event each failure is reported by. */
/** Each start value that cannot be read, what the test title calls it, and the reason the line gives. */
const UNREAD_AT_START = [
  ['root', 'the session root', 'no implementation for session.root'],
  ['id', 'the session id', 'no implementation for session.id'],
  ['home', 'HOME', 'no implementation for env.get'],
  ['unset', 'an unset HOME', 'neither CLAUDE_CONFIG_DIR nor HOME is set'],
] as const

/** The line a session start writes while the project root, HOME or the session id cannot be read. */
const UNREAD_LINE = 'the project, HOME or session id was not read, so only the built-in filters run and no saving is recorded'

/** A rule file that keeps only the lines holding `keep` from the output of commands starting with `pattern`. */
const ruleFile = (pattern: string, keep: string) => JSON.stringify({ filters: { mine: { match_command: pattern, keep_lines_matching: [keep] } } })

const run = (args: string): CommandRunInput => ({
  command: 'bash-diet', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const bash = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command })

const started = ($: Engine) => $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u/app' })

const stdoutOf = (r: { result?: unknown }) => (r.result as { stdout: string }).stdout

/** What a rule that dropped lines kept: the result must end with the line naming the full output, which is taken off. */
function keptOf(r: { result?: unknown }): string {
  const line = new RegExp(`\\n\\[full output: ${DIR}/[0-9a-f]{12}\\.log\\]$`)
  expect(stdoutOf(r)).toMatch(line)
  return stdoutOf(r).replace(line, '')
}

/** The files under a directory, with their content, so a test can tell that nothing there changed. */
const filesUnder = (w: World, dir: string): Map<string, string> => new Map([...w.files].filter(([k]) => k.startsWith(`${dir}/`)))

/** Where the person's Escape can cut a call after its command ended, and how the world cuts there. */
const STOP_POINTS: readonly (readonly [string, (w: World, bar: Bar) => void])[] = [
  ['the full output', w => { w.renameCut = DIR }],
  ['the saving', w => { w.renameCut = GAIN_DIR }],
  ['the drawn saving', (_, bar) => { bar.cut = true }],
]

/** A run whose output a filter shrinks: how it is run, two outputs that differ, and the engine's answer to it. */
type StoppedRun = {
  name: string
  command: string
  exitCode: number
  rules?: string
  first: string
  second: string
  keepsFile: boolean
  answer: (stdout: string) => unknown
}

const STOPPED_RUNS: readonly StoppedRun[] = [
  {
    name: 'a failed run',
    command: './build.sh',
    exitCode: 2,
    first: `${'x'.repeat(600)}\n${'again\n'.repeat(30)}`,
    second: `${'y'.repeat(600)}\n${'again\n'.repeat(30)}`,
    keepsFile: true,
    answer: stdout => ({ result: `Error: Exit code 2\n${stdout}`, text: `Exit code 2\n${stdout}`, isError: true }),
  },
  {
    name: 'a run that ended well',
    command: 'mytool',
    exitCode: 0,
    rules: JSON.stringify({ filters: { cut: { match_command: '^mytool', truncate_lines_at: 100 } } }),
    first: `${'a'.repeat(400)}\nok\n`,
    second: `${'b'.repeat(400)}\nok\n`,
    keepsFile: true,
    answer: stdout => ({ result: { stdout, stderr: '', interrupted: false }, text: stdout }),
  },
]

/** Output the generic cleanup shrinks: escapes and a repeated line. */
const NOISY = `\u001b[32mstep\u001b[0m\n${'retrying\n'.repeat(40)}done\n`

describe('bash-diet', () => {
  test('an unknown command is cleaned up and the gain is shown', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    const r = await bash($, './build.sh')
    expect(stdoutOf(r)).toBe('step\nretrying (×40)\ndone')
    expect(w.gains.at(-1)).toMatch(/^1 result\(s\) shrunk · \d+ → \d+ chars \(−\d+%\) · ~\d+ tokens estimated$/)
    expect((await $.command.run(run(''))).text).toMatch(/^on · 1 result\(s\) shrunk/)
    expect(w.logs).toEqual([])
    expect(w.registered).toBe(true)
  })

  test('a git that does not finish at session start leaves the command registered and the filter working', async ($, on) => {
    const w = world(on)
    w.gitDown = true
    await started($)
    expect(w.registered).toBe(true)
    w.stdout = NOISY
    expect(stdoutOf(await bash($, './build.sh'))).toBe('step\nretrying (×40)\ndone')
  })

  test('output a filter cannot shrink comes back as it was', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = 'a\nb\n'
    const r = await bash($, './build.sh')
    expect(stdoutOf(r)).toBe('a\nb\n')
    expect((await $.command.run(run(''))).text).toBe('on · no Bash result shrunk yet')
  })

  test('the lines of a file read with cat or sed reach the model as they are', async ($, on) => {
    const w = world(on)
    await started($)
    // Repeated rows and blank lines are the file's own content; the cleanup would fold them.
    w.stdout = `id,name\n${'1,a\n'.repeat(40)}\n\n\nend\n`
    expect(stdoutOf(await bash($, 'cat data.csv'))).toBe(w.stdout)
    expect(stdoutOf(await bash($, 'sed -n 1,60p data.csv'))).toBe(w.stdout)
    expect((await $.command.run(run(''))).text).toBe('on · no Bash result shrunk yet')
  })

  test('the raw variable, an opaque command, off and an exclude leave the output alone', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    expect(stdoutOf(await bash($, 'BASH_DIET_RAW=1 ./build.sh'))).toBe(NOISY)
    expect(stdoutOf(await bash($, 'echo $(./build.sh)'))).toBe(NOISY)
    expect((await $.command.run(run('exclude ./build.sh'))).text).toBe('excluded: ./build.sh runs unfiltered')
    expect(stdoutOf(await bash($, './build.sh --all'))).toBe(NOISY)
    expect((await $.command.run(run('excludes'))).text).toBe('./build.sh')
    expect((await $.command.run(run('include ./build.sh'))).text).toBe('included: ./build.sh is filtered again')
    expect((await $.command.run(run('off'))).text).toBe('off: Bash results reach the model as they are')
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    expect((await $.command.run(run('exclude ^('))).text).toContain('not a valid regex')
    expect((await $.command.run(run('what'))).text).toContain('expects nothing')
  })

  test('a setting another window stored applies here at the next Bash call, and a change here keeps what it stored', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    // Every window shares the store: another one excluded the script, and this one never ran the command.
    w.store.set('excludes', ['./build.sh'])
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    expect(stdoutOf(await bash($, './other.sh'))).toBe('step\nretrying (×40)\ndone')
    // An exclude made here joins the stored list instead of writing this session's older copy over it.
    await $.command.run(run('exclude ./deploy.sh'))
    expect(w.store.get('excludes')).toEqual(['./build.sh', './deploy.sh'])
    // The same for trust: another project's trusted file stays trusted after this one is trusted.
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'ok'))
    w.store.set('trusted', { '/Users/u/other/.bash-diet/filters.json': 'sha256-of-other' })
    await $.command.run(run('trust'))
    expect(Object.keys(w.store.get('trusted') as object).sort()).toEqual(['/Users/u/app/.bash-diet/filters.json', '/Users/u/other/.bash-diet/filters.json'])
    w.store.set('enabled', false)
    expect(stdoutOf(await bash($, './other.sh'))).toBe(NOISY)
    expect((await $.command.run(run(''))).text).toMatch(/^off/)
  })

  // The store is hostile input: another window or a hand edit can leave a regex there that does not compile.
  // It must not turn the filter off for every command, and include must be able to take it back.
  test('a stored exclude that does not compile leaves the filter on, and include takes it back', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    w.store.set('excludes', ['^(', './build.sh'])
    expect(stdoutOf(await bash($, './other.sh'))).toBe('step\nretrying (×40)\ndone')
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    expect((await $.command.run(run('include ^)'))).text).toContain('not a valid regex')
    expect(w.store.get('excludes')).toEqual(['^(', './build.sh'])
    expect((await $.command.run(run('exclude ^)'))).text).toContain('not a valid regex')
    expect(w.store.get('excludes')).toEqual(['^(', './build.sh'])
    expect((await $.command.run(run('include ./other.sh'))).text).toBe('./other.sh is not excluded')
    expect(w.store.get('excludes')).toEqual(['^(', './build.sh'])
    expect((await $.command.run(run('include ^('))).text).toBe('included: ^( is filtered again')
    expect(w.store.get('excludes')).toEqual(['./build.sh'])
  })

  test('include takes back a stored entry whose words another window spaced apart with spaces or a tab', async ($, on) => {
    const w = world(on); await started($)
    w.store.set('excludes', ['npm  test', 'cargo\tbuild', './build.sh'])
    expect((await $.command.run(run('include npm test'))).text).toBe('included: npm test is filtered again')
    expect(w.store.get('excludes')).toEqual(['cargo\tbuild', './build.sh'])
    expect((await $.command.run(run('include cargo build'))).text).toBe('included: cargo build is filtered again')
    expect(w.store.get('excludes')).toEqual(['./build.sh'])
    w.store.set('excludes', ['npm  test', 'npm test', './build.sh'])
    expect((await $.command.run(run('include npm test'))).text).toBe('included: npm test is filtered again')
    expect(w.store.get('excludes')).toEqual(['./build.sh'])
  })

  // The README: the full-output directory keeps files for 30 days, the saving records for 90 days.
  test('a session start prunes full outputs past 30 days and saving records past 90 days, with no rm process', async ($, on) => {
    const w = world(on)
    const day = 24 * 60 * 60 * 1000
    const aged = (path: string, age: number): void => { put(w, path, 'x'); w.mtimes.set(path, w.clock.now() - age) }
    aged(`${DIR}/old.log`, 31 * day)
    aged(`${DIR}/new.log`, 60_000)
    put(w, `${GAIN_DIR}/2026-06-01-s0.jsonl`, '')
    put(w, `${GAIN_DIR}/2026-09-20-s0.jsonl`, '')
    // A window killed between the write and the rename leaves its temporary file; it ages out like the rest.
    aged(`${DIR}/old.log.u1.tmp`, 31 * day)
    put(w, `${GAIN_DIR}/2026-06-01-s0.jsonl.u2.tmp`, '')
    put(w, `${GAIN_DIR}/2026-09-20-s0.jsonl.u3.tmp`, '')
    await started($)
    expect([...w.files.keys()].filter(k => k.startsWith(DIR) || k.startsWith(GAIN_DIR)).sort()).toEqual([`${GAIN_DIR}/2026-09-20-s0.jsonl`, `${GAIN_DIR}/2026-09-20-s0.jsonl.u3.tmp`, `${DIR}/new.log`])
    expect(w.procs.filter(a => a[0] === 'rm')).toEqual([])
    expect(w.logs).toEqual([])
    // The listing carries each file's time, so no file is looked up again.
    expect(w.stats.filter(p => p.startsWith(DIR))).toEqual([])
  })

  // Two windows prune the same directories at their start: a file the other one removed first is no failure.
  test('a file another window pruned first is no failure, and one that cannot be removed is reported', async ($, on) => {
    const w = world(on)
    put(w, `${GAIN_DIR}/2026-06-01-s0.jsonl`, '')
    put(w, `${GAIN_DIR}/2026-06-02-s0.jsonl`, '')
    w.removeFails.set(`${GAIN_DIR}/2026-06-01-s0.jsonl`, 'gone')
    await started($)
    expect(w.files.has(`${GAIN_DIR}/2026-06-02-s0.jsonl`)).toBe(false)
    expect(w.logs).toEqual([])
    put(w, `${GAIN_DIR}/2026-06-03-s0.jsonl`, '')
    w.removeFails.set(`${GAIN_DIR}/2026-06-03-s0.jsonl`, 'stuck')
    await started($)
    expect(w.files.has(`${GAIN_DIR}/2026-06-03-s0.jsonl`)).toBe(true)
    // A world hook that throws reaches the mod as `no implementation for fs.remove`, not as its message.
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toMatch(/^old saving records were not pruned: no implementation for fs\.remove/)
  })

  test('a failed run stays an error with its exit code, and its full output is kept in a file', async ($, on) => {
    const w = world(on)
    await started($)
    w.exitCode = 2
    w.stdout = `${'x'.repeat(600)}\n${'again\n'.repeat(30)}`
    const r = await bash($, './build.sh')
    expect(r.deny).toMatch(new RegExp(`^Exit code 2\\n${'x'.repeat(600)}\\nagain \\(×30\\)\\n\\[full output: ${DIR}/[0-9a-f]{12}\\.log\\]$`))
    const path = /\[full output: (.+)\]/.exec(r.deny ?? '')?.[1] ?? ''
    expect(w.files.get(path)).toBe(w.stdout)
    // A file write makes its own directories, so no process runs for them.
    expect([...w.files.keys()].some(k => k.startsWith('/Users/u/.claude/bash-diet/gain/'))).toBe(true)
    expect(w.procs.filter(a => a[0] === 'mkdir')).toEqual([])
    // Another window reads these files: each is written under a temporary name and renamed over its own.
    expect(w.writes.filter(p => !p.endsWith('.tmp'))).toEqual([])
    expect([...w.files.keys()].filter(k => k.endsWith('.tmp'))).toEqual([])
  })

  // Each step keeps its own last line, so two steps that fail in the same call do not write each other's
  // line again at every call.
  test('two steps that fail in every call write one line each', async ($, on) => {
    const w = world(on)
    await started($)
    w.exitCode = 2
    w.stdout = `${'x'.repeat(600)}\n${'again\n'.repeat(30)}`
    w.refused = '/Users/u/'
    await bash($, './build.sh')
    await bash($, './build.sh')
    expect(w.logs).toEqual([
      expect.stringMatching(/^the full output was not kept: no implementation for /),
      expect.stringMatching(/^the saving was not recorded: no implementation for /),
    ])
  })

  // A run the person stopped is one the filter must not touch: the engine already threw the call away, so a
  // filtered text, a kept file or a counted saving would serve nobody, and the writes the stop cuts would
  // leave red lines and temporary files behind.
  test('a run the person stopped comes back as the engine answered, and nothing is written, counted or logged', async ($, on) => {
    const w = world(on)
    await started($)
    const writes = [...w.writes]
    const files = [...w.files.keys()]
    const gains = [...w.gains]
    w.stopped = true
    w.stdout = `${'x'.repeat(600)}\n${'again\n'.repeat(30)}`
    const r = await bash($, './build.sh')
    expect(r.deny).toBe(undefined)
    expect(r.isError).toBe(true)
    expect(r.text).toBe(stoppedAnswer(w.stdout).text)
    expect(w.writes).toEqual(writes)
    expect([...w.files.keys()]).toEqual(files)
    expect(w.gains).toEqual(gains)
    expect(w.logs).toEqual([])
    // The next run is filtered and counted as before.
    w.stopped = undefined
    w.exitCode = 2
    expect((await bash($, './build.sh')).deny).toMatch(/\nagain \(×30\)\n/)
    expect([...w.files.keys()].some(k => k.startsWith(GAIN_DIR))).toBe(true)
  })

  test('a run the person stopped before it printed anything comes back as the engine answered', async ($, on) => {
    const w = world(on)
    await started($)
    const writes = [...w.writes]
    w.stopped = true
    w.stdout = ''
    const r = await bash($, 'git log')
    expect(w.ran).toEqual(['git log -10'])
    expect(r.deny).toBe(undefined)
    expect(r.text).toBe(`Exit code 137\n${STOP_LINE}`)
    expect((r as { context?: readonly string[] }).context).toBe(undefined)
    expect(w.writes).toEqual(writes)
    expect(w.logs).toEqual([])
  })

  // A stop can also land after the command ended, while the mod writes the full output, the saving or its
  // drawn line: the engine throws the call away and hands the model its own refusal, so the filtered text
  // reaches nobody. What the call already changed is taken back, exactly its own share: the counts and the
  // drawn line of the call before stay, and the next call is counted as the second.
  for (const [where, cut] of STOP_POINTS) {
    for (const run of STOPPED_RUNS) {
      if (where === 'the full output' && !run.keepsFile) continue
      withSidebar(`a stop that cuts ${where} of ${run.name} takes back what the call changed`, async ($, on) => {
        const w = world(on)
        const bar: Bar = { open: true, sections: [] }
        seatSidebar(on, bar)
        if (run.rules !== undefined) put(w, GLOBAL_RULES, run.rules)
        await started($)
        w.exitCode = run.exitCode
        w.stdout = run.first
        await bash($, run.command)
        const kept = filesUnder(w, TMP)
        const gain = filesUnder(w, GAIN_DIR)
        const drawn = bar.sections.at(-1)
        expect(drawn?.lines[0]).toMatch(/^1 result\(s\) shrunk/)
        w.stdout = run.second
        cut(w, bar)
        const r = await bash($, run.command)
        expect(r).toEqual(run.answer(run.second))
        expect(w.logs).toEqual([])
        expect(filesUnder(w, TMP)).toEqual(kept)
        expect(filesUnder(w, GAIN_DIR)).toEqual(gain)
        expect(bar.sections.at(-1)).toEqual(drawn)
        w.renameCut = undefined
        await bash($, run.command)
        expect(bar.sections.at(-1)?.lines[0]).toMatch(/^2 result\(s\) shrunk/)
        expect([...filesUnder(w, GAIN_DIR).values()].join('').trim().split('\n')).toHaveLength(2)
      })
    }
  }

  // The first counted call of the day made the day file: taking it back leaves no file of that day.
  withSidebar('a stop that cuts the first saving of the day leaves no saving file', async ($, on) => {
    const w = world(on)
    seatSidebar(on, { open: true, sections: [] })
    await started($)
    w.exitCode = 2
    w.stdout = `${'x'.repeat(600)}\n${'again\n'.repeat(30)}`
    const files = filesUnder(w, TMP)
    w.renameCut = GAIN_DIR
    await bash($, './build.sh')
    expect(filesUnder(w, GAIN_DIR)).toEqual(new Map())
    expect(filesUnder(w, TMP)).toEqual(files)
    expect(w.logs).toEqual([])
  })

  // An earlier call with the same command and output points at the same full-output file, and the engine's
  // own file belongs to the engine: a stopped call removes neither.
  withSidebar('a stop keeps a full-output file an earlier call kept, and the engine kept', async ($, on) => {
    const w = world(on)
    seatSidebar(on, { open: true, sections: [] })
    await started($)
    w.exitCode = 2
    w.stdout = `${'x'.repeat(600)}\n${'again\n'.repeat(30)}`
    await bash($, './build.sh')
    const kept = filesUnder(w, DIR)
    expect(kept.size).toBe(1)
    w.renameCut = GAIN_DIR
    await bash($, './build.sh')
    expect(filesUnder(w, DIR)).toEqual(kept)
    w.exitCode = 0
    const full = `head\n${'same\n'.repeat(5000)}tail\n`
    w.files.set('/Users/u/.claude/out.txt', full)
    w.stdout = full.slice(0, 300)
    w.persisted = '/Users/u/.claude/out.txt'
    await bash($, './build.sh')
    expect(w.files.get('/Users/u/.claude/out.txt')).toBe(full)
    expect(w.logs).toEqual([])
  })

  // The stop is read only as the line right under the exit code: a failed command can print the same text
  // itself, as a search through a transcript does, and its output is filtered as any other.
  test('a failed run that prints the interrupt line on a later line is still filtered', async ($, on) => {
    const w = world(on)
    await started($)
    w.exitCode = 1
    w.stdout = `${'x'.repeat(600)}\n${STOP_LINE}\n${'again\n'.repeat(30)}`
    const r = await bash($, 'rg -n interrupted transcript.jsonl')
    expect(r.deny).toMatch(new RegExp(`^Exit code 1\\nx{600}\\n\\[Request interrupted by user for tool use\\]\\nagain \\(×30\\)\\n`))
  })

  // The line naming the full output file is part of what the model reads, so the saving is measured with
  // it: a small cut it eats up changes the output for no gain, and the file it would name is not written.
  test('a cut whose full-output line eats the saving leaves the output as it is, and keeps no file', async ($, on) => {
    const w = world(on)
    put(w, GLOBAL_RULES, JSON.stringify({ filters: { cut: { match_command: '^mytool', truncate_lines_at: 100 } } }))
    await started($)
    w.stdout = `${'a'.repeat(150)}\nok\n`
    expect(stdoutOf(await bash($, 'mytool'))).toBe(w.stdout)
    expect([...w.files.keys()].filter(k => k.startsWith(DIR))).toEqual([])
    w.stdout = `${'a'.repeat(400)}\nok\n`
    expect(stdoutOf(await bash($, 'mytool'))).toMatch(new RegExp(`^a{99}…\\nok\\n\\[full output: ${DIR}/[0-9a-f]{12}\\.log\\]$`))
  })

  test('a failed run the engine cut at 10000 characters says the middle is lost, and names the file of what arrived', async ($, on) => {
    const w = world(on)
    await started($)
    w.exitCode = 1
    w.stdout = `${'again\n'.repeat(900)}\n... [9554 characters truncated] ...\n\n${'again\n'.repeat(700)}FAIL\n`
    const r = await bash($, './build.sh')
    expect(r.deny).toMatch(new RegExp(`\\n\\[output cut by Claude Code at 10000 characters; the middle is lost: ${DIR}/[0-9a-f]{12}\\.log\\]$`))
    expect(r.deny).not.toContain('[full output:')
  })

  test('a result the engine cut is read whole from its file, and that file is the one named', async ($, on) => {
    const w = world(on)
    await started($)
    const full = `head\n${'same\n'.repeat(5000)}tail\n`
    w.files.set('/Users/u/.claude/out.txt', full)
    w.stdout = full.slice(0, 300)
    w.persisted = '/Users/u/.claude/out.txt'
    const r = await bash($, './build.sh')
    expect(stdoutOf(r)).toBe('head\nsame (×5000)\ntail')
    expect((r.result as Record<string, unknown>).persistedOutputPath).toBe(undefined)
    expect([...w.files.keys()].filter(k => k.startsWith(DIR))).toEqual([])
  })

  test('a masked env stands whatever it saves, and keeps no file of the values it masked', async ($, on) => {
    const w = world(on)
    await started($)
    // Masking saves 8 characters here, under the least a filter must save; the masked text still stands.
    w.stdout = 'A=1\nGEMINI_API_KEY=AIzaSyExample\n'
    expect(stdoutOf(await bash($, 'env'))).toBe('A=1\nGEMINI_API_KEY=***')
    expect([...w.files.keys()].filter(k => k.startsWith(DIR))).toEqual([])
  })

  test('a result the engine kept in a file stays its preview when the filtered text is not shorter than it', async ($, on) => {
    const w = world(on)
    await started($)
    // The cleanup drops the colour codes, so the filter shrinks the file, yet leaves far more than the preview.
    const full = Array.from({ length: 3000 }, (_, i) => `\u001b[32mrow ${i}\u001b[0m`).join('\n')
    w.files.set('/Users/u/.claude/out.txt', full)
    w.stdout = '<persisted-output>\nOutput too large. Full output saved to: /Users/u/.claude/out.txt\n\nPreview (first 2KB):\nrow 0\n...\n</persisted-output>'
    w.persisted = '/Users/u/.claude/out.txt'
    const r = await bash($, './build.sh')
    expect(stdoutOf(r)).toBe(w.stdout)
    expect((r.result as Record<string, unknown>).persistedOutputPath).toBe('/Users/u/.claude/out.txt')
    expect((await $.command.run(run(''))).text).toBe('on · no Bash result shrunk yet')
  })

  test('a project rule runs only while its file is trusted, and a change takes the trust back', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'ok'))
    // Each kind of line is long enough that keeping one kind saves more than the least a filter must save.
    const [n1, o1, n2, o2] = ['noise 1', 'ok one', 'noise 2', 'ok two'].map(l => `${l} ${'.'.repeat(40)}`)
    w.stdout = `${n1}\n${o1}\n${n2}\n${o2}\n`
    expect(stdoutOf(await bash($, './build.sh'))).toBe(w.stdout)
    expect(w.logs).toEqual(['.bash-diet/filters.json: 1 filter rule(s) are not trusted and do not run; /bash-diet trust runs them'])
    expect((await $.command.run(run('trust'))).text).toMatch(/^trusted: 1 rule\(s\) of \.bash-diet\/filters\.json run until the file changes \(sha256 [0-9a-f]{12}\)$/)
    expect(keptOf(await bash($, './build.sh'))).toBe(`${o1}\n${o2}`)
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'noise'))
    expect(stdoutOf(await bash($, './build.sh'))).toBe(w.stdout)
    expect(w.logs).toHaveLength(2)
    await $.command.run(run('trust'))
    expect(keptOf(await bash($, './build.sh'))).toBe(`${n1}\n${n2}`)
    expect((await $.command.run(run('untrust'))).text).toBe('untrusted: .bash-diet/filters.json does not run')
    expect(stdoutOf(await bash($, './build.sh'))).toBe(w.stdout)
  })

  test('a global rule runs untrusted and comes before the mod\'s own filter; a broken file says why', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, GLOBAL_RULES, ruleFile('^git status', 'modified'))
    const untracked = Array.from({ length: 9 }, (_, i) => `\tnotes-${i}.txt`).join('\n')
    w.stdout = `On branch main\nChanges not staged for commit:\n\tmodified:   a.ts\n\tmodified:   b.ts\n\nUntracked files:\n${untracked}\n`
    expect(keptOf(await bash($, 'git status'))).toBe('\tmodified:   a.ts\n\tmodified:   b.ts')
    expect((await $.command.run(run('filters'))).text).toMatch(/^project: \.bash-diet\/filters\.json \(none\)\nglobal: ~\/\.claude\/bash-diet\/filters\.json: mine\nbuilt-in: cc, cmake-build, /)
    put(w, GLOBAL_RULES, '{ "filters": { "bad": { "match_command": "^x", "max_lines": -1, "colour": true } } }')
    await bash($, 'git status')
    expect(w.logs).toEqual(['~/.claude/bash-diet/filters.json: bad: max_lines expects a whole number above 0; bad: unknown field colour'])
    expect((await $.command.run(run('trust'))).text).toBe('there is no .bash-diet/filters.json in this repository')
  })

  // The file of a cloned repository is read before anybody trusted it.
  test('an untrusted rule file full of mistakes writes one short line with no escape sequence', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, PROJECT_RULES, JSON.stringify({ filters: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`r${i}\u001b[2J\n`, { colour: true }])) }))
    await bash($, 'git status')
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).not.toMatch(/\p{Cc}/u)
    expect(w.logs[0]?.length).toBeLessThan(1100)
  })

  test('each shrunk result is recorded in the day\'s file, and gain and cost report over the records', async ($, on) => {
    const w = world(on)
    await started($)
    const GAIN = '/Users/u/.claude/bash-diet/gain'
    put(w, `${GAIN}/2026-09-24-s0.jsonl`, `${JSON.stringify({ at: new Date(2026, 8, 24, 9).getTime(), project: 'lib', family: 'cargo test', raw: 40_000, shown: 400 })}\nnot a record\n`)
    w.stdout = NOISY
    await bash($, './build.sh')
    const day = JSON.parse(w.files.get(`${GAIN}/2026-09-25-s1.jsonl`) ?? '{}') as Record<string, unknown>
    expect(day).toEqual({ at: w.clock.now(), project: 'app', family: 'other', raw: NOISY.length, shown: 'step\nretrying (×40)\ndone'.length })
    const summary = (await $.command.run(run('gain'))).text
    expect(summary).toMatch(/^since 2026-09-24: 2 results · [\d.]+k → \d+ chars \(−\d+%\) · ~[\d.]+k tokens estimated\ntop commands:\n  cargo test  1 result · 40k → 400 chars \(−99%\) · ~9\.9k tokens estimated\n  other       1 result/)
    expect(summary).toMatch(/\(1 unreadable line\(s\) in \/Users\/u\/\.claude\/bash-diet\/gain left out\)$/)
    expect((await $.command.run(run('gain project'))).text).toMatch(/^lib  1 result · 40k → 400 chars \(−99%\) · ~9\.9k tokens estimated\napp  1 result/)
    expect(((await $.command.run(run('gain history'))).text ?? '').split('\n')[0] ?? '').toMatch(/^09-25 14:30  other  \d+ → \d+ chars \(−\d+%\)  app$/)
    expect((await $.command.run(run('gain weekly'))).text).toBe('gain expects nothing, project, daily, graph or history')
    expect((await $.command.run(run('cost'))).text).toMatch(/^this session \(claude-opus-5-5\): \$1\.50 so far\n~\d+ tokens kept out of the context: \$0\.\d{4} saved on the cache write/)
  })

  test('a module loaded again keeps the session\'s earlier records and goes on counting from them', async ($, on) => {
    const w = world(on)
    const file = '/Users/u/.claude/bash-diet/gain/2026-09-25-s1.jsonl'
    const before = JSON.stringify({ at: w.clock.now() - 60_000, project: 'app', family: 'git status', raw: 400, shown: 100 })
    put(w, file, before)
    await started($)
    expect((await $.command.run(run(''))).text).toBe('on · 1 result(s) shrunk · 400 → 100 chars (−75%) · ~75 tokens estimated')
    w.stdout = NOISY
    await bash($, './build.sh')
    expect((w.files.get(file) ?? '').split('\n')).toEqual([before, expect.stringContaining('"family":"other"')])
    expect((await $.command.run(run(''))).text).toMatch(/^on · 2 result\(s\) shrunk/)
    expect(w.logs).toEqual([])
  })

  test('discover and learn read this project\'s transcripts, and learn write leaves a rules file', async ($, on) => {
    const w = world(on)
    await started($)
    const dir = '/Users/u/.claude/projects/-Users-u-app'
    const now = w.clock.now()
    put(w, `${dir}/s1.jsonl`, '')
    w.mtimes.set(`${dir}/s1.jsonl`, now)
    put(w, `${dir}/s0.jsonl`, [
      ...callRows('a', 'git log --onelin -5', 'Exit code 128\nfatal: unrecognized argument: --onelin', true),
      ...callRows('b', 'git log --oneline -5', 'abc fix'),
      ...callRows('c', 'node -e 1', 'x'.repeat(400)),
    ].join('\n'))
    w.mtimes.set(`${dir}/s0.jsonl`, now - 60_000)
    put(w, '/Users/u/.claude/projects/-Users-u-other/s9.jsonl', callRows('d', 'ls', 'a').join('\n'))
    w.mtimes.set('/Users/u/.claude/projects/-Users-u-other/s9.jsonl', now)
    put(w, '/Users/u/.claude/projects/-Users-u-old/s8.jsonl', callRows('e', 'make', 'a').join('\n'))
    w.mtimes.set('/Users/u/.claude/projects/-Users-u-old/s8.jsonl', now - 31 * 24 * 60 * 60 * 1000)
    expect((await $.command.run(run('discover'))).text).toMatch(/^3 Bash calls in 2 session\(s\) of the last 30 days; .*\nno filter reads these .*\n  node  1 call  ~100 tokens/)
    expect((await $.command.run(run('learn'))).text).toBe('1 corrected command(s) in 2 session(s) of the last 30 days:\n- `git log --onelin -5` failed (unknown flag); `git log --oneline -5` worked.')
    expect((await $.command.run(run('learn write'))).text).toBe('wrote 1 correction(s) to .claude/rules/cli-corrections.md')
    expect(w.files.get('/Users/u/app/.claude/rules/cli-corrections.md')).toContain('`git log --oneline -5` worked.')
    expect(w.procs.filter(a => a[0] === 'mkdir')).toEqual([])
    expect(w.stats.filter(p => p.includes('/.claude/projects/'))).toEqual([])
    expect(w.writes.filter(p => p.includes('/.claude/rules/') && !p.endsWith('.tmp'))).toEqual([])
    // A refused write answers in the command's own reply and leaves the earlier file as it was.
    const before = w.files.get('/Users/u/app/.claude/rules/cli-corrections.md')
    w.refused = '/Users/u/app/.claude/rules/'
    expect((await $.command.run(run('learn write'))).text).toMatch(/^\/Users\/u\/app\/\.claude\/rules\/cli-corrections\.md was not written: no implementation for /)
    expect(w.files.get('/Users/u/app/.claude/rules/cli-corrections.md')).toBe(before)
    // A rename that fails after the write leaves the earlier file as it was, and takes its temporary file away.
    w.refused = undefined
    w.renameRefused = true
    expect((await $.command.run(run('learn write'))).text).toMatch(/^\/Users\/u\/app\/\.claude\/rules\/cli-corrections\.md was not written: no implementation for /)
    expect(w.files.get('/Users/u/app/.claude/rules/cli-corrections.md')).toBe(before)
    expect([...w.files.keys()].filter(k => k.endsWith('.tmp'))).toEqual([])
    expect((await $.command.run(run('learn 0'))).text).toBe('learn expects a number of days from 1 to 365')
  })

  // The terminal draws one log entry per line and cuts it at 2,000 characters, so a report sent as one
  // entry reaches the person as a single cut line with its line breaks drawn as other characters.
  test('discover all reads every project after the command answers, and reports one log entry per line', async ($, on) => {
    const w = world(on)
    await started($)
    const now = w.clock.now()
    const at = (path: string, rows: string[], age: number): void => { put(w, path, rows.join('\n')); w.mtimes.set(path, now - age) }
    at('/Users/u/.claude/projects/-Users-u-app/s0.jsonl', [...callRows('a', 'node -e 1', 'x'.repeat(400)), ...callRows('b', 'git status', 'On branch main')], 60_000)
    at('/Users/u/.claude/projects/-Users-u-other/s9.jsonl', callRows('d', 'node -e 2', 'y'.repeat(400)), 0)
    at('/Users/u/.claude/projects/-Users-u-old/s8.jsonl', callRows('e', 'make', 'a'), 31 * 24 * 60 * 60 * 1000)
    expect((await $.command.run(run('discover all'))).text).toBe('reading 2 transcript(s) of every project from the last 30 days; the report follows in the log')
    await $.command.run(run(''))
    expect(w.logs).toEqual([])
    await w.clock.settle()
    expect(w.logs[0]).toMatch(/^3 Bash calls in 2 session\(s\) of the last 30 days; the model read ~\d+ tokens of their output$/)
    expect(w.logs).toContain('  node  2 calls  ~200 tokens')
    expect(w.logs.filter(l => l.includes('\n'))).toEqual([])
  })

  // The command's answer promises the report in the log, so each run the person starts ends with a line
  // there, also when the same failure ends it again.
  test('discover all that fails writes its line at every run', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, '/Users/u/.claude/projects/-Users-u-app/s0.jsonl', callRows('a', 'node -e 1', 'x').join('\n'))
    w.mtimes.set('/Users/u/.claude/projects/-Users-u-app/s0.jsonl', w.clock.now())
    w.spawnFails = true
    for (let run_ = 0; run_ < 2; run_++) {
      expect((await $.command.run(run('discover all'))).text).toBe('reading 1 transcript(s) of every project from the last 30 days; the report follows in the log')
      await w.clock.settle()
    }
    expect(w.logs).toEqual([
      expect.stringMatching(/^discover all did not finish: no implementation for /),
      expect.stringMatching(/^discover all did not finish: no implementation for /),
    ])
  })

  // AGENTS.md rule 3: a reading started while on that fails after an off writes no line either.
  test('discover all whose reading fails after the mod was turned off writes no line', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, '/Users/u/.claude/projects/-Users-u-app/s0.jsonl', callRows('a', 'node -e 1', 'x').join('\n'))
    w.mtimes.set('/Users/u/.claude/projects/-Users-u-app/s0.jsonl', w.clock.now())
    w.spawnFails = true
    await $.command.run(run('discover all'))
    await $.command.run(run('off'))
    await w.clock.settle()
    expect(w.logs).toEqual([])
  })

  // A transcript can go or lose its read permission between the listing and the read. The report stands on
  // what was read, keeps nothing of a file cat stopped on, and says how many files it left out and why the
  // first one failed. A path goes after `--`, so cat never reads one as an option.
  test('discover and learn leave out a transcript cat cannot read, and say how many and why the first failed', async ($, on) => {
    const w = world(on)
    await started($)
    const dir = '/Users/u/.claude/projects/-Users-u-app'
    const now = w.clock.now()
    const at = (name: string, rows: string[]): string => {
      const path = `${dir}/${name}`
      put(w, path, rows.join('\n'))
      w.mtimes.set(path, now)
      return path
    }
    at('s1.jsonl', [])
    at('s0.jsonl', [
      ...callRows('a', 'git log --onelin -5', 'Exit code 128\nfatal: unrecognized argument: --onelin', true),
      ...callRows('b', 'git log --oneline -5', 'abc fix'),
    ])
    const denied = at('s2.jsonl', callRows('p', 'node -e 1', 'x'.repeat(400)))
    const killed = at('s3.jsonl', [])
    w.unreadable.set(denied, { stderr: `cat: ${denied}: Permission denied\n` })
    w.unreadable.set(killed, { stderr: '', signal: 'SIGKILL' })
    const left = `2 transcript(s) could not be read and are left out; the first: cat: ${denied}: Permission denied`
    const discover = (await $.command.run(run('discover'))).text ?? ''
    expect(discover).toMatch(/^2 Bash calls in 2 session\(s\) of the last 30 days; /)
    expect(discover).not.toContain('node')
    expect(discover.split('\n').at(-1)).toBe(left)
    expect((await $.command.run(run('learn'))).text).toBe(`1 corrected command(s) in 2 session(s) of the last 30 days:\n- \`git log --onelin -5\` failed (unknown flag); \`git log --oneline -5\` worked.\n${left}`)
    expect((await $.command.run(run('learn write'))).text).toBe(`wrote 1 correction(s) to .claude/rules/cli-corrections.md\n${left}`)
    expect(w.spawned).toContainEqual(['cat', '--', denied])
    expect(w.spawned.filter(a => a[1] !== '--')).toEqual([])
  })

  test('discover all ends its report with the transcripts it could not read, also when it read none', async ($, on) => {
    const w = world(on)
    await started($)
    const path = '/Users/u/.claude/projects/-Users-u-other/s9.jsonl'
    put(w, path, callRows('d', 'node -e 2', 'y'.repeat(400)).join('\n'))
    w.mtimes.set(path, w.clock.now())
    w.unreadable.set(path, { stderr: `cat: ${path}: Input/output error\ncat: closing failed\n` })
    expect((await $.command.run(run('discover all'))).text).toBe('reading 1 transcript(s) of every project from the last 30 days; the report follows in the log')
    await w.clock.settle()
    expect(w.logs).toEqual([
      'no Bash call in 0 session(s) of the last 30 days',
      `1 transcript(s) could not be read and are left out; the first: cat: ${path}: Input/output error`,
    ])
  })

  test('the note on the filter reaches the model at the session start while on', async ($, on) => {
    world(on)
    await started($)
    const r = await $.classic.SessionStart({ source: 'startup' } as never) as { additionalContext?: string[] }
    expect(r.additionalContext?.[0]).toContain('BASH_DIET_RAW=1')
    await $.command.run(run('off'))
    const off = await $.classic.SessionStart({ source: 'clear' } as never) as { additionalContext?: string[] }
    expect(off.additionalContext).toBe(undefined)
  })

  // AGENTS.md rule 1: an off mod adds nothing to a prompt; a conversation that began while off reads the note once the mod is on.
  test('a conversation started while off gets the note with the first prompt after the mod is on, once, and never while off', async ($, on) => {
    const w = world(on)
    const notes: (readonly string[] | undefined)[] = []
    on('prompt.submit', (_, e) => { notes.push(e.context); return { text: e.text } })
    const prompt = () => $.prompt.submit({ text: 'go on', origin: { kind: 'user' }, wait: true } as never)
    w.store.set('enabled', false)
    await started($)
    const r = await $.classic.SessionStart({ source: 'startup' } as never) as { additionalContext?: string[] }
    expect(r.additionalContext).toBe(undefined)
    await prompt()
    w.store.set('enabled', true)
    await prompt()
    await prompt()
    await $.classic.SessionStart({ source: 'compact' } as never)
    await prompt()
    expect(notes.map(n => (n ?? []).filter(t => t.includes('BASH_DIET_RAW=1')).length)).toEqual([0, 1, 0, 0])
  })

  // A prompt a hook beneath dropped never reached the model, so the note it carried is still owed.
  test('a prompt dropped beneath the mod leaves the note for the next prompt', async ($, on) => {
    const w = world(on)
    const notes: number[] = []
    let drop = true
    on('prompt.submit', (_, e) => {
      notes.push((e.context ?? []).filter(t => t.includes('BASH_DIET_RAW=1')).length)
      if (!drop) return { text: e.text }
      drop = false
      return { drop: 'held' }
    })
    const prompt = () => $.prompt.submit({ text: 'go on', origin: { kind: 'user' }, wait: true } as never)
    w.store.set('enabled', false)
    await started($)
    await $.classic.SessionStart({ source: 'startup' } as never)
    w.store.set('enabled', true)
    await prompt()
    await prompt()
    await prompt()
    expect(notes).toEqual([1, 1, 0])
  })

  test('a filter step that fails before the command runs it as written, with one line until the failure changes', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    w.storeFails = true
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    expect(w.ran).toEqual(['./build.sh', './build.sh'])
    expect(w.logs.filter(l => l.includes('step failed'))).toEqual([expect.stringMatching(/^the filter step failed, no implementation for store\.get/)])
  })

  test('a plain git status runs in the C locale only where the permission check reads it as the command written', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = 'On branch main\nChanges not staged for commit:\n  (use "git add <file>..." to update what will be committed)\n\tmodified:   a.ts\n\tmodified:   b.ts\n\n'
    expect(stdoutOf(await bash($, 'git status'))).toBe('* main\nunstaged:\n  M a.ts\n  M b.ts')
    // The mod checks both forms; the engine then checks the one it runs.
    expect(w.checks).toEqual(['git status', 'LC_ALL=C git status', 'LC_ALL=C git status'])
    w.decisions['LC_ALL=C git status'] = 'ask'
    await bash($, 'git status')
    expect(w.ran).toEqual(['LC_ALL=C git status', 'git status'])
  })

  // Auto mode's classifier judged the command the model wrote and refuses a changed one, so an addition
  // stands only where the permission check allows both forms without asking anyone.
  test('a command the permission check does not allow as written runs as written, whatever it says of the addition', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = 'On branch main\nnothing to commit, working tree clean\n'
    w.decisions['git status'] = 'ask'
    w.decisions['LC_ALL=C git status'] = 'ask'
    await bash($, 'git status')
    w.decisions['LC_ALL=C git status'] = 'allow'
    await bash($, 'git status')
    w.decisions['git status'] = 'deny'
    w.decisions['LC_ALL=C git status'] = 'deny'
    await bash($, 'git status')
    // The mod checks both forms; the engine's own check then names the command the mod handed down.
    expect(w.checks.filter((_, i) => i % 3 === 2)).toEqual(['git status', 'git status', 'git status'])
  })

  test('a command the mod adds nothing to asks the permission check nothing', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    for (const cmd of ['./build.sh', 'git status -s', 'cd a && git status', 'LANG=tr_TR.UTF-8 git status']) await bash($, cmd)
    expect(w.ran).toEqual(['./build.sh', 'git status -s', 'cd a && git status', 'LANG=tr_TR.UTF-8 git status'])
    // The engine's own check of each command it runs is the only one.
    expect(w.checks).toEqual(w.ran)
  })

  test('a locale the mod set does not force a result that saves too little; git\'s own lines come back', async ($, on) => {
    const w = world(on)
    await started($)
    const gains = [...w.gains]
    w.stdout = 'On branch main\nnothing to commit, working tree clean\n'
    expect(stdoutOf(await bash($, 'git status'))).toBe('On branch main\nnothing to commit, working tree clean\n')
    expect(w.ran).toEqual(['LC_ALL=C git status'])
    expect(w.gains).toEqual(gains)
  })

  test('a filter that fails after the mod set the locale tells the model the locale it set', async ($, on) => {
    const w = world(on)
    await started($)
    w.malformed = true
    const r = await bash($, 'git status') as { context?: readonly string[] }
    expect(w.ran).toEqual(['LC_ALL=C git status'])
    expect(r.context).toEqual(['bash-diet added LC_ALL=C to this command, and its filter failed; the output is as the command printed it'])
  })

  test('a filter step that fails after the command hands the output over as it came, with a note only for a flag the mod added', async ($, on) => {
    const w = world(on)
    await started($)
    const gains = [...w.gains]
    w.malformed = true
    const flagged = await bash($, 'git log') as { result?: { stdout: unknown; stderr: string }; context?: readonly string[] }
    const plain = await bash($, './build.sh') as { result?: { stdout: unknown; stderr: string }; context?: readonly string[] }
    // Each command ran once, the first with the flag the mod added; the failure ran nothing again.
    expect(w.ran).toEqual(['git log -10', './build.sh'])
    expect(flagged.result).toEqual({ stdout: null, stderr: 'warning: noise', interrupted: false })
    expect(flagged.context).toEqual(['bash-diet added -10 to this command, and its filter failed; the output is as the command printed it'])
    expect(plain.result).toEqual({ stdout: null, stderr: 'warning: noise', interrupted: false })
    expect(plain.context).toBe(undefined)
    expect(w.logs.filter(l => l.includes('step failed'))).toEqual([expect.stringMatching(/^the filter step failed, /)])
    // No saving is counted for a result the model got as it came.
    expect(w.gains).toEqual(gains)
  })

  test('a command or a session start that fails beneath the mod reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = world(on)
    await started($)
    w.failsBeneath = true
    await expect(bash($, 'git log')).rejects.toThrow(/^no implementation for tool\.call/)
    // The command the mod added a flag to ran once: the failure ran nothing again.
    expect(w.ran).toEqual(['git log -10'])
    await expect($.classic.SessionStart({ source: 'startup' } as never)).rejects.toThrow(/^no implementation for classic\.SessionStart/)
    await expect(started($)).rejects.toThrow(/^no implementation for session\.start/)
    expect(w.logs.filter(l => l.includes('step failed'))).toEqual([])
  })

  // The start reads the on/off setting after it registered the command (AGENTS.md rule 1: a mod that is off
  // does nothing at its start), so a store that does not answer costs one line and no command; the filter
  // reads the store again at the next call.
  test('a session start whose store cannot be read registers the command, says so once, and the filter reads the store at the next call', async ($, on) => {
    const w = world(on)
    w.storeFails = true
    await started($)
    expect(w.registered).toBe(true)
    expect(w.logs.filter(l => l.includes('step failed'))).toEqual([expect.stringMatching(/^the startup step failed, no implementation for store\.get/)])
    w.storeFails = undefined
    w.stdout = NOISY
    expect(stdoutOf(await bash($, './build.sh'))).toBe('step\nretrying (×40)\ndone')
  })

  test('a session start whose own step fails goes on, says so once, and the filter still works', async ($, on) => {
    const w = world(on)
    w.registerFails = true
    await started($)
    await started($)
    expect(w.logs.filter(l => l.includes('step failed'))).toEqual(['the startup step failed, no implementation for command.register'])
    w.stdout = NOISY
    expect(stdoutOf(await bash($, './build.sh'))).toBe('step\nretrying (×40)\ndone')
  })

  // The rule files, the saving records and the transcripts are all found from the project root, HOME and the
  // session id: while one of them cannot be read, a path built from the others points at the wrong place.
  for (const [source, what, reason] of UNREAD_AT_START) {
    test(`a session start that cannot read ${what} registers the command, says so once, and reads and writes nothing of the project until it can`, async ($, on) => {
      const w = world(on)
      w.startFails = source
      put(w, GLOBAL_RULES, ruleFile('^./build.sh', 'done'))
      put(w, PROJECT_RULES, ruleFile('^./build.sh', 'done'))
      put(w, `${PROJECTS}/-Users-u-app/s1.jsonl`, [
        ...callRows('a', 'git log --onelin -5', 'Exit code 128\nfatal: unrecognized argument: --onelin', true),
        ...callRows('b', 'git log --oneline -5', 'abc fix'),
      ].join('\n'))
      await started($)
      expect(w.registered).toBe(true)
      w.stdout = NOISY
      expect(stdoutOf(await bash($, './build.sh'))).toBe('step\nretrying (×40)\ndone')
      const stored = JSON.stringify([...w.store])
      const refused = []
      for (const args of ['trust', 'untrust', 'filters', 'gain', 'discover', 'discover all', 'learn', 'learn write']) refused.push(String(await outcomeOf($, args)))
      // The kit hands the caller no reason of a refused command, only that nothing answered it.
      expect(refused).toEqual(Array(8).fill(expect.stringMatching(/no implementation for command\.run/)))
      expect(JSON.stringify([...w.store])).toBe(stored)
      const answered = []
      for (const args of ['', 'excludes', 'cost', 'off', 'on']) answered.push(String(await outcomeOf($, args)))
      expect(answered.filter(t => t.includes('no implementation for'))).toEqual([])
      expect(w.writes.filter(p => !p.startsWith(`${DIR}/`))).toEqual([])
      expect(w.stats.filter(p => p.endsWith('filters.json'))).toEqual([])
      // The session id is read before git, so a start that cannot know its records runs no process for them.
      expect(w.procs.filter(a => a[0] === 'git')).toEqual([])
      expect(w.logs).toEqual([`${UNREAD_LINE}: ${reason}`])
    })
  }

  test('a session start that could not read its places reads them at the next Bash call, and the rules and savings run from there', async ($, on) => {
    const w = world(on)
    w.startFails = 'root'
    await started($)
    w.startFails = undefined
    put(w, GLOBAL_RULES, ruleFile('^./build.sh', 'done'))
    w.stdout = NOISY
    expect(stdoutOf(await bash($, './build.sh'))).toMatch(/^done(\n\[full output: .*\])?$/)
    expect([...w.files.keys()].filter(k => k.startsWith(`${GAIN_DIR}/`))).toEqual([expect.stringMatching(/-s1\.jsonl$/)])
    expect(w.logs).toEqual([`${UNREAD_LINE}: no implementation for session.root`])
  })

  test('a session start that could not read its places reads them at the next command that needs them', async ($, on) => {
    const w = world(on)
    w.startFails = 'id'
    await started($)
    w.startFails = undefined
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'done'))
    expect((await $.command.run(run('trust'))).text).toMatch(/^trusted: 1 rule\(s\) of \.bash-diet\/filters\.json run until the file changes/)
    w.stdout = NOISY
    expect(stdoutOf(await bash($, './build.sh'))).toMatch(/^done(\n\[full output: .*\])?$/)
    // trust reads the rule files before it stores the hash, as it does in a session whose places read at once.
    expect(w.logs).toEqual([
      `${UNREAD_LINE}: no implementation for session.id`,
      '.bash-diet/filters.json: 1 filter rule(s) are not trusted and do not run; /bash-diet trust runs them',
    ])
  })

  // Two reads would each build the rule files anew, and the second would forget that the first already said
  // the project file is not trusted.
  test('a Bash call that comes while the session start still reads its places waits for that one read', async ($, on) => {
    const w = world(on)
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'done'))
    const held = park(w, 'root')
    const start = started($)
    await held.reached
    w.stdout = NOISY
    const first = bash($, './build.sh')
    await w.clock.settle()
    held.release()
    await start
    expect(stdoutOf(await first)).toBe('step\nretrying (×40)\ndone')
    await bash($, './build.sh')
    expect(w.procs.filter(a => a.includes('--show-toplevel'))).toHaveLength(1)
    expect(w.logs).toEqual(['.bash-diet/filters.json: 1 filter rule(s) are not trusted and do not run; /bash-diet trust runs them'])
  })

  test('a setting the store refuses to write fails the command and leaves the store as it was', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'ok'))
    w.store.set('excludes', ['./deploy.sh'])
    w.store.set('trusted', { [PROJECT_RULES]: 'sha256-of-an-older-file' })
    const before = JSON.stringify([...w.store])
    w.storeSetFails = true
    const outcomes = []
    for (const args of ['on', 'off', 'exclude ./build.sh', 'include ./deploy.sh', 'trust', 'untrust']) outcomes.push(String(await outcomeOf($, args)))
    expect(outcomes).toEqual(Array(6).fill(expect.stringMatching(/no implementation for /)))
    expect(JSON.stringify([...w.store])).toBe(before)
  })

  test('a status or a change whose settings cannot be read fails, and changes nothing', async ($, on) => {
    const w = world(on)
    await started($)
    w.storeFails = true
    const outcomes = []
    for (const args of ['', 'off', 'exclude ./build.sh']) outcomes.push(String(await outcomeOf($, args)))
    expect(outcomes).toEqual(Array(3).fill(expect.stringMatching(/no implementation for /)))
    expect(w.store.size).toBe(0)
  })

  // Every hook reads the settings again, and a command the store refuses must not change what a hook still
  // in the middle of its read acts on: the store keeps the old setting, so the hook does too.
  test('an off the store refuses while a Bash call and a session start read the settings leaves both on', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    w.storeSetFails = true
    const filter = park(w, 'store:trusted')
    const call = bash($, './build.sh')
    await filter.reached
    const off = await outcomeOf($, 'off')
    filter.release()
    const filtered = stdoutOf(await call)
    const start = park(w, 'store:trusted')
    const note = $.classic.SessionStart({ source: 'startup' } as never) as Promise<{ additionalContext?: string[] }>
    await start.reached
    const offAgain = await outcomeOf($, 'off')
    start.release()
    // Both sites in one assertion, so a failure shows what each of them did.
    expect({ filtered, notes: (await note).additionalContext?.length }).toEqual({ filtered: 'step\nretrying (×40)\ndone', notes: 1 })
    expect([String(off), String(offAgain)]).toEqual(Array(2).fill(expect.stringMatching(/no implementation for /)))
    expect(w.store.has('enabled')).toBe(false)
  })

  test('an exclude the store refuses while a Bash call reads the settings leaves the call filtered', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    w.storeSetFails = true
    const filter = park(w, 'store:trusted')
    const call = bash($, './build.sh')
    await filter.reached
    const excluded = await outcomeOf($, 'exclude ./build.sh')
    filter.release()
    expect(stdoutOf(await call)).toBe('step\nretrying (×40)\ndone')
    expect(String(excluded)).toMatch(/no implementation for /)
    expect(w.store.has('excludes')).toBe(false)
  })

  test('a trust the store refuses while a Bash call reads the rule files leaves the project rule untrusted', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'ok'))
    // Each kind of line is long enough that keeping one kind saves more than the least a filter must save.
    w.stdout = ['noise 1', 'ok one', 'noise 2', 'ok two'].map(l => `${l} ${'.'.repeat(40)}\n`).join('')
    w.storeSetFails = true
    const rules = park(w, `exists:${PROJECT_RULES}`)
    const call = bash($, './build.sh')
    await rules.reached
    const trusted = await outcomeOf($, 'trust')
    rules.release()
    expect(stdoutOf(await call)).toBe(w.stdout)
    expect(String(trusted)).toMatch(/no implementation for /)
    expect(w.store.has('trusted')).toBe(false)
  })

  test('a session start whose settings cannot be read goes on without the note, with one line', async ($, on) => {
    const w = world(on)
    await started($)
    w.storeFails = true
    const r = await $.classic.SessionStart({ source: 'startup' } as never) as { additionalContext?: string[] }
    expect(r.additionalContext).toBe(undefined)
    expect(w.logs.filter(l => l.includes('step failed'))).toEqual([expect.stringMatching(/^the session start step failed, no implementation for store\.get/)])
  })

  // Pruning only tidies up: a directory it cannot list does not keep the start from its end, and is said once.
  test('full outputs that cannot be listed leave the start going, with one line across starts', async ($, on) => {
    const w = world(on)
    put(w, `${DIR}/a.log`, 'x')
    w.listFails = DIR
    await started($)
    await started($)
    expect(w.registered).toBe(true)
    expect(w.logs).toEqual([expect.stringMatching(/^old full-output files were not pruned: no implementation for fs\.list/)])
  })

  // A reloaded module neither overwrites the records written before it nor restarts the count (seedGain).
  test('saving records of this session that cannot be read are said once, and are not counted', async ($, on) => {
    const w = world(on)
    const file = `${GAIN_DIR}/2026-09-25-s1.jsonl`
    put(w, file, JSON.stringify({ at: w.clock.now() - 60_000, project: 'app', family: 'git status', raw: 400, shown: 100 }))
    w.readFails.add(file)
    await started($)
    expect(w.registered).toBe(true)
    expect(w.logs).toEqual([expect.stringMatching(/^the saving records of this session were not read: no implementation for fs\.read/)])
    expect((await $.command.run(run(''))).text).toBe('on · no Bash result shrunk yet')
  })

  // The person's choice: a records file the start could not read is read again before each record, and is
  // written only once a read succeeds, with its own records first; while it cannot be read it stays as it was.
  test('a saving records file the start could not read stays as it was, and keeps its records once it reads again', async ($, on) => {
    const w = world(on)
    const yesterday = `${GAIN_DIR}/2026-09-24-s1.jsonl`, today = `${GAIN_DIR}/2026-09-25-s1.jsonl`
    const old = { at: w.clock.now() - 60_000, project: 'app', family: 'git status', raw: 400, shown: 100 }
    put(w, yesterday, JSON.stringify({ ...old, at: w.clock.now() - 86_400_000 }))
    put(w, today, JSON.stringify(old))
    w.readFails.add(today)
    await started($)
    w.stdout = NOISY
    const first = stdoutOf(await bash($, './build.sh'))
    expect(w.files.get(today)).toBe(JSON.stringify(old))
    w.readFails.delete(today)
    const second = stdoutOf(await bash($, './build.sh'))
    // Yesterday's record, today's, the result shrunk while the file could not be read, and this one.
    const raw = 2 * old.raw + 2 * NOISY.length, shown = 2 * old.shown + first.length + second.length
    expect((await $.command.run(run(''))).text).toBe(`on · 4 result(s) shrunk · ${savingText(raw, shown)}`)
    await bash($, './build.sh')
    const kept = (w.files.get(today) ?? '').split('\n').filter(l => l !== '').map(l => JSON.parse(l) as Record<string, unknown>)
    expect(kept).toHaveLength(3)
    expect(kept[0]).toEqual(old)
    expect(kept[1]).toMatchObject({ at: w.clock.now(), project: 'app', raw: NOISY.length, shown: second.length })
    expect(w.logs).toEqual([expect.stringMatching(/^the saving records of this session were not read: no implementation for fs\.read/)])
  })

  // A records file read before another one fails is not taken back a second time once both read.
  test('a records file read before another one fails is taken back once, once both read', async ($, on) => {
    const w = world(on)
    const today = `${GAIN_DIR}/2026-09-25-s1.jsonl`, yesterday = `${GAIN_DIR}/2026-09-24-s1.jsonl`
    const old = { at: w.clock.now() - 60_000, project: 'app', family: 'git status', raw: 400, shown: 100 }
    put(w, today, JSON.stringify(old))
    put(w, yesterday, JSON.stringify({ ...old, at: w.clock.now() - 86_400_000 }))
    w.readFails.add(yesterday)
    await started($)
    w.readFails.delete(yesterday)
    w.stdout = NOISY
    await bash($, './build.sh')
    // Yesterday's record, today's and this one.
    expect((await $.command.run(run(''))).text).toMatch(/^on · 3 result\(s\) shrunk/)
    const kept = (w.files.get(today) ?? '').split('\n').filter(l => l !== '').map(l => JSON.parse(l) as Record<string, unknown>)
    expect(kept).toHaveLength(2)
    expect(kept[0]).toEqual(old)
  })

  // Two results shrunk at once both wait for the one read, so no record is taken back twice.
  test('two results shrunk while the records file is read take its records back once', async ($, on) => {
    const w = world(on)
    const today = `${GAIN_DIR}/2026-09-25-s1.jsonl`
    const old = { at: w.clock.now() - 60_000, project: 'app', family: 'git status', raw: 400, shown: 100 }
    put(w, today, JSON.stringify(old))
    w.readFails.add(today)
    await started($)
    w.readFails.delete(today)
    w.stdout = NOISY
    const read = park(w, `read:${today}`)
    const first = bash($, './build.sh')
    await read.reached
    const second = bash($, './build.sh')
    // The second result has every other answer at once, so settling lets it reach the records read while
    // the first read is still held there.
    await w.clock.settle()
    read.release()
    await Promise.all([first, second])
    const kept = (w.files.get(today) ?? '').split('\n').filter(l => l !== '').map(l => JSON.parse(l) as Record<string, unknown>)
    expect(kept.filter(r => r.raw === old.raw)).toHaveLength(1)
    expect(kept).toHaveLength(3)
  })

  // AGENTS.md rule 2: the sidebar decides where a line goes, never whether. While the pane does not take the
  // section, the transcript gets the line only when a discrete state changed: a count that grows adds none.
  withSidebar('an open pane takes the saving, and a closed one gets it in the transcript once until /clear or an off and on', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    await started($)
    w.stdout = NOISY
    await bash($, './build.sh')
    expect(bar.sections.at(-1)).toEqual({ key: 'session', title: 'Bash output', lines: [expect.stringMatching(/^1 result\(s\) shrunk/)] })
    expect(w.gains).toEqual([])
    bar.open = false
    await bash($, './build.sh')
    expect(w.gains).toEqual([expect.stringMatching(/^2 result\(s\) shrunk/)])
    // A higher count and the status command draw the gain again: no second line.
    await bash($, './build.sh')
    await $.command.run(run(''))
    expect(w.gains).toHaveLength(1)
    await $.command.run(run('off'))
    await $.command.run(run('on'))
    expect(w.gains.slice(1)).toEqual([expect.stringMatching(/^3 result\(s\) shrunk/)])
    await $.classic.SessionStart({ source: 'clear', session_id: 's2' } as never)
    expect(w.gains).toHaveLength(2)
    await bash($, './build.sh')
    expect(w.gains.slice(2)).toEqual([expect.stringMatching(/^1 result\(s\) shrunk/)])
    expect(w.statuses).toEqual([])
  })

  // AGENTS.md rules 3 and 13: a command that ends after /clear, as a background subagent's can, belongs to the
  // conversation it was started in, so it changes no count and no record of the new one.
  test('a command that ends after /clear is filtered, and counted in neither conversation', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    const held = park(w, 'run:./build.sh')
    const late = bash($, './build.sh')
    await held.reached
    w.sid = 's2'
    await $.classic.SessionStart({ source: 'clear', session_id: 's2' } as never)
    held.release()
    expect(stdoutOf(await late)).toBe('step\nretrying (×40)\ndone')
    expect((await $.command.run(run(''))).text).toBe('on · no Bash result shrunk yet')
    expect([...w.files.keys()].filter(k => k.startsWith(GAIN_DIR))).toEqual([])
    expect(w.gains).toEqual([])
  })

  // AGENTS.md rule 1: off clears the section at once and draws nothing until on; rule 6: an off another
  // window stored does the same here at the next hook that reads it.
  withSidebar('off clears the section and nothing is drawn until on, and an off from another window clears it at the next call', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    await started($)
    w.stdout = NOISY
    await bash($, './build.sh')
    await $.command.run(run('off'))
    expect(bar.cleared).toEqual(['session'])
    const drawn = bar.sections.length
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    await $.command.run(run(''))
    expect(bar.sections).toHaveLength(drawn)
    await $.command.run(run('on'))
    expect(bar.sections.at(-1)?.lines).toEqual([expect.stringMatching(/^1 result\(s\) shrunk/)])
    w.store.set('enabled', false)
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    expect(bar.cleared).toEqual(['session', 'session'])
    expect(w.gains).toEqual([])
  })

  withSidebar('a session start while off registers the command and runs no git, pruning or drawing', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    w.store.set('enabled', false)
    put(w, `${DIR}/old.log`, 'x')
    w.mtimes.set(`${DIR}/old.log`, 1)
    await started($)
    expect(w.registered).toBe(true)
    expect(w.procs).toEqual([])
    expect(w.files.has(`${DIR}/old.log`)).toBe(true)
    expect(bar.sections).toEqual([])
    expect(w.logs).toEqual([])
  })

  // AGENTS.md rule 13: /clear and a resume start another conversation under another session id; its counts
  // and records begin again, while a compaction keeps the session and its counts.
  test('/clear begins the counts again and records into the new session\'s file, and a compaction keeps them', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    await bash($, './build.sh')
    await $.classic.SessionStart({ source: 'compact' } as never)
    expect((await $.command.run(run(''))).text).toMatch(/^on · 1 result\(s\) shrunk/)
    w.sid = 's2'
    await $.classic.SessionStart({ source: 'clear', session_id: 's2' } as never)
    expect((await $.command.run(run(''))).text).toBe('on · no Bash result shrunk yet')
    await bash($, './build.sh')
    expect((await $.command.run(run(''))).text).toMatch(/^on · 1 result\(s\) shrunk/)
    const lines = (name: string) => (w.files.get(`${GAIN_DIR}/${name}`) ?? '').split('\n').filter(l => l !== '')
    expect(lines('2026-09-25-s1.jsonl')).toHaveLength(1)
    expect(lines('2026-09-25-s2.jsonl')).toHaveLength(1)
  })

  // README point 12: each session's records go into its own file. Measured live: $.session.id() still answers
  // the conversation left behind while the resume's or the fork's SessionStart runs.
  test('a resume and a fork record into the file of the conversation they open', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    await bash($, './build.sh')
    w.sid = 's2'
    await $.classic.SessionStart({ source: 'clear', session_id: 's2' } as never)
    await $.classic.SessionStart({ source: 'resume', session_id: 's1' } as never)
    await bash($, './build.sh')
    expect((await $.command.run(run(''))).text).toMatch(/^on · 2 result\(s\) shrunk/)
    w.sid = 's1'
    await $.classic.SessionStart({ source: 'fork', session_id: 's3' } as never)
    await bash($, './build.sh')
    const lines = (sid: string) => (w.files.get(`${GAIN_DIR}/2026-09-25-${sid}.jsonl`) ?? '').split('\n').filter(l => l !== '')
    expect([lines('s1').length, lines('s2').length, lines('s3').length]).toEqual([2, 0, 1])
  })

  // AGENTS.md rules 2 and 13: a resume in the same window shows its transcript after the start hooks and drops
  // a line written before that, so the saving of the conversation it opens waits until the transcript stands.
  test('a resume writes the saving of the conversation it opens once its transcript is shown', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    await bash($, './build.sh')
    w.sid = 's2'
    await $.classic.SessionStart({ source: 'clear', session_id: 's2' } as never)
    await w.clock.advance(1000)
    expect(w.gains).toHaveLength(1)
    await $.classic.SessionStart({ source: 'resume', session_id: 's1' } as never)
    await w.clock.advance(50)
    expect(w.gains).toHaveLength(1)
    await w.clock.advance(950)
    expect(w.gains.slice(1)).toEqual([expect.stringMatching(/^1 result\(s\) shrunk/)])
  })

  // AGENTS.md rule 3: a report started while on and turned off before it ends writes nothing.
  test('discover all turned off before its report is ready writes no line', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, '/Users/u/.claude/projects/-Users-u-app/s0.jsonl', callRows('a', 'node -e 1', 'x'.repeat(400)).join('\n'))
    await $.command.run(run('discover all'))
    await $.command.run(run('off'))
    await w.clock.settle()
    expect(w.logs).toEqual([])
  })

  // AGENTS.md rule 8: a git cut at its time limit falls back to the session root, said once.
  test('a git that does not finish is said once, and the session root stands for the repository', async ($, on) => {
    const w = world(on)
    w.gitDown = true
    await started($)
    await started($)
    expect(w.logs).toEqual([expect.stringMatching(/^git did not name the repository root, so the session root stands for it: /)])
  })

  // The person asked for the report: a reading that fails fails the command, so the error reaches them.
  test('a report or a cost whose reading fails fails the command, and changes nothing stored', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, `${GAIN_DIR}/2026-09-24-s0.jsonl`, '')
    w.readFails.add(`${GAIN_DIR}/2026-09-24-s0.jsonl`)
    const transcript = '/Users/u/.claude/projects/-Users-u-app/s1.jsonl'
    put(w, transcript, callRows('a', 'node -e 1', 'x').join('\n'))
    w.mtimes.set(transcript, w.clock.now())
    w.spawnFails = true
    w.usageFails = true
    const stored = new Map(w.store)
    const outcomes: string[] = []
    for (const args of ['gain', 'discover', 'learn', 'learn write', 'cost']) outcomes.push(String(await outcomeOf($, args)))
    expect(outcomes).toEqual(Array(5).fill(expect.stringMatching(/no implementation for /)))
    expect(w.store).toEqual(stored)
    expect(w.files.has('/Users/u/app/.claude/rules/cli-corrections.md')).toBe(false)
  })

  test('rule files that cannot be read leave the rules read before in force, with one line', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, GLOBAL_RULES, ruleFile('^./build.sh', 'ok'))
    const [n1, o1, n2, o2] = ['noise 1', 'ok one', 'noise 2', 'ok two'].map(l => `${l} ${'.'.repeat(40)}`)
    w.stdout = `${n1}\n${o1}\n${n2}\n${o2}\n`
    expect(keptOf(await bash($, './build.sh'))).toBe(`${o1}\n${o2}`)
    w.statFails = true
    expect(keptOf(await bash($, './build.sh'))).toBe(`${o1}\n${o2}`)
    expect(keptOf(await bash($, './build.sh'))).toBe(`${o1}\n${o2}`)
    expect(w.logs).toEqual([expect.stringMatching(/^the filter rules were not read: no implementation for fs\.stat/)])
  })

  // A check that gives no answer allows nothing: the command runs as the model wrote it, unfiltered.
  test('a permission check that fails runs the command as written, with one line', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    w.checkFails = true
    expect(stdoutOf(await bash($, 'git status'))).toBe(NOISY)
    expect(stdoutOf(await bash($, 'git status'))).toBe(NOISY)
    expect(w.ran).toEqual(['git status', 'git status'])
    expect(w.logs).toEqual([expect.stringMatching(/^the filter step failed, no implementation for tool\.check/)])
  })

  test('a temporary directory that cannot be read keeps no full output, says so once, and the filtered text goes without the file line', async ($, on) => {
    const w = world(on)
    w.tmpdirFails = true
    await started($)
    w.exitCode = 2
    w.stdout = `${'x'.repeat(600)}\n${'again\n'.repeat(30)}`
    expect((await bash($, './build.sh')).deny).toBe(`Exit code 2\n${'x'.repeat(600)}\nagain (×30)`)
    expect((await bash($, './build.sh')).deny).toBe(`Exit code 2\n${'x'.repeat(600)}\nagain (×30)`)
    expect(w.logs).toEqual([
      expect.stringMatching(/^old full-output files were not pruned: no implementation for /),
      expect.stringMatching(/^the full output was not kept: no implementation for /),
    ])
  })

  // Over the read limit or gone, the engine's own preview reaches the model unfiltered, and nothing is counted.
  test('a result whose kept file cannot be read reaches the model as the engine gave it, with nothing counted', async ($, on) => {
    const w = world(on)
    await started($)
    const preview = `<persisted-output>\nOutput too large. Full output saved to: /Users/u/.claude/gone.txt\n\nPreview (first 2KB):\n${NOISY}</persisted-output>`
    w.stdout = preview
    w.persisted = '/Users/u/.claude/gone.txt'
    const done = await bash($, './build.sh')
    expect(stdoutOf(done)).toBe(preview)
    expect((done.result as Record<string, unknown>).persistedOutputPath).toBe('/Users/u/.claude/gone.txt')
    w.persisted = undefined
    w.exitCode = 1
    const failed = await bash($, './build.sh')
    expect(failed.deny).toBe(undefined)
    expect(failed.text).toBe(`Exit code 1\n${preview}`)
    expect((await $.command.run(run(''))).text).toBe('on · no Bash result shrunk yet')
    expect(w.logs).toEqual([])
  })

  // logOnce: a step's line comes again when the step fails another way, and not while it fails the same way.
  test('a step that fails another way says so again, and the same way again stays quiet', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    w.storeFails = true
    await bash($, 'git status')
    await bash($, 'git status')
    w.storeFails = undefined
    w.checkFails = true
    await bash($, 'git status')
    await bash($, 'git status')
    w.checkFails = undefined
    w.storeFails = true
    await bash($, 'git status')
    expect(w.logs).toEqual([
      expect.stringMatching(/^the filter step failed, no implementation for store\.get/),
      expect.stringMatching(/^the filter step failed, no implementation for tool\.check/),
      expect.stringMatching(/^the filter step failed, no implementation for store\.get/),
    ])
  })

  // AGENTS.md rule 2: a line goes to the sidebar while it takes one, and to the transcript only when it does not.
  withSidebar('a failed step and a rule file that does not run are yellow entries of an open sidebar, with no transcript line', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    await started($)
    put(w, GLOBAL_RULES, '{ "filters": { "bad": { "match_command": "^x", "colour": true } } }')
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'ok'))
    await bash($, './build.sh')
    w.storeFails = true
    await bash($, './build.sh')
    expect(w.logs).toEqual([])
    expect(bar.stream).toEqual([
      { title: 'filter rules', lines: [{ text: '~/.claude/bash-diet/filters.json: bad: unknown field colour', kind: 'warn' }] },
      { title: 'filter rules', lines: [{ text: '.bash-diet/filters.json: 1 filter rule(s) are not trusted and do not run; /bash-diet trust runs them', kind: 'warn' }] },
      { title: 'a step failed', lines: [{ text: expect.stringMatching(/^the filter step failed, no implementation for store\.get/), kind: 'warn' }] },
    ])
  })

  // AGENTS.md rule 1: a mod that is off writes nothing, and it still answers the person's own command.
  test('a step that fails while the mod is off writes no line, and a command the person runs still says what it could not read', async ($, on) => {
    const w = world(on)
    w.store.set('enabled', false)
    await started($)
    w.stdout = NOISY
    w.storeFails = true
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    await $.classic.SessionStart({ source: 'clear', session_id: 's2' } as never)
    expect(w.logs).toEqual([])
    w.storeFails = undefined
    put(w, GLOBAL_RULES, ruleFile('^./build.sh', 'ok'))
    w.statFails = true
    await $.command.run(run('filters'))
    expect(w.logs).toEqual([expect.stringMatching(/^the filter rules were not read: no implementation for fs\.stat/)])
  })

  // The store is hostile input: a value of a shape the mod never writes reads as no excludes and no trust,
  // and the filter stays on.
  test('stored excludes the mod never writes are left out, and the filter stays on', async ($, on) => {
    const w = world(on)
    await started($)
    w.stdout = NOISY
    w.store.set('excludes', [42, null, './build.sh'])
    expect(stdoutOf(await bash($, './build.sh'))).toBe(NOISY)
    expect(stdoutOf(await bash($, './other.sh'))).toBe('step\nretrying (×40)\ndone')
    expect((await $.command.run(run('excludes'))).text).toBe('./build.sh')
    w.store.set('excludes', './build.sh')
    expect(stdoutOf(await bash($, './build.sh'))).toBe('step\nretrying (×40)\ndone')
    expect((await $.command.run(run('excludes'))).text).toBe('no excludes')
    for (const enabled of ['false', 0, null]) {
      w.store.set('enabled', enabled)
      expect(stdoutOf(await bash($, './build.sh'))).toBe('step\nretrying (×40)\ndone')
    }
    expect(w.logs).toEqual([])
  })

  test('a stored trust the mod never writes trusts nothing', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'ok'))
    w.stdout = ['noise 1', 'ok one', 'noise 2', 'ok two'].map(l => `${l} ${'.'.repeat(40)}\n`).join('')
    for (const trusted of ['sha', null, 42, ['x'], { [PROJECT_RULES]: 42 }]) {
      w.store.set('trusted', trusted)
      expect(stdoutOf(await bash($, './build.sh'))).toBe(w.stdout)
    }
    expect(w.logs).toEqual([expect.stringMatching(/filter rule\(s\) are not trusted and do not run/)])
  })

  // trust and untrust write the map back: only entries the mod itself writes (a path to a sha256 text) go back.
  test('trust and untrust write back only the stored entries the mod itself writes', async ($, on) => {
    const w = world(on)
    await started($)
    put(w, PROJECT_RULES, ruleFile('^./build.sh', 'ok'))
    const noisy = ['noise 1', 'ok one', 'noise 2', 'ok two'].map(l => `${l} ${'.'.repeat(40)}\n`).join('')
    w.stdout = noisy
    const kept = '/Users/u/third/.bash-diet/filters.json'
    const hostile = ['x'], forged = { '/Users/u/other/.bash-diet/filters.json': 42, [kept]: 'sha256-of-third' }
    for (const trusted of [hostile, 'sha', 42, null, forged]) {
      w.store.set('trusted', trusted)
      await $.command.run(run('trust'))
      const keep = trusted === forged ? [kept] : []
      expect(Object.keys(w.store.get('trusted') as object).sort()).toEqual([PROJECT_RULES, ...keep].sort())
      expect(stdoutOf(await bash($, './build.sh'))).not.toBe(noisy)
      w.store.set('trusted', trusted)
      await $.command.run(run('untrust'))
      expect(w.store.get('trusted')).toEqual(trusted === forged ? { [kept]: 'sha256-of-third' } : {})
    }
  })
})
