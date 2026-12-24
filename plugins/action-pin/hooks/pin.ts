/** Which `uses:` lines of a workflow name an action by a moving ref, and the note for them. */

/** One `uses:` line that names an action by a tag or a branch. */
export type Unpinned = {
  /** The action without its ref, for example `actions/checkout`. */
  action: string
  /** The ref as written, for example `v4` or `main`. */
  ref: string
  /** The commit the ref pointed at, when it was resolved. */
  sha?: string
}

/** At most this many actions are named in one note, and resolved over the network. */
export const MAX_NAMED = 10

// `.github` is a whole path segment: GitHub reads nothing under a directory such as `me.github`.
const WORKFLOW = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/
const ACTION_FILE = /(?:^|\/)\.github\/actions\/.+\/action\.ya?ml$/

/** Whether the path is a workflow or a composite action of this repository. */
export function isWorkflow(path: string): boolean {
  return WORKFLOW.test(path) || ACTION_FILE.test(path)
}

// A step in YAML flow style (`- {uses: a/b@v1}`) opens with a brace, and its value ends at a comma or a brace.
// YAML also takes the key in quotes and blanks before its colon. The value goes into notes and onto the screen,
// so it ends at a control character, which git takes in no ref.
const USES = /^\s*(?:-\s*)?(?:\{\s*)?["']?uses["']?\s*:\s*["']?([^"'\s#,}\u0000-\u001f\u007f-\u009f]+)/

/** An action or a ref is named by at most this many characters; longer than any GitHub takes. */
const MAX_PART = 255
const capped = (text: string): string => (text.length > MAX_PART ? `${text.slice(0, MAX_PART)}…` : text)
const SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/

/** A local action of the same repository, or a container image: neither has a commit to pin. */
function isExempt(value: string): boolean {
  return value.startsWith('./') || value.startsWith('../') || value.startsWith('docker://')
}

/** The action and the ref of one `uses:` line, or undefined when the line pins a commit or is exempt. */
export function unpinnedUse(line: string): Unpinned | undefined {
  const value = USES.exec(line)?.[1]
  if (value === undefined || isExempt(value)) return undefined
  const cut = value.lastIndexOf('@')
  if (cut <= 0) return undefined
  const ref = value.slice(cut + 1)
  // The whole value decides; only what is named is cut, so a long path hides no moving ref.
  return SHA.test(ref) ? undefined : { action: capped(value.slice(0, cut)), ref: capped(ref) }
}

/**
 * Every line of `after` beyond the copies `before` had: a line written a second time is added, because it is
 * another step, while a line moved within the file is not.
 */
function addedLines(before: string, after: string): string[] {
  const had = new Map<string, number>()
  for (const line of before.split('\n')) had.set(line.trim(), (had.get(line.trim()) ?? 0) + 1)
  return after.split('\n').filter(line => {
    const left = had.get(line.trim()) ?? 0
    had.set(line.trim(), left - 1)
    return left <= 0
  })
}

/**
 * The actions `after` pins to a moving ref on a line `before` did not have, each once, in the order they
 * appear. Given a workflow's whole text before and after an edit, a line whose ref alone changed counts.
 */
export function unpinnedUses(before: string, after: string): Unpinned[] {
  const out: Unpinned[] = []
  const seen = new Set<string>()
  for (const line of addedLines(before, after)) {
    const use = unpinnedUse(line)
    const key = use === undefined ? '' : `${use.action}@${use.ref}`
    if (use === undefined || seen.has(key)) continue
    seen.add(key)
    out.push(use)
  }
  return out
}

/** A GitHub owner: 1 to 39 letters, digits or hyphens, not starting with a hyphen. */
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/
/** A GitHub repository: 1 to 100 letters, digits, `.`, `_` or `-`; `.` and `..` are no names. */
const REPO = /^[A-Za-z0-9._-]{1,100}$/

/** Refs that stay no path segment once encoded: `commits/` lists the commits, `commits/..` is the repository. */
const NO_SEGMENT = new Set(['', '.', '..'])

/**
 * The GitHub API URL that answers the commit a ref points at, or undefined when the action names no GitHub
 * repository or the ref is no path segment; a name outside GitHub's rules (`a/..`, `a/b?x`) or a ref of `..`
 * would reach another API path.
 */
export function commitUrl(action: string, ref: string): string | undefined {
  // A path inside a repository (`owner/repo/sub/action`) belongs to the repository's two first parts.
  const [owner = '', repo = ''] = action.split('/')
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') return undefined
  return NO_SEGMENT.has(ref) ? undefined : `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`
}

function named(uses: readonly Unpinned[]): string {
  const rows = uses.slice(0, MAX_NAMED).map(u => `${u.action}@${u.ref}${u.sha === undefined ? '' : ` → ${u.sha}`}`)
  if (uses.length > MAX_NAMED) rows.push(`${uses.length - MAX_NAMED} more`)
  return rows.join(' · ')
}

export function noteText(uses: readonly Unpinned[]): string {
  const example = uses[0]
  const how = example?.sha === undefined
    ? 'Pin each to the commit SHA of that tag, and keep the tag as a trailing comment.'
    : `Write each as the SHA with the tag as a comment, for example: uses: ${example.action}@${example.sha} # ${example.ref}`
  return `action-pin: this edit uses actions by a moving ref: ${named(uses)}. A tag or a branch can be moved to other code after a review, so a workflow with write access runs whatever it points at then. ${how}`
}

/**
 * The transcript line: the workflow and its actions, without the instruction the model reads. The engine
 * adds the mod name. The workflow is named because the person, unlike the model, did not see the edit.
 */
export function logText(file: string, uses: readonly Unpinned[]): string {
  return `${file} uses actions by a moving ref: ${named(uses)}`
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A sidebar line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/** One action's row: the action in the default colour, the moving ref red, the commit it points at faint. */
function useLine(u: Unpinned): Line {
  const sha = u.sha === undefined ? [] : [part(` → ${u.sha}`, 'dim')]
  return partsLine([part(u.action, undefined), part(`@${u.ref}`, 'error'), ...sha])
}

/** The sidebar lines of a finding: the workflow, then one line per action, as the closing lines read. */
export function sidebarLines(file: string, uses: readonly Unpinned[]): Line[] {
  const rows = uses.slice(0, MAX_NAMED).map(useLine)
  if (uses.length > MAX_NAMED) rows.push({ text: `${uses.length - MAX_NAMED} more`, kind: 'dim' })
  return [{ text: file, kind: 'error' }, ...rows]
}

/**
 * `path` shown relative to `root` (the git repository the session started in, else its directory) when it is inside it. It also keys the
 * sidebar entry: an absolute path is cut at 64 characters there, so every workflow of a repository under
 * a long directory would share one key and a closing would take the other workflows' entries down.
 */
export function shownPath(path: string, root: string | undefined): string {
  if (root === undefined) return path
  const base = `${root.replace(/\/+$/, '')}/`
  return path.startsWith(base) ? path.slice(base.length) : path
}

/** The transcript line of a finding a later edit closed, by what closed it. */
export function doneLog(file: string, refs: readonly string[], gone = false): string {
  const what = gone ? `${file} is no longer there` : `every action of ${file} is pinned to a commit now`
  return `${what}: ${refs.join(' · ')}`
}

/** The title of a closed finding, by what closed it. */
export function doneTitle(gone: boolean): string {
  return gone ? 'workflow gone' : 'actions pinned'
}

/** The sidebar lines of a closed finding: the file, then the refs that are gone. */
export function doneLines(file: string, refs: readonly string[]): Line[] {
  return [{ text: file, kind: 'ok' }, ...refs.map(text => ({ text, kind: 'ok' as const }))]
}

/** `action@ref`, the form the finding is held and named by. */
export const refOf = (use: Unpinned): string => `${use.action}@${use.ref}`

/** The refs a file's finding holds open after a new report: the earlier ones and the new ones, each once. */
export function openRefs(before: readonly string[] | undefined, uses: readonly Unpinned[]): string[] {
  return [...new Set([...(before ?? []), ...uses.map(refOf)])]
}

/** One shell word, a quoted run counted with it, so `user.name="A B"` is one word. */
const WORD = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])+`

/** The global options git(1) gives a value in the next word. */
const TAKES_VALUE = String.raw`(?:-[cC]|--(?:git-dir|work-tree|namespace|attr-source|config-env))`

/**
 * A global option git takes before the subcommand, so `git -P commit` is still a commit. Only an option
 * from TAKES_VALUE takes the next word, so neither `git -C commit status`
 * nor `git -c commit.gpgsign=false log` is read as a guarded call.
 */
const GIT_OPTION = String.raw`(?:\s+${TAKES_VALUE}\s+${WORD}|\s+(?!${TAKES_VALUE}\s)-${WORD})`

/**
 * A `git commit`, `git push` or `git merge` anywhere in the command: git counts wherever it is not the tail of
 * a longer name (`mygit`, `repo.git`), so git named by a path, after a quote (`bash -c "git commit"`), a
 * backquote or a backslash is guarded too. The subcommand ends there, so `git merge-base` and
 * `git commit-tree` are not read as a merge or a commit.
 */
const GUARDED = new RegExp(String.raw`(?<![\w.-])git(?:${GIT_OPTION})*\s+(commit|push|merge)(?![\w-])`)

/** A double-quoted run, a single-quoted run (each with an optional `$`) or one backslash-escaped character. */
const SHELL_PIECE = /\$?"((?:\\[\s\S]|[^"\\])*)"|\$?'([^']*)'|\\([\s\S])/g

/** A line a backslash ends is one line to bash(1). */
function joinedLines(command: string): string {
  return command.replace(/\\\n/g, '')
}

/**
 * The text of a quoted run with its quotes gone. A double-quoted run also loses the backslash of every
 * escape, where bash(1) keeps the one before an ordinary character, so the text holds no more than bash runs
 * and the gate stops no less. A `$'...'` run is read as a single-quoted one: its `\x67` escapes stay as written.
 */
function quotedText(double: string | undefined, single: string | undefined): string {
  return double !== undefined ? double.replace(/\\([\s\S])/g, '$1') : (single ?? '')
}

/**
 * The words bash(1) builds once it removes quotes and backslashes: `g"i"t 'commit'` and `git c\ommit` run
 * git as plainly as `git commit` does. A blank inside a quoted run stays inside its word, so
 * `user.name="A B"` is still one option value.
 */
function shellWords(command: string): string {
  return joinedLines(command).replace(SHELL_PIECE, (_piece: string, double?: string, single?: string, escaped?: string) =>
    (escaped ?? quotedText(double, single)).replace(/\s/g, '_'))
}

/** The text of each quoted run, which `bash -c`, `sh -c` and `eval` run as a command of its own. */
function quotedRuns(command: string): string[] {
  return [...joinedLines(command).matchAll(SHELL_PIECE)].filter(m => m[3] === undefined).map(m => quotedText(m[1], m[2]))
}

/**
 * Whether the gate stops this command while a finding is open: every commit, push and merge, also one that
 * only asks git (`--dry-run`, `--help`) and a text that only names one (`rg "git commit" .`). Telling those
 * apart means reading the words as the shell would, and a comment (`git commit # --dry-run`), quotes, braces,
 * backquotes and backslashes each turned such a call into a real commit. The gate reads the text three ways
 * and stops when any one finds git: as written, as bash builds its words, and each quoted run as a command
 * of its own, so a quote one reading pairs wrongly (an apostrophe in a comment) does not hide the call.
 * No reading sees a name the shell builds at run time (`$g commit`, `$(...)`, `eval` of built text), a
 * script file or a git alias (`git ci`).
 */
export function isGuarded(command: string): boolean {
  return GUARDED.test(command) || GUARDED.test(shellWords(command)) || quotedRuns(command).some(isGuarded)
}

/**
 * Whether git's message says that neither the directory nor one above it is a repository. Only the start of the
 * message counts: another refusal quotes a path, and a path can hold the same words, also after a line break.
 */
export function isNoRepository(stderr: string): boolean {
  return stderr.startsWith('fatal: not a git repository (or any ')
}

/** The mode of the mod: a note only, or a note and a gate on git commit, push and merge. */
export type Mode = 'note' | 'deny'

/** The mode a `/action-pin mode <word>` argument names, or undefined when it is not one. */
export function modeOf(arg: string): Mode | undefined {
  return arg === 'note' || arg === 'deny' ? arg : undefined
}

/**
 * Whether a guarded command stops when the gate failed before it let the command go: by the settings and
 * findings the last read left, because the failure may be the store, and an unmeasured gate must not let the
 * command run. A gate that runs out of time fails at any step it waits on, also after it closed the last open
 * finding; with none left, nothing stands to stop the command for.
 */
export function failsClosed(enabled: boolean, mode: Mode, openCount: number): boolean {
  return enabled && mode === 'deny' && openCount > 0
}

/** The deny text both the model and the person read: which refs still move, and the one way out. */
export function denyText(refs: readonly string[]): string {
  const rows = refs.slice(0, MAX_NAMED)
  if (refs.length > MAX_NAMED) rows.push(`${refs.length - MAX_NAMED} more`)
  return `stopped: ${refs.length} action(s) are used by a moving ref: ${rows.join(' · ')}. Pin each to the commit SHA of that ref, with the ref as a trailing comment, then run the command again; there is no way around this gate.`
}

/**
 * The note the model reads at the next prompt while a finding stands, so a finding it did not close
 * reaches it again instead of standing in the pane alone. The person reads the pane and needs no line.
 */
export function openNote(refs: readonly string[]): string {
  const rows = refs.slice(0, MAX_NAMED)
  if (refs.length > MAX_NAMED) rows.push(`${refs.length - MAX_NAMED} more`)
  return `action-pin: ${refs.length} action(s) are still used by a moving ref: ${rows.join(' · ')}. Pin each to the commit SHA of that ref, or take the step out.`
}

/**
 * An engine failure without the prefixes the engine put in front of it: a `$` call fails behind
 * `action-pin: $.<call> ...`, and a failure beneath an Edit or Write hook comes behind `HooksError: `; the
 * engine already prints the mod's name in front of each line, so neither prefix is said again.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^action-pin: /, '')
}

/** FNV-1a of the text, as 8 hex digits. */
function hashOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * A sidebar section key. The sidebar takes 1 to 64 of [A-Za-z0-9._:-] (board.ts isName), and the replace is
 * lossy (`/` and `-` both map to `-`), so two different workflows could key the same and overwrite each
 * other's section. A subject the replace leaves unchanged and inside the limit keys as itself; any other
 * keeps a 55-character prefix and the hash of the whole subject, so one workflow keeps one section.
 */
export function sectionKey(text: string): string {
  const key = text.replace(/[^A-Za-z0-9._:-]+/g, '-')
  return key === text && key.length > 0 && key.length <= 64 ? key : `${key.slice(0, 55) || 'note'}-${hashOf(text)}`
}
