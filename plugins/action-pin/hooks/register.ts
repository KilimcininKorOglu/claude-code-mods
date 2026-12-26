import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { bareError, commitUrl, denyText, doneLines, doneLog, doneTitle, failsClosed, isGuarded, isNoRepository, isWorkflow, logText, MAX_NAMED, modeOf, noteText, openNote, openRefs, refOf, sectionKey, shownPath, sidebarLines, unpinnedUses, type Line, type Mode, type Unpinned } from './pin'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/** The GitHub API answers the plain SHA of a ref with this Accept header. */
const HEADERS = { Accept: 'application/vnd.github.sha', 'User-Agent': 'action-pin' }

/** How long one lookup may take: the edit waits for it, and the note asks for the pin without a SHA too. */
const LOOKUP_MS = 10_000

/**
 * The on/off setting and the mode as the store held them at the last read, the SHAs already resolved in
 * this session, so one workflow does not ask GitHub twice, the refs the model is owed a note for, the last
 * failure line written for each step, so the same one is logged once, every lookup line written since the
 * last edit whose every lookup resolved, and the root every workflow is shown against, read once at the
 * session's start (`shownRootOf`). An open workflow is keyed by the path it lands at (`landedPath`).
 */
type State = { enabled: boolean; mode: Mode; shas: Map<string, string>; open: Map<string, string[]>; owed: string[]; lastErrors: Map<string, string>; lookupErrors: Set<string>; root?: string }

/**
 * Writes a step's line once until that step writes a different one, so a failure at every edit writes one
 * line per step, also while two steps fail in turn. A mod that is off, as the last read left it, writes none.
 */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (!state.enabled || text === state.lastErrors.get(step)) return
  state.lastErrors.set(step, text)
  await failedToPerson($, text)
}

/** The line of a step or a lookup that failed: a yellow stream entry, or the transcript line. */
async function failedToPerson($: EngineInterface, text: string): Promise<void> {
  await toPerson($, 'failed', 'a step failed', [{ text, kind: 'warn' }], text)
}

/**
 * Reads the on/off setting and the mode from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.mode = (await $.store.get(MODE_KEY)) === 'deny' ? 'deny' : 'note'
}

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/**
 * The git repository the session started in, so a file in a sibling directory of a session opened in a
 * subdirectory still reads short; the session's own directory where git names no repository. A git that
 * did not run (missing, or cut at its time limit) also falls back, and says why in `failed`.
 */
async function shownRootOf($: EngineInterface, start: string): Promise<{ root: string; failed?: string }> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start })
    const root = top.stdout.trim()
    return { root: top.exitCode === 0 && root !== '' ? root : start }
  } catch (err) {
    return { root: start, failed: `git did not run, so workflows are shown against ${start}: ${errorText(err)}` }
  }
}

/**
 * The commit a ref points at. Only an answer is kept, so a lookup that failed is asked again at the next edit
 * that adds the ref; it throws when the action names no GitHub repository or GitHub answers no commit.
 */
async function resolveSha($: EngineInterface, state: State, use: Unpinned): Promise<string> {
  const key = `${use.action}@${use.ref}`
  const known = state.shas.get(key)
  if (known !== undefined) return known
  const url = commitUrl(use.action, use.ref)
  if (url === undefined) throw new Error(`${key} is not a ref of a GitHub repository`)
  const r = await $.http.fetch(url, { headers: HEADERS, timeoutMs: LOOKUP_MS })
  if (!r.ok) throw new Error(`api.github.com answered HTTP ${r.status} for ${key}`)
  const sha = r.text.trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`api.github.com answered no commit for ${key}`)
  state.shas.set(key, sha)
  return sha
}

/**
 * Writes a lookup error the first time it comes, so several actions that fail in one edit, as under a rate
 * limit, are each said once and not again at every edit.
 */
async function report($: EngineInterface, state: State, err: unknown): Promise<void> {
  const text = `a commit SHA was not resolved: ${errorText(err)}`
  if (state.lookupErrors.has(text)) return
  state.lookupErrors.add(text)
  await failedToPerson($, text)
}

/**
 * Each action with its commit; one that GitHub does not answer keeps its ref alone. The lookups run at once,
 * so a slow API holds the edit for one answer's time; their results are taken in the order of the file.
 * The lookup errors are forgotten only when every lookup of the edit resolved, so a lookup that fails
 * beside one that resolves is not logged again at each edit.
 */
async function withShas($: EngineInterface, state: State, uses: readonly Unpinned[]): Promise<Unpinned[]> {
  const named = uses.slice(0, MAX_NAMED)
  const settled = await Promise.allSettled(named.map(use => resolveSha($, state, use)))
  // A mod turned off while the lookups ran reports none of them.
  if (!state.enabled) return [...uses]
  if (settled.every(r => r.status === 'fulfilled')) state.lookupErrors.clear()
  const out: Unpinned[] = []
  for (const [i, use] of named.entries()) {
    const r = settled[i]
    if (r?.status === 'rejected') await report($, state, r.reason)
    out.push(r?.status === 'fulfilled' ? { ...use, sha: r.value } : use)
  }
  return [...out, ...uses.slice(MAX_NAMED)]
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, path: string, title: string, lines: Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({ consumer: 'action-pin', key: sectionKey(path), title, lines, until: 'stream' })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the sidebar entries of one finding, so a workflow that pins its actions leaves no warning behind. */
async function dropEntry($: EngineInterface, path: string): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: 'action-pin', key: sectionKey(path) })
  } catch {
    // The sidebar mod is not installed.
  }
}

/** Whether an open workflow is still there; a look that fails proves nothing, so it counts as there. */
async function isThere($: EngineInterface, path: string): Promise<boolean> {
  try {
    return await $.fs.exists(path)
  } catch {
    // The path was not measured: it counts as there, so no finding closes on it.
    return true
  }
}

/** One workflow whose finding still stands, and the refs of it that still move. */
type Left = { path: string; refs: string[] }

/**
 * The refs of one open file that still move and whether the file is gone, or undefined when the file is there
 * and cannot be read. A workflow that is gone uses no action any more, so its finding closes; the closing line
 * says so from this one look, because a later look that fails would read as there.
 */
async function stillMoving($: EngineInterface, path: string, refs: readonly string[]): Promise<{ refs: string[]; gone: boolean } | undefined> {
  try {
    if (!(await isThere($, path))) return { refs: [], gone: true }
    const held = new Set(unpinnedUses('', await $.fs.read(path)).map(refOf))
    return { refs: refs.filter(ref => held.has(ref)), gone: false }
  } catch {
    // The file is there and was not read: the finding stays as it was.
    return undefined
  }
}

/**
 * Reads each open workflow again and closes the findings whose refs are all pinned; the closing line names
 * every ref the finding held. A file that was not read keeps its finding as it was.
 */
async function closeResolved($: EngineInterface, state: State): Promise<Left[]> {
  const left: Left[] = []
  for (const [path, refs] of [...state.open]) {
    const seen = await stillMoving($, path, refs)
    // A mod turned off during the reads closes nothing and writes no closing line.
    if (!state.enabled) return [...state.open].map(([p, r]) => ({ path: p, refs: [...r] }))
    // A subagent's edit runs beside the reads: a finding it closed is said already, one it wrote stands whole.
    const now = state.open.get(path)
    if (now === undefined) continue
    if (now !== refs || seen === undefined || seen.refs.length > 0) {
      left.push({ path, refs: [...(now === refs ? seen?.refs ?? refs : now)] })
      continue
    }
    state.open.delete(path)
    const shown = shownPath(path, state.root)
    await dropEntry($, shown)
    await toPerson($, shown, doneTitle(seen.gone), doneLines(shown, refs), doneLog(shown, refs, seen.gone))
  }
  return left
}

/**
 * The turn end's measure: it owes the model a note for the refs that still move, also when the store could not
 * be read, because the prompt reads the settings again and an unmeasured finding still stands with every ref
 * it held. The failure throws to the turn end's `.catch` only after the note is owed.
 */
async function recheckNow($: EngineInterface, state: State): Promise<void> {
  let left: Left[] | undefined
  try {
    await readSettings($, state)
    if (state.enabled) left = await closeResolved($, state)
  } finally {
    const standing = left ?? [...state.open].map(([path, refs]) => ({ path, refs }))
    state.owed = state.enabled ? standing.flatMap(l => l.refs) : []
  }
}

/** A workflow's text as it stands, empty when the file is not there; a look or a read that fails throws. */
async function workflowText($: EngineInterface, path: string): Promise<string> {
  return (await $.fs.exists(path)) ? $.fs.read(path) : ''
}

/**
 * What an Edit or Write hook measures before the tool runs: the settings, and the workflow's text as it
 * stood, so the edit is judged by the lines it added to the file and not by the text the tool was given.
 */
async function beforeEdit($: EngineInterface, state: State, path: string): Promise<string> {
  await readSettings($, state)
  return state.enabled && isWorkflow(path) ? workflowText($, path) : ''
}

/**
 * Where an edited workflow lands: its directory resolved, with the name the tool gave. `/tmp/x/...` and
 * `/private/tmp/x/...` are then one finding, shown against the root git answers with its real path. The
 * path as given when the directory cannot be resolved. The Edit and Write tools take absolute paths only,
 * and a workflow's directory is never the disk's root, so the name follows a `/` that is not the first.
 */
async function landedPath($: EngineInterface, path: string): Promise<string> {
  const cut = path.lastIndexOf('/')
  try {
    const dir = await $.fs.stat(path.slice(0, cut + 1), { resolve: true })
    return dir.realPath === undefined ? path : `${dir.realPath}/${path.slice(cut + 1)}`
  } catch {
    // The directory was not resolved: the path is used as the tool gave it.
    return path
  }
}

/**
 * Adds the note to an edit that pins an action to a moving ref, and closes what a later edit fixed. The
 * workflow is read again after the tool ran, so a change to the ref alone inside a `uses:` line counts, and a
 * Write over a workflow names only the refs it added.
 */
async function afterEdit($: EngineInterface, state: State, given: string, before: string, r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined || r.isError === true || !state.enabled) return r
  // The given path names the workflow; its resolved directory may not hold `.github/workflows`.
  const found = isWorkflow(given) ? unpinnedUses(before, await workflowText($, given)) : []
  if (found.length === 0) {
    await closeResolved($, state)
    return r
  }
  const path = await landedPath($, given)
  const uses = await withShas($, state, found)
  // A mod turned off while the edit was measured opens no finding and writes nothing.
  if (!state.enabled) return r
  state.open.set(path, openRefs(state.open.get(path), uses))
  // The note goes to the model, the finding to the person: neither reads the other's channel.
  const shown = shownPath(path, state.root)
  await toPerson($, shown, 'actions by a moving ref', sidebarLines(shown, uses), logText(shown, uses))
  await closeResolved($, state)
  return { ...r, context: [...(r.context ?? []), noteText(uses)] }
}

/**
 * Whether a commit can hold the file: false only when git says its directory lies in no repository, such as a
 * scratch file under `/tmp`. Asked at the gate, because a `git init` can come after the edit. A git that did not
 * answer proves nothing, so the file counts.
 */
async function isCommittable($: EngineInterface, state: State, path: string): Promise<boolean> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: path.slice(0, path.lastIndexOf('/') + 1), env: { LC_ALL: 'C' }, timeoutMs: 10_000 })
    return top.exitCode === 0 || !isNoRepository(top.stderr)
  } catch (err) {
    await logOnce($, state, `repository of ${path}`, `git did not say whether a repository holds ${path}: ${errorText(err)}`)
    return true
  }
}

/** The refs of the open workflows a commit can hold. */
async function heldRefs($: EngineInterface, state: State, left: readonly Left[]): Promise<string[]> {
  const found = await Promise.all(left.map(async l => ((await isCommittable($, state, l.path)) ? l.refs : [])))
  return found.flat()
}

/**
 * The gate of the `deny` mode: it reads each open workflow again, so a ref the model pinned without a
 * new finding opens the gate too. While a ref still moves, every commit, push and merge stops, whatever
 * files it holds. A workflow in no repository can be in no commit and stops none. There is no bypass.
 */
async function gate($: EngineInterface, state: State, command: string): Promise<string | undefined> {
  if (state.open.size === 0 || !isGuarded(command)) return undefined
  await readSettings($, state)
  if (!state.enabled || state.mode !== 'deny') return undefined
  const refs = await heldRefs($, state, await closeResolved($, state))
  // A mod turned off while the gate measured denies nothing.
  return state.enabled && refs.length > 0 ? denyText(refs) : undefined
}

async function setMode($: EngineInterface, state: State, word: string): Promise<string> {
  const mode = modeOf(word)
  if (mode === undefined) return 'mode expects note or deny'
  await $.store.set(MODE_KEY, mode)
  state.mode = mode
  return mode === 'deny' ? 'mode deny: git commit, push and merge stop while an action is used by a moving ref' : 'mode note: the actions are only reported'
}

/**
 * The session start's own steps: the command, the settings and the root every workflow is shown against. Each
 * runs whatever another one does, so a store that fails leaves the command and the root in place; every
 * failure is thrown afterwards in one error for the hook's `.catch` to report. A git that did not run is said
 * once on its own line after the settings were read, so a mod that is off says nothing.
 */
async function startSteps($: EngineInterface, state: State): Promise<void> {
  let gitFailed: string | undefined
  const settled = await Promise.allSettled([
    $.command.register({ name: 'action-pin', description: 'GitHub Actions steps an edit pins to a moving tag: status, on, off, mode (action-pin)', argumentHint: '[on | off | mode note | mode deny]' }),
    readSettings($, state),
    // The directory the session started in: a reload runs the start again at the shell's directory, which a Bash
    // `cd` moved, in `e.cwd` and in `$.session.cwd()` alike.
    $.session.root().then(async start => {
      const shown = await shownRootOf($, start)
      state.root = shown.root
      gitFailed = shown.failed
    }),
  ])
  if (gitFailed !== undefined) await logOnce($, state, 'repository root', gitFailed)
  const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(f => failureText(f.reason as { message?: string })).join('; '))
}

function failureText(error: { message?: string }): string {
  // A hook cut at its budget fails with no message (`{ kind: 'timeout' }`).
  return bareError(error.message ?? 'it took too long')
}

/**
 * A failed hook's `.catch`: the event goes on as it would without the mod, and the person reads the line
 * once until the step fails another way. Every hook here but the gate calls `next` before a step of its own,
 * so an event that failed beneath the mod rejects the replay again, and that rejection reaches the caller as
 * it came, with no line from the mod.
 */
async function goOn<R>($: EngineInterface, state: State, step: string, line: string, replay: () => Promise<R>): Promise<R> {
  const r = await replay()
  await logOnce($, state, step, line)
  return r
}

function statusText(state: State): string {
  const open = state.open.size === 0 ? 'no workflow is open' : `${state.open.size} workflow(s) still use a moving ref`
  return `${state.enabled ? 'on' : 'off'} · mode ${state.mode} · ${open}`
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
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    return word === 'on' ? 'on: a workflow edit that uses an action by a tag or a branch gets a note' : 'off: workflow edits are not checked'
  }
  const [head = '', ...rest] = word.split(/\s+/)
  if (head === 'mode') return setMode($, state, rest.join(' '))
  if (word !== '') return USAGE
  await readSettings($, state)
  return statusText(state)
}

export const register: Register = on => {
  const state: State = { enabled: true, mode: 'note', shas: new Map(), open: new Map(), owed: [], lastErrors: new Map(), lookupErrors: new Set() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await startSteps($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', `the session start step failed, ${failureText(next.error)}`, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'action-pin' }, async ($, e) => {
    const args = String(e.args ?? '')
    return { text: isRefused(args, e.origin.kind) ? NOT_YOURS_TEXT : await runCommand($, state, args) }
  })

  /*
   * The turn's end reads every open workflow again and owes the model a note for the refs that still
   * move, because a finding it did not close would otherwise stand in the pane and reach it never again.
   * The commit SHAs are already in `state.shas`, so this asks GitHub nothing.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    await recheckNow($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'turn end', `the turn end step failed, ${failureText(next.error)}`, () => next(e)))

  // The note goes to the model alone; the person reads the pane, which carries the same finding.
  on('prompt.submit', async ($, e, next) => {
    if (state.owed.length === 0) return next(e)
    await readSettings($, state)
    // A mod turned off since the turn ended owes nothing.
    if (!state.enabled) {
      state.owed = []
      return next(e)
    }
    const r = await next({ ...e, context: [...(e.context ?? []), openNote(state.owed)] })
    // Only a prompt that went through carried the note: one that failed or was dropped beneath leaves it owed.
    if (r.drop !== undefined) return r
    state.owed = []
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', `the prompt step failed, ${failureText(next.error)}`, () => next(e)))

  // The engine skips a failed hook and runs the command, so a failed gate answers here: closed in deny mode.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const stop = await gate($, state, e.command)
    return stop === undefined ? next(e) : { deny: stop }
  }).catch((_, e, next) => {
    // A guarded command fails the gate before `next`; one it does not guard goes on at once.
    if (next.called || !failsClosed(state.enabled, state.mode, state.open.size)) return next(e)
    return { deny: `stopped: the gate could not measure the open workflows (${failureText(next.error)}). Run the command again; there is no way around this gate.` }
  })

  // An edit the tool made stands when its check fails; the person reads that it was not checked.
  // A check that fails before the tool ran lets the tool run in the `.catch`; one that fails after it keeps its result.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const before = await beforeEdit($, state, e.file_path)
    return afterEdit($, state, e.file_path, before, await next(e))
  }).catch(($, e, next) => goOn($, state, 'edit', `the edit was not checked: ${failureText(next.error)}`, () => next(e)))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const before = await beforeEdit($, state, e.file_path)
    return afterEdit($, state, e.file_path, before, await next(e))
  }).catch(($, e, next) => goOn($, state, 'edit', `the edit was not checked: ${failureText(next.error)}`, () => next(e)))
}
