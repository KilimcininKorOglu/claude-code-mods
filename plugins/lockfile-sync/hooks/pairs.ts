/** Which commands commit, which manifests pair with which lockfiles, and whether a manifest diff touches dependencies. */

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

/** The most directories a command's commit is looked for in; a command that names more is not checked. */
const MAX_DIRS = 16

/** A directory word: quoted runs, escaped characters and plain characters up to a blank, an operator or a redirection. */
const DIR_WORD = String.raw`(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s;&|()<>"'\\])+`

/**
 * Where bash(1) reads a command name: the text's start, after a newline, `;`, `&`, `|`, `(`, a backquote, `!`, a
 * `{` that opens a group, or a word that runs the next one as a command. A `cd` anywhere else is an argument or
 * part of a path (`git add ci/cd`, `echo cd`) and moves nothing.
 */
const COMMAND_AT = String.raw`(?<=(?:^|[\n;&|(\x60!]|(?<!\$)\{|(?<![\w.-])(?:then|do|else|elif|if|while|until|builtin|command|time|eval))[ \t]*)`

/**
 * A `cd` or `pushd` and the directory it names, after its options (`-P`, `--`). With no word the shell goes
 * home; `-` and a `+N` or `-N` stack place go back to a directory named before.
 */
const DIR_CHANGE = new RegExp(String.raw`${COMMAND_AT}(?:cd|pushd)(?![\w.-])((?:[ \t]+-(?:-|[A-Za-z@]+)(?=\s))*)(?:[ \t]+(${DIR_WORD}))?`, 'g')

/** A `git commit` call and its global options, each value read as a whole directory word. */
const COMMIT_DIRS = new RegExp(
  String.raw`(?<![\w.-])git((?:\s+${TAKES_VALUE}\s+${DIR_WORD}|\s+(?!${TAKES_VALUE}\s)-${DIR_WORD})*)\s+commit(?![\w-])`, 'g')

/** Each `-C <dir>` among a commit's global options. */
const DIR_OPTION = new RegExp(String.raw`(?:^|\s)-C\s+(${DIR_WORD})`, 'g')

/** An option or a variable that sends the commit to a repository no directory names. */
const OTHER_REPO = /(?:^|\s)--(?:git-dir|work-tree)(?=[\s=])/
const REPO_ENV = /(?<![\w.-])GIT_(?:DIR|WORK_TREE)=/g

/** A quoted run that `eval` runs in the commit's own shell. */
const EVAL_BEFORE = new RegExp(String.raw`${COMMAND_AT}eval\s+$`)

/** Where the text names a directory change, by its place in the text: a `cd` or `pushd` operand, or a commit's `-C` chain. */
type Move = { at: number; how: string; words: string[] }

/**
 * The matches of a pattern outside the line's quoted runs, each of which is read as a text of its own. The runs are
 * found once for the line, so a long command with many matches takes no more than a pass over it.
 */
function outsideQuotes(line: string, pattern: RegExp): RegExpExecArray[] {
  const quoted = new Uint8Array(line.length)
  for (const m of line.matchAll(SHELL_PIECE)) if (m[3] === undefined) quoted.fill(1, m.index + 1, m.index + m[0].length)
  return [...line.matchAll(pattern)].filter(m => quoted[m.index] !== 1)
}

/**
 * The move one `cd` or `pushd` match names; a bare `cd` at a command's end goes home. A word the shell rewrites
 * names no directory in a text the commit's shell does not run (a commit message, `echo`), and is left out there.
 */
function cdMove(m: RegExpExecArray, line: string, strict: boolean, base: number): Move[] {
  const word = m[2]
  if (word === undefined) {
    const isHome = strict && /^\s*(?:$|[;&|)\n])/.test(line.slice(m.index + m[0].length))
    return isHome ? [{ at: base + m.index, how: 'cd', words: ['~'] }] : []
  }
  if (/^[-+]\d*$/.test(word) || (!strict && literalWord(word) === undefined)) return []
  return [{ at: base + m.index, how: 'cd', words: [word] }]
}

/** The directory each `cd` or `pushd` outside quotes names. */
function cdMoves(line: string, strict: boolean, base: number): Move[] {
  return outsideQuotes(line, DIR_CHANGE).flatMap(m => cdMove(m, line, strict, base))
}

/** The `-C` chain of one commit call; `--git-dir` or `--work-tree` leave its repository unknown. */
function gitMove(m: RegExpExecArray, strict: boolean, base: number): Move[] {
  const options = m[1] ?? ''
  if (strict && OTHER_REPO.test(options)) throw new Error("the commit's directory is not known: git --git-dir or --work-tree")
  const words = [...options.matchAll(DIR_OPTION)].map(c => c[1] ?? '.')
  return words.length === 0 ? [] : [{ at: base + m.index, how: 'git -C', words }]
}

/** How many commit calls of a reading carry a `-C`. */
const dirCalls = (text: string): number => [...text.matchAll(COMMIT_DIRS)].filter(m => /(?:^|\s)-C\s/.test(m[1] ?? '')).length

/**
 * The `-C` chain of each commit call outside quotes. A `GIT_DIR` or `GIT_WORK_TREE` assignment leaves the commit's
 * repository unknown, and so does a `-C` only bash's own words show (`g"i"t -C sub commit`), because a blank inside
 * a quoted word is lost in them.
 */
function gitMoves(line: string, strict: boolean, base: number): Move[] {
  if (strict && outsideQuotes(line, REPO_ENV).length > 0) throw new Error("the commit's directory is not known: GIT_DIR")
  if (strict && dirCalls(shellWords(line)) > dirCalls(line)) throw new Error("the commit's directory is not known: git -C in quoted words")
  return outsideQuotes(line, COMMIT_DIRS).flatMap(m => gitMove(m, strict, base))
}

/**
 * Every directory change the text names, by its place in the text, also inside each quoted run, which `bash -c`
 * and `eval` run as text. The command itself, a quoted run that holds a commit and one `eval` runs in the
 * commit's shell are read strictly.
 */
function movesOf(text: string, strict: boolean, base: number): Move[] {
  const line = joinedLines(text)
  const runs = [...line.matchAll(SHELL_PIECE)].filter(m => m[3] === undefined).flatMap(m => {
    const run = quotedText(m[1], m[2])
    return movesOf(run, isCommit(run) || EVAL_BEFORE.test(line.slice(0, m.index)), base + m.index)
  })
  return [...cdMoves(line, strict, base), ...gitMoves(line, strict, base), ...runs]
}

/**
 * Every directory the command's commits may run in: the session's directory, and each directory a `cd`,
 * `pushd` or `git -C` in the text leads to from one already in the set, taken in the order the text gives them.
 * Text alone cannot tell which `cd` the shell runs, or where (a subshell, `$(...)`, a heredoc, a branch not
 * taken), so every one is followed, and the check after the command finds the commit in the repository whose
 * HEAD moved. `~` is the given home. Any other word the shell rewrites first (`cd $D`, `cd pkg-*`) is not known,
 * because the commit may run outside every directory the set holds.
 */
export function commitDirs(command: string, cwd: string, home?: string): string[] {
  const dirs = new Set([cwd])
  for (const move of movesOf(command, true, 0).sort((a, b) => a.at - b.at)) {
    for (const dir of [...dirs]) dirs.add(move.words.reduce((at, word) => joinDir(at, word, move.how, home), dir))
    if (dirs.size > MAX_DIRS) throw new Error(`the commit's directory is not known: the command names more than ${MAX_DIRS} directories`)
  }
  return [...dirs]
}

/** The mode of the mod: a note only, or a note and a gate on git commit, push and merge. */
export type Mode = 'note' | 'deny'

/** The mode a `/lockfile-sync mode <word>` argument names, or undefined when it is not one. */
export function modeOf(arg: string): Mode | undefined {
  return arg === 'note' || arg === 'deny' ? arg : undefined
}

/**
 * Whether a guarded command stops when the gate cannot measure: in deny mode while a finding is open, as a
 * finding that measured open would stop it. There is no bypass, so a gate that fails does not open.
 */
export function failsClosed(enabled: boolean, mode: Mode, openCount: number): boolean {
  return enabled && mode === 'deny' && openCount > 0
}

/**
 * A failure as the person reads it: the engine words one failure apart in different hooks, with and without a
 * `HooksError: ` prefix and the mod's name, and dropping both lets the mod say a repeated failure once.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^lockfile-sync: /, '')
}

/** A thrown value as one line of a failure the person reads. */
export function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/** One piece of a word: a double-quoted run, a single-quoted run, an escaped character or plain characters. */
const WORD_PIECE = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])|([^"'\\]+)/g

/**
 * A piece as bash(1) leaves it after quote removal, or undefined when the shell rewrites it: a `$` or a backquote
 * outside single quotes, and a glob or a brace outside quotes.
 */
function pieceText(m: RegExpExecArray): string | undefined {
  const [, double, single, escaped, plain] = m
  if (double !== undefined) return /[$`]/.test(double) ? undefined : double.replace(/\\([$`"\\])/g, '$1')
  if (plain !== undefined) return /[$`*?[{]/.test(plain) ? undefined : plain
  return single ?? escaped
}

/** The directory a word names, or undefined when the shell rewrites the word first (`$D`, `~`, `pkg-*`, `{a,b}`). */
function literalWord(word: string): string | undefined {
  if (word.startsWith('~')) return undefined
  const pieces = [...word.matchAll(WORD_PIECE)].map(pieceText)
  return pieces.includes(undefined) ? undefined : pieces.join('')
}

/** An absolute path with its `.` and `..` parts resolved, so `cd a && cd ..` names the directory it began in. */
function normalPath(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** The directory a `~` or `~/...` word names in the person's home; `~user` and `~+` stay unknown, as with an unset or empty home. */
function homeWord(word: string, home = ''): string | undefined {
  if (home === '' || !/^~(?:\/|$)/.test(word)) return undefined
  const rest = literalWord(word.slice(1))
  return rest === undefined ? undefined : `${home}${rest}`
}

/**
 * A directory word joined to the one before it. A word the shell expands first names no directory this text
 * can tell, so it throws rather than run git in a directory that is not there.
 */
function joinDir(base: string, word: string, how: string, home: string | undefined): string {
  const dir = homeWord(word, home) ?? literalWord(word)
  if (dir === undefined) throw new Error(`the commit's directory is not known: ${how} ${word}`)
  return normalPath(dir.startsWith('/') ? dir : `${base}/${dir}`)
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

/** The lockfiles each manifest's package manager writes. */
export const LOCKS: Record<string, string[]> = {
  'package.json': ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'],
  'composer.json': ['composer.lock'],
  'Cargo.toml': ['Cargo.lock'],
  'go.mod': ['go.sum'],
  'pyproject.toml': ['poetry.lock', 'uv.lock', 'pdm.lock'],
  Pipfile: ['Pipfile.lock'],
  Gemfile: ['Gemfile.lock'],
  'pubspec.yaml': ['pubspec.lock'],
  'mix.exs': ['mix.lock'],
}

const baseName = (path: string): string => path.split('/').at(-1) ?? path

/** The files a `git show --name-status` lists as added or modified; a deleted file is left out. */
export function changedFiles(nameStatus: string): string[] {
  return nameStatus.split('\n').flatMap(line => {
    const [status = '', ...paths] = line.split('\t')
    return status === '' || status.startsWith('D') ? [] : [paths.at(-1) ?? '']
  }).filter(p => p !== '')
}

/** Whether the file is a manifest: a name of the table's own, not one every object holds (`constructor`). */
export function isManifest(path: string): boolean {
  return Object.hasOwn(LOCKS, baseName(path))
}

/**
 * The lockfile paths a manifest may use, nearest directory first up to the repository root (a workspace keeps one
 * at the root). A Go module keeps its go.sum beside its go.mod and never reads another module's.
 */
export function lockCandidates(manifest: string): string[] {
  const dirs = manifest.split('/').slice(0, -1)
  const locks = LOCKS[baseName(manifest)] ?? []
  const last = baseName(manifest) === 'go.mod' ? dirs.length : 0
  const out: string[] = []
  for (let n = dirs.length; n >= last; n--) {
    const prefix = dirs.slice(0, n).join('/')
    for (const lock of locks) out.push(prefix === '' ? lock : `${prefix}/${lock}`)
  }
  return out
}

const JSON_DEPS = /^(dependencies|devDependencies|peerDependencies|optionalDependencies|bundledDependencies|overrides|resolutions|require|require-dev|replace|conflict|provide)$/
const TOML_DEPS = /(^|\.)(dependencies|dev-dependencies|build-dependencies|dev-packages|packages|dependency-groups|optional-dependencies|patch(\..+)?|project|group\.[^.]+\.dependencies)$/
const YAML_DEPS = /^(dependencies|dev_dependencies|dependency_overrides)$/

const indentOf = (line: string): number => (/^\s*/.exec(line)?.[0] ?? '').length

/** A JSON object's first line: `"key": {`, or a bare `{` for the root object. */
const JSON_OPEN = /^\s*(?:"([^"]+)"\s*:\s*)?\{\s*$/
const YAML_OPEN = /^\s*([\w-]+):\s*$/

/** The key of the nearest object that encloses `lines[i]` by indent; `''` for the root object. */
function enclosingKey(lines: string[], i: number, opener: RegExp): string | undefined {
  const indent = indentOf(lines[i] ?? '')
  for (let j = i - 1; j >= 0; j--) {
    const m = opener.exec(lines[j] ?? '')
    if (m !== null && indentOf(lines[j] ?? '') < indent) return m[1] ?? ''
  }
  return undefined
}

/** The TOML table `lines[i]` sits in. */
function tomlTable(lines: string[], i: number): string | undefined {
  for (let j = i - 1; j >= 0; j--) {
    const m = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*$/.exec(lines[j] ?? '')
    if (m !== null) return m[1]
  }
  return undefined
}

/** Whether a go.mod line is a `require`, `replace` or `exclude` line or sits in such a block. */
function goDependency(lines: string[], i: number): boolean {
  if (/^\s*(require|replace|exclude|retract)\b/.test(lines[i] ?? '')) return true
  for (let j = i - 1; j >= 0; j--) {
    if (/^\s*\)/.test(lines[j] ?? '')) return false
    if (/^\s*(require|replace|exclude)\s*\(/.test(lines[j] ?? '')) return true
  }
  return false
}

// A key or table the FILE does not show counts as a dependency, so a manifest that cannot be read
// still gets the note. The lookup reads the whole file, not the diff's own context: a hunk 20 lines
// deep in package.json never reaches the root `{`, and every root-level key then read as a dependency.

function jsonDependency(lines: string[], i: number): boolean {
  const key = enclosingKey(lines, i, JSON_OPEN)
  return key === undefined || JSON_DEPS.test(key)
}

function yamlDependency(lines: string[], i: number): boolean {
  const key = enclosingKey(lines, i, YAML_OPEN)
  return key === undefined || YAML_DEPS.test(key)
}

function tomlDependency(lines: string[], i: number): boolean {
  const table = tomlTable(lines, i)
  return table === undefined || TOML_DEPS.test(table)
}

const gemDependency = (lines: string[], i: number): boolean => /^\s*(gem|source|gemspec|git|path|group|platforms?)\b/.test(lines[i] ?? '')

/** Per manifest, whether its changed line `lines[i]` can change the lockfile; a manifest without an entry always can. */
const DEPENDENCY_LINE: Record<string, (lines: string[], i: number) => boolean> = {
  'package.json': jsonDependency,
  'composer.json': jsonDependency,
  'Cargo.toml': tomlDependency,
  'pyproject.toml': tomlDependency,
  Pipfile: tomlDependency,
  'go.mod': goDependency,
  Gemfile: gemDependency,
  'pubspec.yaml': yamlDependency,
}

function isDependencyLine(manifest: string, lines: string[], i: number): boolean {
  const check = DEPENDENCY_LINE[baseName(manifest)]
  return check === undefined || check(lines, i)
}

/** A hunk header; the capture is the 1-based first line of its new side. */
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/**
 * Where each changed line of the diff sits in the file as it stands after the change, as an index into
 * its lines. A removed line takes the index of the line that now stands in its place, which is the
 * position its own section is read from.
 */
function changedAt(diff: string): number[] {
  const out: number[] = []
  // Below zero until the first hunk header, so the `--- a/x` and `+++ b/x` of the file header count as nothing.
  let at = -1
  for (const raw of diff.split('\n')) {
    const header = HUNK.exec(raw)
    if (header !== null) {
      at = Number(header[1]) - 1
      continue
    }
    if (at < 0) continue
    const body = raw.slice(1)
    if (raw.startsWith('-')) {
      if (body.trim() !== '') out.push(at)
      continue
    }
    if (!raw.startsWith('+') && !raw.startsWith(' ')) continue
    if (raw.startsWith('+') && body.trim() !== '') out.push(at)
    at += 1
  }
  return out
}

/**
 * Whether a diff of one manifest changes a line that can change its lockfile. `fileText` is the manifest
 * as it stands on the diff's new side; an empty one leaves every changed line counted, because a file
 * that cannot be read proves nothing.
 */
export function touchesDependencies(manifest: string, diff: string, fileText: string): boolean {
  const file = fileText.split('\n')
  return changedAt(diff).some(i => isDependencyLine(manifest, file, i))
}

/** A manifest the commit changed and the lockfile it left unchanged. */
export type Stale = { manifest: string; lock: string }

function namedPairs(stale: readonly Stale[]): string {
  return stale.map(s => `${s.manifest} but not ${s.lock}`).join(' · ')
}

export function noteText(stale: readonly Stale[]): string {
  return `lockfile-sync: this commit changes ${namedPairs(stale)}. Run the package manager's install so the lockfile matches, and commit it.`
}

/** The transcript line: the pairs alone, without the instruction the model reads. The engine adds the mod name. */
export function logText(stale: readonly Stale[]): string {
  return `this commit changes ${namedPairs(stale)}`
}

/** What the deny says: why the command stopped, and the one setting that turns the gate off. */
export function denyText(stale: readonly Stale[]): string {
  const pairs = stale.map(s => `${s.lock} behind ${s.manifest}`).join(' · ')
  return `stopped: ${stale.length} lockfile(s) are behind their manifest: ${pairs}. Install the dependencies so the lockfile is written, then run the command again; there is no way around this gate.`
}

/**
 * The note the model reads at the next prompt while a finding stands, so a finding it did not close
 * reaches it again instead of standing in the pane alone. The person reads the pane and needs no line.
 */
export function openNote(stale: readonly Stale[]): string {
  const pairs = stale.map(s => `${s.lock} behind ${s.manifest}`).join(' · ')
  return `lockfile-sync: ${stale.length} lockfile(s) are still behind their manifest: ${pairs}. Run the package manager's install so the lockfile is written, or take the dependency change back.`
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A sidebar line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/** One sidebar line per pair, so the section reads as a list: the manifest default, the lockfile left behind red. */
export function sidebarLines(stale: readonly Stale[]): Line[] {
  return stale.map(s => partsLine([part(s.manifest, undefined), part(' but not ', 'dim'), part(s.lock, 'error')]))
}

/** The title of a closed finding, by what closed it. */
export function doneTitle(updated: readonly Stale[], settled: readonly Stale[]): string {
  if (settled.length === 0) return 'lockfiles updated'
  return updated.length === 0 ? 'manifests back in step' : 'lockfiles settled'
}

/** A pair that closed without a new lockfile; `tool` names the package manager that read it as in step. */
export type Settled = Stale & { tool?: string }

/**
 * The transcript line of a finding that closed: the lockfiles a later change brought along, the
 * manifests whose dependencies match the lockfile's own commit again, and the lockfiles their package
 * manager reads as in step.
 */
export function doneLog(updated: readonly Stale[], settled: readonly Settled[]): string {
  const parts: string[] = []
  const reverted = settled.filter(s => s.tool === undefined)
  if (updated.length > 0) parts.push(`a later change brought the lockfiles along: ${updated.map(s => s.lock).join(' · ')}`)
  if (reverted.length > 0) parts.push(`the dependencies match the lockfile again: ${reverted.map(s => s.manifest).join(' · ')}`)
  for (const s of settled) if (s.tool !== undefined) parts.push(`${s.tool} reads ${s.lock} as in step with ${s.manifest}`)
  return parts.join(' · ')
}

/** A settled pair's line: the lockfile green, or the manifest where no lockfile is named, the rest faint. */
function settledLine(s: Settled): Line {
  if (s.tool === undefined) return partsLine([part(s.manifest, 'ok'), part(' asks for no lockfile change any more', 'dim')])
  return partsLine([part(`${s.tool} reads `, 'dim'), part(s.lock, 'ok'), part(` as in step with ${s.manifest}`, 'dim')])
}

/** One sidebar line per pair that closed, with what closed it. */
export function doneLines(updated: readonly Stale[], settled: readonly Settled[]): Line[] {
  return [
    ...updated.map(s => partsLine([part(s.lock, 'ok'), part(` now matches ${s.manifest}`, 'dim')])),
    ...settled.map(settledLine),
  ]
}

/** FNV-1a over the text's code units: a short tag that stays the same for one root and differs between two. */
function hashOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * A sidebar section key: a tag of the repository's root and the manifests of this commit, cut to what the
 * sidebar takes, so two repositories that leave the same lockfile out keep two entries. The sidebar takes 1 to
 * 64 of [A-Za-z0-9._:-] (board.ts isName), and the replace is lossy (`/` maps to `-`), so two commits in one
 * repository whose manifest paths sanitise or truncate the same could key alike; a hash of an unambiguous text
 * keeps them apart when the readable key is lossy or over 64.
 */
export function sectionKey(root: string, stale: readonly Stale[]): string {
  const readable = `${hashOf(root)}-${stale.map(s => s.manifest).join('-')}`
  const safe = readable.replace(/[^A-Za-z0-9._:-]+/g, '-')
  if (safe === readable && safe.length <= 64) return safe
  return `${safe.slice(0, 55)}-${hashOf([root, ...stale.map(s => s.manifest)].join('\0'))}`
}

/**
 * Whether a repository is the one the session started in. `home` is git's answer at the session start; before
 * it, a repository counts when the session's directory lies inside it.
 */
export function isHomeRoot(root: string, home: string | undefined, start: string): boolean {
  if (home !== undefined) return root === home
  return start === root || start.startsWith(`${root}/`)
}

/**
 * The pairs as the texts name them: bare in the repository the session started in, by full path in any other,
 * so a finding in another repository never sends the model to install in the session's own.
 */
export function labeled<T extends Stale>(pairs: readonly T[], root: string, isHome: boolean): T[] {
  return isHome ? [...pairs] : pairs.map(s => ({ ...s, manifest: `${root}/${s.manifest}`, lock: `${root}/${s.lock}` }))
}

/** The transcript line of the findings a repository that is gone, or no repository any more, leaves behind. */
export function goneLog(root: string, stale: readonly Stale[]): string {
  return `${root} is no longer a repository, so its open lockfiles are dropped: ${stale.map(s => s.lock).join(' · ')}`
}

/** The sidebar line of the same closing: the repository green, the rest faint. */
export function goneLines(root: string): Line[] {
  return [partsLine([part(root, 'ok'), part(' is no longer a repository', 'dim')])]
}
