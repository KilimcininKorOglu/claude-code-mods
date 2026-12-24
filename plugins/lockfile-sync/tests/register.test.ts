import { describe, expect, mock, test, tier, type Plugin, type TestBody } from 'claude-code/testing'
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
    const c = e as unknown as { key: string }
    bar.cleared.push(c.key)
    bar.sections = bar.sections.filter(s => s.key !== c.key)
    return { value: undefined }
  })
}

const ROOT = '/Users/u/app'

/** A second repository whose files are named like the first one's. */
const LIB = '/Users/u/lib'

const run = (args: string): CommandRunInput => ({
  command: 'lockfile-sync', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/** The manifest as the commit leaves it; before it, left-pad was at 1.0.0. */
const MANIFEST = '{\n  "dependencies": {\n    "left-pad": "^1.3.0"\n  }\n}\n'

/**
 * One repository: `head` moves to `next` when a commit runs in it; `names` is the commit's name-status;
 * `lockDirty` says the working tree changed its lockfile. `blobs` are the files HEAD holds in another form than at
 * the start, each by the commit that wrote it, and an empty one is a file HEAD does not hold.
 */
type RepoState = { head: string; next: string; names: string; lockDirty: boolean; blobs: Map<string, string>; showFails?: boolean; topFails?: boolean }

/**
 * The repository at ROOT is the world itself, and `lib` the one at LIB. `files` are the files on disk and `dirs`
 * the directories, git runs nowhere else, and a root is a repository while its `.git` is among them; `cwd` is the
 * session's directory and `start` the one it started in; `showFails` makes git show fail; `notRepo` makes git
 * answer that no directory is a repository, whatever is on disk.
 */
type World = RepoState & {
  lib: RepoState; cwd: string; start: string; dirs: Set<string>; files: Set<string>; argv: string[]; logs: string[]
  commitFails: boolean; showFails: boolean; notRepo: boolean
  /** The commit that last wrote the lockfile, and whether the manifest asks for no more than it did there. */
  lockCommit: string; takenBack: boolean
  /**
   * What every package manager answers, or `throws` for one that cannot start; `treeMoved` puts the manifest off HEAD,
   * and `onDisk` is its text there when it does not read as HEAD's.
   */
  tool: Ran | 'throws'; treeMoved: boolean; onDisk?: string
  /** What happens while a package manager runs. */
  duringTool?: () => Promise<unknown>
  /** What happens while a Bash command runs; one that ends in `&& false` commits and then fails. */
  duringBash?: () => void
  /** Whether the engine cut what git show printed. */
  isCut?: true
  /**
   * The store every window shares, which a test writes as another window; `storeFails` makes it unreadable, as
   * when another window holds its file; `registerFails` makes the command table refuse the mod's command;
   * `gitThrows` makes git fail to start; `startFails` makes the session start beneath the mod fail, `bashFails`
   * a Bash command.
   */
  store: Map<string, unknown>; storeFails?: true; registerFails?: true; gitThrows?: true; startFails?: true; bashFails?: true
  /**
   * The roots whose HEAD the next command moves, as the test says; unset, a command naming LIB commits there and
   * any other in the session's directory. `makes` are the directories the command creates, `reflog` the subject
   * git's reflog gives for a repository's last move, and `moves` the older lines of that log (`<HEAD> <subject>`).
   * `earlier` holds the name-status of each commit that is not the last.
   */
  commits?: string[]; makes?: string[]; reflog: string; moves?: string; earlier: Map<string, string>
  /** Directories where git cannot start until the commit ran, and from then on: the `-C` directory, or the call's `cwd`. */
  gitFailsBefore: Set<string>; gitFailsAfter: Set<string>; committed: boolean
}

/** The directory a git call runs in: the one `-C` names, else the call's `cwd`. */
const gitDir = (argv: readonly string[], cwd: string): string => (argv[1] === '-C' ? argv[2] ?? '' : cwd)

/** Whether git cannot start for this call: every call with `gitThrows`, or one in a directory the test breaks now. */
function gitBroken(w: World, argv: readonly string[], cwd: string): boolean {
  if (argv[0] !== 'git') return false
  const failing = w.committed ? w.gitFailsAfter : w.gitFailsBefore
  return w.gitThrows === true || failing.has(gitDir(argv, cwd))
}

type Ran = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: false; isStderrTruncated: false }

const ok = (stdout: string): Ran => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const failed = (stderr: string): Ran => ({ exitCode: 128, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false })

const CARGO = '[dependencies]\nserde = "1.0.200"\n'

/**
 * `git cat-file blob <commit>:<path>`: HEAD holds the changed manifest and the commit before it the older one. The
 * commit that last wrote the lockfile holds the older one too, unless the test took the change back.
 */
function gitBlob(w: World, r: RepoState, cmd: string): Ran | undefined {
  const [, commit, path = ''] = /^git cat-file blob ([^:]+):(.+)$/.exec(cmd) ?? []
  if (commit === undefined) return undefined
  if (w.showFails || r.showFails === true) return failed('bad')
  const now = path.endsWith('Cargo.toml') ? CARGO : MANIFEST
  const isNow = commit === 'HEAD' || (commit === w.lockCommit && w.takenBack)
  return ok(isNow ? now : now.replace('1.3.0', '1.0.0').replace('1.0.200', '1.0.100'))
}

/** The repository a directory lies in: LIB's for a path under it, ROOT's for any other. */
const repoIn = (w: World, dir: string): RepoState => (dir === LIB || dir.startsWith(`${LIB}/`) ? w.lib : w)

/** The root git names for a directory, or undefined outside both repositories. */
function topOf(w: World, dir: string): string | undefined {
  if (w.notRepo) return undefined
  return [ROOT, LIB].find(root => w.dirs.has(`${root}/.git`) && (dir === root || dir.startsWith(`${root}/`)))
}

/** Whether a directory is on disk, as git needs it to start there: only the directories the world lists are. */
const dirExists = (w: World, dir: string): boolean => w.dirs.has(dir)

/** The names of a commit's added and changed files, each ended by a NUL as `-z` ends it and never quoted. */
const namesOf = (names: string): string => names.split('\n').filter(l => l !== '' && !l.startsWith('D')).map(l => `${l.split('\t')[1]}\0`).join('')

/** The names of the commit a call ends with: an earlier one of the command, else the last. */
const namesIn = (w: World, r: RepoState, cmd: string): string => namesOf(w.earlier.get(cmd.slice(cmd.lastIndexOf(' ') + 1)) ?? r.names)

/** The names of one commit's files, the call `showFails` breaks. */
function gitShow(w: World, r: RepoState, cmd: string): Ran | undefined {
  if (!cmd.startsWith('git show --root --no-renames --diff-filter=d --format= --name-only -z ')) return undefined
  return w.showFails || r.showFails === true ? failed('bad') : ok(namesIn(w, r, cmd))
}

/** One file of the pair as `git status --porcelain -z` lists it: nothing for a file that reads as HEAD's, or an ignored one. */
function statusEntry(w: World, r: RepoState, path: string): string {
  const isOff = /\.(?:json|toml)$/.test(path) && !path.endsWith('-lock.json') ? w.treeMoved : r.lockDirty
  if (!isOff) return ''
  return `${r.blobs.get(path) === '' ? '??' : ' M'} ${path}\0`
}

/** What git says of a pair: its files off HEAD, the blob of each one HEAD holds, and the commit that last wrote the lockfile. */
function gitPair(w: World, r: RepoState, cmd: string): Ran | undefined {
  const paths = cmd.slice(cmd.indexOf(' -- ') + 4).split(' ')
  if (cmd.startsWith('git --no-optional-locks status --porcelain -z --no-renames --untracked-files=all -- ')) return ok(paths.map(p => statusEntry(w, r, p)).join(''))
  if (cmd.startsWith('git ls-tree -z HEAD -- ')) return ok(paths.filter(p => r.blobs.get(p) !== '').map(p => `100644 blob ${r.blobs.get(p) ?? 'start'}\t${p}\0`).join(''))
  return cmd.startsWith('git rev-list -1 HEAD -- ') ? ok(`${w.lockCommit}\n`) : undefined
}

/**
 * `git -C <dir> rev-parse --show-toplevel --verify -q HEAD`: exit 0 with the root and HEAD, exit 1 with the root of a
 * repository with no commit yet, and 128 with nothing outside every repository or for a directory not on disk
 * (measured: `fatal: cannot change to '<dir>': No such file or directory`).
 */
function repoAnswer(w: World, dir: string): Ran {
  if (!dirExists(w, dir)) return failed(`fatal: cannot change to '${dir}': No such file or directory`)
  const top = topOf(w, dir)
  if (top === undefined) return failed('not a git repository')
  const { head } = repoIn(w, top)
  return head === '' ? { ...ok(`${top}\n`), exitCode: 1 } : ok(`${top}\n${head}\n`)
}

/** A git call that names its repository with `-C`, the reflog, or any other one run in its directory. */
function gitAnswer(w: World, argv: readonly string[], cwd: string): Ran {
  if (argv[1] === '-C') return repoAnswer(w, argv[2] ?? '')
  // The option changes how git reads a path that holds a pattern's characters, and no path below holds one.
  const cmd = argv.filter(a => a !== '--literal-pathspecs').join(' ')
  // A call the world does not know fails, so no wrong answer hides which call the code made.
  return gitIn(w, cmd, cwd) ?? failed(`the test world knows no answer for: ${cmd}`)
}

/** `git rev-parse --show-toplevel` in a directory. */
function topAnswer(w: World, r: RepoState, cwd: string): Ran {
  const top = r.topFails === true ? undefined : topOf(w, cwd)
  return top === undefined ? failed('not a git repository') : ok(`${top}\n`)
}

/** The reflog, and whether HEAD holds a commit: a checkout as the last move left every earlier one. */
function gitLog(w: World, r: RepoState, cmd: string): Ran | undefined {
  if (cmd === 'git reflog -n 100 --format=%H %gs') return ok(`${r.head} ${w.reflog}\n${w.moves ?? ''}`)
  return cmd.startsWith('git merge-base --is-ancestor ') ? { ...ok(''), exitCode: w.reflog.startsWith('checkout') ? 1 : 0 } : undefined
}

function gitIn(w: World, cmd: string, cwd: string): Ran | undefined {
  const r = repoIn(w, cwd)
  if (cmd === 'git rev-parse --show-toplevel') return topAnswer(w, r, cwd)
  return gitLog(w, r, cmd) ?? gitPair(w, r, cmd) ?? gitBlob(w, r, cmd) ?? gitShow(w, r, cmd)
}

function world(on: On): World {
  const w: World = {
    head: 'aaa', next: 'bbb', names: 'M\tpackage.json\n', lib: { head: 'lll', next: 'mmm', names: 'M\tpackage.json\n', lockDirty: false, blobs: new Map() },
    blobs: new Map(), cwd: ROOT, start: ROOT, dirs: new Set([ROOT, `${ROOT}/.git`, `${ROOT}/src`, LIB, `${LIB}/.git`]), files: new Set([`${ROOT}/package-lock.json`]),
    argv: [], logs: [], commitFails: false, showFails: false, notRepo: false, lockDirty: false,
    lockCommit: 'a1b2c3', takenBack: false,
    // A failure no check reads, so the manifest's dependencies decide unless a test says otherwise.
    tool: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 2, stdout: '', stderr: 'unrelated' }, treeMoved: false, store: new Map(), reflog: 'commit: bump',
    gitFailsBefore: new Set(), gitFailsAfter: new Set(), committed: false, earlier: new Map(),
  }
  mock.env(on, { HOME: '/Users/u' })
  on('store.get', (_, e) => {
    if (w.storeFails === true) throw new Error('the store file is locked')
    return { value: w.store.get(e.key) }
  })
  on('session.start', (_, e) => {
    if (w.startFails === true) throw new Error('the session start failed beneath')
    return { cwd: e.cwd }
  })
  on('command.register', (_, e) => {
    if (w.registerFails === true) throw new Error('the command table is locked')
    return { value: { command: e.name } }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('session.cwd', () => ({ value: w.cwd }))
  on('session.root', () => ({ value: w.start }))
  on('fs.exists', (_, e) => ({ value: w.files.has(e.path) || w.dirs.has(e.path) }))
  on('fs.read', (_, e) => ({ value: w.onDisk ?? (e.path.endsWith('Cargo.toml') ? CARGO : MANIFEST) }))
  on('process.run', async (_, e) => {
    const cmd = e.argv.join(' ')
    const cwd = e.init?.cwd ?? w.cwd
    w.argv.push(cmd)
    if (!dirExists(w, cwd)) throw new Error(`cannot start in ${cwd}: no such directory`)
    if (gitBroken(w, e.argv, cwd)) throw new Error('git: command not found')
    if (e.argv[0] === 'git') return { value: { ...gitAnswer(w, e.argv, cwd), isStdoutTruncated: w.isCut === true && e.argv.includes('show') } }
    await w.duringTool?.()
    if (w.tool === 'throws') throw new Error(`${e.argv[0]}: command not found`)
    return { value: w.tool }
  })
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    if (w.bashFails === true) throw new Error('the command failed beneath')
    w.duringBash?.()
    if (!w.commitFails) moveHeads(w, e.command)
    return w.commitFails || e.command.endsWith('&& false') ? FAILURE : ({ result: 'ok' } as never)
  })
  return w
}

const FAILURE = { result: 'Error: Exit code 1', text: 'Exit code 1', isError: true } as never

/** What a Bash command that ran changes: the directories it makes, and the HEAD of each repository it commits in. */
function moveHeads(w: World, command: string): void {
  for (const dir of w.makes ?? []) w.dirs.add(dir)
  // A commit moves the HEAD of each repository the test names, else of the one the command names or the session's own.
  const roots = w.commits ?? [command.includes(LIB) ? LIB : w.cwd]
  if (command.includes('commit')) for (const root of roots) commitIn(repoIn(w, root))
  w.committed = true
}

/** A commit: HEAD moves and holds the files it names as it wrote them, and a lockfile among them is off HEAD no more. */
function commitIn(r: RepoState): void {
  r.head = r.next
  for (const line of r.names.split('\n').filter(l => l !== '')) {
    const [code, path = ''] = line.split('\t')
    r.blobs.set(path, code === 'D' ? '' : r.head)
    if (path.endsWith('package-lock.json')) r.lockDirty = false
  }
}

const NOTE = "lockfile-sync: this commit changes package.json but not package-lock.json. Run the package manager's install so the lockfile matches, and commit it."

/** The commit note LIB's commit gets: its files named by full path, as another repository's. */
const LIB_NOTE = `lockfile-sync: this commit changes ${LIB}/package.json but not ${LIB}/package-lock.json. Run the package manager's install so the lockfile matches, and commit it.`

/** The log lines that say a commit's lockfiles went unchecked. */
const unchecked = (w: World): string[] => w.logs.filter(l => l.startsWith("the commit's lockfiles were not checked"))

describe('lockfile-sync', () => {
  test('a commit that changes a dependency without the lockfile gets the note', async ($, on) => {
    const w = world(on)
    expect((await $.tool.call({ tool: 'Bash', command: 'git add package.json && git commit -m bump' })).context).toEqual([NOTE])
    expect(w.argv).toEqual([
      `git -C ${ROOT} rev-parse --show-toplevel --verify -q HEAD`,
      `git -C ${ROOT} rev-parse --show-toplevel --verify -q HEAD`,
      'git --literal-pathspecs reflog -n 100 --format=%H %gs',
      'git --literal-pathspecs show --root --no-renames --diff-filter=d --format= --name-only -z bbb',
      'git --literal-pathspecs --no-optional-locks status --porcelain -z --no-renames --untracked-files=all -- package.json package-lock.json',
      'git --literal-pathspecs ls-tree -z HEAD -- package.json package-lock.json',
      'npm ci --dry-run --ignore-scripts',
      'git --literal-pathspecs cat-file blob HEAD:package.json',
      'git --literal-pathspecs cat-file blob bbb^:package.json',
      'git --literal-pathspecs rev-list -1 HEAD -- package-lock.json',
      'git --literal-pathspecs cat-file blob a1b2c3:package.json',
    ])
    expect(w.logs).toEqual(['this commit changes package.json but not package-lock.json'])
  })

  // git quotes a path with a byte over 127 (a non-ASCII directory) unless core.quotepath=false, and the quoted
  // form breaks the manifest's base name, so the commit would go unchecked. The mod asks for the raw path.
  test('a manifest in a non-ASCII directory is read, not left git-quoted', async ($, on) => {
    const w = world(on)
    w.names = 'M\tdüzen/package.json\n'
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    expect(r.context?.[0]).toContain('changes düzen/package.json but not package-lock.json')
  })

  // git quotes a name that holds a quote or a backslash whatever core.quotepath says, unless `-z` ends each name.
  test('a manifest in a directory whose name holds a quote is read', async ($, on) => {
    const w = world(on)
    w.names = 'M\ta"b/package.json\n'
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    expect(r.context?.[0]).toContain('changes a"b/package.json but not package-lock.json')
  })

  // The engine keeps the first 4 MiB of a process's output: names after the cut would be lost without a word.
  test('a commit whose list of names was cut is said unchecked', async ($, on) => {
    const w = world(on)
    w.isCut = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })).context).toBe(undefined)
    expect(w.logs).toEqual(["the commit's lockfiles were not checked: git's answer is too long to read whole"])
  })

  // Rule 8: a git that cannot name the repository at the session start leaves files shown against the session's
  // directory; the person learns it once while the mod is on, and nothing while off (rule 1).
  test('a session start whose git cannot run names the fallback once while on, nothing while off', async ($, on) => {
    const w = world(on)
    w.gitThrows = true
    await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
    expect(w.logs.filter(l => l.includes('git did not run, so files are shown against'))).toHaveLength(1)
    w.store.set('enabled', false)
    w.logs.length = 0
    await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
    expect(w.logs).toEqual([])
  })

  // README item 1: a commit run through bash -c, or one whose message names a flag, is a commit like any other.
  test('a commit run through bash -c or with a flag in its message gets the note', async ($, on) => {
    const w = world(on)
    expect((await $.tool.call({ tool: 'Bash', command: 'bash -c "git commit -m bump"' })).context).toEqual([NOTE])
    w.next = 'ccc'
    w.names = 'M\tpackages/web/package.json\n'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m "add -h flag"' })).context?.[0]).toContain('changes packages/web/package.json but not package-lock.json.')
  })

  withSidebar('an open sidebar takes the pairs and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    expect(bar.sections.map(s => ({ title: s.title, lines: s.lines }))).toEqual([{ title: 'lockfiles the commit left out', lines: ['package.json but not package-lock.json'] }])
    expect(w.logs).toEqual([])
  })

  withSidebar('a later commit that brings the lockfile clears the entry and writes a new one', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    const key = bar.sections[0]?.key
    w.names = 'M\tpackage-lock.json\n'
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m lock' })).context).toBe(undefined)
    expect(bar.cleared).toEqual([key])
    expect(bar.sections).toEqual([{ key, title: 'lockfiles updated', lines: ['package-lock.json now matches package.json'] }])
  })

  withSidebar('a second commit adds its own finding, and the first keeps its entry, its note and its closing', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    w.files.add(`${ROOT}/Cargo.lock`)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    // The second commit leaves Cargo.lock out and package-lock.json alone.
    w.names = 'M\tCargo.toml\n'
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m serde' })).context?.[0]).toContain('Cargo.toml but not Cargo.lock')
    const [first = '', second = ''] = bar.sections.map(s => s.key)
    expect(bar.sections.map(s => s.lines)).toEqual([['package.json but not package-lock.json'], ['Cargo.toml but not Cargo.lock']])
    expect(first).not.toBe(second)
    expect(bar.cleared).toEqual([])
    await $.command.run(run('mode deny'))
    const deny = (await $.tool.call({ tool: 'Bash', command: 'git push' })).deny ?? ''
    expect(deny).toContain('package-lock.json behind package.json')
    expect(deny).toContain('Cargo.lock behind Cargo.toml')
    // The third commit brings package-lock.json: the first finding closes alone, the second stands. In deny mode
    // the open Cargo.lock would stop that commit, so it runs in note mode.
    await $.command.run(run('mode note'))
    w.names = 'M\tpackage-lock.json\n'
    w.next = 'ddd'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m lock' })
    expect(bar.cleared).toEqual([first])
    expect(bar.sections.at(-1)).toEqual({ key: first, title: 'lockfiles updated', lines: ['package-lock.json now matches package.json'] })
    expect((await $.command.run(run(''))).text).toBe('on · mode note · Cargo.lock still behind')
  })

  test('the transcript reads the closed finding when the sidebar is not there', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.names = 'M\tpackage-lock.json\n'
    w.next = 'ccc'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m lock' })
    expect(w.logs[1]).toBe('a later change brought the lockfiles along: package-lock.json')
  })

  test('a manifest whose dependency change was reverted closes its finding', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('package-lock.json behind package.json')
    // The manifest reads as it did at the commit that last wrote the lockfile: nothing asks for one now.
    w.takenBack = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the dependencies match the lockfile again: package.json')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · no lockfile is open')
  })

  // The engine hands a failed command's result to the model with the context a hook adds to it.
  test('a commit made by a command that failed after it gets the note', async ($, on) => {
    world(on)
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m bump && false' })
    expect(r.isError).toBe(true)
    expect(r.context).toEqual([NOTE])
  })

  test('a mod another window turns off while the command runs checks nothing', async ($, on) => {
    const w = world(on)
    w.duringBash = () => { w.store.set('enabled', false) }
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })).context).toBe(undefined)
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no lockfile is open')
  })

  test('a workspace manifest pairs with the root lockfile', async ($, on) => {
    const w = world(on)
    w.names = 'M\tpackages/web/package.json\n'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context?.[0]).toContain('changes packages/web/package.json but not package-lock.json.')
  })

  test('no note with the lockfile in the commit, without a lockfile, for another command, a failed or empty commit, outside a repository, or when off', async ($, on) => {
    const w = world(on)
    w.names = 'M\tpackage.json\nM\tpackage-lock.json\n'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    w.names = 'M\tpackage.json\n'
    w.files = new Set()
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    w.files = new Set([`${ROOT}/package-lock.json`])
    w.next = 'ddd'
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' })).context).toBe(undefined)
    w.commitFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    w.commitFails = false
    w.next = w.head
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    w.notRepo = true
    w.next = 'eee'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    expect((await $.command.run(run('off'))).text).toBe('off: commits are not checked')
    const before = w.argv.length
    await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })
    expect(w.argv.length).toBe(before)
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no lockfile is open')
    expect(w.logs).toEqual([])
  })

  // The person's decision: a commit is what brings a written lockfile along, so it runs, and a push or a merge waits
  // until HEAD holds the lockfile, because a push sends HEAD.
  test('in deny mode a push stops until a commit holds the lockfile, and a commit runs once the lockfile is written', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    expect((await $.command.run(run('mode deny'))).text).toMatch(/^mode deny: git commit, push and merge stop while a lockfile is behind its manifest/)
    const denied = await $.tool.call({ tool: 'Bash', command: 'git push' })
    expect(denied.deny).toContain('stopped: 1 lockfile(s) are behind their manifest: package-lock.json behind package.json')
    expect(denied.result).toBe(undefined)
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' })).result).toBe('ok')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · package-lock.json still behind')
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m more' })).deny).toContain('package-lock.json behind package.json')
    // The package manager wrote the lockfile, and no commit holds it yet.
    w.lockDirty = true
    for (const command of ['git push', 'git merge main', 'git commit -am lock && git push', 'git commit -m "x"; bash -c "git push"']) {
      expect((await $.tool.call({ tool: 'Bash', command })).deny, command).toBe('stopped: The fix for 1 lockfile(s) is in the working tree but in no commit: package-lock.json behind package.json. Commit it in a command of its own. Then run the command again; there is no way around this gate.')
    }
    expect(w.head).toBe('bbb')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · package-lock.json written, not committed')
    // A lockfile put back as HEAD holds it is behind again, and a commit stops again.
    w.lockDirty = false
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m more' })).deny).toContain('1 lockfile(s) are behind their manifest')
    w.lockDirty = true
    w.names = 'M\tpackage-lock.json\n'
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git add package-lock.json && git commit -m lock' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('a later change brought the lockfiles along: package-lock.json')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
  })

  // README item 10: the gate reads git three ways, so a call run through bash -c, a backquote, or one that only
  // asks git stops like any other, and none of them runs.
  test('in deny mode a push run through bash -c or a backquote stops, and so does one that only asks git', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    w.next = 'ccc'
    for (const command of ['bash -c "git push"', '`git push`', 'git push --dry-run', 'git commit -m "add -h flag"']) {
      expect((await $.tool.call({ tool: 'Bash', command })).deny, command).toContain('package-lock.json behind package.json')
    }
    expect(w.head).toBe('bbb')
  })

  // README item 10: there is no way around the gate, so a gate that cannot measure does not open.
  test('a gate that cannot read its settings stops a guarded command in deny mode and nothing in note mode', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.storeFails = true
    // The last mode read is note: the push runs.
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    w.storeFails = undefined
    await $.command.run(run('mode deny'))
    w.storeFails = true
    w.next = 'ccc'
    for (const command of ['git push', 'git commit -m more']) {
      expect((await $.tool.call({ tool: 'Bash', command })).deny, command).toMatch(/^stopped: the gate could not measure the open lockfiles \(.+\)\. Run the command again; there is no way around this gate\.$/)
    }
    expect(w.head).toBe('bbb')
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' })).result).toBe('ok')
  })

  test('a gate whose git does not start stops a guarded command in deny mode, and the finding stands', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    w.gitThrows = true
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toBe('stopped: the gate could not measure the open lockfiles (no implementation for process.run). Run the command again; there is no way around this gate.')
    expect(w.head).toBe('bbb')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · package-lock.json still behind')
  })

  // A step of the mod's own that failed lets the event go on as it would without the mod, with one line per
  // step, said again only when the step fails another way.
  test('a session start whose step fails goes on, names every failed step, and still reads the mode', async ($, on) => {
    const w = world(on)
    const start = () => $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u' })
    w.registerFails = true
    w.store.set('mode', 'deny')
    await start()
    expect(w.logs).toEqual(['the session start step failed, no implementation for command.register'])
    // The mode was read although the command was not registered: the gate's copy says deny.
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toMatch(/^stopped: the gate could not measure the open lockfiles/)
    await start()
    expect(w.logs.at(-1)).toBe('the session start step failed, no implementation for command.register; no implementation for store.get')
  })

  // AGENTS.md rules 2 and 8: the line of a failed step goes to the sidebar while it takes it, once per step.
  withSidebar('an open sidebar takes the line of a failed step once, in yellow, and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [], kinds: [] }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.storeFails = true
    await end('t1')
    await end('t2')
    expect(bar.sections.slice(1)).toEqual([{ key: 'failed', title: 'a step failed', lines: ['the turn end step failed, no implementation for store.get'] }])
    expect(bar.kinds?.at(-1)).toBe('warn')
    expect(w.logs).toEqual([])
  })

  test('a turn end whose step fails keeps its answer and says so once', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.storeFails = true
    expect((await end('t1')).text).toBe('done')
    await end('t2')
    expect(w.logs.slice(1)).toEqual(['the turn end step failed, no implementation for store.get'])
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.store.set('enabled', false)
    await prompt('off')
    // Turned on again, the mod still owes nothing until a turn ends.
    w.store.set('enabled', true)
    await prompt('on')
    expect(notes).toEqual([[], []])
  })

  // A prompt step that cannot read the settings lets the prompt go on, and the note stays owed.
  test('a prompt whose step fails goes on without the note and leaves it owed for the next prompt', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = true
    await prompt('locked')
    expect(notes).toEqual([[]])
    expect(w.logs.slice(1)).toEqual(['the prompt step failed, no implementation for store.get'])
    w.storeFails = undefined
    await prompt('free')
    expect(notes[1]).toEqual(["lockfile-sync: 1 lockfile(s) are still behind their manifest: package-lock.json behind package.json. Run the package manager's install so the lockfile is written and commit it, or take the dependency change back."])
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    const said = w.logs.length
    beneath = true
    w.startFails = true
    await expect($.session.start({ surface: null, isInteractive: true, cwd: ROOT })).rejects.toThrow(/^no implementation for session\.start/)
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    beneath = true
    await expect(prompt('lost')).rejects.toThrow(/^no implementation for prompt\.submit/)
    beneath = false
    await prompt('again')
    expect(notes).toEqual([["lockfile-sync: 1 lockfile(s) are still behind their manifest: package-lock.json behind package.json. Run the package manager's install so the lockfile is written and commit it, or take the dependency change back."]])
    await prompt('after')
    expect(notes.at(-1)).toEqual([])
    expect(w.logs).toHaveLength(1)
  })

  // Another plugin may drop a prompt (plan-split does): the model never reads the note it carried.
  test('a prompt another plugin drops leaves the note owed for the next one', async ($, on) => {
    world(on)
    let drops = true
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      if (drops) return { drop: 'held back' }
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect((await prompt('dropped')).drop).toBe('held back')
    drops = false
    await prompt('again')
    expect(notes[0]?.[0]).toContain('1 lockfile(s) are still behind their manifest')
  })

  // The gate let the command through, so a failure beneath it is the command's own, not a gate that could not measure.
  test('a command the gate let through that fails beneath the mod reaches the caller as it came, in deny mode with a finding open', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.bashFails = true
    await expect($.tool.call({ tool: 'Bash', command: 'ls' })).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toHaveLength(said)
  })

  test('a turn end that cannot read the store still owes the note of an open lockfile', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.storeFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = undefined
    await prompt('next')
    await prompt('again')
    expect(notes).toEqual([
      ["lockfile-sync: 1 lockfile(s) are still behind their manifest: package-lock.json behind package.json. Run the package manager's install so the lockfile is written and commit it, or take the dependency change back."],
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.store.set('enabled', false)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    w.store.set('enabled', true)
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[]])
  })

  test('only the word mode is the mode command, and the store keeps what it held', async ($, on) => {
    const w = world(on)
    expect((await $.command.run(run('modedeny'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect((await $.command.run(run('mode deny now'))).text).toBe('mode expects note or deny')
    expect(w.store.has('mode')).toBe(false)
  })

  // The model runs commands through other plugins, and the gate holds the model.
  test('only the person turns the mod off or changes its mode; another caller reads the status', async ($, on) => {
    const w = world(on)
    const from = async (args: string, origin: unknown) => (await $.command.run({ ...run(args), origin } as never)).text
    for (const origin of [{ kind: 'plugin', name: 'self-command' }, { kind: 'plugin', name: 'x', asUser: true }, { kind: 'sdk' }, { kind: 'scheduled-trigger' }]) {
      for (const args of ['off', ' off\n', 'mode note', 'mode\tdeny', 'mode\ndeny']) expect(await from(args, origin), args).toContain('ignored: only an off or a mode you run yourself works')
      expect(await from('', origin)).toBe('on · mode note · no lockfile is open')
    }
    expect([...w.store.keys()]).toEqual([])
    expect(await from('mode deny', { kind: 'bridge' })).toContain('mode deny:')
    expect(await from('on', { kind: 'plugin', name: 'x' })).toContain('on:')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    // Every window shares the store: another one turned deny mode on, and this one never ran the command.
    w.store.set('mode', 'deny')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('package-lock.json behind package.json')
    w.store.set('enabled', false)
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    const before = w.argv.length
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m more' })).context).toBe(undefined)
    expect(w.argv.length).toBe(before)
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · package-lock.json still behind')
  })

  // README item 10: there is no bypass. Which files a commit holds is read from a command the shell runs
  // (`git add x && git commit`), so the gate does not read the index and every commit stops alike.
  test('every commit stops while a lockfile is behind, whatever files the command names', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    w.next = 'ccc'
    for (const command of ['git commit -m docs', 'git add package.json && git commit -m bump', 'git commit -am wip', 'git push']) {
      expect((await $.tool.call({ tool: 'Bash', command })).deny, command).toContain('package-lock.json behind package.json')
    }
    // No stopped commit ran, and the finding still stands.
    expect(w.head).toBe('bbb')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · package-lock.json still behind')
  })

  // README item 10: each finding is measured in the repository it came from, wherever the shell went since.
  test('a push from outside every repository still stops while a lockfile is behind', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    w.cwd = '/Users/u'
    w.dirs.add('/Users/u')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('package-lock.json behind package.json')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · package-lock.json still behind')
  })

  // A finding closes from both sides: a repository that is gone holds no lockfile behind, and says so.
  test('a finding whose repository is gone closes, and the gate opens', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    w.dirs.delete(ROOT)
    w.files.delete(`${ROOT}/package-lock.json`)
    w.cwd = LIB
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe(`${ROOT} is no longer a repository, so its open lockfiles are dropped: package-lock.json`)
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · no lockfile is open')
  })

  test('a finding whose directory is no repository any more closes at the turn end', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.dirs.delete(`${ROOT}/.git`)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs.at(-1)).toBe(`${ROOT} is no longer a repository, so its open lockfiles are dropped: package-lock.json`)
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no lockfile is open')
  })

  // A gate that cannot measure does not open: git failing in a repository that is still on disk is no answer.
  test('git failing in a repository still on disk keeps the gate shut and the finding open', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    w.notRepo = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toMatch(/^stopped: the gate could not measure the open lockfiles/)
    expect(w.logs.some(l => l.includes('no longer a repository'))).toBe(false)
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · package-lock.json still behind')
  })

  // The repository the session started in is git's root, so a session opened in a subdirectory names its files bare.
  test('a session started in a subdirectory names its own repository\'s files bare', async ($, on) => {
    const w = world(on)
    w.start = `${ROOT}/src`
    await $.session.start({ surface: null, isInteractive: true, cwd: w.start })
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })).context).toEqual([NOTE])
  })

  test('a second repository that is gone closes with its own root named', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    await $.tool.call({ tool: 'Bash', command: `cd ${LIB} && git commit -m bump` })
    w.dirs.delete(LIB)
    w.dirs.delete(`${LIB}/.git`)
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe(`${LIB} is no longer a repository, so its open lockfiles are dropped: package-lock.json`)
  })

  // Each repository keeps its own finding: a second one that leaves the same lockfile out is named by its full
  // path, holds its own entry and the gate, and closes only from its own working tree.
  withSidebar('two repositories that leave the same lockfile out keep two findings, each closed in its own repository', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    w.files.add(`${LIB}/package-lock.json`)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    const r = await $.tool.call({ tool: 'Bash', command: `cd ${LIB} && git commit -m bump` })
    expect(r.context).toEqual([`lockfile-sync: this commit changes ${LIB}/package.json but not ${LIB}/package-lock.json. Run the package manager's install so the lockfile matches, and commit it.`])
    expect(bar.sections.map(s => s.lines)).toEqual([['package.json but not package-lock.json'], [`${LIB}/package.json but not ${LIB}/package-lock.json`]])
    const [first = '', second = ''] = bar.sections.map(s => s.key)
    expect(first).not.toBe(second)
    await $.command.run(run('mode deny'))
    const deny = (await $.tool.call({ tool: 'Bash', command: 'git push' })).deny ?? ''
    expect(deny).toContain('2 lockfile(s)')
    expect(deny).toContain(`${LIB}/package-lock.json behind ${LIB}/package.json`)
    // The session's own repository wrote its lockfile: the deny tells the two apart.
    w.lockDirty = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toBe(`stopped: 1 lockfile(s) are behind their manifest: ${LIB}/package-lock.json behind ${LIB}/package.json. Install the dependencies so the lockfile is written, and commit it. The fix for 1 lockfile(s) is in the working tree but in no commit: package-lock.json behind package.json. Commit it in a command of its own. Then run the command again; there is no way around this gate.`)
    // The other one wrote its lockfile too, and the session's own commits first: its finding closes alone.
    w.lib.lockDirty = true
    w.names = 'M\tpackage-lock.json\n'
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -am lock' })).result).toBe('ok')
    expect(bar.cleared).toEqual([first])
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain(`${LIB}/package-lock.json behind ${LIB}/package.json`)
    expect((await $.command.run(run(''))).text).toBe(`on · mode deny · ${LIB}/package-lock.json written, not committed`)
    // The other repository commits its lockfile: its closing names its files by full path, and the gate opens.
    w.lib.names = 'M\tpackage-lock.json\n'
    w.lib.next = 'nnn'
    await $.tool.call({ tool: 'Bash', command: `git -C ${LIB} commit -am lock` })
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(bar.sections.at(-1)).toEqual({ key: second, title: 'lockfiles updated', lines: [`${LIB}/package-lock.json now matches ${LIB}/package.json`] })
    expect(bar.cleared).toEqual([first, second])
  })

  // README item 1: every commit the model runs is checked, so a command that commits in two repositories is
  // checked in both, each from its own HEAD.
  test('a command that commits in two repositories gets a note for each', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.commits = [ROOT, LIB]
    const r = await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    expect(r.context).toEqual([NOTE, `lockfile-sync: this commit changes ${LIB}/package.json but not ${LIB}/package-lock.json. Run the package manager's install so the lockfile matches, and commit it.`])
  })

  test('a commit in a directory named from the home directory is checked there', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.commits = [LIB]
    expect((await $.tool.call({ tool: 'Bash', command: 'cd ~/lib && git commit -m bump' })).context).toEqual([LIB_NOTE])
  })

  // A git error in one repository leaves the other repository's note standing: its finding already reached the
  // person, and the model would otherwise never hear of it.
  test('a git error in one repository keeps the note of the other', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.lib.showFails = true
    w.commits = [ROOT, LIB]
    const r = await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    expect(r.context).toEqual([NOTE])
    expect(w.logs).toEqual([
      'this commit changes package.json but not package-lock.json',
      "the commit's lockfiles were not checked: git show failed",
    ])
  })

  // The repository that fails comes first, so a loop that stops at the first failure loses the note after it.
  test('a git error in the first repository keeps the note of the one after it', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.lib.showFails = true
    w.cwd = LIB
    w.commits = [LIB, ROOT]
    const r = await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${ROOT} && git commit -m b` })
    expect(r.context).toEqual([NOTE])
    expect(w.logs).toEqual([
      "the commit's lockfiles were not checked: git show failed",
      'this commit changes package.json but not package-lock.json',
    ])
  })

  // README: a git error in one repository leaves the others' notes. Git that cannot start in one directory of the
  // command, when the check after it asks which repository the directory is in, must not lose LIB's note.
  test('git that cannot name one repository after the commit keeps the note of the other', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.cwd = `${ROOT}/src`
    w.commits = [ROOT, LIB]
    w.gitFailsAfter.add(`${ROOT}/src`)
    const r = await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    expect(r.context).toEqual([LIB_NOTE])
    expect(unchecked(w)).toHaveLength(1)
  })

  // The same for a repository the command made: its commit is read from the reflog, and git fails there.
  test('git that cannot read the reflog of a repository the command made keeps the note of the other', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.dirs.delete(`${ROOT}/.git`)
    w.makes = [`${ROOT}/.git`]
    w.reflog = 'commit (initial): a'
    w.cwd = `${ROOT}/src`
    w.commits = [ROOT, LIB]
    w.gitFailsAfter.add(ROOT)
    const r = await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    expect(w.argv).toContain('git --literal-pathspecs reflog -n 100 --format=%H %gs')
    expect(r.context).toEqual([LIB_NOTE])
    expect(unchecked(w)).toHaveLength(1)
  })

  // A git failure after one command keeps the failure standing, so the same failure after the next command is not
  // logged again.
  test('git that cannot name one repository after two commands is logged once', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.cwd = `${ROOT}/src`
    w.commits = [LIB]
    w.gitFailsAfter.add(`${ROOT}/src`)
    await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    w.committed = false
    w.lib.next = 'nnn'
    await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    expect(unchecked(w)).toHaveLength(1)
  })

  // The same before the command runs. ROOT's HEAD did not move here, and a reflog that names an older commit must
  // not read as this command's: a repository whose HEAD could not be read before the command gets no note.
  test('git that cannot name one repository before the commit keeps the note of the other', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.reflog = 'commit: older'
    w.cwd = `${ROOT}/src`
    w.commits = [LIB]
    w.gitFailsBefore.add(`${ROOT}/src`)
    const r = await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    expect(r.context).toEqual([LIB_NOTE])
    expect(unchecked(w)).toHaveLength(1)
  })

  // A directory git could not read before the command keeps the failure standing after it, so the same failure in
  // the next command is not logged again.
  test('git that cannot read one directory before two commands is logged once', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.cwd = `${ROOT}/src`
    w.commits = [LIB]
    w.gitFailsBefore.add(`${ROOT}/src`)
    await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    w.committed = false
    w.lib.next = 'nnn'
    await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    expect(unchecked(w)).toHaveLength(1)
  })

  // A turn end that cannot measure one repository still measures the others: a lockfile fixed there closes.
  test('a git error in one repository at the turn end leaves the others measured', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    w.files.add(`${LIB}/package-lock.json`)
    w.commits = [ROOT, LIB]
    await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    w.topFails = true
    w.lib.blobs.set('package-lock.json', 'nnn')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs).toContain(`a later change brought the lockfiles along: ${LIB}/package-lock.json`)
    expect(w.logs.filter(l => l.startsWith('the turn end step failed'))).toHaveLength(1)
  })

  // What still stands after a turn end that failed in one repository reaches the model all the same.
  test('a git error at the turn end still owes the model the note of what stands', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    w.files.add(`${LIB}/package-lock.json`)
    w.commits = [ROOT, LIB]
    await $.tool.call({ tool: 'Bash', command: `git commit -m a && cd ${LIB} && git commit -m b` })
    w.topFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes[0]?.[0]).toContain('2 lockfile(s) are still behind their manifest')
    expect(notes[0]?.[0]).toContain(`${LIB}/package-lock.json behind ${LIB}/package.json`)
  })

  test('a commit in a directory the command makes from the shell\'s own directory is checked there', async ($, on) => {
    const w = world(on)
    w.makes = [`${ROOT}/pkg`]
    w.commits = [ROOT]
    const r = await $.tool.call({ tool: 'Bash', command: 'mkdir -p pkg && cd pkg && git commit -m bump' })
    expect(r.context).toEqual([NOTE])
    expect(w.logs).toEqual(['this commit changes package.json but not package-lock.json'])
  })

  // bash(1) runs the command's own mkdir before its cd: the directory is not there when the hook reads it, and
  // belongs to the repository around it, whose HEAD the commit moves. The shell starts outside every repository,
  // so only the made directory leads to the one the commit is in.
  test('a commit in a directory the command makes is checked in the repository around it', async ($, on) => {
    const w = world(on)
    w.cwd = '/Users/u'
    w.dirs.add(w.cwd)
    w.makes = [`${ROOT}/pkg`]
    w.commits = [ROOT]
    const r = await $.tool.call({ tool: 'Bash', command: `mkdir -p ${ROOT}/pkg && cd ${ROOT}/pkg && git commit -m bump` })
    expect(r.context).toEqual([NOTE])
    expect(w.logs).toEqual(['this commit changes package.json but not package-lock.json'])
  })

  // A repository the command makes has no HEAD before it; git's reflog says whether its first move was a commit.
  test('a repository the command makes is checked when its first move is a commit, and not when it is a clone', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.dirs.delete(`${LIB}/.git`)
    w.makes = [`${LIB}/.git`]
    w.commits = [LIB]
    w.reflog = 'commit (initial): bump'
    const r = await $.tool.call({ tool: 'Bash', command: `cd ${LIB} && git init && git commit -m bump` })
    expect(r.context).toEqual([`lockfile-sync: this commit changes ${LIB}/package.json but not ${LIB}/package-lock.json. Run the package manager's install so the lockfile matches, and commit it.`])
  })

  test('a repository the command clones gets no note when its last move is no commit', async ($, on) => {
    const w = world(on)
    w.files.add(`${LIB}/package-lock.json`)
    w.dirs.delete(`${LIB}/.git`)
    w.makes = [`${LIB}/.git`]
    w.commits = [LIB]
    w.reflog = 'clone: from https://example.com/lib.git'
    const r = await $.tool.call({ tool: 'Bash', command: `git clone https://example.com/lib.git ${LIB} && cd ${LIB} && git commit -m bump` })
    expect(r.context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  // An existing repository whose HEAD moved by a checkout in the same command, not a commit, gets no note: the
  // command made no commit there, so the reflog, not the moved HEAD alone, decides.
  test('a command that commits then checks out another branch gets no note for the checked-out HEAD', async ($, on) => {
    const w = world(on)
    w.reflog = 'checkout: moving from main to other'
    w.moves = 'ccc commit: bump\naaa commit: older\n'
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m bump && git checkout other' })
    expect(r.context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  // README item 1: every commit the model runs is checked, so a command that commits twice is checked for both.
  test('a manifest an earlier commit of the command changed gets the note, unless a later one brought its lockfile', async ($, on) => {
    const w = world(on)
    w.moves = 'ccc commit: bump\naaa commit: older\n'
    w.earlier.set('ccc', 'M\tpackage.json\n')
    w.names = 'M\tREADME.md\n'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump && git commit -m docs' })).context).toEqual([NOTE])
    // The change is measured from before the first commit that holds it.
    expect(w.argv).toContain('git --literal-pathspecs cat-file blob ccc^:package.json')
    w.earlier.set('eee', 'M\tpackage.json\n')
    w.moves = 'eee commit: bump\nbbb commit: docs\n'
    w.names = 'M\tpackage-lock.json\n'
    w.next = 'ddd'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump && git commit -m lock' })).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no lockfile is open')
  })

  test('the turn end measures the open pair again and the next prompt carries the note', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    // No turn has ended yet, so the model is owed nothing.
    await prompt('first')
    expect(notes[0]).toEqual([])
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await prompt('second')
    expect(notes[1]?.[0]).toBe("lockfile-sync: 1 lockfile(s) are still behind their manifest: package-lock.json behind package.json. Run the package manager's install so the lockfile is written and commit it, or take the dependency change back.")
    // One note per turn: the next prompt without a turn in between carries none.
    await prompt('third')
    expect(notes[2]).toEqual([])
    // The package manager wrote the lockfile and no commit holds it: the note says what is left to do.
    w.lockDirty = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    await prompt('fourth')
    expect(notes[3]).toEqual(['lockfile-sync: The fix for 1 lockfile(s) is in the working tree but in no commit: package-lock.json behind package.json. Commit it.'])
    // A commit made outside the session holds it: the turn's end closes the finding and owes no note.
    w.lockDirty = false
    w.blobs.set('package-lock.json', 'ccc')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't3', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('a later change brought the lockfiles along: package-lock.json')
    await prompt('fifth')
    expect(notes[4]).toEqual([])
  })

  test('the package manager decides over the diff: in step opens nothing, behind opens the finding', async ($, on) => {
    const w = world(on)
    w.files.add(`${ROOT}/Cargo.lock`)
    w.names = 'M\tCargo.toml\n'
    // A dependency line changed, and cargo still reads the lockfile as in step: a feature that pulls in nothing.
    w.tool = ok('{}')
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m features' })).context).toBe(undefined)
    expect(w.argv).toContain(`cargo metadata --locked --format-version 1 --manifest-path ${ROOT}/Cargo.toml`)
    expect(w.argv.some(a => a.includes(' cat-file '))).toBe(false)
    w.tool = { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 101, stdout: '', stderr: 'error: cannot update the lock file /x/Cargo.lock because --locked was passed to prevent this' }
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m derive' })).context?.[0]).toContain('Cargo.toml but not Cargo.lock')
  })

  test('with the pair off HEAD in the working tree the tool is not asked, and the dependencies decide', async ($, on) => {
    const w = world(on)
    w.tool = ok('')
    w.treeMoved = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })).context).toEqual([NOTE])
    expect(w.argv.some(a => a.startsWith('npm '))).toBe(false)
  })

  test('an open finding closes at the turn end once the package manager reads the lockfile as in step', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.tool = ok('')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('npm reads package-lock.json as in step with package.json')
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no lockfile is open')
  })

  test('a finding its package manager reads as behind stays open even when the diff is taken back', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.takenBack = true
    w.tool = { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 1, stdout: '', stderr: 'npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.' }
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect((await $.command.run(run(''))).text).toBe('on · mode note · package-lock.json still behind')
    // The install wrote the lockfile, so npm is not asked: what it said of the two files HEAD still holds stands.
    w.lockDirty = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect((await $.command.run(run(''))).text).toBe('on · mode note · package-lock.json written, not committed')
    // A commit brings a lockfile npm still reads as behind: the finding stands.
    w.names = 'M\tpackage-lock.json\n'
    w.next = 'ccc'
    await $.tool.call({ tool: 'Bash', command: 'git commit -am lock' })
    expect((await $.command.run(run(''))).text).toBe('on · mode note · package-lock.json still behind')
  })

  // The dependency change is taken back in the working tree alone: HEAD still asks for a lockfile, and a push sends HEAD.
  test('a dependency change taken back only in the working tree waits for its commit like a written lockfile', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    await $.command.run(run('mode deny'))
    w.treeMoved = true
    w.onDisk = MANIFEST.replace('1.3.0', '1.0.0')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('The fix for 1 lockfile(s) is in the working tree but in no commit')
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -am revert' })).result).toBe('ok')
  })

  // The lockfile at HEAD already fits the manifest the commit goes back to, so CI installs from it.
  test('a commit that takes a dependency back to what the lockfile was written for opens nothing', async ($, on) => {
    const w = world(on)
    w.takenBack = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m revert' })).context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  // No commit can bring a lockfile git ignores, so a finding for it would never close.
  test('a lockfile git ignores opens nothing', async ($, on) => {
    const w = world(on)
    w.blobs.set('package-lock.json', '')
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })).context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  // The person reads what closed when it closes, also in a finding that keeps another pair.
  withSidebar('a finding that closes in part says which pair closed and which still stands', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    w.files.add(`${ROOT}/Cargo.lock`)
    w.names = 'M\tpackage.json\nM\tCargo.toml\n'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    const key = bar.sections[0]?.key
    w.names = 'M\tpackage-lock.json\n'
    w.next = 'ccc'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m lock' })
    expect(bar.sections).toEqual([{ key, title: 'lockfiles the commit left out', lines: ['package-lock.json now matches package.json', 'Cargo.toml but not Cargo.lock'] }])
    expect((await $.command.run(run(''))).text).toBe('on · mode note · Cargo.lock still behind')
  })

  // The closing line names what closed the finding: a file that is gone asks for nothing, and no dependency was taken back.
  withSidebar('a finding whose manifest or lockfile left the project says which file is gone', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: false, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.names = 'D\tpackage-lock.json\n'
    w.next = 'ccc'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m "leave npm"' })
    expect(w.logs.at(-1)).toBe('the project no longer keeps package-lock.json')
    w.blobs.delete('package-lock.json')
    w.names = 'M\tpackage.json\n'
    w.next = 'ddd'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m again' })
    bar.open = true
    w.names = 'D\tpackage.json\n'
    w.next = 'eee'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m "drop the package"' })
    expect(bar.sections.map(s => ({ title: s.title, lines: s.lines }))).toEqual([{ title: 'lockfiles settled', lines: ['the project no longer keeps package.json'] }])
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no lockfile is open')
  })

  // A turn's end and a Bash call of a background agent may measure at the same time.
  test('two measures that run together close a finding once', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.blobs.set('package-lock.json', 'ccc')
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await Promise.all([end('t1'), end('t2')])
    expect(w.logs.filter(l => l.startsWith('a later change brought'))).toHaveLength(1)
  })

  // Rule 1: a package manager may run for a minute, and the person may turn the mod off in it.
  test('a mod turned off while the package manager runs opens, closes and says nothing', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const offNow = () => $.command.run(run('off'))
    w.duringTool = offNow
    w.tool = 'throws'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no lockfile is open')
    expect(w.logs).toEqual([])
    // A finding opened while on, whose measure ends after the off, neither closes nor says it did.
    await $.command.run(run('on'))
    w.duringTool = undefined
    w.next = 'ccc'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })
    w.duringTool = offNow
    w.tool = ok('')
    w.logs.length = 0
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off · mode note · package-lock.json still behind')
  })

  test('a package manager that cannot start is logged once, and the dependencies decide', async ($, on) => {
    const w = world(on)
    w.tool = 'throws'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m bump' })).context).toEqual([NOTE])
    w.next = 'ccc'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m again' })
    // The test engine reports a world hook that throws as a missing implementation; the host says why the tool did not start.
    expect(w.logs.filter(l => l.startsWith('npm did not run'))).toEqual(["npm did not run: no implementation for process.run; the manifest's dependencies decide"])
  })

  test('a git error is logged once and the commit result stays', async ($, on) => {
    const w = world(on)
    w.showFails = true
    expect(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).toEqual({ result: 'ok' })
    w.next = 'fff'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m y' })
    expect(w.logs).toEqual(["the commit's lockfiles were not checked: git show failed"])
  })

  withSidebar('a commit in a directory the shell expands is not checked, and the reason is a yellow sidebar entry', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [], kinds: [] }
    seatSidebar(on, bar)
    expect(await $.tool.call({ tool: 'Bash', command: 'cd $D && git commit -m x' })).toEqual({ result: 'ok' })
    expect(bar.sections).toEqual([{ key: 'unchecked', title: 'not checked', lines: ["the commit's lockfiles were not checked: the commit's directory is not known: cd $D"] }])
    expect(bar.kinds).toEqual(['warn'])
    expect(w.logs).toEqual([])
  })
})
