/** Which commands commit, the env variables a commit's added lines read, and which of them the reference file lacks. */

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
 * Whether a guarded command stops when the gate cannot measure: in deny mode while a finding is open, as a
 * finding that measured open would stop it. There is no bypass, so a gate that fails does not open.
 */
export function failsClosed(enabled: boolean, mode: Mode, openCount: number): boolean {
  return enabled && mode === 'deny' && openCount > 0
}

/** A `git commit` found where the gate finds git, so the check after a commit reads every commit the gate stops. */
const COMMIT_CALL = new RegExp(String.raw`(?<![\w.-])git(?:${GIT_OPTION})*\s+commit(?![\w-])`)

/**
 * Whether the command may make a commit: `git commit` read the three ways `isGuarded` reads git. A dry run, a
 * flag in the message or a text that only names a commit counts too, because the check after the command reads
 * HEAD, and a command that made no commit leaves HEAD where it was.
 */
export function isCommit(command: string): boolean {
  return COMMIT_CALL.test(command) || COMMIT_CALL.test(shellWords(command)) || quotedRuns(command).some(isCommit)
}

/** A quoted run or a backquote, which `bash -c`, `sh -c`, `eval` and command substitution run as a command of its own. */
type Run = { start: number; end: number; text: string }

function runsOf(line: string): Run[] {
  const quoted = [...line.matchAll(SHELL_PIECE)].filter(m => m[3] === undefined)
    .map(m => ({ start: m.index, end: m.index + m[0].length, text: quotedText(m[1], m[2]) }))
  const backquoted = [...line.matchAll(/`([^`]*)`/g)].map(m => ({ start: m.index, end: m.index + m[0].length, text: m[1] ?? '' }))
  return [...quoted, ...backquoted].sort((a, b) => a.start - b.start)
}

/** Where bash(1) starts a command: the text's start, a newline, `;`, `&`, `|` or `(`, then blanks. */
const COMMAND_START = String.raw`(?:^|[\n;&|(])[ \t]*`

/**
 * The directory each `cd` in the text leaves the shell in, in turn (`cd -` back to the directory before it). A
 * `cd` inside a quoted run or a backquote runs in a child shell (`bash -c "cd sub"`) and moves nothing here.
 */
function afterCds(text: string, cwd: string): string {
  const runs = runsOf(text)
  const cds = [...text.matchAll(new RegExp(String.raw`(?<=${COMMAND_START})cd\s+("[^"]*"|'[^']*'|[^\s;&|)]+)`, 'g'))]
    .filter(cd => !runs.some(r => r.start < cd.index && cd.index < r.end))
  return cds.reduce(
    (at, cd) => (cd[1] === '-' ? { dir: at.prev, prev: at.dir } : { dir: joinDir(at.dir, cd[1] ?? '.', 'cd'), prev: at.dir }),
    { dir: cwd, prev: cwd },
  ).dir
}

/**
 * The directory of a commit whose git only bash's own words name (`g"i"t commit`). A blank inside a quoted `cd`
 * or `-C` word cannot be told apart in those words, so a directory there is not guessed, and a commit no
 * reading finds is not given the session's directory either.
 */
function builtCommitDir(line: string, cwd: string): string {
  const words = shellWords(line)
  const commit = COMMIT_CALL.exec(words)
  if (commit === null) throw new Error("the commit's directory is not known: no git commit is named")
  if (new RegExp(String.raw`(?<=${COMMAND_START})cd\s|\s-C\s`).test(words.slice(0, commit.index + commit[0].length))) {
    throw new Error("the commit's directory is not known: git is named by quoted words")
  }
  return cwd
}

/** `git -C <dir>` in the commit's own call, each a quoted word or a plain one, joined in turn. */
const DIR_OPTION = new RegExp(String.raw`-C\s+(${WORD})`, 'g')

/** The one directory every commit of a reading runs in; the check reads a single repository's HEAD. */
function oneDir(dirs: string[]): string | undefined {
  if (dirs.some(dir => dir !== dirs[0])) throw new Error("the commit's directory is not known: commits run in more than one directory")
  return dirs[0]
}

/**
 * The directory the commit runs in: the session's directory, moved by each `cd` before the commit in turn and by
 * its `git -C`, because the hook reads the repository before the command's own `cd` has run. A commit outside
 * every quoted run outranks one inside, so a commit message or `rg "git commit"` does not take its place; with
 * none outside, a commit inside a quoted run or a backquote starts where the text before it left the shell.
 * Commits of one reading that run in two directories name none, because the check reads one repository's HEAD.
 */
export function commitDir(command: string, cwd: string): string {
  const line = joinedLines(command)
  const runs = runsOf(line)
  const plain = [...line.matchAll(new RegExp(COMMIT_CALL.source, 'g'))]
    .filter(m => !runs.some(r => r.start < m.index && m.index < r.end))
    .map(m => [...m[0].matchAll(DIR_OPTION)].reduce((dir, c) => joinDir(dir, c[1] ?? '.', 'git -C'), afterCds(line.slice(0, m.index), cwd)))
  return oneDir(plain)
    ?? oneDir(runs.filter(r => isCommit(r.text)).map(r => commitDir(r.text, afterCds(line.slice(0, r.start), cwd))))
    ?? builtCommitDir(line, cwd)
}

/**
 * A failure as the person reads it: the engine words one failure apart in different hooks, with and without a
 * `HooksError: ` prefix and the mod's name, and dropping both lets the mod say a repeated failure once.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^env-sync: /, '')
}

/** A thrown value as one line of a failure the person reads. */
export function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/** The mode of the mod: a note only, or a note and a gate on git commit, push and merge. */
export type Mode = 'note' | 'deny'

/** The mode a `/env-sync mode <word>` argument names, or undefined when it is not one. */
export function modeOf(arg: string): Mode | undefined {
  return arg === 'note' || arg === 'deny' ? arg : undefined
}

/** What the deny says: why the command stopped, and the one setting that turns the gate off. */
export function denyText(open: readonly string[], reference: string): string {
  return `stopped: ${reference} still lacks ${open.length} variable(s): ${namedPlain(open)}. Add them with a placeholder value and run the command again; there is no way around this gate.`
}

const unquote = (word: string): string => word.replace(/^(["'])(.*)\1$/, '$2')

/**
 * A directory word joined to the one before it. A word the shell expands first (`$D`, `~`, a backquote,
 * outside single quotes) names no directory this text can tell, so it throws rather than run git in a
 * directory that is not there.
 */
function joinDir(base: string, word: string, how: string): string {
  const expands = !word.startsWith("'") && (/[$`]/.test(word) || word.startsWith('~'))
  if (expands) throw new Error(`the commit's directory is not known: ${how} ${word}`)
  const dir = unquote(word)
  return dir.startsWith('/') ? dir : `${base.replace(/\/+$/, '')}/${dir}`
}

/** A repository and its HEAD, empty before the first commit. */
export type Repo = { root: string; head: string }

/**
 * What `git -C <dir> rev-parse --show-toplevel --verify -q HEAD` says: exit 0 names the root and HEAD, exit 1
 * the root of a repository with no commit yet. Any other exit, as for a directory that is no repository or is
 * not made yet, is no repository.
 */
export function repoOf(exitCode: number, stdout: string): Repo | undefined {
  const [root = '', head = ''] = stdout.trim().split('\n')
  if (root === '' || (exitCode !== 0 && exitCode !== 1)) return undefined
  return { root, head: exitCode === 0 ? head : '' }
}

/** The reference files, in the order they are looked for at the repository root. */
export const REFERENCE_FILES = ['.env.example', '.env.sample', '.env.dist']

const NAME = '([A-Z][A-Z0-9_]*)'

/** One pattern per way a language reads an env variable; group 1 is the name. */
const READS = [
  new RegExp(`process\\.env\\.${NAME}\\b`, 'g'),
  new RegExp(`process\\.env\\[\\s*['"]${NAME}['"]\\s*\\]`, 'g'),
  new RegExp(`import\\.meta\\.env\\.${NAME}\\b`, 'g'),
  new RegExp(`\\bos\\.environ(?:\\.get\\(|\\[)\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`\\bos\\.(?:getenv|Getenv|LookupEnv)\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`(?<![\\w$>.])(?:env|getenv)\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`\\$_ENV\\[\\s*['"]${NAME}['"]\\s*\\]`, 'g'),
  new RegExp(`\\benv::var(?:_os)?\\(\\s*"${NAME}"`, 'g'),
  new RegExp(`\\bENV(?:\\.fetch\\(|\\[)\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`\\bSystem\\.getenv\\(\\s*"${NAME}"`, 'g'),
]

/** Variables the shell, the OS or the CI sets, which a project does not document. */
const SYSTEM = new Set(['NODE_ENV', 'HOME', 'PATH', 'USER', 'PWD', 'SHELL', 'TMPDIR', 'TERM', 'LANG', 'CI'])

/** PHP `$_SERVER`, which holds the env variables and also the web server's request values. */
const SERVER_READ = new RegExp(`\\$_SERVER\\[\\s*['"]${NAME}['"]\\s*\\]`, 'g')

/**
 * The request values in `$_SERVER`, which the web server sets and are not env variables: the prefixed
 * families, and the names PHP documents without a prefix (`HTTPS`, `AUTH_TYPE`, Apache's `UNIQUE_ID`).
 */
const SERVER_VALUE = /^(?:(?:HTTP|REQUEST|SERVER|REMOTE|SCRIPT|PHP|CONTENT|DOCUMENT|QUERY|GATEWAY|PATH|ORIG|REDIRECT)_|(?:HTTPS|AUTH_TYPE|UNIQUE_ID)$)/

/** Prose files, whose examples are not reads. */
const PROSE = /\.(md|mdx|markdown|txt|rst|adoc)$/i

/** An env variable a line reads, with where the line is in the committed tree. */
export type EnvRead = { name: string; file: string; line: number }

/** The variables one line reads. */
export function lineReads(text: string): string[] {
  const names = READS.flatMap(re => [...text.matchAll(re)].map(m => m[1] ?? ''))
  const server = [...text.matchAll(SERVER_READ)].map(m => m[1] ?? '').filter(n => !SERVER_VALUE.test(n))
  return [...names, ...server].filter(n => n !== '' && !SYSTEM.has(n))
}

/** The file a `+++` line names, undefined for a deleted file or a prose file. */
function newFile(line: string): string | undefined {
  const path = line.slice(4).replace(/^b\//, '')
  return path === '/dev/null' || PROSE.test(path) ? undefined : path
}

/** The env reads on the added lines of a `git show --unified=0` diff, each name once at its first place. */
export function diffReads(diff: string): EnvRead[] {
  const reads = new Map<string, EnvRead>()
  let file: string | undefined
  let line = 0
  for (const text of diff.split('\n')) {
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text)
    if (text.startsWith('+++ ')) file = newFile(text)
    else if (hunk !== null) line = Number(hunk[1])
    else if (text.startsWith('+')) {
      for (const name of file === undefined ? [] : lineReads(text)) if (!reads.has(name)) reads.set(name, { name, file: file ?? '', line })
      line++
    }
  }
  return [...reads.values()]
}

/** The names a reference file lists: `X=`, `export X=` and a commented `# X=` count. */
export function listedNames(text: string): Set<string> {
  const names = [...text.matchAll(/^[ \t]*(?:#[ \t]*)?(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/gm)]
  return new Set(names.map(m => m[1] ?? ''))
}

/** At most this many variables are named in the note, the rest counted. */
const MAX_NAMED = 10

function namedReads(missing: readonly EnvRead[]): string {
  const named = missing.slice(0, MAX_NAMED).map(r => `${r.name} (${r.file}:${r.line})`)
  if (missing.length > MAX_NAMED) named.push(`${missing.length - MAX_NAMED} more`)
  return named.join(' · ')
}

export function noteText(missing: readonly EnvRead[], reference: string): string {
  return `env-sync: this commit reads env variables ${reference} lacks: ${namedReads(missing)}. Add them to ${reference} with a placeholder value, never a real secret.`
}

/** The transcript line: the variables alone, without the instruction the model reads. The engine adds the mod name. */
export function logText(missing: readonly EnvRead[], reference: string): string {
  return `env variables ${reference} lacks: ${namedReads(missing)}`
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A sidebar line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/** One sidebar line per variable, so the section reads as a list: the name red, where it is read faint. */
export function sidebarLines(missing: readonly EnvRead[]): Line[] {
  const rows = missing.slice(0, MAX_NAMED).map(r => partsLine([part(r.name, 'error'), part(` (${r.file}:${r.line})`, 'dim')]))
  if (missing.length > MAX_NAMED) rows.push({ text: `${missing.length - MAX_NAMED} more`, kind: 'dim' })
  return rows
}

/** Every variable a whole file reads, so a finding is measured against the file it came from. */
export function fileReads(text: string): Set<string> {
  return new Set(lineReads(text))
}

/** One open variable and the file whose added lines read it; the file is the measure that can close it. */
export type Open = { name: string; file: string }

/** The variables a finding holds open after a new report: the earlier ones and the new ones, each once. */
export function openReads(before: readonly Open[], missing: readonly EnvRead[]): Open[] {
  const out = new Map(before.map(o => [o.name, o]))
  for (const r of missing) if (!out.has(r.name)) out.set(r.name, { name: r.name, file: r.file })
  return [...out.values()]
}

function namedPlain(names: readonly string[]): string {
  const named = names.slice(0, MAX_NAMED)
  if (names.length > MAX_NAMED) named.push(`${names.length - MAX_NAMED} more`)
  return named.join(' · ')
}

/** The title of a closed finding, by what closed it. */
export function doneTitle(added: readonly string[], gone: readonly string[], reference: string): string {
  if (gone.length === 0) return `env variables ${reference} gained`
  return added.length === 0 ? 'env reads gone' : 'env variables settled'
}

/** The transcript line of a finding that closed: the variables the reference file gained, the reads the code dropped. */
export function doneLog(added: readonly string[], gone: readonly string[], reference: string): string {
  const parts: string[] = []
  if (added.length > 0) parts.push(`${reference} now lists the variables it lacked: ${namedPlain(added)}`)
  if (gone.length > 0) parts.push(`the code no longer reads: ${namedPlain(gone)}`)
  return parts.join(' · ')
}

/** One sidebar line per variable, the ones the file gained and the ones nothing reads any more. */
export function doneLines(added: readonly string[], gone: readonly string[]): Line[] {
  const addedRows = added.slice(0, MAX_NAMED).map((text): Line => ({ text, kind: 'ok' }))
  const goneRows = gone.slice(0, MAX_NAMED).map(n => partsLine([part(n, 'ok'), part(' (no longer read)', 'dim')]))
  return [...addedRows, ...goneRows]
}

/**
 * The note the model reads at the next prompt while a finding stands, so a finding it did not close
 * reaches it again instead of standing in the pane alone. The person reads the pane and needs no line.
 */
export function openNote(open: readonly Open[], reference: string): string {
  const named = namedPlain(open.map(o => `${o.name} (${o.file})`))
  return `env-sync: ${reference} still lacks ${open.length} env variable(s) the code reads: ${named}. Add them to ${reference} with a placeholder value, or take the reads out.`
}

/** FNV-1a over the text's code units: a short tag that stays the same for one root and differs between two. */
function hashOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * The sidebar section of one repository: its last directory name, which the person knows, and a tag of the
 * whole root, so two repositories of one name keep two sections. It fits the 64 characters the sidebar takes.
 */
export function rootKey(root: string): string {
  const name = root.replace(/\/+$/, '').split('/').at(-1) ?? ''
  return `${name.replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 55) || 'repo'}-${hashOf(root)}`
}

/**
 * The name a text gives a reference file: the bare name in the repository the session started in, and the
 * full path in any other, so a finding in another repository never sends the model to the session's own file.
 */
export function referenceLabel(root: string, reference: string, isHome: boolean): string {
  return isHome ? reference : `${root}/${reference}`
}

/**
 * Whether a repository is the one the session started in. `home` is git's answer at the session start; before
 * it, a repository counts when the session's directory lies inside it.
 */
export function isHomeRoot(root: string, home: string | undefined, start: string): boolean {
  if (home !== undefined) return root === home
  return start === root || start.startsWith(`${root}/`)
}
