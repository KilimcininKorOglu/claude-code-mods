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

/** What the deny says: why the command stopped, by reference file, and how it goes on. */
export function denyText(groups: Groups<{ name: string }>): string {
  const lacks = groups.map(([label, open]) => `${label} still lacks ${open.length} variable(s): ${namedPlain(open.map(o => o.name))}`)
  return `stopped: ${lacks.join('; ')}. Add them with a placeholder value and run the command again; there is no way around this gate.`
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

/**
 * The commits the command made, newest first, read from `git reflog --format='%H %gs'`: every move of HEAD made by
 * a commit, down to the place HEAD had before the command. A checkout, a pull or a reset in the same command moves
 * HEAD too and is none. A repository that keeps no reflog answers nothing, and then the HEAD that moved is taken.
 */
export function newCommits(reflog: string, before: string | undefined, head: string): string[] {
  const moves = reflog.split('\n').filter(line => line !== '').map(line => ({ to: line.split(' ', 1)[0] ?? '', isCommit: /^\S+ commit[ :]/.test(line) }))
  if (moves.length === 0) return before === undefined ? [] : [head]
  const old = moves.findIndex(m => m.to === before)
  return [...new Set((old < 0 ? moves : moves.slice(0, old)).filter(m => m.isCommit).map(m => m.to))]
}

/** The names of a reference file, in the order they are looked for in one directory. */
export const REFERENCE_FILES = ['.env.example', '.env.sample', '.env.dist', '.env.template', '.env.local.example']

/** The directories of a file named from the repository root, its own first and the root, the empty name, last. */
export function dirsUp(file: string): string[] {
  const parts = file.split('/').slice(0, -1)
  return Array.from({ length: parts.length + 1 }, (_, i) => parts.slice(0, parts.length - i).join('/'))
}

const NAME = '([A-Z][A-Z0-9_]*)'

/** The constants Vite and Astro put on `import.meta.env` themselves; the same name on `process.env` is a variable. */
const BUILT_IN = '(?!(?:MODE|BASE_URL|PROD|DEV|SSR|SITE)\\b)'

/** The names a `const { A, B: b, C = 'x' } = process.env` takes; group 2 says it takes them from `import.meta.env`. */
const TAKEN = /\{([^{}]*)\}\s*=\s*(?:process|Bun|(import\.meta))\.env\b(?!\s*[.?[])/g
const TAKEN_NAME = new RegExp(`^\\s*${NAME}\\s*(?:[:=]|$)`)
const TAKEN_META = new RegExp(`^\\s*${BUILT_IN}${NAME}\\s*(?:[:=]|$)`)

/** The variables a destructuring of the environment reads. */
function takenNames(text: string): string[] {
  return [...text.matchAll(TAKEN)].flatMap(m => (m[1] ?? '').split(',').map(part => (m[2] === undefined ? TAKEN_NAME : TAKEN_META).exec(part)?.[1] ?? ''))
}

/** One pattern per way a language reads an env variable; group 1 is the name. */
const READS = [
  new RegExp(`(?:process|Bun)\\.env\\??\\.${NAME}\\b`, 'g'),
  new RegExp(`(?:process|Bun)\\.env(?:\\?\\.)?\\[\\s*['"]${NAME}['"]\\s*\\]`, 'g'),
  new RegExp(`import\\.meta\\.env\\??\\.${BUILT_IN}${NAME}\\b`, 'g'),
  new RegExp(`import\\.meta\\.env(?:\\?\\.)?\\[\\s*['"]${BUILT_IN}${NAME}['"]\\s*\\]`, 'g'),
  new RegExp(`\\bDeno\\.env\\.get\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`\\bos\\.environ(?:\\.get\\(|\\[)\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`\\bos\\.(?:getenv|Getenv|LookupEnv)\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`(?<![\\w$>.])(?:env|getenv)\\(\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`\\$_ENV\\[\\s*['"]${NAME}['"]\\s*\\]`, 'g'),
  new RegExp(`\\benv::var(?:_os)?\\(\\s*"${NAME}"`, 'g'),
  new RegExp(`\\bENV(?:\\.fetch\\(|\\[)\\s*['"]${NAME}['"]`, 'g'),
  new RegExp(`\\bSystem\\.getenv\\((?:\\)\\.get\\()?\\s*"${NAME}"`, 'g'),
]

/**
 * Variables the shell, the OS or the CI sets, which a project does not document: the names of environ(7), those
 * Windows sets, and the default variables of GitHub Actions. `TZ` is left out, because projects do set it.
 */
const SYSTEM = new Set([
  'NODE_ENV HOME PATH USER LOGNAME PWD SHELL TMPDIR TERM COLUMNS EDITOR PAGER CI',
  'LANG LC_ALL LC_COLLATE LC_CTYPE LC_MESSAGES LC_MONETARY LC_NUMERIC LC_TIME',
  'ALLUSERSPROFILE APPDATA COMPUTERNAME COMSPEC HOMEDRIVE HOMEPATH LOCALAPPDATA PROGRAMDATA PROGRAMFILES SYSTEMDRIVE SYSTEMROOT TEMP TMP USERNAME USERPROFILE WINDIR',
  'GITHUB_ACTION GITHUB_ACTION_PATH GITHUB_ACTION_REPOSITORY GITHUB_ACTIONS GITHUB_ACTOR GITHUB_ACTOR_ID GITHUB_API_URL GITHUB_ARTIFACTS GITHUB_ARTIFACTS_LIST GITHUB_BASE_REF GITHUB_ENV',
  'GITHUB_EVENT_NAME GITHUB_EVENT_PATH GITHUB_GRAPHQL_URL GITHUB_HEAD_REF GITHUB_JOB GITHUB_OUTPUT GITHUB_PATH GITHUB_REF GITHUB_REF_NAME GITHUB_REF_PROTECTED',
  'GITHUB_REF_TYPE GITHUB_REPOSITORY GITHUB_REPOSITORY_ID GITHUB_REPOSITORY_OWNER GITHUB_REPOSITORY_OWNER_ID GITHUB_RETENTION_DAYS GITHUB_RUN_ATTEMPT',
  'GITHUB_RUN_ID GITHUB_RUN_NUMBER GITHUB_SERVER_URL GITHUB_SHA GITHUB_STEP_SUMMARY GITHUB_TRIGGERING_ACTOR GITHUB_WORKFLOW GITHUB_WORKFLOW_REF',
  'GITHUB_WORKFLOW_SHA GITHUB_WORKSPACE RUNNER_ARCH RUNNER_DEBUG RUNNER_ENVIRONMENT RUNNER_NAME RUNNER_OS RUNNER_TEMP RUNNER_TOOL_CACHE',
].join(' ').split(' '))

/**
 * PHP `$_SERVER` and a bare Python `environ` (`from os import environ`, and the one a WSGI app is called with),
 * which hold the env variables and also the web server's request values.
 */
const SERVER_READ = new RegExp(`(?:\\$_SERVER\\[|(?<![\\w$>.])environ(?:\\.get\\(|\\[))\\s*['"]${NAME}['"]`, 'g')

/**
 * The request values in `$_SERVER` and a WSGI `environ`, which the web server sets and are not env variables: the prefixed
 * families, and the names PHP documents without a prefix (`HTTPS`, `AUTH_TYPE`, Apache's `UNIQUE_ID`).
 */
const SERVER_VALUE = /^(?:(?:HTTP|REQUEST|SERVER|REMOTE|SCRIPT|PHP|CONTENT|DOCUMENT|QUERY|GATEWAY|PATH|ORIG|REDIRECT)_|(?:HTTPS|AUTH_TYPE|UNIQUE_ID)$)/

/** Prose files, whose examples are not reads. */
const PROSE = /\.(md|mdx|markdown|txt|rst|adoc)$/i

/** An env variable a line reads, with where the line is in the committed tree. */
export type EnvRead = { name: string; file: string; line: number }

/** What every pattern above holds, so a text without it reads no variable; git takes it as a regular expression too. */
export const READ_HINT = 'env|ENV|Env|_SERVER'
const MAY_READ = new RegExp(READ_HINT)

/**
 * What follows a name the code sets: `=` after an optional `]`, and no `==`, `=>` or Ruby `=~`. An `||=` or `??=`
 * reads it first.
 */
const SET_AFTER = /^[ \t]*(?:\][ \t]*)?=(?![=>~])/

/** Whether the code sets or deletes the variable at this match instead of reading it. */
function isWrite(text: string, m: RegExpExecArray): boolean {
  return SET_AFTER.test(text.slice(m.index + m[0].length)) || /\bdelete $/.test(text.slice(Math.max(0, m.index - 8), m.index))
}

/** The names a pattern finds read in the text. */
function namesRead(text: string, re: RegExp): string[] {
  return [...text.matchAll(re)].filter(m => !isWrite(text, m)).map(m => m[1] ?? '')
}

/**
 * A line that is a comment as a whole: `//`, a doc comment's lines, or `#` with a blank, `!` or `#` after it, because
 * `#key = ...` is a private field and `*p = ...` sets through a pointer.
 */
const COMMENT_LINE = /^[ \t]*(?:\/\/|\/\*\*|\*[ \t/]|#[ \t!#]).*$/gm

/** The variables the text reads; a comment line reads none. */
export function lineReads(line: string): string[] {
  if (!MAY_READ.test(line)) return []
  const text = line.replace(COMMENT_LINE, '')
  const names = READS.flatMap(re => namesRead(text, re))
  const server = namesRead(text, SERVER_READ).filter(n => !SERVER_VALUE.test(n))
  return [...names, ...takenNames(text), ...server].filter(n => n !== '' && !SYSTEM.has(n))
}

/**
 * The path a `+++` line names: git ends a name that holds a blank with a tab, and writes one that holds a quote
 * or a backslash in quotes, with a backslash before each.
 */
function pathOf(line: string): string {
  const word = line.slice(4).replace(/\t$/, '')
  return (word.startsWith('"') ? word.slice(1, -1).replace(/\\(["\\])/g, '$1') : word).replace(/^b\//, '')
}

/**
 * The file a `+++` line names, undefined for a deleted file, a prose file or a file under `.github/`: a workflow
 * sets the variables its own steps read, and no `.env` file reaches it.
 */
function newFile(line: string): string | undefined {
  const path = pathOf(line)
  return path === '/dev/null' || PROSE.test(path) || path.startsWith('.github/') ? undefined : path
}

/** Keeps each name an added line reads at its first place in the file; a file that is not read is undefined. */
function keepReads(reads: Map<string, EnvRead>, text: string, file: string | undefined, line: number): void {
  if (file === undefined) return
  for (const name of lineReads(text)) if (!reads.has(`${name}\n${file}`)) reads.set(`${name}\n${file}`, { name, file, line })
}

/**
 * The env reads on the added lines of a `git show --unified=0` diff, each name once per file at its first place,
 * because two files may be checked against two reference files. The hunk header says how many added lines follow
 * it, so an added line that starts with `++ ` is not read as a file name.
 */
export function diffReads(diff: string): EnvRead[] {
  const reads = new Map<string, EnvRead>()
  let file: string | undefined
  let line = 0
  let left = 0
  for (const text of diff.split('\n')) {
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(text)
    if (left > 0 && text.startsWith('+')) {
      keepReads(reads, text.slice(1), file, line)
      line++
      left--
    } else if (hunk !== null) {
      line = Number(hunk[1])
      left = Number(hunk[2] ?? 1)
    } else if (text.startsWith('+++ ')) file = newFile(text)
  }
  return [...reads.values()]
}

/** The names a reference file lists: `X=`, `export X=` and a commented `# X=` count; a byte order mark is no part of one. */
export function listedNames(text: string): Set<string> {
  const names = [...text.replace(/^\uFEFF/, '').matchAll(/^[ \t]*(?:#[ \t]*)?(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/gm)]
  return new Set(names.map(m => m[1] ?? ''))
}

/** At most this many variables are named per reference file, the rest counted. */
const MAX_NAMED = 10

/** What the texts name, by the reference file it is checked against, each under the name the texts give that file. */
export type Groups<T> = readonly (readonly [label: string, items: readonly T[]])[]

/** The reference files of a title: the one by its name, several by what they are. */
function filesOf(groups: Groups<unknown>): string {
  return groups.length === 1 ? groups[0]?.[0] ?? '' : 'the reference files'
}

function namedReads(missing: readonly EnvRead[]): string {
  const named = missing.slice(0, MAX_NAMED).map(r => `${r.name} (${r.file}:${r.line})`)
  if (missing.length > MAX_NAMED) named.push(`${missing.length - MAX_NAMED} more`)
  return named.join(' · ')
}

export function noteText(missing: readonly EnvRead[], reference: string): string {
  return `env-sync: this commit reads env variables ${reference} lacks: ${namedReads(missing)}. Add them to ${reference} with a placeholder value, never a real secret.`
}

/** The transcript line: the variables alone, without the instruction the model reads. The engine adds the mod name. */
export function logText(groups: Groups<EnvRead>): string {
  return `env variables ${groups.map(([label, missing]) => `${label} lacks: ${namedReads(missing)}`).join('; ')}`
}

/** The title of the section that names the open variables. */
export function lackTitle(groups: Groups<EnvRead>): string {
  return `env variables ${filesOf(groups)} ${groups.length === 1 ? 'lacks' : 'lack'}`
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A sidebar line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/**
 * One sidebar line per variable, so the section reads as a list: the name red, where it is read faint. With several
 * reference files the title names none, so each line names its own.
 */
export function sidebarLines(groups: Groups<EnvRead>): Line[] {
  return groups.flatMap(([label, missing]) => {
    const lacking = groups.length === 1 ? '' : `, not in ${label}`
    const rows = missing.slice(0, MAX_NAMED).map(r => partsLine([part(r.name, 'error'), part(` (${r.file}:${r.line}${lacking})`, 'dim')]))
    if (missing.length > MAX_NAMED) rows.push({ text: `${missing.length - MAX_NAMED} more${lacking}`, kind: 'dim' })
    return rows
  })
}

/** Every variable a whole file reads, so a finding is measured against the file it came from. */
export function fileReads(text: string): Set<string> {
  return new Set(lineReads(text))
}

/**
 * One open variable, the file whose added lines read it, which is the measure that can close it, and the reference
 * file it was last checked against, named from the repository root. A later measure looks the reference file up again.
 */
export type Open = { name: string; file: string; reference: string }

/** What tells two variables apart: one name read in two packages may be missing from two reference files. */
export function variableKey(o: { name: string; reference: string }): string {
  return `${o.name}\n${o.reference}`
}

/** The variables a finding holds open after a new report: the earlier ones and the new ones, each once per reference file. */
export function openReads(before: readonly Open[], missing: readonly Open[]): Open[] {
  const out = new Map<string, Open>()
  for (const { name, file, reference } of [...before, ...missing]) {
    const key = variableKey({ name, reference })
    if (!out.has(key)) out.set(key, { name, file, reference })
  }
  return [...out.values()]
}

function namedPlain(names: readonly string[]): string {
  const named = names.slice(0, MAX_NAMED)
  if (names.length > MAX_NAMED) named.push(`${names.length - MAX_NAMED} more`)
  return named.join(' · ')
}

/** The title of a closed finding, by what closed it. */
export function doneTitle(added: Groups<Open>, gone: readonly string[]): string {
  if (gone.length === 0) return `env variables ${filesOf(added)} gained`
  return added.length === 0 ? 'env reads gone' : 'env variables settled'
}

/** The transcript line of a finding that closed: the variables each reference file gained, the reads the code dropped. */
export function doneLog(added: Groups<Open>, gone: readonly string[]): string {
  const parts = added.map(([label, open]) => `${label} now lists the variables it lacked: ${namedPlain(open.map(o => o.name))}`)
  if (gone.length > 0) parts.push(`the code no longer reads: ${namedPlain(gone)}`)
  return parts.join(' · ')
}

/** The line of a variable a reference file gained, which names the file when the title names none. */
function addedLine(name: string, label: string | undefined): Line {
  return label === undefined ? { text: name, kind: 'ok' } : partsLine([part(name, 'ok'), part(` (${label})`, 'dim')])
}

/** One sidebar line per variable, the ones a reference file gained and the ones nothing reads any more. */
export function doneLines(added: Groups<Open>, gone: readonly string[]): Line[] {
  const addedRows = added.flatMap(([label, open]) => open.slice(0, MAX_NAMED).map(o => addedLine(o.name, added.length === 1 ? undefined : label)))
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
 * The name a text gives a reference file: its path from the root in the repository the session started in, and the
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
