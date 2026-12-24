import { describe, expect, mock, test, tier, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { rootKey } from '../hooks/env'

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

const run = (args: string): CommandRunInput => ({
  command: 'env-sync', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const DIFF = '+++ b/src/pay.ts\n@@ -0,0 +1,2 @@\n+const k = process.env.STRIPE_KEY\n+const d = process.env.DB_URL\n'

/**
 * The diff call up to the commits. Measured with git: without `--root` and with `log.showRoot=false` a first
 * commit prints nothing, without `--no-renames` a rename prints no line, and `diff.noprefix` drops the `b/`.
 */
const SHOW = 'git -c core.quotePath=false show --root --no-renames --src-prefix=a/ --dst-prefix=b/ --format= --unified=0 --inter-hunk-context=0 --no-color --no-ext-diff --no-textconv -Genv|ENV|Env|_SERVER'

/** The committed file as it sits on disk, the source every finding is measured against. */
const PAY = `${ROOT}/src/pay.ts`
const SOURCE = 'const k = process.env.STRIPE_KEY\nconst d = process.env.DB_URL\n'

/**
 * `head` moves to `next` when the commit runs; `files` are the files on disk; `showFails` makes git show fail;
 * `notRepo` makes the directory no repository until a command runs `git init` or `git clone` in it; `reflog` is
 * the last move of HEAD git names; `top` is the root git names for it; `store` is the store every
 * window shares, which a test writes as another window; `storeFails` makes it unreadable, as when another
 * window holds its file; `registerFails` makes the command table refuse the mod's command; `startFails` makes
 * the session start beneath the mod fail, `bashFails` a Bash command.
 */
type World = {
  head: string; next: string; files: Map<string, string>; argv: string[]; ran: string[]; logs: string[]; commitFails: boolean; showFails: boolean
  notRepo: boolean; reflog: string; store: Map<string, unknown>; top: string; storeFails?: true; registerFails?: true
  startFails?: true; bashFails?: true
  /** Directories that are in no repository until a command runs `mkdir`; every other one is in the repository at `top`. */
  outside: Set<string>
  /** When set, each directory belongs to the repository whose root holds it, and a commit moves the HEAD of those in `moves`. */
  repos?: { root: string; head: string; next: string }[]
  moves: Set<string>
  /** Files that are there and cannot be read, as when another process holds them. */
  readFails: Set<string>
  /** Directories where git cannot start once the commit ran: the `-C` directory, or the `cwd` of the call. */
  gitFailsAfter: Set<string>
  /** Directories where git cannot start until the commit ran, read as `gitFailsAfter` is. */
  gitFailsBefore: Set<string>
  committed: boolean
  /** What git show prints for a commit, by its HEAD; `DIFF` for one that is not here. */
  diffs: Map<string, string>
  /** Set when the engine cuts git show's output, as it does past 4 MiB. */
  showCut?: true
  /** The whole reflog git prints, for a command that moves HEAD more than once; empty for a repository that keeps none. */
  moveLog?: string
  /** What happens while a Bash command runs. */
  during?: () => Promise<void>
  /** What happens between a file read and its answer. */
  duringRead?: (path: string) => Promise<unknown>
}

const REFLOG = 'git reflog -n 100 --format=%H %gs'

/** The moves of HEAD in the repository the call runs in, newest first: those a test sets, else the last one alone. */
function reflogAnswer(w: World, cwd: string | undefined) {
  const head = w.repos?.find(r => r.root === cwd)?.head ?? w.head
  return answer(0, w.moveLog ?? `${head} ${w.reflog}\n`)
}

/** The changed files' names of each named commit, as `git show --name-only -z` ends them. */
function namesAnswer(w: World, argv: readonly string[]) {
  const diffs = argv.slice(argv.indexOf('-z') + 1).map(c => w.diffs.get(c) ?? DIFF).join('')
  return answer(0, [...diffs.matchAll(/^\+\+\+ b\/(.*)$/gm)].map(m => `${m[1]}\0`).join(''))
}

/** What git show prints: each named commit's diff, `HEAD` read as the one HEAD is at. */
function showAnswer(w: World, argv: readonly string[]) {
  if (w.showFails) return answer(128, '')
  if (argv.includes('--name-only')) return namesAnswer(w, argv)
  const commits = argv.slice(argv.indexOf('--no-ext-diff') + 1).filter(a => !a.startsWith('-'))
  const shown = answer(0, commits.map(c => w.diffs.get(c === 'HEAD' ? w.head : c) ?? DIFF).join(''))
  return w.showCut === true ? { value: { ...shown.value, isStdoutTruncated: true } } : shown
}

function answer(exitCode: number, stdout: string) {
  return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode, stdout, stderr: '' } }
}

/** What `git rev-parse --show-toplevel --verify -q HEAD` answers: exit 1 names the root of a repository with no commit. */
function repoAnswer(w: World, dir: string) {
  if (w.notRepo || w.outside.has(dir)) return answer(128, '')
  if (w.repos !== undefined) {
    const repo = w.repos.find(r => dir === r.root || dir.startsWith(`${r.root}/`))
    return repo === undefined ? answer(128, '') : answer(0, `${repo.root}\n${repo.head}\n`)
  }
  return w.head === '' ? answer(1, `${w.top}\n`) : answer(0, `${w.top}\n${w.head}\n`)
}

/** A path is there when it is a file of the world or holds one, unless it waits in `outside` for a `mkdir`. */
function exists(w: World, path: string): boolean {
  if (w.outside.has(path)) return false
  return w.files.has(path) || [...w.files.keys()].some(file => file.startsWith(`${path}/`))
}

/** The directory a git call runs in: the one `-C` names, else the call's `cwd`. */
function gitDir(argv: readonly string[], cwd: string | undefined): string {
  return argv[1] === '-C' ? argv[2] ?? '' : cwd ?? ''
}

/** A commit moves HEAD in the one repository, or in each repository of `moves`. */
function commitMoves(w: World): void {
  if (w.repos === undefined) w.head = w.next
  for (const repo of w.repos ?? []) if (w.moves.has(repo.root)) repo.head = repo.next
}

function world(on: On): World {
  const w: World = {
    head: 'aaa', next: 'bbb', files: new Map([[`${ROOT}/.env.example`, 'DB_URL=postgres://localhost/app\n'], [PAY, SOURCE]]),
    argv: [], ran: [], logs: [], commitFails: false, showFails: false, notRepo: false, reflog: 'commit: pay', store: new Map(), top: ROOT,
    outside: new Set(), moves: new Set(), readFails: new Set(), gitFailsAfter: new Set(), gitFailsBefore: new Set(), committed: false, diffs: new Map(),
  }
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
  mock.env(on, { HOME: '/Users/u' })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('session.cwd', () => ({ value: `${ROOT}/src` }))
  // The session started in the repository's subdirectory, so the repository it belongs to is ROOT.
  on('session.root', () => ({ value: `${ROOT}/src` }))
  on('fs.exists', (_, e) => ({ value: exists(w, e.path) }))
  on('fs.read', async (_, e) => {
    if (w.readFails.has(e.path)) throw new Error('the file is locked')
    const text = w.files.get(e.path) ?? ''
    await w.duringRead?.(e.path)
    return { value: text } as never
  })
  on('process.run', (_, e) => {
    const cmd = e.argv.join(' ')
    w.argv.push(cmd)
    const failing = w.committed ? w.gitFailsAfter : w.gitFailsBefore
    if (failing.has(gitDir(e.argv, e.init?.cwd))) throw new Error('git could not start')
    if (cmd.endsWith(' rev-parse --show-toplevel --verify -q HEAD')) return repoAnswer(w, e.argv[2] ?? '')
    if (cmd === REFLOG) return reflogAnswer(w, e.init?.cwd)
    if (cmd === 'git rev-parse --show-toplevel') return { value: w.notRepo ? { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 128, stdout: '', stderr: 'not a git repository' } : { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: `${w.top}\n`, stderr: '' } }
    return showAnswer(w, e.argv)
  })
  on('tool.call', { tool: 'Bash' }, async (_, e) => {
    if (w.bashFails === true) throw new Error('the command failed beneath')
    await w.during?.()
    w.ran.push(e.command)
    const failed = { result: 'Error: Exit code 1', text: 'Exit code 1', isError: true } as never
    if (w.commitFails) return failed
    if (/git (init|clone)/.test(e.command)) w.notRepo = false
    if (e.command.includes('mkdir')) w.outside.clear()
    if (e.command.includes('commit')) {
      commitMoves(w)
      w.committed = true
    }
    return e.command.endsWith('&& false') ? failed : { result: 'ok' } as never
  })
  return w
}

const NOTE = 'env-sync: this commit reads env variables .env.example lacks: STRIPE_KEY (src/pay.ts:1). Add them to .env.example with a placeholder value, never a real secret.'

/** A second repository beside ROOT, with the same reference file and the same committed source. */
const OTHER = '/Users/u/other'

/** The commit note OTHER's commit gets: its reference file named by full path, as another repository's. */
const OTHER_NOTE = `env-sync: this commit reads env variables ${OTHER}/.env.example lacks: STRIPE_KEY (src/pay.ts:1). Add them to ${OTHER}/.env.example with a placeholder value, never a real secret.`

function twoRepos(w: World, moves: string[]): void {
  w.files.set(`${OTHER}/.env.example`, 'DB_URL=postgres://localhost/other\n')
  w.files.set(`${OTHER}/src/pay.ts`, SOURCE)
  w.repos = [{ root: ROOT, head: 'aaa', next: 'bbb' }, { root: OTHER, head: 'ccc', next: 'ddd' }]
  w.moves = new Set(moves)
}

/** Makes the next commit add these files, each reading its variables one per line, in a repository without `.env.example`. */
function commitFiles(w: World, files: Record<string, string[]>): void {
  w.files.delete(`${ROOT}/.env.example`)
  const diffs = Object.entries(files).map(([file, names]) => {
    const lines = names.map(name => `const v = process.env.${name}`)
    w.files.set(`${ROOT}/${file}`, `${lines.join('\n')}\n`)
    return `+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}\n`).join('')}`
  })
  w.diffs.set(w.next, diffs.join(''))
}

describe('env-sync', () => {
  test('a commit that reads a variable .env.example lacks gets the note', async ($, on) => {
    const w = world(on)
    const r = await $.tool.call({ tool: 'Bash', command: 'git add src/pay.ts && git commit -m pay' })
    expect(r.context).toEqual([NOTE])
    // One git call names the repository and its HEAD before the commit, one after it, one its commits, one their diff.
    expect(w.argv).toEqual([
      `git -C ${ROOT}/src rev-parse --show-toplevel --verify -q HEAD`,
      `git -C ${ROOT}/src rev-parse --show-toplevel --verify -q HEAD`,
      REFLOG,
      `${SHOW} bbb`,
    ])
    expect(w.logs).toEqual(['env variables .env.example lacks: STRIPE_KEY (src/pay.ts:1)'])
  })

  withSidebar('an open sidebar takes the variables and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    // The section belongs to the repository, so a reference file that changes its name keeps one section.
    expect(bar.sections).toEqual([{ key: rootKey(ROOT), title: 'env variables .env.example lacks', lines: ['STRIPE_KEY (src/pay.ts:1)'] }])
    expect(w.logs).toEqual([])
  })

  withSidebar('a later commit that adds the variables clears the entry and writes a new one', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.files.set(`${ROOT}/.env.example`, 'DB_URL=postgres://localhost/app\nSTRIPE_KEY=\n')
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m env' })).context).toBe(undefined)
    expect(bar.cleared).toEqual([rootKey(ROOT)])
    expect(bar.sections).toEqual([{ key: rootKey(ROOT), title: 'env variables .env.example gained', lines: ['STRIPE_KEY'] }])
  })

  test('the finding stays open while one variable is still missing', async ($, on) => {
    const w = world(on)
    w.files = new Map([[`${ROOT}/.env.example`, ''], [PAY, SOURCE]])
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.files.set(`${ROOT}/.env.example`, 'STRIPE_KEY=\n')
    w.next = 'ccc'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m half' })
    expect(w.logs).toEqual([
      'env variables .env.example lacks: STRIPE_KEY (src/pay.ts:1) · DB_URL (src/pay.ts:2)',
      'env variables .env.example lacks: DB_URL (src/pay.ts:2)',
    ])
    w.files.set(`${ROOT}/.env.example`, 'STRIPE_KEY=\nDB_URL=\n')
    w.next = 'ddd'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m rest' })
    // The closing line names what was left, because a variable the file gained earlier already left the finding.
    expect(w.logs[2]).toBe('.env.example now lists the variables it lacked: DB_URL')
  })

  // README item 1: every commit the model runs is checked, so the first of two in one command is too.
  test('each commit of one command is checked, and a read the later one took away is not named', async ($, on) => {
    const w = world(on)
    w.files.set(`${ROOT}/src/mail.ts`, 'const m = process.env.MAIL_KEY\n')
    w.next = 'ccc'
    w.moveLog = 'ccc commit: mail\nbbb commit: pay\naaa commit: old\n'
    w.diffs.set('ccc', '+++ b/src/mail.ts\n@@ -0,0 +1 @@\n+const m = process.env.MAIL_KEY\n')
    w.diffs.set('bbb', '+++ b/src/pay.ts\n@@ -0,0 +1,3 @@\n+const k = process.env.STRIPE_KEY\n+const d = process.env.DB_URL\n+const g = process.env.GONE_KEY\n')
    w.diffs.set('aaa', '+++ b/src/pay.ts\n@@ -0,0 +1 @@\n+const o = process.env.OLD_KEY\n')
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay && git add src/mail.ts && git commit -m mail' })
    expect(w.logs).toEqual(['env variables .env.example lacks: MAIL_KEY (src/mail.ts:1) · STRIPE_KEY (src/pay.ts:1)'])
  })

  // git's reflog: a checkout moves HEAD to a commit the command did not make.
  test('a checkout after the commit leaves the commit checked, not the one it moved to', async ($, on) => {
    const w = world(on)
    w.next = 'zzz'
    w.moveLog = 'zzz checkout: moving from main to other\nbbb commit: pay\naaa commit: old\n'
    w.diffs.set('zzz', '+++ b/src/pay.ts\n@@ -0,0 +1 @@\n+const d = process.env.OTHER_KEY\n')
    w.files.set(PAY, `${SOURCE}const o = process.env.OTHER_KEY\n`)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay && git checkout other' })
    expect(w.logs).toEqual(['env variables .env.example lacks: STRIPE_KEY (src/pay.ts:1)'])
    // A pull alone makes no commit of its own.
    w.next = 'yyy'
    w.moveLog = 'yyy pull: Fast-forward\nzzz checkout: moving from main to other\n'
    expect((await $.tool.call({ tool: 'Bash', command: 'git pull && git commit -m none; true' })).context).toBe(undefined)
  })

  // README item 1: every commit is checked, and a push or a test that fails after it leaves the commit in place.
  test('a commit whose command fails afterwards gets its note beside the error', async ($, on) => {
    world(on)
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m pay && false' })
    expect(r.isError).toBe(true)
    expect(r.context).toEqual([NOTE])
  })

  test('a commit after a cd into the home directory is checked there', async ($, on) => {
    const w = world(on)
    twoRepos(w, [OTHER])
    expect((await $.tool.call({ tool: 'Bash', command: 'cd ~/other && git commit -m pay' })).context).toEqual([OTHER_NOTE])
    expect(w.logs).toHaveLength(1)
  })

  // Measured with `core.logAllRefUpdates=false`: git reflog exits 0 and prints nothing.
  test('a repository that keeps no reflog has its moved HEAD checked', async ($, on) => {
    const w = world(on)
    w.moveLog = ''
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })).context).toEqual([NOTE])
  })

  // README item 8: a finding closes only when the code stops reading the variable, and a renamed file reads it still.
  test('a commit that renames the file keeps the finding and never says the code dropped the read', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.files.delete(PAY)
    w.files.set(`${ROOT}/src/bill.ts`, SOURCE)
    w.next = 'ccc'
    w.diffs.set('ccc', '+++ b/src/bill.ts\n@@ -0,0 +1,2 @@\n+const k = process.env.STRIPE_KEY\n+const d = process.env.DB_URL\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-const k = process.env.STRIPE_KEY\n-const d = process.env.DB_URL\n')
    await $.tool.call({ tool: 'Bash', command: 'git mv src/pay.ts src/bill.ts && git commit -m move' })
    expect(w.logs).toEqual(['env variables .env.example lacks: STRIPE_KEY (src/pay.ts:1)', 'env variables .env.example lacks: STRIPE_KEY (src/bill.ts:1)'])
    // The finding is measured in the new file from here on.
    w.files.set(`${ROOT}/src/bill.ts`, '')
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the code no longer reads: STRIPE_KEY')
  })

  test('the first commit of a repository is checked, and .env.sample is read when .env.example is missing', async ($, on) => {
    const w = world(on)
    w.head = ''
    w.files = new Map([[`${ROOT}/.env.sample`, 'export STRIPE_KEY=\n# DB_URL=\n'], [PAY, SOURCE]])
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m first' })).context).toBe(undefined)
    w.files = new Map([[`${ROOT}/.env.dist`, ''], [PAY, SOURCE]])
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m second' })).context?.[0]).toContain('reads env variables .env.dist lacks: STRIPE_KEY (src/pay.ts:1) · DB_URL (src/pay.ts:2)')
  })

  // A live run: `mkdir lib && cd lib && git init && ... && git commit` wrote "the commit's env reads were not
  // checked: ... posix_spawn 'git'", because git was started in a directory the command had not made yet.
  // A directory that is no repository before the command is no failure, and the commit made in it is checked.
  test('a commit in a repository the command itself makes is checked, and nothing reads as unchecked', async ($, on) => {
    const w = world(on)
    w.notRepo = true
    w.head = ''
    w.reflog = 'commit (initial): pay'
    const r = await $.tool.call({ tool: 'Bash', command: 'mkdir app && cd app && git init -q && git add src/pay.ts && git commit -m pay' })
    expect(r.context).toEqual([NOTE])
    expect(w.logs).toEqual(['env variables .env.example lacks: STRIPE_KEY (src/pay.ts:1)'])
  })

  // README item 1: every commit the model runs is checked, also one the gate finds only inside quotes, a
  // backquote or a word bash builds; a live `bash -c "git commit"` was stopped in deny mode and left unread in note mode.
  test('a commit run through bash -c, a backquote or a built word is checked like any other', async ($, on) => {
    const w = world(on)
    const commands = ['bash -c "git commit -m pay"', '`git commit -m pay`', 'g"i"t commit -m pay', 'git commit -m "explain --dry-run mode"']
    for (const [i, command] of commands.entries()) {
      w.next = `c${i}`
      expect((await $.tool.call({ tool: 'Bash', command })).context, command).toEqual([NOTE])
    }
    w.next = 'd0'
    await $.tool.call({ tool: 'Bash', command: 'cd sub && bash -c "git commit -m pay"' })
    expect(w.argv).toContain(`git -C ${ROOT}/src/sub rev-parse --show-toplevel --verify -q HEAD`)
  })

  // bash(1): a `cd` in a subshell, `$(...)` or a heredoc's text moves nothing, and `pushd` moves the shell as
  // `cd` does. Text alone cannot always tell which applies, so every directory the text names is looked at, and
  // the commit is found where the shell made it.
  // README items 2 and 3: each repository whose HEAD moved is checked once, and only those.
  test('only the repository whose HEAD moved gets a note', async ($, on) => {
    const w = world(on)
    twoRepos(w, [OTHER])
    const r = await $.tool.call({ tool: 'Bash', command: 'cd ../../other && git commit -m pay' })
    expect(r.context?.length).toBe(1)
    expect(r.context?.[0]).toContain(`${OTHER}/.env.example`)
  })

  test('commits in two repositories each get their note', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    expect(r.context?.length).toBe(2)
    expect(r.context).toContain(NOTE)
    expect(r.context?.some(note => note.includes(`${OTHER}/.env.example`))).toBe(true)
  })

  // README item 2: each repository a command committed in gets its note. The unreadable one comes first, so a
  // loop that stops at the first failure loses the note after it.
  test('a reference file that cannot be read in one repository keeps the note of the other', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    w.readFails.add(`${ROOT}/.env.example`)
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    expect(r.context).toEqual([OTHER_NOTE])
    expect(w.logs.filter(l => l.startsWith("the commit's env reads were not checked"))).toHaveLength(1)
  })

  // README: a repository whose git fails leaves the others their notes. One test per git call the commit check
  // makes in a repository: the root lookup, the reflog of a repository the command made, and the diff.
  test('git that cannot name one repository after the commit keeps the note of the other', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    w.gitFailsAfter.add(`${ROOT}/src`)
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    expect(r.context).toEqual([OTHER_NOTE])
    expect(w.logs.filter(l => l.startsWith("the commit's env reads were not checked"))).toHaveLength(1)
  })

  // The same before the command runs. A repository whose HEAD could not be read then gets no note: the reflog
  // would name an older commit as this command's, so ROOT here must not read as a repository the command made.
  test('git that cannot name one repository before the commit keeps the note of the other', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    w.gitFailsBefore.add(`${ROOT}/src`)
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    expect(r.context).toEqual([OTHER_NOTE])
    expect(w.logs.filter(l => l.startsWith("the commit's env reads were not checked"))).toHaveLength(1)
  })

  // The failure line is said once until another comes: a git failure that repeats at the next commit command,
  // before the commit or after it, writes no second line.
  test('git that fails the same way before two commit commands says so once', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    w.gitFailsBefore.add(`${ROOT}/src`)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    w.committed = false
    await $.tool.call({ tool: 'Bash', command: 'git commit -m c; cd ../../other && git commit -m d' })
    expect(w.logs.filter(l => l.startsWith("the commit's env reads were not checked"))).toHaveLength(1)
  })

  test('git that fails the same way after two commit commands says so once', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    w.gitFailsAfter.add(`${ROOT}/src`)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    w.committed = false
    await $.tool.call({ tool: 'Bash', command: 'git commit -m c; cd ../../other && git commit -m d' })
    expect(w.logs.filter(l => l.startsWith("the commit's env reads were not checked"))).toHaveLength(1)
  })

  test('git that cannot read the reflog of a repository the command made keeps the note of the other', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    // ROOT is no repository before the command, so its commit is read from the reflog.
    w.outside = new Set([ROOT, `${ROOT}/src`])
    w.gitFailsAfter.add(ROOT)
    const r = await $.tool.call({ tool: 'Bash', command: 'mkdir -p x; git commit -m a; cd ../../other && git commit -m b' })
    expect(w.argv).toContain(REFLOG)
    expect(r.context).toEqual([OTHER_NOTE])
    expect(w.logs.filter(l => l.startsWith("the commit's env reads were not checked"))).toHaveLength(1)
  })

  test('git that cannot read the diff in one repository keeps the note of the other', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    w.gitFailsAfter.add(ROOT)
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    expect(r.context).toEqual([OTHER_NOTE])
    expect(w.logs.filter(l => l.startsWith("the commit's env reads were not checked"))).toHaveLength(1)
  })

  test('two directories of one repository give one note', async ($, on) => {
    world(on)
    const r = await $.tool.call({ tool: 'Bash', command: 'cd sub && git commit -m pay' })
    expect(r.context).toEqual([NOTE])
  })

  // A directory the command makes inside a repository belongs to it, so an old commit there is not this one.
  test('a directory the command makes inside a repository is read against that repository HEAD', async ($, on) => {
    const w = world(on)
    twoRepos(w, [])
    w.outside = new Set([`${OTHER}/new`])
    const r = await $.tool.call({ tool: 'Bash', command: 'mkdir ../../other/new && cd ../../other/new && git commit -m pay' })
    expect(r.context).toBeUndefined()
  })

  test('a commit is found in the directory the shell ran it in, whichever cd the text holds', async ($, on) => {
    const w = world(on)
    const cases: [string, string][] = [
      ['(cd a && make) && git commit -m pay', `${ROOT}/src/a`],
      ['V=$(cd a && cat VERSION) && git commit -m pay', `${ROOT}/src/a`],
      ["cat > s.sh <<'EOF'\ncd build\nEOF\ngit commit -m pay", `${ROOT}/src/build`],
      ['pushd lib && git commit -m pay', `${ROOT}/src`],
      ['{ cd lib; } && git commit -m pay', `${ROOT}/src`],
    ]
    for (const [i, [command, noRepo]] of cases.entries()) {
      w.outside = new Set([noRepo])
      w.next = `n${i}`
      expect((await $.tool.call({ tool: 'Bash', command })).context, command).toEqual([NOTE])
    }
  })

  // README item 10: in deny mode a finding stops the next push, also one a commit hidden in quotes opened.
  test('in deny mode a commit run through bash -c opens the finding, and the next push stops', async ($, on) => {
    const w = world(on)
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'bash -c "git commit -m pay"' })).context).toEqual([NOTE])
    w.next = w.head
    const r = await $.tool.call({ tool: 'Bash', command: 'git push' })
    expect(r.deny).toBe('stopped: .env.example still lacks 1 variable(s): STRIPE_KEY. Add them with a placeholder value and run the command again; there is no way around this gate.')
    expect(w.ran).toEqual(['bash -c "git commit -m pay"'])
  })

  // Whether a commit was made is HEAD's to say: a text that only names one, or a dry run, moves nothing.
  test('a command that only names a commit says nothing, and one whose directory is unknown says it went unchecked', async ($, on) => {
    const w = world(on)
    w.next = w.head
    for (const command of ['rg "git commit" .', 'git commit --dry-run', 'git log --grep "git commit"']) {
      expect((await $.tool.call({ tool: 'Bash', command })).context, command).toBe(undefined)
    }
    expect(w.argv.filter(a => a.includes(' show '))).toEqual([])
    expect(w.logs).toEqual([])
    await $.tool.call({ tool: 'Bash', command: 'cd "$D" && bash -c "git commit -m pay"' })
    expect(w.logs).toEqual(['the commit\'s env reads were not checked: the commit\'s directory is not known: cd "$D"'])
  })

  // README item 1: a commit whose message names `--dry-run` or `-h` was left unchecked; HEAD tells a real dry run.
  test('a commit with a flag in its message is checked, and a dry run that moves no HEAD says nothing', async ($, on) => {
    const w = world(on)
    for (const [i, command] of ['git commit -m "explain --dry-run mode"', 'git commit -m "fix -h" && git push --dry-run'].entries()) {
      w.next = `c${i}`
      expect((await $.tool.call({ tool: 'Bash', command })).context, command).toEqual([NOTE])
    }
    w.next = w.head
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit --dry-run' })).context).toBe(undefined)
    expect(w.argv.filter(a => a.includes(' show '))).toHaveLength(2)
  })

  // HEAD of a repository that was not there before says nothing about a commit: a clone has one too.
  test('a repository the command reaches anew holds no new commit unless its last move was one', async ($, on) => {
    const w = world(on)
    w.notRepo = true
    w.reflog = 'clone: from https://example.com/app.git'
    const r = await $.tool.call({ tool: 'Bash', command: 'git clone https://example.com/app.git; cd app; git commit -m pay; true' })
    expect(r.context).toBe(undefined)
    expect(w.argv.filter(a => a.includes(' show '))).toEqual([])
    expect(w.logs).toEqual([])
  })

  // README item 10: a finding closes when the code stops reading the variable, and a repository that is gone
  // reads nothing, so its finding never holds the gate shut.
  test('a finding whose repository is gone closes, and the gate opens', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.command.run(run('mode deny'))
    w.files = new Map()
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the code no longer reads: STRIPE_KEY')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · no variable is open')
  })

  test('no note for another command, a failed or empty commit, no reference file, outside a repository, or when off', async ($, on) => {
    const w = world(on)
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' })).context).toBe(undefined)
    w.commitFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    w.commitFails = false
    w.next = 'aaa'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    w.next = 'ddd'
    w.files = new Map()
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    w.notRepo = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).context).toBe(undefined)
    // With no reference file the changed files' names are asked for, never their lines.
    expect(w.argv.filter(a => a.includes('--unified=0'))).toEqual([])
    expect((await $.command.run(run('off'))).text).toBe('off: commits are not checked')
    const before = w.argv.length
    await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })
    expect(w.argv.length).toBe(before)
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no variable is open')
    expect(w.logs).toEqual([])
  })

  test('in deny mode a push stops while the reference file lacks a variable, and runs once it lists them', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    expect((await $.command.run(run('mode deny'))).text).toBe('mode deny: git commit, push and merge stop while the reference file lacks a variable')
    const denied = await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
    expect(denied.deny).toContain('stopped: .env.example still lacks 1 variable(s): STRIPE_KEY')
    expect(denied.result).toBe(undefined)
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' })).result).toBe('ok')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · .env.example lacks STRIPE_KEY')
    w.files.set(`${ROOT}/.env.example`, 'DB_URL=\nSTRIPE_KEY=\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git merge main' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('.env.example now lists the variables it lacked: STRIPE_KEY')
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
  })

  // The model runs commands through other plugins, and the gate holds the model.
  test('only the person turns the mod off or changes its mode; another caller reads the status', async ($, on) => {
    const w = world(on)
    const from = async (args: string, origin: unknown) => (await $.command.run({ ...run(args), origin } as never)).text
    for (const origin of [{ kind: 'plugin', name: 'self-command' }, { kind: 'plugin', name: 'x', asUser: true }, { kind: 'sdk' }, { kind: 'scheduled-trigger' }]) {
      for (const args of ['off', ' off\n', 'mode note', 'mode\tdeny', 'mode\ndeny']) expect(await from(args, origin), args).toContain('ignored: only an off or a mode you run yourself works')
      expect(await from('', origin)).toContain('on · mode note · no variable is open')
    }
    expect([...w.store.keys()]).toEqual([])
    expect(await from('mode deny', { kind: 'bridge' })).toContain('mode deny:')
    expect(await from('on', { kind: 'plugin', name: 'x' })).toContain('on:')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    // Every window shares the store: another one turned deny mode on, and this one never ran the command.
    w.store.set('mode', 'deny')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('STRIPE_KEY')
    w.store.set('enabled', false)
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    const before = w.argv.length
    w.next = 'ccc'
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m more' })).context).toBe(undefined)
    expect(w.argv.length).toBe(before)
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · .env.example lacks STRIPE_KEY')
  })

  // README item 10: there is no bypass. Which files a commit holds is read from a command the shell runs
  // (`git add x && git commit`), so the gate does not read the index and every commit stops alike.
  test('every commit, push and merge stops while a finding stands, also one that only asks git', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.command.run(run('mode deny'))
    w.next = 'ccc'
    for (const command of ['git commit -m docs', 'git add README.md && git commit -m docs', 'git commit -am wip', 'git commit --dry-run', 'git push --help', 'bash -c "git push"']) {
      expect((await $.tool.call({ tool: 'Bash', command })).deny, command).toContain('STRIPE_KEY')
    }
    // No stopped commit ran: HEAD is still the first commit's.
    expect(w.head).toBe('bbb')
  })

  // README item 10: the gate measures the findings it holds, each in its own repository, and stops while
  // one stands. It needs neither the command's directory nor a repository there to do so.
  test('a gate stops a guarded command whose own directory it cannot read', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'cd $D && git commit -m x' })).deny).toContain('STRIPE_KEY')
    w.notRepo = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('STRIPE_KEY')
    w.notRepo = false
    // A reference file that is gone lists nothing, and the file still reads the variable.
    w.files.delete(`${ROOT}/.env.example`)
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toBe('stopped: .env.example still lacks 1 variable(s): STRIPE_KEY. Add them with a placeholder value and run the command again; there is no way around this gate.')
    expect(w.head).toBe('bbb')
  })

  test('a gate that cannot read its settings stops a guarded command in deny mode and nothing in note mode', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.storeFails = true
    // The last mode read is note: the push runs.
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    w.storeFails = undefined
    await $.command.run(run('mode deny'))
    w.storeFails = true
    const denied = await $.tool.call({ tool: 'Bash', command: 'git push' })
    expect(denied.deny).toMatch(/^stopped: the gate could not measure the open variables \(.+\)\. Run the command again; there is no way around this gate\.$/)
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' })).result).toBe('ok')
  })

  // README item 10: the gate measures every finding before it stops a command. A repository it cannot measure
  // keeps the gate shut, and the others are still measured and closed.
  test('a gate that cannot read one repository stops the command and still closes the other', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    await $.command.run(run('mode deny'))
    w.readFails.add(`${ROOT}/.env.example`)
    w.files.set(`${OTHER}/.env.example`, 'DB_URL=\nSTRIPE_KEY=\n')
    const denied = await $.tool.call({ tool: 'Bash', command: 'git push' })
    expect(denied.deny).toMatch(/^stopped: the gate could not measure the open variables \(.+\)\. Run the command again; there is no way around this gate\.$/)
    expect(w.logs).toContain(`${OTHER}/.env.example now lists the variables it lacked: STRIPE_KEY`)
    w.readFails.clear()
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · .env.example lacks STRIPE_KEY')
  })

  test('the turn end measures the open variable again and the next prompt carries the note', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    // No turn has ended yet, so the model is owed nothing.
    await prompt('first')
    expect(notes[0]).toEqual([])
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await prompt('second')
    expect(notes[1]?.[0]).toBe('env-sync: .env.example still lacks 1 env variable(s) the code reads: STRIPE_KEY (src/pay.ts). Add them to .env.example with a placeholder value, or take the reads out.')
    // One note per turn: the next prompt without a turn in between carries none.
    await prompt('third')
    expect(notes[2]).toEqual([])
    // The reference file lists it now: the turn's end closes the finding and owes no note.
    w.files.set(`${ROOT}/.env.example`, 'DB_URL=\nSTRIPE_KEY=\n')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('.env.example now lists the variables it lacked: STRIPE_KEY')
    await prompt('fourth')
    expect(notes[3]).toEqual([])
  })

  test('a variable the code stopped reading closes the finding, and an unreadable file keeps it', async ($, on) => {
    const w = world(on)
    w.files.set(`${ROOT}/.env.example`, '')
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('STRIPE_KEY · DB_URL')
    // The file reads one of them now, and nothing reads the other.
    w.files.set(PAY, 'const d = process.env.DB_URL\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('1 variable(s): DB_URL')
    // The file is gone: nothing reads either, so the finding closes and the gate opens.
    w.files.delete(PAY)
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the code no longer reads: DB_URL')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · no variable is open')
  })

  // README item 8: a finding closes only when its own reference file lists the variable or its own file
  // stops reading it. A shell that moved into another repository measures neither.
  test('a finding is measured in the repository it came from after the shell moved to another one', async ($, on) => {
    const w = world(on)
    const other = '/Users/u/other'
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.top = other
    w.files.set(`${other}/.env.example`, '')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs).toEqual(['env variables .env.example lacks: STRIPE_KEY (src/pay.ts:1)'])
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('STRIPE_KEY')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · .env.example lacks STRIPE_KEY')
  })

  // README item 8: the texts name a reference file bare only in the repository the session started in. A lone
  // finding in another repository read bare would send the model to the session's own file, where adding the
  // variable never closes it, and in deny mode nothing else opens the gate.
  test('a finding in a repository the session did not start in names its reference file by its full path', async ($, on) => {
    const w = world(on)
    const other = '/Users/u/lib'
    const notes: (readonly string[])[] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => { notes.push(e.context ?? []); return { text: e.text } })
    w.files.set(`${other}/.env.example`, '')
    w.files.set(`${other}/src/pay.ts`, SOURCE)
    await $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u' })
    w.top = other
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    expect(w.logs.at(-1)).toBe(`env variables ${other}/.env.example lacks: STRIPE_KEY (src/pay.ts:1) · DB_URL (src/pay.ts:2)`)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.prompt.submit({ text: 'next', origin: { kind: 'user' }, wait: true } as never)
    expect(notes).toEqual([[`env-sync: ${other}/.env.example still lacks 2 env variable(s) the code reads: STRIPE_KEY (src/pay.ts) · DB_URL (src/pay.ts). Add them to ${other}/.env.example with a placeholder value, or take the reads out.`]])
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toBe(`stopped: ${other}/.env.example still lacks 2 variable(s): STRIPE_KEY · DB_URL. Add them with a placeholder value and run the command again; there is no way around this gate.`)
  })

  test('a git error is logged once and the commit result stays', async ($, on) => {
    const w = world(on)
    w.showFails = true
    expect(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).toEqual({ result: 'ok' })
    w.next = 'eee'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m y' })
    expect(w.logs).toEqual(["the commit's env reads were not checked: git show failed"])
  })

  // The engine's contract: `isStdoutTruncated` says the output was cut, so the reads past the cut are unknown.
  test('a diff the engine cut is said unchecked, never read as the whole commit', async ($, on) => {
    const w = world(on)
    w.showCut = true
    await $.tool.call({ tool: 'Bash', command: 'git commit -m vendor' })
    expect(w.logs).toEqual(["the commit's env reads were not checked: git's answer is too long to read whole"])
  })

  withSidebar('a commit in a directory the shell expands is not checked, and the reason is a yellow sidebar entry', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [], kinds: [] }
    seatSidebar(on, bar)
    expect(await $.tool.call({ tool: 'Bash', command: 'cd $D && git commit -m x' })).toEqual({ result: 'ok' })
    expect(bar.sections).toEqual([{ key: 'unchecked', title: 'not checked', lines: ["the commit's env reads were not checked: the commit's directory is not known: cd $D"] }])
    expect(bar.kinds).toEqual(['warn'])
    expect(w.logs).toEqual([])
  })

  // README item 3: the first reference file from the reading file's directory up to the root is the one used, so a
  // variable only the root file lists is still missing for the package.
  test('a read is checked against the nearest reference file above its file', async ($, on) => {
    const w = world(on)
    commitFiles(w, { 'apps/web/src/a.ts': ['WEB_KEY', 'ROOT_KEY', 'NEW_KEY'], 'src/b.ts': ['ROOT_KEY', 'WEB_KEY'] })
    w.files.set(`${ROOT}/.env.example`, 'ROOT_KEY=\n')
    w.files.set(`${ROOT}/apps/web/.env.example`, 'WEB_KEY=\n')
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m web' })
    expect(r.context).toEqual([
      'env-sync: this commit reads env variables apps/web/.env.example lacks: ROOT_KEY (apps/web/src/a.ts:2) · NEW_KEY (apps/web/src/a.ts:3). Add them to apps/web/.env.example with a placeholder value, never a real secret.',
      'env-sync: this commit reads env variables .env.example lacks: WEB_KEY (src/b.ts:2). Add them to .env.example with a placeholder value, never a real secret.',
    ])
    expect(w.logs).toEqual(['env variables apps/web/.env.example lacks: ROOT_KEY (apps/web/src/a.ts:2) · NEW_KEY (apps/web/src/a.ts:3); .env.example lacks: WEB_KEY (src/b.ts:2)'])
  })

  // README item 3: the search ends at the repository root, and a read with no reference file up to it is not checked.
  test('a package is checked without a reference file at the root, and one above the repository is not used', async ($, on) => {
    const w = world(on)
    commitFiles(w, { 'apps/web/a.ts': ['WEB_KEY'], 'tools/b.ts': ['TOOL_KEY'] })
    w.files.set('/Users/u/.env.example', '')
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m none' })).context).toBe(undefined)
    // The changed files' names are asked for once, never their lines.
    expect(w.argv.filter(a => a.includes('--unified=0'))).toEqual([])
    expect(w.argv.filter(a => a.includes('--name-only'))).toHaveLength(1)
    w.files.set(`${ROOT}/apps/web/.env.template`, 'OTHER=\n')
    w.next = 'ccc'
    commitFiles(w, { 'apps/web/a.ts': ['WEB_KEY'], 'tools/b.ts': ['TOOL_KEY'] })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m web' })
    expect(w.logs).toEqual(['env variables apps/web/.env.template lacks: WEB_KEY (apps/web/a.ts:1)'])
  })

  test('.env.template and .env.local.example are reference files, after the older names', async ($, on) => {
    const w = world(on)
    w.files.delete(`${ROOT}/.env.example`)
    w.files.set(`${ROOT}/.env.local.example`, 'STRIPE_KEY=\nDB_URL=\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m a' })).context).toBe(undefined)
    w.files.set(`${ROOT}/.env.template`, 'STRIPE_KEY=\n')
    w.next = 'ccc'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m b' })
    w.files.set(`${ROOT}/.env.dist`, 'DB_URL=\n')
    w.next = 'ddd'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m c' })
    // The open variable is measured against the file that comes first now, which lists it.
    expect(w.logs).toEqual([
      'env variables .env.template lacks: DB_URL (src/pay.ts:2)',
      '.env.dist now lists the variables it lacked: DB_URL',
      'env variables .env.dist lacks: STRIPE_KEY (src/pay.ts:1)',
    ])
  })

  // README item 8: a name two packages read is missing from two files, and adding it to one closes only that one.
  withSidebar('one name missing from two reference files stays open until both list it', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    commitFiles(w, { 'api/a.ts': ['KEY'], 'web/a.ts': ['KEY'] })
    w.files.set(`${ROOT}/api/.env.example`, '')
    w.files.set(`${ROOT}/web/.env.example`, '')
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m both' })).context).toHaveLength(2)
    expect(bar.sections).toEqual([{ key: rootKey(ROOT), title: 'env variables the reference files lack', lines: ['KEY (api/a.ts:1, not in api/.env.example)', 'KEY (web/a.ts:1, not in web/.env.example)'] }])
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toBe('stopped: api/.env.example still lacks 1 variable(s): KEY; web/.env.example still lacks 1 variable(s): KEY. Add them with a placeholder value and run the command again; there is no way around this gate.')
    w.files.set(`${ROOT}/api/.env.example`, 'KEY=\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('stopped: web/.env.example still lacks 1 variable(s): KEY.')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · web/.env.example lacks KEY')
    w.files.set(`${ROOT}/web/.env.example`, 'KEY=\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(bar.sections).toEqual([{ key: rootKey(ROOT), title: 'env variables web/.env.example gained', lines: ['KEY'] }])
  })

  test('two reference files that gain the variable together are each named once', async ($, on) => {
    const w = world(on)
    commitFiles(w, { 'api/a.ts': ['KEY'], 'web/a.ts': ['KEY'] })
    w.files.set(`${ROOT}/api/.env.example`, '')
    w.files.set(`${ROOT}/web/.env.example`, '')
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => { notes.push([...(e.context ?? [])]); return { text: e.text } })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m both' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes[0]?.map(note => note.slice(0, note.indexOf(' still')))).toEqual(['env-sync: api/.env.example', 'env-sync: web/.env.example'])
    w.files.set(`${ROOT}/api/.env.example`, 'KEY=\n')
    w.files.set(`${ROOT}/web/.env.example`, 'KEY=\n')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('api/.env.example now lists the variables it lacked: KEY · web/.env.example now lists the variables it lacked: KEY')
  })

  // README item 8: each measure looks the reference file up again.
  test('a nearer reference file added later is the one an open variable is measured against', async ($, on) => {
    const w = world(on)
    commitFiles(w, { 'web/a.ts': ['KEY', 'OTHER'] })
    w.files.set(`${ROOT}/.env.example`, '')
    await $.command.run(run('mode deny'))
    await $.tool.call({ tool: 'Bash', command: 'git commit -m web' })
    w.files.set(`${ROOT}/web/.env.example`, 'KEY=\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('stopped: web/.env.example still lacks 1 variable(s): OTHER.')
    w.files.set(`${ROOT}/web/.env.example`, 'KEY=\nOTHER=\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('web/.env.example now lists the variables it lacked: OTHER')
  })

  // The closing line says which side closed the finding, and web's file gained nothing here.
  test('a read dropped in one package is not followed to another package that reads the same name', async ($, on) => {
    const w = world(on)
    w.files.set(`${ROOT}/api/.env.example`, '')
    w.files.set(`${ROOT}/web/.env.example`, 'KEY=\n')
    commitFiles(w, { 'api/a.ts': ['KEY'] })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m api' })
    w.files.delete(`${ROOT}/api/a.ts`)
    w.next = 'ccc'
    commitFiles(w, { 'web/a.ts': ['KEY'] })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m move' })
    expect(w.logs).toEqual(['env variables api/.env.example lacks: KEY (api/a.ts:1)', 'the code no longer reads: KEY'])
  })

  // One finding per repository: each is measured against its own root and reference file and has its own
  // section, so closing one leaves the other, also when both repositories end in the same directory name.
  withSidebar('two repositories keep a finding each, and one closing leaves the other standing', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    const other = '/Users/u/b/app'
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.top = other
    w.files.set(`${other}/.env.example`, '')
    w.files.set(`${other}/src/pay.ts`, SOURCE)
    w.next = 'ccc'
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    // A repository the session did not start in is named by the full path of its reference file.
    expect(r.context).toEqual([`env-sync: this commit reads env variables ${other}/.env.example lacks: STRIPE_KEY (src/pay.ts:1) · DB_URL (src/pay.ts:2). Add them to ${other}/.env.example with a placeholder value, never a real secret.`])
    const [first, second] = bar.sections.map(s => s.key)
    expect(first).not.toBe(second)
    // README item 8: every text names the reference file, so the status says which file lacks which variable.
    expect((await $.command.run(run(''))).text).toBe(`on · mode note · .env.example lacks STRIPE_KEY; ${other}/.env.example lacks STRIPE_KEY · DB_URL`)
    await $.command.run(run('mode deny'))
    w.files.set(`${ROOT}/.env.example`, 'DB_URL=\nSTRIPE_KEY=\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toBe(`stopped: ${other}/.env.example still lacks 2 variable(s): STRIPE_KEY · DB_URL. Add them with a placeholder value and run the command again; there is no way around this gate.`)
    expect(bar.cleared).toEqual([first])
    expect(bar.sections).toEqual([
      { key: second, title: `env variables ${other}/.env.example lacks`, lines: ['STRIPE_KEY (src/pay.ts:1)', 'DB_URL (src/pay.ts:2)'] },
      { key: first, title: 'env variables .env.example gained', lines: ['STRIPE_KEY'] },
    ])
    expect((await $.command.run(run(''))).text).toBe(`on · mode deny · ${other}/.env.example lacks STRIPE_KEY · DB_URL`)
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toMatch(/^stopped: the gate could not measure the open variables/)
    await start()
    expect(w.logs.at(-1)).toBe('the session start step failed, no implementation for command.register; no implementation for store.get')
  })

  // AGENTS.md rule 8: a root lookup that fails is said once and falls back. The session started in ROOT/src, so
  // the repository at ROOT is still its own and its reference file is named bare.
  test('git that does not run at the session start is said, and the session own reference file stays bare', async ($, on) => {
    const w = world(on)
    w.gitFailsBefore.add(`${ROOT}/src`)
    await $.session.start({ surface: null, isInteractive: true, cwd: `${ROOT}/src` })
    expect(w.logs).toEqual(['the session start step failed, no implementation for process.run'])
    w.gitFailsBefore.clear()
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })).context).toEqual([NOTE])
  })

  // AGENTS.md rules 2 and 8: the line of a failed step goes to the sidebar while it takes it, once per step.
  withSidebar('an open sidebar takes the line of a failed step once, in yellow, and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [], kinds: [] }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.storeFails = true
    expect((await end('t1')).text).toBe('done')
    await end('t2')
    expect(w.logs.slice(1)).toEqual(['the turn end step failed, no implementation for store.get'])
  })

  // README item 9: every open finding is measured at the turn's end, each in its own repository. One that
  // cannot be read leaves the others measured, and the failure is still said.
  test('a reference file that cannot be read at the turn end leaves the other repositories measured', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    twoRepos(w, [ROOT, OTHER])
    await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    w.readFails.add(`${ROOT}/.env.example`)
    w.files.set(`${OTHER}/.env.example`, 'DB_URL=\nSTRIPE_KEY=\n')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs).toContain(`${OTHER}/.env.example now lists the variables it lacked: STRIPE_KEY`)
    expect(w.logs.filter(l => l.startsWith('the turn end step failed'))).toHaveLength(1)
  })

  // README item 9: what is left after the turn's end reaches the model with the next prompt, also when one
  // repository could not be measured: its finding still stands.
  test('a turn end that fails in one repository still owes the model the notes of what stands', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    twoRepos(w, [ROOT, OTHER])
    await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    w.readFails.add(`${ROOT}/.env.example`)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[
      'env-sync: .env.example still lacks 1 env variable(s) the code reads: STRIPE_KEY (src/pay.ts). Add them to .env.example with a placeholder value, or take the reads out.',
      `env-sync: ${OTHER}/.env.example still lacks 1 env variable(s) the code reads: STRIPE_KEY (src/pay.ts). Add them to ${OTHER}/.env.example with a placeholder value, or take the reads out.`,
    ]])
  })

  // A store that cannot be read at the turn's end leaves the finding standing, and the prompt reads it again.
  test('a turn end that cannot read its settings still owes the note', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    w.storeFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = undefined
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([['env-sync: .env.example still lacks 1 env variable(s) the code reads: STRIPE_KEY (src/pay.ts). Add them to .env.example with a placeholder value, or take the reads out.']])
  })

  // A note is owed to the mod as it stands at the prompt: one turned off since the turn ended owes nothing.
  test('a turn that ends while the mod is off owes nothing, also once it is on again', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.store.set('enabled', false)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    w.store.set('enabled', true)
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[]])
  })

  test('a note owed at the turn end is not sent once another window turned the mod off', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = true
    await prompt('locked')
    expect(notes).toEqual([[]])
    expect(w.logs.slice(1)).toEqual(['the prompt step failed, no implementation for store.get'])
    w.storeFails = undefined
    await prompt('free')
    expect(notes[1]).toEqual(['env-sync: .env.example still lacks 1 env variable(s) the code reads: STRIPE_KEY (src/pay.ts). Add them to .env.example with a placeholder value, or take the reads out.'])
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    const said = w.logs.length
    beneath = true
    w.startFails = true
    await expect($.session.start({ surface: null, isInteractive: true, cwd: '/Users/u' })).rejects.toThrow(/^no implementation for session\.start/)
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
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    beneath = true
    await expect(prompt('lost')).rejects.toThrow(/^no implementation for prompt\.submit/)
    beneath = false
    await prompt('again')
    expect(notes).toEqual([['env-sync: .env.example still lacks 1 env variable(s) the code reads: STRIPE_KEY (src/pay.ts). Add them to .env.example with a placeholder value, or take the reads out.']])
    await prompt('after')
    expect(notes.at(-1)).toEqual([])
    expect(w.logs).toHaveLength(1)
  })

  // plan-split drops a prompt, and one it dropped never reached the model.
  test('a prompt dropped beneath the mod leaves the note owed for the next one', async ($, on) => {
    world(on)
    let isDropped = true
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      if (isDropped) return { drop: 'stopped by another mod' }
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.prompt.submit({ text: 'dropped', origin: { kind: 'composer' }, wait: false })
    isDropped = false
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toHaveLength(1)
    expect(notes[0]?.[0]).toContain('.env.example still lacks 1 env variable(s)')
  })

  // The gate let the command through, so a failure beneath it is the command's own, not a gate that could not measure.
  test('a command the gate let through that fails beneath the mod reaches the caller as it came, in deny mode with a finding open', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.bashFails = true
    await expect($.tool.call({ tool: 'Bash', command: 'ls' })).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toHaveLength(said)
  })

  // AGENTS.md rule 1: a mod that is off writes nothing, a failure of its own step included.
  test('a mod that is off says nothing when its settings cannot be read', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.command.run(run('off'))
    const said = w.logs.length
    w.storeFails = true
    await $.tool.call({ tool: 'Bash', command: 'git commit -m more' })
    await $.tool.call({ tool: 'Bash', command: 'git push' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(w.logs).toHaveLength(said)
  })

  // AGENTS.md rule 3: work that ends after the mod was turned off writes nothing.
  test('a commit whose command ends after the mod was turned off is not checked', async ($, on) => {
    const w = world(on)
    w.during = async () => { await $.command.run(run('off')) }
    expect((await $.tool.call({ tool: 'Bash', command: 'npm test && git commit -m pay' })).context).toBe(undefined)
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no variable is open')
    // Another window turns it off while the command runs here.
    await $.command.run(run('on'))
    w.next = 'ccc'
    w.during = () => { w.store.set('enabled', false); return Promise.resolve() }
    expect((await $.tool.call({ tool: 'Bash', command: 'npm test && git commit -m more' })).context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  test('a mod turned off while it checks a commit opens nothing and says nothing', async ($, on) => {
    const w = world(on)
    w.duringRead = () => $.command.run(run('off'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })).context).toBe(undefined)
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no variable is open')
  })

  test('a mod turned off while it checks the second of two repositories hands the model no note', async ($, on) => {
    const w = world(on)
    twoRepos(w, [ROOT, OTHER])
    w.duringRead = async path => path.startsWith(OTHER) && $.command.run(run('off'))
    const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m a; cd ../../other && git commit -m b' })
    expect(r.context).toBe(undefined)
  })

  test('a mod turned off while its gate measures stops nothing, and closes nothing', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.duringRead = () => $.command.run(run('off'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toBe(undefined)
    await $.command.run(run('on'))
    w.files.set(`${ROOT}/.env.example`, 'DB_URL=\nSTRIPE_KEY=\n')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toBe(undefined)
    expect(w.logs).toHaveLength(said)
  })

  // A subagent commits while the main loop works: a measure that began before that commit knows less.
  test('a variable another commit reports while a measure runs stays open', async ($, on) => {
    const w = world(on)
    await $.tool.call({ tool: 'Bash', command: 'git commit -m pay' })
    await $.command.run(run('mode deny'))
    w.files.set(`${ROOT}/.env.example`, 'DB_URL=\nSTRIPE_KEY=\n')
    w.files.set(`${ROOT}/src/mail.ts`, 'const m = process.env.MAIL_KEY\n')
    w.diffs.set('ccc', '+++ b/src/mail.ts\n@@ -0,0 +1 @@\n+const m = process.env.MAIL_KEY\n')
    w.next = 'ccc'
    w.duringRead = async () => {
      w.duringRead = undefined
      await $.command.run(run('mode note'))
      await $.tool.call({ tool: 'Bash', command: 'git commit -m mail' })
      await $.command.run(run('mode deny'))
    }
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('still lacks 1 variable(s): MAIL_KEY')
  })

  test('only the word mode is the mode command, and the store keeps what it held', async ($, on) => {
    const w = world(on)
    expect((await $.command.run(run('modedeny'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect((await $.command.run(run('mode deny now'))).text).toBe('mode expects note or deny')
    expect(w.store.has('mode')).toBe(false)
  })
})
