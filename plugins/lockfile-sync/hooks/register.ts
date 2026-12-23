import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { checkFor, lockDir, type Verdict } from './checks'
import { bareError, commitDirs, denyText, doneLines, doneLog, doneTitle, errorText, failsClosed, goneLines, goneLog, isCommit, isGuarded, isHomeRoot, isManifest, labeled, lockCandidates, logText, modeOf, newCommits, noteText, openNote, repoOf, sectionKey, sidebarLines, type Line, type Mode, type Repo, type Settled, type Stale } from './pairs'
import { touchesDependencies } from './manifest'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/**
 * A finding still open: the sidebar key it was written under, the root of the repository its commit was made
 * in, where it is measured wherever the shell went since, and the pairs it named.
 */
type Open = { key: string; root: string; stale: Stale[] }

/**
 * The on/off setting and the mode as the store held them at the last read, and the last error logged, so
 * the same one is logged once. `open` holds every finding still standing, one per commit that left a lockfile out, so a
 * later commit that brings its lockfiles along closes it, and in `deny` mode it also holds the gate shut.
 * A later commit adds its own finding beside them and never writes over one. `owed` says the model is
 * owed a note for the findings that stood at the turn's end. `lastErrors` is the last failure of each step, so
 * the same one is logged once. `home` is the repository the session started in, the one whose files the texts
 * name bare.
 */
type State = { enabled: boolean; mode: Mode; lastError?: string; lastErrors: Map<string, string>; open: Open[]; owed: boolean; home?: string }

/**
 * Reads the on/off setting and the mode from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.mode = modeOf(String(await $.store.get(MODE_KEY))) ?? 'note'
}

/** Every pair the open findings name. */
const pairsOf = (state: State): Stale[] => state.open.flatMap(o => o.stale)

/** The pairs the open findings of one repository name. */
const pairsIn = (state: State, root: string): Stale[] => state.open.filter(o => o.root === root).flatMap(o => o.stale)

/** Whether the texts name this repository's files bare: only in the repository the session started in. */
async function isHome($: EngineInterface, state: State, root: string): Promise<boolean> {
  const start = state.home === undefined ? await $.session.root() : ''
  return isHomeRoot(root, state.home, start)
}

/** One repository's pairs as the texts name them. */
async function shown<T extends Stale>($: EngineInterface, state: State, root: string, pairs: readonly T[]): Promise<T[]> {
  return labeled(pairs, root, await isHome($, state, root))
}

/** Every open pair as the texts name it, each by its own repository. */
async function shownAll($: EngineInterface, state: State): Promise<Stale[]> {
  const out: Stale[] = []
  for (const o of state.open) out.push(...(await shown($, state, o.root, o.stale)))
  return out
}

/**
 * The repository the session started in, so a session opened in a subdirectory still names its own files
 * bare; the session's own directory where git does not answer.
 */
async function homeRootOf($: EngineInterface, start: string): Promise<{ root: string; failed?: string }> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start, timeoutMs: 10_000 })
    const root = top.stdout.trim()
    // A non-zero exit is git saying this is no repository, not a failure to report: the session's directory counts.
    return { root: top.exitCode === 0 && root !== '' ? root : start }
  } catch (err) {
    // The command did not run: paths fall back to the session's own directory, and the start reports it once.
    return { root: start, failed: `git did not run, so files are shown against ${start}: ${failureLine(err as { message?: string })}` }
  }
}

/** The directories the command's commits may run in, and the HEAD each of their repositories had before it. */
type Before = { dirs: string[]; heads: Map<string, string>; unread: Set<string> }

/**
 * Writes a failure line only when it differs from the last one of the same step, so a failure that repeats
 * at every turn's end is said once, and a new one is said at once. A mod that is off writes none.
 */
function logOnce($: EngineInterface, state: State, step: string, text: string): void {
  if (!state.enabled) return
  if (text !== state.lastErrors.get(step)) $.ui.log(text)
  state.lastErrors.set(step, text)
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
  logOnce($, state, step, line)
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
  const line = `the commit's lockfiles were not checked: ${text}`
  await toPerson($, 'unchecked', 'not checked', [{ text: line, kind: 'warn' }], line)
}

/**
 * The git call that names the files a commit added or changed, each ended by a NUL, so no name is quoted. The first
 * commit of a repository names its files too, whatever `log.showRoot` says.
 */
const NAMES = ['show', '--root', '--no-renames', '--diff-filter=d', '--format=', '--name-only', '-z']

/**
 * One git call in the repository, each path in it meant as written (`app/[id]/package.json` is no pattern). The
 * engine keeps the first 4 MiB of an answer, and a cut one is no answer.
 */
async function git($: EngineInterface, root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const r = await $.process.run(['git', '--literal-pathspecs', ...args], { cwd: root, timeoutMs: 10_000 })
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
 * command runs. A directory the text cannot tell leaves the commit unchecked and says so; the gate has already
 * measured the roots its findings came from. A directory git cannot read is reported and kept in `unread`, and
 * the other directories are still read.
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

/** A manifest or lockfile in the working tree; an empty answer leaves every changed line counted. */
async function treeText($: EngineInterface, root: string, path: string): Promise<string> {
  try {
    return await $.fs.read(`${root}/${path}`)
  } catch {
    return ''
  }
}

/** The mod's own temporary directory, where a check that must fetch keeps what it fetched. */
async function tmpDir($: EngineInterface): Promise<string> {
  return `${((await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/+$/, '')}/lockfile-sync`
}

/** What a pair's package manager says of its lockfile, and which one said it. */
type Checked = { verdict: Verdict; tool?: string }

/**
 * Asks the pair's package manager whether the lockfile fits the manifest. The tool reads the working tree
 * and a finding speaks of HEAD, so it runs only while both files read as they do at HEAD: a lockfile written
 * but left out of the commit would read as in step. No check, a changed file, or a tool that did not run
 * proves nothing, and the manifest's diff decides.
 */
async function lockVerdict($: EngineInterface, state: State, root: string, pair: Stale): Promise<Checked> {
  if (!(await git($, root, ['diff', '--quiet', 'HEAD', '--', pair.manifest, pair.lock])).ok) return { verdict: 'unknown' }
  const lockText = await treeText($, root, pair.lock)
  const check = checkFor(pair.lock, lockText)
  if (check === undefined) return { verdict: 'unknown' }
  const dir = lockDir(pair.lock)
  const init = { cwd: dir === '' ? root : `${root}/${dir}`, timeoutMs: 60_000, env: check.env === undefined ? undefined : check.env(await tmpDir($)) }
  try {
    const ran = await $.process.run(check.argv(`${root}/${pair.manifest}`), init)
    return { verdict: check.judge(ran, lockText), tool: check.tool }
  } catch (err) {
    logOnce($, state, 'package manager', `${check.tool} did not run: ${errorText(err)}; the manifest's diff decides`)
    return { verdict: 'unknown' }
  }
}

/** The nearest lockfile on disk for a manifest, or undefined when the project keeps none. */
async function lockOnDisk($: EngineInterface, root: string, manifest: string): Promise<string | undefined> {
  for (const lock of lockCandidates(manifest)) if (await $.fs.exists(`${root}/${lock}`)) return lock
  return undefined
}

/**
 * Whether a lockfile the commits left alone no longer fits its manifest: the package manager says so, or, when it
 * proves nothing, a dependency differs from before the first of those commits.
 */
async function isStale($: EngineInterface, state: State, root: string, { manifest, lock, since }: LeftOut): Promise<boolean> {
  const { verdict } = await lockVerdict($, state, root, { manifest, lock })
  if (verdict !== 'unknown') return verdict === 'behind'
  const after = await git($, root, ['cat-file', 'blob', `HEAD:${manifest}`])
  if (!after.ok) throw new Error(`git cat-file HEAD:${manifest} failed`)
  return touchesDependencies(manifest, await textAt($, root, `${since}^`, manifest), after.out)
}

/** A file's text at a commit; empty when the commit does not hold the file or is not there, as before the first one. */
async function textAt($: EngineInterface, root: string, commit: string, path: string): Promise<string> {
  const text = await git($, root, ['cat-file', 'blob', `${commit}:${path}`])
  return text.ok ? text.out : ''
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, key: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({ consumer: 'lockfile-sync', key, title, lines, until: 'stream' })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the sidebar entries of one finding, so a lockfile that caught up leaves no warning behind. */
async function dropEntry($: EngineInterface, key: string): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: 'lockfile-sync', key })
  } catch {
    // The sidebar mod is not installed.
  }
}

/**
 * Whether the manifest's dependencies read as they did at the commit that last wrote the lockfile, so the
 * change that opened the finding is gone. A lockfile no commit ever wrote has nothing to compare against.
 */
async function reverted($: EngineInterface, root: string, s: Stale): Promise<boolean> {
  const at = await git($, root, ['log', '-1', '--format=%H', '--', s.lock])
  const base = at.ok ? at.out.trim() : ''
  if (base === '') return false
  return !touchesDependencies(s.manifest, await textAt($, root, base, s.manifest), await treeText($, root, s.manifest))
}

/**
 * The lockfiles of the open finding that no longer fall behind, each with the package manager that read
 * it as in step, or undefined when the manifest's dependency change was taken back. A lockfile its package
 * manager reads as behind stays open whatever the diff says.
 */
async function settled($: EngineInterface, state: State, root: string, stale: readonly Stale[]): Promise<Map<string, string | undefined>> {
  const out = new Map<string, string | undefined>()
  for (const s of stale) {
    const checked = await lockVerdict($, state, root, s)
    if (checked.verdict === 'in-sync') out.set(s.lock, checked.tool)
    else if (checked.verdict === 'unknown' && (await reverted($, root, s))) out.set(s.lock, undefined)
  }
  return out
}

/** Writes the closing of one finding: what closed each of its pairs, in place of its entry. */
async function closeOne($: EngineInterface, state: State, open: Open, changed: ReadonlySet<string>, back: ReadonlyMap<string, string | undefined>): Promise<void> {
  const updated = await shown($, state, open.root, open.stale.filter(s => changed.has(s.lock)))
  const settledPairs: Settled[] = await shown($, state, open.root, open.stale.filter(s => !changed.has(s.lock)).map(s => ({ ...s, tool: back.get(s.lock) })))
  await dropEntry($, open.key)
  await toPerson($, open.key, doneTitle(updated, settledPairs), doneLines(updated, settledPairs), doneLog(updated, settledPairs))
}

/**
 * Closes each open finding of one repository when nothing it named stands: the lockfile was written, or the
 * manifest no longer asks for one. Both are measured from git, never remembered, so a change that was reverted
 * closes the finding as well as a lockfile that caught up. A finding that keeps some of its pairs stays
 * open with those alone, and another repository's findings are left as they are. A mod turned off while a
 * package manager was asked closes nothing.
 */
async function closeResolved($: EngineInterface, state: State, root: string, changed: ReadonlySet<string>, back: ReadonlyMap<string, string | undefined>): Promise<void> {
  if (!state.enabled) return
  const kept: Open[] = []
  for (const open of state.open) {
    const left = open.root === root ? open.stale.filter(s => !changed.has(s.lock) && !back.has(s.lock)) : open.stale
    if (left.length > 0) kept.push({ ...open, stale: left })
    else await closeOne($, state, open, changed, back)
  }
  state.open = kept
}

/**
 * Whether the root is still a repository: false only when the root or its `.git` is no longer on disk, which
 * holds no lockfile a finding could wait for. A root still on disk that git does not read as its own top is no
 * answer, so that throws to the caller's `.catch`, and the gate stays shut.
 */
async function isRepo($: EngineInterface, root: string): Promise<boolean> {
  if (!(await $.fs.exists(root)) || !(await $.fs.exists(`${root}/.git`))) return false
  const top = await git($, root, ['rev-parse', '--show-toplevel'])
  if (!top.ok || top.out.trim() !== root) throw new Error(`git does not read ${root} as a repository`)
  return true
}

/** Closes every finding of a repository that is gone, and says which repository it was. */
async function closeGone($: EngineInterface, state: State, root: string): Promise<void> {
  const gone = state.open.filter(o => o.root === root)
  state.open = state.open.filter(o => o.root !== root)
  for (const open of gone) {
    await dropEntry($, open.key)
    await toPerson($, open.key, 'repository gone', goneLines(root), goneLog(root, open.stale))
  }
}

/**
 * Measures one repository's findings again in that repository, from its working tree and from git. A git error
 * throws to the caller's `.catch`.
 */
async function measure($: EngineInterface, state: State, root: string): Promise<void> {
  if (!(await isRepo($, root))) return closeGone($, state, root)
  const stale = pairsIn(state, root)
  await closeResolved($, state, root, await caughtUp($, root, stale), await settled($, state, root, stale))
}

/**
 * Measures every open finding in the repository it came from, wherever the shell went since. A repository whose
 * git fails leaves the others measured, and the first failure throws once all were tried, so the gate stays shut.
 */
async function measureAll($: EngineInterface, state: State): Promise<void> {
  const failures: unknown[] = []
  for (const root of new Set(state.open.map(o => o.root))) {
    try {
      await measure($, state, root)
    } catch (err) {
      failures.push(err)
    }
  }
  if (failures.length > 0) throw failures[0]
}

/** The commits a command made in one repository, newest first. */
type Made = { root: string; commits: string[] }

/** The most moves of HEAD one command is read for. */
const MAX_MOVES = 100

/**
 * The commits the command made that HEAD still holds. A checkout or a reset in the same command moves HEAD too, so the
 * reflog says which moves were commits. A commit the command left again (`git commit && git checkout main`) is not in
 * the files a package manager would read, and is left out.
 */
async function commitsMade($: EngineInterface, before: string | undefined, after: Repo): Promise<string[]> {
  if (after.head === '' || after.head === before) return []
  const moves = await git($, after.root, ['reflog', '-n', String(MAX_MOVES), '--format=%H %gs'])
  if (!moves.ok) throw new Error('git reflog failed')
  const held: string[] = []
  for (const commit of newCommits(moves.out, before, after.head)) {
    if (commit === after.head || (await git($, after.root, ['merge-base', '--is-ancestor', commit, after.head])).ok) held.push(commit)
  }
  return held
}

/**
 * Each repository among the command's directories that holds a commit the command made, once, with those commits. A
 * directory git cannot read is reported and leaves the other directories read, so their repositories still get notes.
 * A directory git could not read before the command is skipped: with no HEAD from before, the reflog would name an
 * older commit as this command's.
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

/** The files a commit added or changed, each named whole. */
async function filesOf($: EngineInterface, root: string, commit: string): Promise<string[]> {
  const names = await git($, root, [...NAMES, commit])
  // Without the commit's name, so a failure that repeats is said once.
  if (!names.ok) throw new Error('git show failed')
  return names.out.split('\0').filter(name => name !== '')
}

/** A manifest the command's commits changed, its lockfile no commit since brought along, and the oldest such commit. */
type LeftOut = Stale & { since: string }

/**
 * The manifests whose lockfile the commits left out, read from the newest commit back: a lockfile the same commit or a
 * later one holds was brought along. `files` is every file the commits hold.
 */
async function leftOut($: EngineInterface, { root, commits }: Made): Promise<{ files: Set<string>; left: LeftOut[] }> {
  const files = new Set<string>()
  const left = new Map<string, LeftOut>()
  for (const commit of commits) {
    const names = await filesOf($, root, commit)
    for (const name of names) files.add(name)
    for (const manifest of names.filter(isManifest)) {
      const lock = await lockOnDisk($, root, manifest)
      if (lock !== undefined && !files.has(lock)) left.set(manifest, { manifest, lock, since: commit })
    }
  }
  return { files, left: [...left.values()] }
}

/** The note for the commits the command made in this repository, or undefined when every changed manifest has its lockfile along. */
async function commitNote($: EngineInterface, state: State, made: Made): Promise<string | undefined> {
  const { root } = made
  const { files, left } = await leftOut($, made)
  await closeResolved($, state, root, files, await settled($, state, root, pairsIn(state, root)))
  const stale: Stale[] = []
  for (const pair of left) if (await isStale($, state, root, pair)) stale.push({ manifest: pair.manifest, lock: pair.lock })
  // The package manager may take a minute, and a mod turned off in it opens and says nothing.
  if (stale.length === 0 || !state.enabled) return undefined
  // A pair an earlier finding of this repository still holds stays there, so the person reads it once; the model reads this commit whole.
  const pairKey = (s: Stale): string => `${s.manifest}\0${s.lock}`
  const held = new Set(pairsIn(state, root).map(pairKey))
  const fresh = stale.filter(s => !held.has(pairKey(s)))
  if (fresh.length > 0) {
    const key = sectionKey(root, fresh)
    state.open.push({ key, root, stale: fresh })
    const named = await shown($, state, root, fresh)
    // The note goes to the model, the finding to the person: neither reads the other's channel.
    await toPerson($, key, 'lockfiles the commit left out', sidebarLines(named), logText(named))
  }
  return noteText(await shown($, state, root, stale))
}

/**
 * One repository's commit note. A git failure is reported and leaves the other repositories' notes standing,
 * because their findings already reached the person.
 */
async function noteIn($: EngineInterface, state: State, made: Made): Promise<{ ok: boolean; note?: string }> {
  try {
    return { ok: true, note: await commitNote($, state, made) }
  } catch (err) {
    await report($, state, err)
    return { ok: false }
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
    const done = await noteIn($, state, made)
    ok &&= done.ok
    if (done.note !== undefined) notes.push(done.note)
  }
  if (ok) state.lastError = undefined
  return notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...notes] }
}

/** The lockfiles of the open finding that the working tree has changed since the commit that left them out. */
async function caughtUp($: EngineInterface, root: string, stale: readonly Stale[]): Promise<Set<string>> {
  const changed = new Set<string>()
  for (const s of stale) {
    const status = await git($, root, ['status', '--porcelain', '--', s.lock])
    if (status.ok && status.out.trim() !== '') changed.add(s.lock)
  }
  return changed
}

/**
 * Measures every open finding outside a commit and owes the model a note while one still stands. A git error
 * throws to the turn end's `.catch` only after the note is owed, so what the other repositories still hold, and
 * what could not be measured, reaches the model at the next prompt. A store that cannot be read leaves the
 * findings unmeasured, yet they stay open, so their note is still owed. A turn that ends while the mod is off
 * owes nothing.
 */
async function recheckNow($: EngineInterface, state: State): Promise<void> {
  try {
    await readSettings($, state)
    if (state.enabled) await measureAll($, state)
  } finally {
    state.owed = state.enabled && state.open.length > 0
  }
}

/**
 * The gate: in deny mode a commit, push or merge waits while a lockfile is still behind its manifest.
 * Every finding is measured again first, in the repository it came from, so a lockfile the model updated
 * opens the gate itself, and a command run from another directory waits all the same. Every command waits
 * alike: which files a commit holds is read from a command the shell runs (`git add x && git commit`), which
 * the index before the command does not show. A measure that fails throws to the hook's `.catch`, which
 * stops the command, because a gate that cannot measure does not open.
 */
async function gate($: EngineInterface, state: State, command: string): Promise<{ deny: string } | undefined> {
  if (!failsClosed(state.enabled, state.mode, pairsOf(state).length) || !isGuarded(command)) return undefined
  await measureAll($, state)
  return !state.enabled || state.open.length === 0 ? undefined : { deny: denyText(await shownAll($, state)) }
}

/**
 * A Bash step that failed before the command ran. In deny mode a guarded command stops while a finding is
 * open, because a gate that cannot measure does not open; anything else runs, and a commit is said unchecked.
 */
async function bashFailed($: EngineInterface, state: State, command: string, why: string, run: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
  if (isGuarded(command) && failsClosed(state.enabled, state.mode, pairsOf(state).length)) {
    return { deny: `stopped: the gate could not measure the open lockfiles (${why}). Run the command again; there is no way around this gate.` }
  }
  if (isCommit(command)) await report($, state, new Error(why))
  else logOnce($, state, 'bash', `the Bash step failed, ${why}`)
  return run()
}

/**
 * The session start's steps, each run whatever another one does: a store that cannot be read leaves the
 * command in place. Every failure is thrown afterwards in one error for the hook's `.catch` to report.
 */
async function startSteps($: EngineInterface, state: State): Promise<void> {
  let gitFailed: string | undefined
  const settled = await Promise.allSettled([
    $.command.register({ name: 'lockfile-sync', description: 'Manifests a commit changes without their lockfile: status, on, off, mode note | deny (lockfile-sync)', argumentHint: '[on | off | mode note | mode deny]' }),
    readSettings($, state),
    // The directory the session started in: a reload runs the start again at the shell's directory, which a Bash
    // `cd` moved, in `e.cwd` and in `$.session.cwd()` alike.
    $.session.root().then(async start => { const home = await homeRootOf($, start); state.home = home.root; gitFailed = home.failed }),
  ])
  // A git that could not name the repository leaves files shown against the session's directory: say so once while
  // the mod is on (rule 8), and nothing while off (rule 1).
  if (state.enabled && gitFailed !== undefined) logOnce($, state, 'repository root', gitFailed)
  const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(f => failureLine(f.reason as { message?: string })).join('; '))
}

async function setMode($: EngineInterface, state: State, arg: string): Promise<string> {
  const mode = modeOf(arg)
  if (mode === undefined) return 'mode expects note or deny'
  await $.store.set(MODE_KEY, mode)
  state.mode = mode
  return mode === 'deny'
    ? 'mode deny: git commit, push and merge stop while a lockfile is behind its manifest'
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
    return word === 'on' ? 'on: each commit is checked for manifests whose lockfile it left out' : 'off: commits are not checked'
  }
  if (word !== '') return USAGE
  await readSettings($, state)
  const stale = await shownAll($, state)
  const open = stale.length === 0 ? 'no lockfile is open' : `${stale.map(s => s.lock).join(' · ')} still behind`
  return `${state.enabled ? 'on' : 'off'} · mode ${state.mode} · ${open}`
}

export const register: Register = on => {
  const state: State = { enabled: true, mode: 'note', lastErrors: new Map(), open: [], owed: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await startSteps($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', `the session start step failed, ${failureLine(next.error)}`, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'lockfile-sync' }, async ($, e) => {
    const args = String(e.args ?? '')
    return { text: isRefused(args, e.origin.kind) ? NOT_YOURS_TEXT : await runCommand($, state, args) }
  })

  /*
   * The turn's end measures the open finding again and owes the model a note while it stands, because a
   * finding it did not close would otherwise stand in the pane and reach it never again.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || state.open.length === 0) return r
    await recheckNow($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'turn end', `the turn end step failed, ${failureLine(next.error)}`, () => next(e)))

  // The note goes to the model alone; the person reads the pane, which carries the same finding.
  on('prompt.submit', async ($, e, next) => {
    if (!state.owed || pairsOf(state).length === 0) return next(e)
    // Another window may have turned the mod off since the turn ended: an off mod owes nothing.
    await readSettings($, state)
    if (!state.enabled) {
      state.owed = false
      return next(e)
    }
    const r = await next({ ...e, context: [...(e.context ?? []), openNote(await shownAll($, state))] })
    // Only a prompt that went through carried the note: one that failed or was dropped beneath leaves it owed.
    if (r.drop !== undefined) return r
    state.owed = false
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', `the prompt step failed, ${failureLine(next.error)}`, () => next(e)))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // Only a commit, or a guarded command while a finding is open, acts on a setting.
    if (!isCommit(e.command) && (state.open.length === 0 || !isGuarded(e.command))) return next(e)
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
