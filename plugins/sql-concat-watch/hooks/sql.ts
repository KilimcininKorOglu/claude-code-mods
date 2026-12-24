/** The places of a source text where a value, a name or a clause is joined into SQL. */

import { LITERAL, stringsOf, type Built, type Lang, type Part, type Strings } from './strings'

const LANGS: Record<string, Lang> = {
  ts: 'js', tsx: 'js', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', py: 'py', php: 'php', go: 'go', rb: 'rb', java: 'java', kt: 'kt', cs: 'cs', rs: 'rs',
}

function langOf(path: string): Lang | undefined {
  return LANGS[/\.(\w+)$/.exec(path)?.[1] ?? '']
}

export function isSource(path: string): boolean {
  return langOf(path) !== undefined
}

/** Stands for a joined value while the SQL around it is read: a word, so it can be a table or a column. */
const MARK = '_H_'

/** A whole statement in upper case; a table name joined into a text counts only in one of these. */
const STATEMENT = /\bINSERT\s+INTO\b|\bUPDATE\s+\S+\s+SET\b|\bDELETE\s+FROM\b/

/** SQL in any case, only in shapes English prose does not take ("select a file from the list" does not match). */
const STATEMENT_ANY_CASE = /\bselect\s+(?:\*|[\w.]+(?:\s*,\s*[\w.]+)+)\s+from\b|\binsert\s+into\s+[\w."`]+\s*(?:\(|values\b|select\b)|\bdelete\s+from\s+[\w."`]+\s+where\b|\bupdate\s+[\w."`]+\s+set\s+\w+\s*=/i

/** Part of a statement in upper case; the last form is a condition a query is given piece by piece. */
const CLAUSE = /\b(?:WHERE|ORDER BY|GROUP BY|JOIN)\b|\bVALUES\s*(?:\(|_H_|$)|^\s*(?:AND|OR)\s+[\w."`]+\s*(?:[=<>]|!=|(?:NOT\s+)?(?:LIKE|IN|BETWEEN)\b)/

/**
 * Whether a `FROM` follows a `SELECT`. The two are looked up one after the other, because one expression for
 * both starts again at every `SELECT`: a 420 KB line of them took twelve seconds.
 */
function selectsFrom(text: string): boolean {
  const start = text.search(/\bSELECT\b/)
  return start >= 0 && /\bFROM\b/.test(text.slice(start))
}

const isStatement = (sql: string): boolean => STATEMENT.test(sql) || STATEMENT_ANY_CASE.test(sql) || selectsFrom(sql)

/** How much of the SQL before a value is kept to judge it. */
const TAIL = 200

/** Brackets nested deeper than this are not told apart. */
const MAX_BRACKETS = 50

/** The SQL before a value: whether a quote is open, the text before each open bracket, and its last characters. */
type Before = { isQuoted: boolean; brackets: string[]; tail: string }

function advanced(before: Before, text: string): Before {
  const all = before.tail + text
  const brackets = [...before.brackets]
  let { isQuoted } = before
  const re = /['()]/g
  re.lastIndex = before.tail.length
  for (let m = re.exec(all); m !== null; m = re.exec(all)) {
    if (m[0] === "'") isQuoted = !isQuoted
    else if (isQuoted) continue
    else if (m[0] === ')') brackets.pop()
    else if (brackets.length < MAX_BRACKETS) brackets.push(all.slice(Math.max(0, m.index - TAIL), m.index))
  }
  return { isQuoted, brackets, tail: all.slice(-TAIL) }
}

/** What stands right before a value: an operator or a keyword that compares, limits or adds, then an opening quote or call. */
const TAKES_VALUE_AFTER = /(?:[=<>]|\|\||\w\s*[+-]\s|\b(?:LIKE|ILIKE|REGEXP|RLIKE|LIMIT|OFFSET|BETWEEN|INTERVAL)|\bLIMIT\s+[^\s,]+\s*,|\bBETWEEN\s+\S+\s+AND)\s*(?:\w*\(\s*)*["']?%?$/i

/** The end of the SQL before a parameter the code numbers or names itself: `$${n}`, `:${name}`, `@p${i}`. */
const PARAMETER_START = /(?:[$@]|(?<!:):)\w*$/

const IN_LIST = /\bIN\s*$/i
const VALUE_LIST = /\bVALUES\s*(?:\([^()]*\)\s*,\s*)*$/i

/** A column list that is joined in too: `INSERT INTO t (${columns}) VALUES (${marks})` holds no value. */
const JOINED_COLUMNS = new RegExp(String.raw`\(\s*${MARK}\s*\)\s*VALUES\s*$`, 'i')

/** The text since the last open bracket. */
const inBracket = (tail: string): string => tail.slice(tail.lastIndexOf('(') + 1)

/**
 * Whether a value stands in the list of an `IN (...)`. One bare variable there can hold the placeholders, but not
 * in a query that runs without parameters.
 */
function isInList(before: Before, expr: string, after: string, isRun: boolean): boolean {
  if (!IN_LIST.test(before.brackets.at(-1) ?? '')) return false
  const list = inBracket(before.tail)
  if (/\bselect\b/i.test(list)) return false
  return isRun || list.trim() !== '' || /^\s*,/.test(after) || !/^&?[$\w.>-]+$/.test(expr)
}

function isInValues(before: Before): boolean {
  return before.brackets.some(b => VALUE_LIST.test(b) && !JOINED_COLUMNS.test(b)) && !/\bselect\b/i.test(inBracket(before.tail))
}

/** Whether a value stands where a query parameter can: the model can fix it, so it is a finding. */
function takesValue(before: Before, expr: string, after: string, isRun: boolean): boolean {
  if (before.isQuoted) return true
  // `= ${alias}.id` names a column.
  if (/^\s*\.\s*\w/.test(after)) return false
  return TAKES_VALUE_AFTER.test(before.tail) || isInList(before, expr, after, isRun) || isInValues(before)
}

/** A constant of the code, by its name: `TABLE`, `User.TABLE`, `self::TABLE`. */
const CONSTANT = /^(?:[\w$]+(?:\.|::))*[A-Z][A-Z0-9_]*$/

const PLACEHOLDER_NAME = /placeholder|question_?mark|(?:\b|_)q?marks\b/i

/**
 * A list of placeholders by its short name, only where it is joined: `strings.Join(ph, ",")`, `ph.join(",")`. A lone
 * `ph` can be a value. The call's text is bounded, so a hostile expression is not read to its end at each call.
 */
const PLACEHOLDER_LIST = /(?:[jJ]oin|implode)\([^()]{0,40}\b(?:[a-z]?ph|[a-zA-Z]{0,20}[a-z]PH)\b|\b(?:[a-z]?ph|[a-zA-Z]{0,20}[a-z]PH)\.join\(/

/** One placeholder in a variable: `= ${placeholder}`. A field of that name (`input.placeholder`) is a value. */
const ONE_PLACEHOLDER = /^[$&]?\w*placeholders?$/i

/** Whether a value holds placeholders by its name: a list of them only in a list, because `= ${total_marks}` is a value. */
function isNamedPlaceholders(before: Before, expr: string): boolean {
  if (TAKES_VALUE_AFTER.test(before.tail)) return ONE_PLACEHOLDER.test(expr)
  return PLACEHOLDER_NAME.test(expr) || PLACEHOLDER_LIST.test(expr)
}

/** A literal of placeholders alone: `?`, `?, ?`, `%s`. */
const PLACEHOLDERS = /^[\s,()]*(?:\?|%s)(?:[\s,()?]|%s)*$/

/** `condition ? "a" : "b"`, both of them written in the code. */
const TWO_LITERALS = new RegExp(String.raw`\?\s*${LITERAL}+\s*:\s*${LITERAL}+\s*\)?$`)

/** A parameter's name as the last argument of a call that wraps it: `sprintf($cast, ':id')`. */
const WRAPPED = new RegExp(String.raw`,\s*${LITERAL}+\s*\)$`)
const PARAMETER_NAME = /^(?::[A-Za-z_]\w*|\$\d+)$/

function isWrappedParameter(plain: string, chains: Built[]): boolean {
  const last = chains.at(-1)?.parts
  const text = last?.length === 1 ? textOf(last[0]) : ''
  return PARAMETER_NAME.test(text) && WRAPPED.test(plain)
}

/** Whether one string of an expression builds placeholders: a literal of them, or `$` and a number. */
function buildsPlaceholders({ parts }: Built): boolean {
  const [first] = parts
  if (first === undefined || 'expr' in first) return false
  return parts.length === 1 ? PLACEHOLDERS.test(first.text) : /^\s*\(?\s*(?:[$@:]\w*)$/.test(first.text)
}

type Place = { line: string; at: number }

/** The values joined into SQL, which a parameter replaces, and the names and clauses, which none can. */
export type Joined = { values: Place[]; names: Place[] }

type Found = { values: Set<number>; names: Set<number> }

/** Strings inside a value of a string are read this deep. */
const MAX_NESTED = 3

type Context = { lang: Lang; found: Found; isStatement: boolean; isRun: boolean; depth: number }

/** Whether a value holds parameters and no value; a parameter between quotes is text, so a value there never does. */
function holdsParameters(before: Before, expr: string, { plain, chains }: Strings): boolean {
  if (before.isQuoted) return false
  return chains.some(buildsPlaceholders) || isWrappedParameter(plain, chains) || isNamedPlaceholders(before, expr)
}

/** One value of a string: judged by the SQL before it, and so is each string its own expression builds. */
function judgeValue(context: Context, before: Before, part: { expr: string; at: number }, after: string): void {
  const inner = stringsOf(part.expr, context.lang)
  if (CONSTANT.test(part.expr) || holdsParameters(before, part.expr, inner)) return
  if (context.depth < MAX_NESTED) {
    for (const { parts } of inner.chains) judgeParts({ ...context, depth: context.depth + 1 }, before, parts, part.at)
  }
  if (TWO_LITERALS.test(inner.plain)) return
  if (takesValue(before, part.expr, after, context.isRun)) context.found.values.add(part.at)
  else if (context.isStatement) context.found.names.add(part.at)
}

const textOf = (part: Part | undefined): string => (part === undefined ? '' : 'expr' in part ? MARK : part.text)

/** The end of the SQL before the second `${c}` of `SET ${c} = ${c} + 1`. */
const ASSIGNED_NAME = new RegExp(String.raw`${MARK}["\`]?\s*=\s*["\`]?$`)

/** Whether what stands before a value makes it a parameter's own name, or the column it is assigned to. */
function isNoValue(before: Before, expr: string, previous: string): boolean {
  if (before.isQuoted) return false
  return PARAMETER_START.test(before.tail) || (expr === previous && ASSIGNED_NAME.test(before.tail))
}

/** Reads a string from its start; `offset` is where the expression it was found in stands. */
function judgeParts(context: Context, start: Before, parts: Part[], offset: number): void {
  let before = start
  let previous = ''
  parts.forEach((part, i) => {
    if ('expr' in part) {
      if (!isNoValue(before, part.expr, previous)) judgeValue(context, before, { expr: part.expr, at: offset + part.at }, textOf(parts[i + 1]))
      previous = part.expr
    }
    before = advanced(before, textOf(part))
  })
}

function judge(found: Found, lang: Lang, { parts, isRun }: Built): void {
  if (!parts.some(p => 'expr' in p)) return
  const sql = parts.map(textOf).join('')
  const context: Context = { lang, found, isStatement: isStatement(sql), isRun, depth: 0 }
  if (context.isStatement || CLAUSE.test(sql)) judgeParts(context, { isQuoted: false, brackets: [], tail: '' }, parts, 0)
}

/** The lines the offsets stand on, each once and in order. */
function placesAt(text: string, offsets: Set<number>): Place[] {
  const places = new Map<number, Place>()
  let line = 1
  let lineStart = 0
  for (const offset of [...offsets].sort((a, b) => a - b)) {
    for (let end = text.indexOf('\n', lineStart); end >= 0 && end < offset; end = text.indexOf('\n', lineStart)) {
      line++
      lineStart = end + 1
    }
    if (places.has(line)) continue
    const end = text.indexOf('\n', lineStart)
    places.set(line, { line: text.slice(lineStart, end < 0 ? undefined : end).trim(), at: line })
  }
  return [...places.values()]
}

/** What a source text joins into SQL; a line that holds a value is no name's place too. */
export function joinedIn(text: string, path: string): Joined {
  const lang = langOf(path)
  if (lang === undefined) return { values: [], names: [] }
  const found: Found = { values: new Set(), names: new Set() }
  for (const built of stringsOf(text, lang).chains) judge(found, lang, built)
  const values = placesAt(text, found.values)
  const taken = new Set(values.map(p => p.at))
  return { values, names: placesAt(text, found.names).filter(p => !taken.has(p.at)) }
}

function countsOf(places: Place[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { line } of places) counts.set(line, (counts.get(line) ?? 0) + 1)
  return counts
}

/** The places whose line the text before did not hold as often. */
function addedTo(now: Place[], before: Place[]): Place[] {
  const [has, had] = [countsOf(now), countsOf(before)]
  return now.filter(({ line }) => (has.get(line) ?? 0) > (had.get(line) ?? 0))
}

/** One file's open finding: the lines that join a value into SQL, and the places they were reported at. */
export type Finding = { path: string; lines: string[]; places: string[]; isPart: boolean }

/** The places that hold one of a finding's lines; a line of an edit's own text (`isPart`) can be part of the file's. */
export function stillIn(now: Place[], { lines, isPart }: Pick<Finding, 'lines' | 'isPart'>): Place[] {
  return now.filter(p => lines.some(l => (isPart ? p.line.includes(l) : p.line === l)))
}

/** An edit: the text it replaced and wrote, and the whole file before and after it where each was read. */
export type Edited = { path: string; before: string; after: string; fileBefore?: string; fileAfter?: string }

/**
 * What an edit joined into SQL. The file is compared with the file, so an edit of one line inside a query and
 * one that only takes the tag off a query are both seen. `file` holds every place of the file now; where the
 * file was not read, the edit's own text is all there is, and `added` stands in no numbered line.
 */
export function measured(e: Edited): { file?: Joined; added: Joined } {
  const file = e.fileAfter === undefined ? undefined : joinedIn(e.fileAfter, e.path)
  if (file !== undefined && e.fileBefore !== undefined) {
    if (file.values.length + file.names.length === 0) return { file, added: file }
    const old = joinedIn(e.fileBefore, e.path)
    return { file, added: { values: addedTo(file.values, old.values), names: addedTo(file.names, old.names) } }
  }
  const [now, old] = [joinedIn(e.after, e.path), joinedIn(e.before, e.path)]
  const own = { values: addedTo(now.values, old.values), names: addedTo(now.names, old.names) }
  if (file === undefined) return { added: own }
  const placed = (all: Place[], some: Place[]) => stillIn(all, { lines: some.map(p => p.line), isPart: true })
  return { file, added: { values: placed(file.values, own.values), names: placed(file.names, own.names) } }
}

/** The places as the notes name them: `file:line`, or the bare file when it was not read. */
export function shownPlaces(shown: string, places: Place[], isRead: boolean): string[] {
  return [...new Set(places.map(p => (isRead ? `${shown}:${p.at}` : shown)))]
}

/** The finding the file holds, from the places that stand in it now. */
export function findingOf(path: string, shown: string, places: Place[]): Finding {
  return { path, lines: places.map(p => p.line), places: shownPlaces(shown, places, true), isPart: false }
}

/** A file's finding with what an edit added; what it held before stays only as far as the file still holds it. */
export function withAdded(held: Finding | undefined, path: string, shown: string, file: Joined | undefined, added: Place[]): Finding {
  if (file !== undefined) {
    const stands = new Set([...added, ...(held === undefined ? [] : stillIn(file.values, held))])
    return findingOf(path, shown, file.values.filter(p => stands.has(p)))
  }
  const lines = [...(held?.lines ?? []), ...added.map(p => p.line)]
  return { path, lines: [...new Set(lines)], places: [...new Set([...(held?.places ?? []), shown])], isPart: true }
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
 * The note of a joined table, column or clause, or of a list that can hold placeholders, said once at the edit:
 * it opens no finding and stops nothing.
 */
export function namesText(places: string[]): string {
  return `sql-concat-watch: this edit joins a name, a clause or a list into SQL: ${namedPlaces(places)}. No query parameter can replace a name or a clause: choose it from names fixed in the code, never from outside input. A list must hold placeholders (?, ?), never the values.`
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
