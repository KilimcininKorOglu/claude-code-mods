import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { callKeys, isSource, keyLines, newKeys } from './keys'
import { addFile, bareError, denyText, doneLines, doneLog, doneTitle, errorText, failsClosed, fileLang, heldKeys, isGuarded, isLocalePath, LOCALE_DIRS, LOCALE_EXT, logText, modeOf, noteText, openNote, sectionKey, shownPath, sidebarLines, verdict, type Catalog, type Line, type Lines, type Mode } from './locale'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/** Directory levels read under a locale directory, the directory itself being level 1. */
const MAX_DEPTH = 4

/** Locale files read in all, so a huge tree does not hold an edit. */
const MAX_FILES = 200

/** A bigger locale file is skipped. */
const MAX_BYTES = 2_000_000

/** Why the walk left locale files unread once it had found MAX_FILES of them. */
const TOO_MANY = `more than ${MAX_FILES} locale files were found, so the rest were not read`

/**
 * One reported file: where it is on disk, the keys reported of it, and the line each key was called on.
 * The keys are a claim, never an answer: every measure reads the file again and drops the keys it no
 * longer calls, so a key the code deleted cannot hold a finding open.
 */
type Open = { path: string; keys: string[]; lines: Lines }

/**
 * The catalog of the session directory's locale files, read at the first edit that uses a new key and
 * dropped at each turn and each edit of a locale file; `unread` names the locale files the read that made
 * it could not read, which leave a finding open until they are repaired. `open` holds each reported file's claim, so an edit that adds the keys, and an edit that stops using
 * them, both close the finding. `root` is the directory the session started in (`$.session.root()`), and
 * locale files are looked for under it. `shownRoot` is the git repository it lies in (`shownRootOf`), and
 * a path is shown against it. Neither comes from `$.session.cwd()`, because a Bash `cd` moves it and a
 * reload runs the session start again there. `enabled` and `mode`
 * are the settings as the store held them at the last read. `lastErrors` is the last failure line of each
 * step, so a failure that repeats is said once.
 */
type State = { enabled: boolean; mode: Mode; catalog?: Catalog; unread: string[]; partialLangs: Set<string>; scanUnknown: boolean; open: Map<string, Open>; root?: string; shownRoot?: string; owed: boolean; lastErrors: Map<string, string> }

/**
 * Reads the on/off setting and the mode from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.mode = (await $.store.get(MODE_KEY)) === 'deny' ? 'deny' : 'note'
}

/**
 * The git repository the session started in, so a file in a sibling directory of a session opened in a
 * subdirectory still reads short; the directory the session started in where git names no repository. A git
 * that did not run (missing, or cut at its time limit) also falls back, and says why in `failed`.
 */
async function shownRootOf($: EngineInterface, start: string): Promise<{ root: string; failed?: string }> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start })
    const root = top.stdout.trim()
    return { root: top.exitCode === 0 && root !== '' ? root : start }
  } catch (err) {
    return { root: start, failed: `git did not run, so files are shown against ${start}: ${failureLine(err as { message?: string })}` }
  }
}

/** A locale file and the locale directory it was found under. */
type Found = { root: string; path: string }

/**
 * Writes a failure line only when it differs from the last one of the same step, so a failure that repeats
 * at every turn's end is said once, and a new one is said at once.
 */
function logOnce($: EngineInterface, state: State, step: string, text: string): void {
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
/** The walk's running result: the files to read, the files it could not read, and the languages left partly read. */
type Scan = { out: Found[]; unread: Unread[]; langs: Set<string>; unknown: boolean }

/** Records the language of a skipped locale file, so a key only it holds is not read missing for that language. */
function skipFileLang(scan: Scan, root: string, path: string): void {
  const lang = fileLang(path.slice(root.length + 1))?.lang
  if (lang !== undefined) scan.langs.add(lang)
}

/** Records the language of a skipped directory; one with no language segment leaves the whole scan unprovable. */
function skipDirLang(scan: Scan, root: string, path: string): void {
  const lang = fileLang(path.slice(root.length + 1))?.lang
  if (lang !== undefined) scan.langs.add(lang)
  else scan.unknown = true
}

/** Reads a locale file, or names it skipped and records its language: over the size limit, or past the read count. */
function takeFile(scan: Scan, cwd: string, root: string, path: string, size: number): void {
  if (size > MAX_BYTES) {
    scan.unread.push({ where: path.slice(cwd.length + 1), why: `it is larger than ${MAX_BYTES} bytes`, kind: 'skipped' })
    skipFileLang(scan, root, path)
  } else if (scan.out.length >= MAX_FILES) {
    if (!scan.unread.some(u => u.why === TOO_MANY)) scan.unread.push({ where: path.slice(cwd.length + 1), why: TOO_MANY, kind: 'skipped' })
    skipFileLang(scan, root, path)
  } else scan.out.push({ root, path })
}

/**
 * Finds the locale files under `dir`, reading at most MAX_FILES of them and no deeper than MAX_DEPTH. The read
 * count bounds reading, not listing: the walk keeps going past the count so every file's language is known. A
 * file too big, a directory too deep and the files past the count are not silently dropped: each is named in
 * `unread` as a `skipped` limit, and its language is recorded so that language is left out of the missing
 * check. A limit the person cannot lift neither holds a finding open nor reads a key missing.
 */
async function walkLocales($: EngineInterface, cwd: string, root: string, dir: string, depth: number, scan: Scan): Promise<void> {
  for (const entry of await $.fs.list(dir)) {
    const path = `${dir}/${entry.name}`
    if (entry.kind === 'file' && LOCALE_EXT.test(entry.name)) takeFile(scan, cwd, root, path, entry.size)
    else if (entry.kind === 'dir' && entry.name !== 'node_modules') {
      if (depth < MAX_DEPTH) await walkLocales($, cwd, root, path, depth + 1, scan)
      else {
        scan.unread.push({ where: path.slice(cwd.length + 1), why: `it is nested deeper than ${MAX_DEPTH} levels`, kind: 'skipped' })
        skipDirLang(scan, root, path)
      }
    }
  }
}

async function isDir($: EngineInterface, path: string): Promise<boolean> {
  return (await $.fs.exists(path)) && (await $.fs.stat(path)).kind === 'dir'
}

/**
 * A locale directory or file the catalog did not read, and why. `failed` is a read or parse error, which the
 * person can repair, so it holds findings open; `skipped` is a scan limit (too big, too many, too deep),
 * which the person cannot lift, so it is only named and does not hold a finding open.
 */
type Unread = { where: string; why: string; kind: 'failed' | 'skipped' }

/** Reads every locale file it finds; a directory or file that fails is named in `unread` and skipped. */
async function loadCatalog($: EngineInterface, cwd: string): Promise<{ catalog: Catalog; scan: Scan }> {
  const scan: Scan = { out: [], unread: [], langs: new Set(), unknown: false }
  for (const dir of LOCALE_DIRS) {
    const root = `${cwd}/${dir}`
    try {
      if (await isDir($, root)) await walkLocales($, cwd, root, root, 1, scan)
    } catch (err) {
      scan.unread.push({ where: dir, why: errorText(err), kind: 'failed' })
    }
  }
  const catalog: Catalog = new Map()
  for (const f of scan.out) {
    try {
      addFile(catalog, f.path.slice(f.root.length + 1), await $.fs.read(f.path))
    } catch (err) {
      scan.unread.push({ where: f.path.slice(cwd.length + 1), why: errorText(err), kind: 'failed' })
    }
  }
  return { catalog, scan }
}

/** The directory the session started in, read from the engine until `session.start` has recorded it. */
async function rootOf($: EngineInterface, state: State): Promise<string> {
  return state.root ?? (await $.session.root())
}

async function catalogOf($: EngineInterface, state: State): Promise<Catalog> {
  if (state.catalog !== undefined) return state.catalog
  const { catalog, scan } = await loadCatalog($, await rootOf($, state))
  if (scan.unread.length > 0) logOnce($, state, 'locales', `some locale files were not read: ${scan.unread.slice(0, 3).map(u => `${u.where}: ${u.why}`).join(' · ')}`)
  // Only a read or parse failure holds findings open; a scan limit is named to the person but closes nothing.
  state.unread = scan.unread.filter(u => u.kind === 'failed').map(u => u.where)
  // A language a scan limit left partly read, and `scanUnknown` when a skipped directory named no language: a
  // key such a language might hold is read neither missing nor added, so a limit never blocks a commit falsely.
  state.partialLangs = scan.langs
  state.scanUnknown = scan.unknown
  state.catalog = catalog
  return catalog
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, key: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({ consumer: 'i18n-watch', key: sectionKey(key), title, lines, until: 'stream' })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the sidebar entries of one finding, so a key the locales gained leaves no warning behind. */
async function dropEntry($: EngineInterface, key: string): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: 'i18n-watch', key: sectionKey(key) })
  } catch {
    // The sidebar mod is not installed.
  }
}

/**
 * The keys a source file calls now, and the line of each, read from disk. `undefined` says the file could
 * not be measured, and then no key is dropped; a file that is gone answers an empty measure, because the
 * code it held calls nothing any more.
 */
async function usedNow($: EngineInterface, path: string): Promise<{ used: Set<string>; lines: Lines } | undefined> {
  try {
    if (!(await $.fs.exists(path))) return { used: new Set(), lines: {} }
    const text = String(await $.fs.read(path))
    return { used: callKeys(text), lines: keyLines(text) }
  } catch {
    // The file is there and was not read: the finding is left as it stands.
    return undefined
  }
}

/**
 * Reads the file and the locale files and measures a claim against both: the verdict, the keys the finding
 * holds after it (`prior` are the keys it held before), and the line of each call, `lines` when the file
 * could not be read.
 */
async function measureClaim($: EngineInterface, state: State, path: string, claim: readonly string[], prior: readonly string[], lines: Lines) {
  const now = await usedNow($, path)
  const catalog = await catalogOf($, state)
  // An empty catalog (every locale directory gone) proves nothing, so it is not a complete read: a key is not
  // counted as added and the finding stays open, as it does while a file is unread.
  const complete = state.unread.length === 0 && catalog.size > 0
  // A language a scan limit left partly read is left out of the missing check; an unattributable skip leaves
  // every language out, so a limit the person cannot lift never reads a key missing or blocks a commit.
  const excluded = state.scanUnknown ? new Set(catalog.keys()) : state.partialLangs
  const v = verdict(catalog, claim, now?.used, complete, excluded)
  return { v, keys: heldKeys(v, prior, complete), lines: now?.lines ?? lines }
}

/**
 * Measures one file's claim against the file itself and against the locale files, then writes what still
 * stands. The finding closes when nothing it named is missing any more, whether the locales gained the
 * keys or the code stopped calling them, and the person reads one line that says which of the two it was.
 */
async function measureFile($: EngineInterface, state: State, file: string, open: Open): Promise<void> {
  const { v, keys, lines } = await measureClaim($, state, open.path, open.keys, open.keys, open.lines)
  if (keys.length > 0) {
    state.open.set(file, { path: open.path, keys, lines })
    return
  }
  state.open.delete(file)
  await dropEntry($, file)
  await toPerson($, file, doneTitle(v.added, v.gone, v.cleared), doneLines(file, v.added, v.gone, v.cleared), doneLog(file, v.added, v.gone, v.cleared))
}

/** Measures every finding still open, and reports the ones it closed. */
async function recheckOpen($: EngineInterface, state: State, skip?: string): Promise<void> {
  if (!state.enabled || state.open.size === 0) return
  for (const [file, open] of [...state.open]) {
    if (file !== skip) await measureFile($, state, file, open)
  }
}

/**
 * Measures the open files at a turn's end and owes the model a note for what is left. A store that cannot be
 * read leaves the files unmeasured, yet they stay open, so their note is still owed. A turn that ends while
 * the mod is off owes nothing.
 */
async function recheckNow($: EngineInterface, state: State): Promise<void> {
  try {
    await readSettings($, state)
    await recheckOpen($, state)
  } finally {
    state.owed = state.enabled && state.open.size > 0
  }
}

/** A locale file changed: the catalog is read again, and every open finding is measured against it. */
async function afterLocaleEdit($: EngineInterface, state: State, r: ToolCallResult): Promise<ToolCallResult> {
  await readSettings($, state)
  state.catalog = undefined
  await recheckOpen($, state)
  return r
}

/** Adds the note to an edit that calls translation keys a locale lacks. */
async function afterEdit($: EngineInterface, state: State, path: string, before: string, after: string, r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined || r.isError === true) return r
  if (isLocalePath(path)) return afterLocaleEdit($, state, r)
  if (!isSource(path)) return r
  await readSettings($, state)
  if (!state.enabled) return r
  const shown = shownPath(path, state.shownRoot ?? (await rootOf($, state)))
  // Every other file's finding is measured too, because this edit may have moved a key into one of them.
  await recheckOpen($, state, shown)
  const added = newKeys(before, after)
  const claim = [...new Set([...(state.open.get(shown)?.keys ?? []), ...added])]
  if (claim.length === 0) return r
  return noteFor($, state, shown, path, claim, added, r)
}

/** Writes this file's finding and answers the edit: the note to the model, the line to the person. */
async function noteFor($: EngineInterface, state: State, shown: string, path: string, claim: string[], added: string[], r: ToolCallResult): Promise<ToolCallResult> {
  // Measured again here, because a boolean helper does not narrow the result union for the spread below.
  if (r.deny !== undefined || r.isError === true) return r
  const held = state.open.get(shown)
  const { v, keys, lines } = await measureClaim($, state, path, claim, held?.keys ?? [], {})
  if (keys.length === 0) {
    // Only the keys the finding named can close it; a key this edit brought in was never reported there.
    if (held !== undefined) await measureFile($, state, shown, { ...held, lines })
    return r
  }
  state.open.set(shown, { path, keys, lines })
  // Only the keys this edit added are reported; a key reported before is held open without saying it again.
  const fresh = v.missing.filter(m => added.includes(m.key))
  if (fresh.length === 0) return r
  await toPerson($, shown, 'missing translation keys', sidebarLines(shown, fresh, lines), logText(shown, fresh, lines))
  return { ...r, context: [...(r.context ?? []), noteText(fresh, lines)] }
}

/**
 * The gate of the `deny` mode: it measures every open finding again, so a key the model added and a key
 * the code stopped calling both close it and the command runs. Any finding left stops every commit, push
 * and merge alike: which files a commit holds is set by commands the shell runs first (`git add x &&
 * git commit`), so the index read before the command proves nothing, and there is no bypass.
 */
async function gate($: EngineInterface, state: State, command: string): Promise<string | undefined> {
  if (state.open.size === 0 || !isGuarded(command)) return undefined
  await readSettings($, state)
  if (!state.enabled) return undefined
  // Measured in both modes, so a finding the code or the locales settled does not stand in the pane.
  state.catalog = undefined
  await recheckOpen($, state)
  if (state.mode !== 'deny' || state.open.size === 0) return undefined
  return denyText([...state.open].map(([file, open]) => ({ file, keys: open.keys, lines: open.lines })), state.unread)
}

/**
 * A Bash step that failed before the command ran. In deny mode a guarded command stops while a finding is
 * open, because a gate that cannot measure does not open; anything else runs, and the failure is said once.
 */
async function bashFailed($: EngineInterface, state: State, command: string, why: string, run: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
  if (isGuarded(command) && failsClosed(state.enabled, state.mode, state.open.size)) {
    return { deny: `stopped: the gate could not measure the files that lack translation keys (${why}). Run the command again; there is no way around this gate.` }
  }
  logOnce($, state, 'bash', `the Bash step failed, ${why}`)
  return run()
}

/**
 * The session start's steps, each run whatever another one does: a store that cannot be read leaves the
 * command and the repository in place. Every failure is thrown afterwards in one error for the hook's
 * `.catch` to report.
 */
async function startSteps($: EngineInterface, state: State): Promise<void> {
  let gitFailed: string | undefined
  const settled = await Promise.allSettled([
    $.command.register({ name: 'i18n-watch', description: 'Translation keys an edit uses that locale files lack: status, on, off, mode (i18n-watch)', argumentHint: '[on | off | mode note | deny]' }),
    readSettings($, state),
    // A reload runs the start again at the shell's directory, which a Bash `cd` moved, so the roots come from
    // the directory the session started in.
    $.session.root().then(async start => {
      state.root = start
      const shown = await shownRootOf($, start)
      state.shownRoot = shown.root
      gitFailed = shown.failed
    }),
  ])
  // Report a git that could not name the repository once, so the person knows paths fall back to the start
  // directory; a mod that is off says nothing (rule 1).
  if (state.enabled && gitFailed !== undefined) logOnce($, state, 'repository root', gitFailed)
  const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(f => failureLine(f.reason as { message?: string })).join('; '))
}

async function setMode($: EngineInterface, state: State, word: string): Promise<string> {
  const mode = modeOf(word)
  if (mode === undefined) return 'mode expects note or deny'
  await $.store.set(MODE_KEY, mode)
  state.mode = mode
  return mode === 'deny' ? 'mode deny: git commit, push and merge stop while a file lacks translation keys' : 'mode note: the keys are only reported'
}

function statusText(state: State): string {
  const open = state.open.size === 0 ? 'no file is open' : `${state.open.size} file(s) still lack keys`
  return `${state.enabled ? 'on' : 'off'} · mode ${state.mode} · ${open}`
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  // Every word after `mode` is the mode, so `mode deny now` is no mode, and `modedeny` is no command.
  const [head = '', ...rest] = args.trim().split(/\s+/)
  if (head === 'mode') return setMode($, state, rest.join(' '))
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    return word === 'on' ? 'on: each edit is checked for translation keys the locale files lack' : 'off: edits are not checked'
  }
  if (word !== '') return USAGE
  await readSettings($, state)
  return statusText(state)
}

export const register: Register = on => {
  const state: State = { enabled: true, mode: 'note', unread: [], partialLangs: new Set(), scanUnknown: false, open: new Map(), owed: false, lastErrors: new Map() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await startSteps($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', `the session start step failed, ${failureLine(next.error)}`, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'i18n-watch' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  on('turn.start', async (_, e, next) => {
    state.catalog = undefined
    return next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const stop = await gate($, state, e.command)
    return stop === undefined ? next(e) : { deny: stop }
  }).catch(($, e, next) => {
    // A failure after the command ran keeps its result.
    if (next.called) return next(e)
    return bashFailed($, state, e.command, failureLine(next.error), () => next(e))
  })

  /*
   * The turn's end measures every finding again and owes the model a note for what is left, because a
   * finding it did not close would otherwise stand in the pane and reach it never again.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    state.catalog = undefined
    if (state.open.size === 0) return r
    await recheckNow($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'turn end', `the turn end step failed, ${failureLine(next.error)}`, () => next(e)))

  // The note goes to the model alone; the person reads the pane, which carries the same finding.
  on('prompt.submit', async ($, e, next) => {
    if (!state.owed || state.open.size === 0) return next(e)
    // Another window may have turned the mod off since the turn ended: an off mod owes nothing.
    await readSettings($, state)
    if (!state.enabled) {
      state.owed = false
      return next(e)
    }
    const note = openNote([...state.open].map(([file, open]) => ({ file, keys: open.keys, lines: open.lines })), state.unread)
    const r = await next({ ...e, context: [...(e.context ?? []), note] })
    // Only a prompt that went through carried the note: one that failed beneath leaves it owed.
    state.owed = false
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', `the prompt step failed, ${failureLine(next.error)}`, () => next(e)))

  // A check that fails keeps the edit's own result: the edit ran, only its keys went unchecked.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => afterEdit($, state, e.file_path, e.old_string, e.new_string, await next(e)))
    .catch(($, e, next) => goOn($, state, 'edit', `the edit was not checked: ${failureLine(next.error)}`, () => next(e)))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => afterEdit($, state, e.file_path, '', e.content, await next(e)))
    .catch(($, e, next) => goOn($, state, 'edit', `the edit was not checked: ${failureLine(next.error)}`, () => next(e)))
}
