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

const WORKFLOW = /\.github\/workflows\/[^/]+\.ya?ml$/
const ACTION_FILE = /\.github\/actions\/.+\/action\.ya?ml$/

/** Whether the path is a workflow or a composite action of this repository. */
export function isWorkflow(path: string): boolean {
  return WORKFLOW.test(path) || ACTION_FILE.test(path)
}

const USES = /^\s*(?:-\s*)?uses:\s*["']?([^"'\s#]+)["']?/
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
  return SHA.test(ref) ? undefined : { action: value.slice(0, cut), ref }
}

/** Every line of `after` the `before` text did not have. */
function addedLines(before: string, after: string): string[] {
  const had = new Set(before.split('\n').map(l => l.trim()))
  return after.split('\n').filter(l => !had.has(l.trim()))
}

/** The actions this edit pins to a moving ref, each once, in the order they appear. */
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

/**
 * The GitHub API URL that answers the commit a ref points at, or undefined when the action names no GitHub
 * repository; a name outside GitHub's rules (`a/..`, `a/b?x`) would reach another API path.
 */
export function commitUrl(action: string, ref: string): string | undefined {
  // A path inside a repository (`owner/repo/sub/action`) belongs to the repository's two first parts.
  const [owner = '', repo = ''] = action.split('/')
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') return undefined
  return `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`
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

/**
 * Any of git's own options before the subcommand, from git(1): the ones that take the next word as their value
 * (`-c x=y`, `--git-dir ../x`), and every other short or long option, with or without `=value`. So
 * `git -P commit` and `git --no-optional-locks merge` are still a commit and a merge.
 */
const GIT_FLAG = String.raw`(?:\s+-[cC]\s+\S+|\s+--(?:git-dir|work-tree|namespace|config-env|attr-source)\s+\S+|\s+-{1,2}[A-Za-z][\w-]*(?:=\S+)?)`

/** A `git commit`, `git push` or `git merge` the gate stops while a finding is open. */
const GUARDED = new RegExp(String.raw`(^|[\s;&|(])git(?:${GIT_FLAG})*\s+(commit|push|merge)\b`)

/**
 * Whether the gate stops the command. A dry run or a help request changes nothing, so it runs, but only when
 * the command is that one git call and the word is its own option; a chained command, or the word as another
 * command's argument, an option's value, a quoted message or a path, proves nothing.
 */
export function isGuarded(command: string): boolean {
  if (!GUARDED.test(command)) return false
  const words = soleWords(command)
  const call = words === undefined ? undefined : gitCall(words)
  return call === undefined || !isAsking(call)
}

/** Whether the command is a `git commit`, the one guarded command whose own files can be measured. */
export function isCommit(command: string): boolean {
  return GUARDED.exec(command)?.[2] === 'commit'
}

/** A shell reading position: the words so far, the one being read, and the quote it is inside. */
type Scan = { words: string[]; word: string; started: boolean; quote: '' | "'" | '"'; depth: number }

/** Characters that end a simple command or start another one outside quotes. */
const BREAKS = new Set([';', '&', '|', '\n', '`', '(', ')', '<', '>'])

/**
 * One character inside quotes. A `$(` inside double quotes opens a substitution the word holds up to its
 * matching `)`, so a quote inside it (a heredoc message) does not close the word.
 */
function stepQuoted(s: Scan, c: string, next: string | undefined): number {
  const pair = stepPair(s, c, next)
  if (pair > 0) return pair
  if (s.depth > 0 && (c === '(' || c === ')')) s.depth += c === '(' ? 1 : -1
  if (c === s.quote && s.depth === 0) s.quote = ''
  else s.word += c
  return 1
}

/** Inside double quotes, a `\` escape or a `$(` opening read as two characters; 0 when it is neither. */
function stepPair(s: Scan, c: string, next: string | undefined): number {
  if (s.quote !== '"' || next === undefined) return 0
  if (c === '\\') s.word += next
  else if (c === '$' && next === '(') {
    s.depth++
    s.word += '$('
  } else return 0
  return 2
}

/** Whitespace outside quotes: the word being read, when one started, ends. */
function endWord(s: Scan): number {
  if (s.started) s.words.push(s.word)
  s.word = ''
  s.started = false
  return 1
}

/** One character outside quotes, or undefined when it ends the simple command. */
function stepBare(s: Scan, c: string, next: string | undefined): number | undefined {
  if (c === '\\' && next !== undefined) {
    if (next !== '\n') s.word += next
    s.started = true
    return 2
  }
  if ((c === '$' && next === '(') || BREAKS.has(c)) return undefined
  if (/\s/.test(c)) return endWord(s)
  if (c === "'" || c === '"') s.quote = c
  else s.word += c
  s.started = true
  return 1
}

/**
 * The words of the command as a shell splits them, quotes removed, or undefined when the text is more than
 * one simple command (a `;`, `&&`, `|`, a newline, a subshell or a redirection outside quotes) or its quotes
 * do not close. A quoted `$(cat <<'EOF' … EOF)` message stays one word, whatever quotes it holds.
 */
export function soleWords(command: string): string[] | undefined {
  const s: Scan = { words: [], word: '', started: false, quote: '', depth: 0 }
  const text = command.trim()
  for (let i = 0; i < text.length;) {
    const c = text[i] ?? ''
    const step = s.quote === '' ? stepBare(s, c, text[i + 1]) : stepQuoted(s, c, text[i + 1])
    if (step === undefined) return undefined
    i += step
  }
  if (s.quote !== '') return undefined
  if (s.started) s.words.push(s.word)
  return s.words
}

/** git's own options that take the next word as their value, from git(1). */
const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--attr-source'])
/** git's own options that point it at another repository or work tree than the session's. */
const ELSEWHERE = /^(?:-C|--git-dir|--work-tree)(?:=|$)/
/** Environment variables that point git at another repository, work tree or index file, from git(1). */
const ELSEWHERE_ENV = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)=/

/** A git invocation: its subcommand, the words after it, and whether it runs on another repository. */
export type GitCall = { sub: string; args: string[]; isElsewhere: boolean }

/** Where a run of words of one kind ends, and whether one of them points git elsewhere. */
type Past = { at: number; isElsewhere: boolean }

/** Past the leading `NAME=value` assignments. */
function pastAssignments(words: readonly string[]): Past {
  let at = 0
  let isElsewhere = false
  for (; /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at] ?? ''); at++) {
    if (ELSEWHERE_ENV.test(words[at] ?? '')) isElsewhere = true
  }
  return { at, isElsewhere }
}

/** Past git's own options, from the word after `git`; an option in GIT_VALUE takes the next word too. */
function pastGitOptions(words: readonly string[], from: number): Past {
  let at = from
  let isElsewhere = false
  for (; (words[at] ?? '').startsWith('-'); at++) {
    const w = words[at] ?? ''
    if (ELSEWHERE.test(w)) isElsewhere = true
    if (GIT_VALUE.has(w)) at++
  }
  return { at, isElsewhere }
}

/** The git invocation the words make, past leading `NAME=value` assignments and git's own options. */
export function gitCall(words: readonly string[]): GitCall | undefined {
  const env = pastAssignments(words)
  if (!/(?:^|\/)git$/.test(words[env.at] ?? '')) return undefined
  const options = pastGitOptions(words, env.at + 1)
  const sub = words[options.at]
  return sub === undefined ? undefined : { sub, args: words.slice(options.at + 1), isElsewhere: env.isElsewhere || options.isElsewhere }
}

/** git commit's long options that take the next word as their value, from git-commit(1). */
const COMMIT_VALUE = new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author', '--date', '--fixup', '--squash', '--trailer', '--cleanup'])
/** Long options that make the commit take files the index does not hold. */
const TAKES_FILES = /^(?:--all|--include|--only|--interactive|--patch|--pathspec-from-file(?:=.*)?|--)$/

/**
 * For a cluster of short options: undefined when one makes the commit take files (`-a`, `-i`, `-o`, `-p`),
 * else whether its value is the next word (`-m`, `-F`, `-C`, `-c`, `-t` with nothing after it).
 */
function shortTakesNext(word: string): boolean | undefined {
  for (let i = 1; i < word.length; i++) {
    const c = word[i] ?? ''
    if ('aiop'.includes(c)) return undefined
    if ('mFCct'.includes(c)) return i === word.length - 1
  }
  return false
}

/** Whether a commit with these arguments records the index alone: no pathspec and no option that adds files. */
function commitsIndexAlone(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const w = args[i] ?? ''
    if (TAKES_FILES.test(w) || !w.startsWith('-')) return false
    const takesNext = w.startsWith('--') ? COMMIT_VALUE.has(w) : shortTakesNext(w)
    if (takesNext === undefined) return false
    if (takesNext) i++
  }
  return true
}

/**
 * Whether the index alone says what this commit holds: the command is one `git commit` on the session's
 * repository, with no pathspec and no option that stages as it runs. A chained command may stage first
 * (`git add x && git commit`), so the index read before it runs is not the one it takes.
 */
export function isNarrowable(command: string): boolean {
  const words = soleWords(command)
  const call = words === undefined ? undefined : gitCall(words)
  return call !== undefined && call.sub === 'commit' && !call.isElsewhere && commitsIndexAlone(call.args)
}

/** A guarded subcommand's options that take the next word as their value: long ones, and short letters. */
type ValueOptions = { long: ReadonlySet<string>; short: string }

/** From git-commit(1), git-merge(1) and git-push(1). */
const VALUE_OPTIONS: Readonly<Record<string, ValueOptions>> = {
  commit: { long: COMMIT_VALUE, short: 'mFCct' },
  merge: { long: new Set(['--message', '--file', '--strategy', '--strategy-option', '--into-name', '--cleanup']), short: 'mFsX' },
  push: { long: new Set(['--push-option', '--repo', '--receive-pack', '--exec']), short: 'o' },
}

/** The options with which a guarded git command changes nothing. */
const ASKING = new Set(['--dry-run', '--help', '-h'])

/** Whether the option takes the next word as its value; a short cluster does when its value letter ends it. */
function takesValue(word: string, options: ValueOptions): boolean {
  if (word.startsWith('--')) return options.long.has(word)
  for (let i = 1; i < word.length; i++) {
    if (options.short.includes(word[i] ?? '')) return i === word.length - 1
  }
  return false
}

/** Whether the git call names a dry run or help as an option of its own, before `--` and not as a value. */
function isAsking(call: GitCall): boolean {
  const options = VALUE_OPTIONS[call.sub]
  if (options === undefined) return false
  for (let i = 0; i < call.args.length; i++) {
    const w = call.args[i] ?? ''
    if (w === '--') return false
    if (ASKING.has(w)) return true
    if (w.startsWith('-') && takesValue(w, options)) i++
  }
  return false
}

/** The mode of the mod: a note only, or a note and a gate on git commit, push and merge. */
export type Mode = 'note' | 'deny'

/** The mode a `/action-pin mode <word>` argument names, or undefined when it is not one. */
export function modeOf(arg: string): Mode | undefined {
  return arg === 'note' || arg === 'deny' ? arg : undefined
}

/** The deny text both the model and the person read: which refs still move, and the one way out. */
export function denyText(refs: readonly string[], isWholeCommit = false): string {
  const rows = refs.slice(0, MAX_NAMED)
  if (refs.length > MAX_NAMED) rows.push(`${refs.length - MAX_NAMED} more`)
  // A commit that stages or names paths as it runs was held to every finding; the model reads how a commit
  // answers for its own files alone, which is no way around the gate.
  const whole = isWholeCommit
    ? ' This commit stages or names files as it runs, so it answered for every open workflow: stage the files first, then run `git commit` alone, and it answers for the files it holds.'
    : ''
  return `stopped: ${refs.length} action(s) are used by a moving ref: ${rows.join(' · ')}.${whole} Pin each to the commit SHA of that ref, with the ref as a trailing comment, then run the command again; there is no way around this gate.`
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

/** A sidebar section key: the subject cut to what the sidebar takes, so one file keeps one section. */
export function sectionKey(text: string): string {
  return text.replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 64) || 'note'
}
