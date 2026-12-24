/** Lines of source code that build SQL by joining or interpolating strings. */

/** Files whose lines are read. */
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|py|php|go|rb|java|kt|cs|rs)$/

/** SQL in upper case, but for `SELECT ... FROM` (`selectsFrom`). */
const SQL_UPPER = /\bINSERT\s+INTO\b|\bUPDATE\s+\S+\s+SET\b|\bDELETE\s+FROM\b|\b(WHERE|VALUES|ORDER BY|GROUP BY|JOIN)\b/

/** SQL in any case, only in shapes English prose does not take ("select a file from the list" does not match). */
const SQL_ANY_CASE = /\bselect\s+(\*|[\w.]+(\s*,\s*[\w.]+)+)\s+from\b|\binsert\s+into\s+[\w."`]+\s*(\(|values\b|select\b)|\bdelete\s+from\s+[\w."`]+\s+where\b|\bupdate\s+[\w."`]+\s+set\s+\w+\s*=/i

/** Ways a line joins a value into a string, across the languages read. */
const JOINS = [
  /["']\s*\+\s*[\w$(]/, // "... " + value (JS, Java, Go, C#, Kotlin)
  /[\w)\]]\s*\+\s*["']/, // value + " ..."
  /\bf"[^"]*\{|\bf'[^']*\{/, // Python f-string
  /["']\s*%\s*[\w(]/, // Python % formatting
  /["']\s*\.format\(/, // Python str.format
  /["']\s*\.\s*\$\w|\$\w+\s*\.\s*["']/, // PHP "..." . $var
  /\$"[^"]*\{/, // C# $"... {x}"
  /\b(fmt\.Sprintf|String\.format|format!)\(/, // Go, Java, Rust formatting
]

/** Interpolation inside a double-quoted string body: PHP and Kotlin `$var`, Ruby `#{x}`. */
const INTERPOLATES = /\$[A-Za-z_{]|#\{/

/**
 * Whether a double-quoted string on the line interpolates a value. Only the text between a string's own
 * quotes is read, so `fetchRow("... = ?", [$id])` does not read its parameter array as part of the SQL.
 */
function interpolates(line: string): boolean {
  return [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].some(m => INTERPOLATES.test(m[1] ?? ''))
}

/** The last name of a template tag that makes the values parameters: sql`...`, sql<User[]>`...`, Prisma.sql`...`, prisma.$queryRaw`...`. */
const SAFE_TAG = /^(sql|SQL|\$queryRaw|\$executeRaw)$/

const isSafeTag = (tag: string): boolean => SAFE_TAG.test(tag.split('.').at(-1) ?? '')

const COMMENT = /^\s*(\/\/|#|\*|\/\*|--)/

export function isSource(path: string): boolean {
  return SOURCE.test(path)
}

/**
 * Whether a `FROM` follows a `SELECT` on the line. The two are looked up one after the other, because one
 * expression for both starts again at every `SELECT`: a 420 KB line of them took twelve seconds.
 */
function selectsFrom(line: string): boolean {
  const start = line.search(/\bSELECT\b/)
  return start >= 0 && /\bFROM\b/.test(line.slice(start))
}

function hasSql(text: string): boolean {
  return SQL_ANY_CASE.test(text) || SQL_UPPER.test(text) || text.split('\n').some(selectsFrom)
}

/** A single line that holds SQL and joins a value into it; a line inside a template literal is left to `templateLines`. */
function joinsSql(line: string): boolean {
  if (COMMENT.test(line) || !hasSql(line)) return false
  const plain = line.replace(/`[^`]*`/g, '``')
  return JOINS.some(re => re.test(plain)) || interpolates(plain)
}

/**
 * A template literal with its tag; the type arguments between them (`sql<User[]>`, `sql<Map<string, User>>`) are
 * read past. The tag begins where a name begins: a search from every letter of a long word (embedded data) reads
 * the rest of the word each time, and 280 KB took 36 seconds.
 */
const TEMPLATE = /(?<![\w.$])([\w.$]*)(?:<[^<>`]*(?:<[^<>`]*>[^<>`]*)*>)?`([^`]*)`/g

/** The line of `text` the character at `at` stands on. */
function lineAt(text: string, at: number): string {
  const end = text.indexOf('\n', at)
  return text.slice(text.lastIndexOf('\n', at) + 1, end < 0 ? undefined : end)
}

/** The lines with a `${` of each untagged or unsafe-tagged template literal that holds SQL. */
function templateLines(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(TEMPLATE)) {
    const body = m[2] ?? ''
    if (isSafeTag(m[1] ?? '') ||!body.includes('${') || !hasSql(body)) continue
    const line = lineAt(text, m.index + m[0].length - 1 - body.length + body.indexOf('${'))
    // A template inside a commented-out line builds nothing.
    if (!COMMENT.test(line)) out.push(line)
  }
  return out
}

/** The trimmed lines of `after` that build SQL from strings, without those `before` already had. */
export function sqlLines(before: string, after: string): string[] {
  const old = new Set(before.split('\n').map(l => l.trim()))
  const found = [...after.split('\n').filter(joinsSql), ...templateLines(after)].map(l => l.trim())
  return [...new Set(found)].filter(l => l !== '' && !old.has(l))
}

/**
 * The reported lines a file's text still builds SQL from strings with, measured by the same reading as a
 * new edit, so a line taken out, rewritten with parameters or commented out no longer counts.
 */
export function stillBuilt(text: string, lines: string[]): string[] {
  const built = sqlLines('', text)
  return lines.filter(l => built.some(b => b.includes(l)))
}

/** The place of each line in the file's text now, or the bare file when the text was not read. */
export function placesOf(shown: string, text: string | undefined, lines: string[]): string[] {
  return lines.map(l => {
    const n = text === undefined ? undefined : lineOf(text, l)
    return n === undefined ? shown : `${shown}:${n}`
  })
}

/** The 1-based number of the first line of `text` that holds `line`; an Edit's text can be part of a line. */
export function lineOf(text: string, line: string): number | undefined {
  const i = text.split('\n').findIndex(l => l.includes(line))
  return i < 0 ? undefined : i + 1
}

/** `path` shown relative to the session directory when it is inside it. */
export function shownPath(path: string, cwd: string): string {
  const base = `${cwd.replace(/\/+$/, '')}/`
  return path.startsWith(base) ? path.slice(base.length) : path
}

/** At most this many places are named, the rest counted. */
const MAX_NAMED = 8

function namedPlaces(places: string[]): string {
  const named = places.slice(0, MAX_NAMED)
  if (places.length > MAX_NAMED) named.push(`${places.length - MAX_NAMED} more`)
  return named.join(' · ')
}

export function noteText(places: string[]): string {
  return `sql-concat-watch: this edit builds SQL from strings: ${namedPlaces(places)}. Pass values as query parameters (?, $1, :name) instead of joining them into the SQL text.`
}

/**
 * The note the model reads at the next prompt while a finding stands, so a finding it did not close
 * reaches it again instead of standing in the pane alone. The person reads the pane and needs no line.
 */
export function openNote(places: string[]): string {
  return `sql-concat-watch: ${places.length} place(s) still build SQL from strings: ${namedPlaces(places)}. Pass the values as query parameters (?, $1, :name), or take the lines out.`
}

/** The transcript line: the places alone, without the instruction the model reads. The engine adds the mod name. */
export function logText(places: string[]): string {
  return `SQL built from strings: ${namedPlaces(places)}`
}

/** A sidebar line of a finding, its closing or a failed step; the count of the places left unnamed is faint. */
export type Line = { text: string; kind: 'error' | 'ok' | 'dim' | 'warn' }

/**
 * One line per named place in the finding's colour, and the places past `MAX_NAMED` as one faint count,
 * so the count does not read as one more place.
 */
function placeLines(places: string[], kind: 'error' | 'ok'): Line[] {
  const named: Line[] = places.slice(0, MAX_NAMED).map(text => ({ text, kind }))
  return places.length > MAX_NAMED ? [...named, { text: `${places.length - MAX_NAMED} more`, kind: 'dim' }] : named
}

/** One sidebar line per place, so the section reads as a list. */
export function sidebarLines(places: string[]): Line[] {
  return placeLines(places, 'error')
}

/** The transcript line of a finding a later edit closed. */
export function doneLog(file: string, places: string[]): string {
  return `the SQL built from strings is gone from ${file}: ${namedPlaces(places)}`
}

/** The sidebar lines of a closed finding: the file, then the places the strings left. */
export function doneLines(file: string, places: string[]): Line[] {
  return [{ text: file, kind: 'ok' }, ...placeLines(places, 'ok')]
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

/**
 * An engine failure without the prefixes the engine puts in front of it. A `$` call fails as
 * `sql-concat-watch: $.<call> ...`, and a failure beneath a Write hook comes behind `HooksError: `; the engine
 * already prints the mod's name in front of each line, so neither prefix is said again.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^sql-concat-watch: /, '')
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

/** The mode a `/sql-concat-watch mode <word>` argument names, or undefined when it is not one. */
export function modeOf(arg: string): Mode | undefined {
  return arg === 'note' || arg === 'deny' ? arg : undefined
}

/** The deny text both the model and the person read: where the SQL is built, and the one way out. */
export function denyText(places: readonly string[]): string {
  return `stopped: ${places.length} place(s) build SQL from strings: ${namedPlaces([...places])}. Pass the values as query parameters (?, $1, :name), then run the command again; there is no way around this gate.`
}

function hashOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * A sidebar section key. The sidebar takes 1 to 64 of [A-Za-z0-9._:-] (board.ts isName), and the replace is
 * lossy (`/` and `-` both map to `-`), so two different files could key the same and overwrite or clear each
 * other; a hash of the whole text keeps them apart when the key is lossy or over 64.
 */
export function sectionKey(text: string): string {
  const key = text.replace(/[^A-Za-z0-9._:-]+/g, '-')
  return key === text && key.length > 0 && key.length <= 64 ? key : `${key.slice(0, 55) || 'note'}-${hashOf(text)}`
}
