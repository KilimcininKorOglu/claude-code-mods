import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { bareError, commitDirs, denyText, diffReads, dirsUp, doneLines, doneLog, doneTitle, errorText, failsClosed, fileReads, isCommit, isGuarded, isHomeRoot, lackTitle, listedNames, logText, modeOf, newCommits, noteText, openNote, openReads, READ_HINT, REFERENCE_FILES, referenceLabel, repoOf, rootKey, sidebarLines, variableKey, type EnvRead, type Groups, type Line, type Mode, type Open, type Repo } from './env'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/**
 * The git call that prints a commit's added lines. A name outside ASCII stays as it is on disk, a renamed file
 * is shown with every line it holds, and no diff or log setting of the person's changes the output. Only the files
 * whose changed lines may read a variable are shown, so a large file beside them does not fill the output.
 */
const SHOW = [
  '-c', 'core.quotePath=false', 'show', '--root', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '--format=', '--unified=0',
  '--inter-hunk-context=0', '--no-color', '--no-ext-diff', '--no-textconv', `-G${READ_HINT}`,
]

/** The git call that names the files a commit changed, each ended by a NUL, so no name is quoted. */
const NAMES = ['show', '--root', '--no-renames', '--format=', '--name-only', '-z']

/** The sidebar section of a commit the mod could not check, apart from every repository's finding. */
const UNCHECKED_KEY = 'unchecked'

/** One repository's finding: the variables it holds open. */
type Finding = { open: Open[] }

/**
 * What one measure read of a repository, so each file is read once in it: the reference file each directory holds,
 * and the names each reference file lists. The next measure starts from an empty one and reads the disk again.
 */
type Sources = { root: string; found: Map<string, string | undefined>; listed: Map<string, ReadonlySet<string>> }

const sourcesOf = (root: string): Sources => ({ root, found: new Map(), listed: new Map() })

/** A read of the commit with the reference file it is checked against. */
type CheckedRead = EnvRead & { reference: string }

/**
 * The on/off setting and the mode as the store held them at the last read; the last commit error and the
 * last failure of each hook step, so the same one is said once. `findings` holds one finding per repository
 * root, so each is measured where it came from wherever the shell went since. `owed` says the model is owed
 * a note at the next prompt, set at the turn's end while a finding stands. `home` is the repository the
 * session started in, the one whose reference files the texts name by their path from its root.
 */
type State = { enabled: boolean; mode: Mode; lastError?: string; lastErrors: Map<string, string>; findings: Map<string, Finding>; owed: boolean; home?: string }

/**
 * Reads the on/off setting and the mode from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.mode = modeOf(String(await $.store.get(MODE_KEY))) ?? 'note'
}

/**
 * Every directory the command's commits may run in, the HEAD of each repository among them before the command,
 * and the directories git could not read then.
 */
type Before = { dirs: string[]; heads: Map<string, string>; unread: Set<string> }

/** A repository and the commits one command made in it, newest first. */
type Made = { root: string; commits: string[] }

/** The most moves of HEAD read after a command. */
const MAX_MOVES = 100

/**
 * Writes a failure line only when it differs from the last one of the same step, so a failure that repeats
 * at every turn's end is said once, and a new one is said at once. A mod that is off writes none.
 */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (!state.enabled || text === state.lastErrors.get(step)) return
  state.lastErrors.set(step, text)
  await toPerson($, 'failed', 'a step failed', [{ text, kind: 'warn' }], text)
}

/** A failed hook's error as the person reads it; a hook cut at its time limit carries no message. */
function failureLine(error: { message?: string }): string {
  return bareError(error.message ?? 'it took too long')
}

/**
 * A failed hook's `.catch`: the event goes on as it would without the mod, and the person reads the line
 * once until the step fails another way. An event that failed beneath the mod rejects the replay again, and
 * that rejection reaches the caller as it came, with no line from the mod.
 */
async function goOn<R>($: EngineInterface, state: State, step: string, line: string, replay: () => Promise<R>): Promise<R> {
  const r = await replay()
  await logOnce($, state, step, line)
  return r
}

/**
 * Writes an error once until a different one comes: a yellow entry in the sidebar's stream while it is
 * open, else the transcript line. A mod that is off writes none.
 */
async function report($: EngineInterface, state: State, err: unknown): Promise<void> {
  if (!state.enabled) return
  const text = errorText(err)
  if (text === state.lastError) return
  state.lastError = text
  const line = `the commit's env reads were not checked: ${text}`
  await toPerson($, UNCHECKED_KEY, 'not checked', [{ text: line, kind: 'warn' }], line)
}

/** One git call in the repository. The engine keeps the first 4 MiB of an answer, and a cut one is no answer. */
async function git($: EngineInterface, root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const r = await $.process.run(['git', ...args], { cwd: root, timeoutMs: 10_000 })
  if (r.isStdoutTruncated) throw new Error("git's answer is too long to read whole")
  return { ok: r.exitCode === 0, out: r.stdout }
}

/**
 * The repository the directory is in, asked from the session's directory with `-C`: the command may make the
 * directory or the repository itself, and git cannot start in a directory that is not there yet.
 */
async function repoAt($: EngineInterface, dir: string): Promise<Repo | undefined> {
  const r = await $.process.run(['git', '-C', dir, 'rev-parse', '--show-toplevel', '--verify', '-q', 'HEAD'], { cwd: await $.session.root(), timeoutMs: 10_000 })
  return repoOf(r.exitCode, r.stdout)
}

/**
 * The directory, or its nearest parent that is there before the command: a directory the command makes inside a
 * repository belongs to that repository, whose HEAD before the command is the one a commit there moves.
 */
async function standingDir($: EngineInterface, dir: string): Promise<string> {
  let at = dir
  while (at !== '/' && !(await $.fs.exists(at))) at = at.slice(0, at.lastIndexOf('/')) || '/'
  return at
}

/**
 * The directories this command's commits may run in and the HEAD of each of their repositories before the
 * command runs. Only the check after the commit reads it; the gate measures the roots its findings came from.
 * A directory git cannot read is reported and kept in `unread`, and the other directories are still read.
 */
async function beforeCommit($: EngineInterface, state: State, command: string): Promise<Before | undefined> {
  let dirs: string[]
  try {
    dirs = commitDirs(command, await $.session.cwd(), await $.env.get('HOME'))
  } catch (err) {
    await report($, state, err)
    return undefined
  }
  const heads = new Map<string, string>()
  const unread = new Set<string>()
  for (const dir of dirs) {
    try {
      const repo = await repoAt($, await standingDir($, dir))
      if (repo !== undefined) heads.set(repo.root, repo.head)
    } catch (err) {
      unread.add(dir)
      await report($, state, err)
    }
  }
  return { dirs, heads, unread }
}

/** The reference file a directory holds, named from the repository root, or undefined when it holds none. */
async function referenceIn($: EngineInterface, src: Sources, dir: string): Promise<string | undefined> {
  if (src.found.has(dir)) return src.found.get(dir)
  const paths = REFERENCE_FILES.map(name => (dir === '' ? name : `${dir}/${name}`))
  const there = await Promise.all(paths.map(path => $.fs.exists(`${src.root}/${path}`)))
  const found = paths[there.indexOf(true)]
  src.found.set(dir, found)
  return found
}

/**
 * The reference file a file of the repository is checked against: the one in its own directory, else in the nearest
 * directory above it, up to the repository root and never past it. Undefined when none of them holds one.
 */
async function referenceOf($: EngineInterface, src: Sources, file: string): Promise<string | undefined> {
  for (const dir of dirsUp(file)) {
    const reference = await referenceIn($, src, dir)
    if (reference !== undefined) return reference
  }
  return undefined
}

/** The names a reference file lists. */
async function listedIn($: EngineInterface, src: Sources, reference: string): Promise<ReadonlySet<string>> {
  const listed = src.listed.get(reference) ?? listedNames(await $.fs.read(`${src.root}/${reference}`))
  src.listed.set(reference, listed)
  return listed
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, key: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({ consumer: 'env-sync', key, title, lines, until: 'stream' })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the sidebar entries of one repository, so a variable that was added leaves no warning behind. */
async function dropEntry($: EngineInterface, key: string): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: 'env-sync', key })
  } catch {
    // The sidebar mod is not installed.
  }
}

/**
 * Whether the file whose added lines read this variable still reads it. A file that is no longer there
 * reads nothing; one that is there and cannot be read counts as still reading, because it proves nothing.
 */
async function stillRead($: EngineInterface, root: string, open: { name: string; file: string }): Promise<boolean> {
  const path = `${root}/${open.file}`
  try {
    if (!(await $.fs.exists(path))) return false
    return fileReads(String(await $.fs.read(path))).has(open.name)
  } catch {
    return true
  }
}

/** How many variables stand open across every repository. */
function openCount(state: State): number {
  return [...state.findings.values()].reduce((n, f) => n + f.open.length, 0)
}

/**
 * Variables of one repository by the reference file they are checked against, each under the name the texts give
 * that file: its path from the root only in the session's own repository.
 */
async function grouped<T extends { reference: string }>($: EngineInterface, state: State, root: string, items: readonly T[]): Promise<Groups<T>> {
  const isHome = isHomeRoot(root, state.home, state.home === undefined ? await $.session.root() : '')
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const label = referenceLabel(root, item.reference, isHome)
    groups.set(label, groups.get(label) ?? [])
    groups.get(label)?.push(item)
  }
  return [...groups]
}

/**
 * The repository the session started in, so a session opened in a subdirectory still names its own reference
 * files from the root; the session's own directory where that is in no repository. A git that does not run throws, and the
 * repository then counts as the session's when it holds the session's directory.
 */
async function homeRootOf($: EngineInterface, start: string): Promise<string> {
  const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start, timeoutMs: 10_000 })
  const root = top.stdout.trim()
  return top.exitCode === 0 && root !== '' ? root : start
}

/**
 * The open variable as it is checked now, and whether its reference file lists it. A file added or removed since
 * the last measure may have given the read another reference file. When every one of them is gone, nothing lists
 * the variable, and it keeps the name it was last checked against.
 */
async function checkedNow($: EngineInterface, src: Sources, last: Open): Promise<{ open: Open; isListed: boolean }> {
  const reference = await referenceOf($, src, last.file)
  if (reference === undefined) return { open: last, isListed: false }
  return { open: { ...last, reference }, isListed: (await listedIn($, src, reference)).has(last.name) }
}

/** The open variables sorted by what the sources say now: listed, no longer read, or still missing. */
async function sortOpen($: EngineInterface, src: Sources, all: readonly Open[]): Promise<{ added: Open[]; gone: string[]; left: Open[] }> {
  const sorted = { added: [] as Open[], gone: new Set<string>(), left: [] as Open[] }
  for (const last of all) {
    const { open, isListed } = await checkedNow($, src, last)
    if (isListed) sorted.added.push(open)
    else if (await stillRead($, src.root, open)) sorted.left.push(open)
    else sorted.gone.add(open.name)
  }
  return { added: openReads(sorted.added, []), gone: [...sorted.gone], left: openReads(sorted.left, []) }
}

/**
 * Measures one repository's finding again in that repository, and closes it when nothing it named stands:
 * a reference file gained the variable, or the code stopped reading it. Each measure reads the sources
 * again, so a finding is a claim and never an answer; one that cannot be read leaves the finding as it was.
 */
async function measure($: EngineInterface, state: State, src: Sources): Promise<void> {
  const { root } = src
  const finding = state.findings.get(root)
  if (finding === undefined) return
  const { added, gone, left } = await sortOpen($, src, finding.open)
  const groups = await grouped($, state, root, added)
  // A mod turned off during the reads closes nothing and writes no closing line. A subagent's commit runs beside
  // them: a finding it wrote meanwhile is newer than this answer, and one it closed is said already.
  if (!state.enabled || state.findings.get(root) !== finding) return
  finding.open = left
  if (left.length > 0) return
  state.findings.delete(root)
  if (added.length + gone.length === 0) return
  await dropEntry($, rootKey(root))
  await toPerson($, rootKey(root), doneTitle(groups, gone), doneLines(groups, gone), doneLog(groups, gone))
}

/**
 * Measures every open finding in the repository it came from, wherever the shell went since. A repository whose
 * files cannot be read leaves the others measured, and the first failure throws once all were tried, so the gate
 * stays shut.
 */
async function measureAll($: EngineInterface, state: State): Promise<void> {
  const failures: unknown[] = []
  for (const root of [...state.findings.keys()]) {
    try {
      await measure($, state, sourcesOf(root))
    } catch (err) {
      failures.push(err)
    }
  }
  if (failures.length > 0) throw failures[0]
}

/**
 * The turn end's measure: it owes the model a note while a finding stands, also when the store or a repository
 * could not be read, because the prompt reads the settings again and an unmeasured finding still stands. The
 * failure throws to the turn end's `.catch` only after the note is owed.
 */
async function recheckNow($: EngineInterface, state: State): Promise<void> {
  try {
    if (openCount(state) === 0) return
    await readSettings($, state)
    if (state.enabled) await measureAll($, state)
  } finally {
    state.owed = state.enabled && openCount(state) > 0
  }
}

/** The commits the command left in this repository, newest first; a HEAD that did not move left none. */
async function commitsMade($: EngineInterface, before: string | undefined, after: Repo): Promise<string[]> {
  if (after.head === '' || after.head === before) return []
  const moves = await git($, after.root, ['reflog', '-n', String(MAX_MOVES), '--format=%H %gs'])
  if (!moves.ok) throw new Error('git reflog failed')
  return newCommits(moves.out, before, after.head)
}

/**
 * Each repository among the command's directories that holds a commit the command made, once, with those commits. A
 * directory git cannot read is reported and leaves the other directories read, so their repositories still get notes.
 * A directory git could not read before the command is skipped: with no HEAD from before, the reflog would
 * name an older commit as this command's.
 */
async function committedRoots($: EngineInterface, state: State, before: Before): Promise<{ ok: boolean; made: Made[] }> {
  const seen = new Set<string>()
  const made: Made[] = []
  let ok = before.unread.size === 0
  for (const dir of before.dirs) {
    if (before.unread.has(dir)) continue
    try {
      const repo = await repoAt($, dir)
      if (repo === undefined || seen.has(repo.root)) continue
      seen.add(repo.root)
      const commits = await commitsMade($, before.heads.get(repo.root), repo)
      if (commits.length > 0) made.push({ root: repo.root, commits })
    } catch (err) {
      ok = false
      await report($, state, err)
    }
  }
  return { ok, made }
}

/** The output of a git show, whose failure leaves the commit unchecked. */
async function shown($: EngineInterface, root: string, args: string[]): Promise<string> {
  const r = await git($, root, args)
  if (!r.ok) throw new Error('git show failed')
  return r.out
}

/**
 * Whether any file of the commits can be checked. A reference file at the root checks every file; without one, the
 * changed files' own directories are asked first, so a repository with no reference file costs one list of names
 * and never a diff.
 */
async function isCheckable($: EngineInterface, src: Sources, commits: string[]): Promise<boolean> {
  if ((await referenceIn($, src, '')) !== undefined) return true
  for (const file of (await shown($, src.root, [...NAMES, ...commits])).split('\0')) {
    if (file !== '' && (await referenceOf($, src, file)) !== undefined) return true
  }
  return false
}

/** The reads that have a reference file to be checked against, each with it. */
async function checkedReads($: EngineInterface, src: Sources, reads: readonly EnvRead[]): Promise<CheckedRead[]> {
  const checked: CheckedRead[] = []
  for (const r of reads) {
    const reference = await referenceOf($, src, r.file)
    if (reference !== undefined) checked.push({ ...r, reference })
  }
  return checked
}

/**
 * Moves an open variable to the file a new commit reads it in once its own file reads it no more: a renamed file
 * or a moved line leaves the variable read, so the finding stands and nothing says the code dropped it. A read
 * checked against another reference file is another variable and is not followed.
 */
async function followReads($: EngineInterface, src: Sources, all: readonly Open[], reads: readonly CheckedRead[]): Promise<void> {
  for (const o of all) {
    const { open } = await checkedNow($, src, o)
    const read = reads.find(r => variableKey(r) === variableKey(open))
    if (read !== undefined && !(await stillRead($, src.root, o))) o.file = read.file
  }
}

/**
 * The reads their reference files do not list, each variable once per reference file. A read its file no longer
 * holds is left out: a later commit or a checkout of the same command took it away.
 */
async function missingReads($: EngineInterface, src: Sources, reads: readonly CheckedRead[]): Promise<CheckedRead[]> {
  const missing = new Map<string, CheckedRead>()
  for (const r of reads) {
    if (missing.has(variableKey(r)) || (await listedIn($, src, r.reference)).has(r.name)) continue
    if (await stillRead($, src.root, r)) missing.set(variableKey(r), r)
  }
  return [...missing.values()]
}

/** The notes for the commits the command made in this repository, one per reference file that lacks a variable they read. */
async function commitNotes($: EngineInterface, state: State, { root, commits }: Made): Promise<string[]> {
  const src = sourcesOf(root)
  if (!(await isCheckable($, src, commits))) return []
  const reads = await checkedReads($, src, diffReads(await shown($, root, [...SHOW, ...commits])))
  await followReads($, src, state.findings.get(root)?.open ?? [], reads)
  await measure($, state, src)
  const missing = await missingReads($, src, reads)
  const groups = await grouped($, state, root, missing)
  // A mod turned off during the reads opens nothing and writes nothing.
  if (missing.length === 0 || !state.enabled) return []
  state.findings.set(root, { open: openReads(state.findings.get(root)?.open ?? [], missing) })
  // The note goes to the model, the finding to the person: neither reads the other's channel.
  await toPerson($, rootKey(root), lackTitle(groups), sidebarLines(groups), logText(groups))
  return groups.map(([label, lacking]) => noteText(lacking, label))
}

/**
 * One repository's commit notes. A failure is reported and leaves the other repositories' notes standing,
 * because their findings already reached the person.
 */
async function notesIn($: EngineInterface, state: State, made: Made): Promise<{ ok: boolean; notes: string[] }> {
  try {
    return { ok: true, notes: await commitNotes($, state, made) }
  } catch (err) {
    await report($, state, err)
    return { ok: false, notes: [] }
  }
}

/**
 * The command's result with the notes of its commits. A command that failed may have committed first (`git commit
 * && npm test`), so HEAD says it and not the exit code. A mod turned off while the command ran, here or in
 * another window, checks nothing.
 */
async function afterCommit($: EngineInterface, state: State, before: Before, r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined) return r
  await readSettings($, state)
  if (!state.enabled) return r
  const notes: string[] = []
  const committed = await committedRoots($, state, before)
  let ok = committed.ok
  for (const made of committed.made) {
    const done = await notesIn($, state, made)
    ok &&= done.ok
    notes.push(...done.notes)
  }
  if (ok) state.lastError = undefined
  return notes.length === 0 || !state.enabled ? r : { ...r, context: [...(r.context ?? []), ...notes] }
}

/**
 * The gate: in deny mode a commit, push or merge waits while a repository's reference file still lacks a
 * variable. Every finding is measured again first, in the repository it came from, so a commit that added
 * the variables opens the gate itself. A measure that fails throws, and the hook's `.catch` stops the command.
 */
async function gate($: EngineInterface, state: State, command: string): Promise<{ deny: string } | undefined> {
  if (!failsClosed(state.enabled, state.mode, openCount(state)) || !isGuarded(command)) return undefined
  await measureAll($, state)
  // A mod turned off while the gate measured denies nothing.
  if (!state.enabled) return undefined
  for (const [root, f] of state.findings) {
    if (f.open.length > 0) return { deny: denyText(await grouped($, state, root, f.open)) }
  }
  return undefined
}

/**
 * A Bash step that failed before the command ran. In deny mode a guarded command stops while a finding is
 * open, because a gate that cannot measure does not open; anything else runs, and a commit is said unchecked.
 */
async function bashFailed($: EngineInterface, state: State, command: string, why: string, run: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
  if (isGuarded(command) && failsClosed(state.enabled, state.mode, openCount(state))) {
    return { deny: `stopped: the gate could not measure the open variables (${why}). Run the command again; there is no way around this gate.` }
  }
  if (isCommit(command)) await report($, state, new Error(why))
  else await logOnce($, state, 'bash', `the Bash step failed, ${why}`)
  return run()
}

/**
 * The session start's steps, each run whatever another one does: a store that cannot be read leaves the
 * command in place. Every failure is thrown afterwards in one error for the hook's `.catch` to report.
 */
async function startSteps($: EngineInterface, state: State): Promise<void> {
  const settled = await Promise.allSettled([
    $.command.register({ name: 'env-sync', description: 'Env variables a commit reads that .env.example lacks: status, on, off, mode note | deny (env-sync)', argumentHint: '[on | off | mode note | mode deny]' }),
    readSettings($, state),
    // The directory the session started in: a reload runs the start again at the shell's directory, which a Bash
    // `cd` moved, in `e.cwd` and in `$.session.cwd()` alike.
    $.session.root().then(async start => { state.home = await homeRootOf($, start) }),
  ])
  const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(f => failureLine(f.reason as { message?: string })).join('; '))
}

async function setMode($: EngineInterface, state: State, arg: string): Promise<string> {
  const mode = modeOf(arg)
  if (mode === undefined) return 'mode expects note or deny'
  await $.store.set(MODE_KEY, mode)
  state.mode = mode
  return mode === 'deny'
    ? 'mode deny: git commit, push and merge stop while the reference file lacks a variable'
    : 'mode note: nothing is stopped, the finding reaches the model as a note'
}

const NOT_YOURS_TEXT = 'ignored: only an off or a mode you run yourself works, not one from another plugin or an automated caller'

/**
 * Whether a run of the command would switch the gate off or change its mode without the person: the model runs
 * commands through other plugins, and the gate holds the model.
 */
function isRefused(args: string, originKind: string): boolean {
  return /^(?:off|mode(?:\s.*)?)$/s.test(args.trim()) && originKind !== 'composer' && originKind !== 'bridge'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  // Every word after `mode` is the mode, so `mode deny now` is no mode, and `modedeny` is no command.
  const [head = '', ...rest] = args.trim().split(/\s+/)
  if (head === 'mode') return setMode($, state, rest.join(' '))
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    return word === 'on' ? 'on: each commit is checked for env reads .env.example lacks' : 'off: commits are not checked'
  }
  if (word !== '') return USAGE
  await readSettings($, state)
  return `${state.enabled ? 'on' : 'off'} · mode ${state.mode} · ${await openStatus($, state)}`
}

/**
 * What the status says is open: each reference file and the variables it lacks, so two repositories or two
 * packages that miss one name are told apart, as every other text tells them.
 */
async function openStatus($: EngineInterface, state: State): Promise<string> {
  const parts: string[] = []
  for (const [root, f] of state.findings) {
    for (const [label, open] of await grouped($, state, root, f.open)) parts.push(`${label} lacks ${open.map(o => o.name).join(' · ')}`)
  }
  return parts.length === 0 ? 'no variable is open' : parts.join('; ')
}

/** One note per reference file that lacks a variable, so the model reads which file lacks what. */
async function openNotes($: EngineInterface, state: State): Promise<string[]> {
  const notes: string[] = []
  for (const [root, f] of state.findings) {
    for (const [label, open] of await grouped($, state, root, f.open)) notes.push(openNote(open, label))
  }
  return notes
}

export const register: Register = on => {
  const state: State = { enabled: true, mode: 'note', lastErrors: new Map(), findings: new Map(), owed: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await startSteps($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', `the session start step failed, ${failureLine(next.error)}`, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'env-sync' }, async ($, e) => {
    const args = String(e.args ?? '')
    return { text: isRefused(args, e.origin.kind) ? NOT_YOURS_TEXT : await runCommand($, state, args) }
  })

  /*
   * The turn's end measures every open finding again and owes the model a note for what is left, because a
   * finding it did not close would otherwise stand in the pane and reach it never again.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    await recheckNow($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'turn end', `the turn end step failed, ${failureLine(next.error)}`, () => next(e)))

  // The note goes to the model alone; the person reads the pane, which carries the same finding.
  on('prompt.submit', async ($, e, next) => {
    if (!state.owed || openCount(state) === 0) return next(e)
    // Another window may have turned the mod off since the turn ended: an off mod owes nothing.
    await readSettings($, state)
    if (!state.enabled) {
      state.owed = false
      return next(e)
    }
    const r = await next({ ...e, context: [...(e.context ?? []), ...(await openNotes($, state))] })
    // Only a prompt that went through carried the note: one that failed or was dropped beneath leaves it owed.
    if (r.drop !== undefined) return r
    state.owed = false
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', `the prompt step failed, ${failureLine(next.error)}`, () => next(e)))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // Only a commit, or a guarded command while a finding is open, acts on a setting.
    if (!isCommit(e.command) && (openCount(state) === 0 || !isGuarded(e.command))) return next(e)
    await readSettings($, state)
    const stopped = await gate($, state, e.command)
    if (stopped !== undefined) return stopped
    if (!state.enabled || !isCommit(e.command)) return next(e)
    const before = await beforeCommit($, state, e.command)
    const r = await next(e)
    return before === undefined ? r : afterCommit($, state, before, r)
  }).catch(($, e, next) => {
    // A failure after the command ran keeps its result.
    if (next.called) return next(e)
    return bashFailed($, state, e.command, failureLine(next.error), () => next(e))
  })
}
