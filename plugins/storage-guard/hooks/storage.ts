/** Lines of source code that keep browser data in localStorage or sessionStorage instead of a cookie. */

/** Files whose lines are read: JavaScript, TypeScript and the component files that hold them. */
const SOURCE = /\.(js|jsx|ts|tsx|mjs|cjs|mts|cts|vue|svelte|astro|html)$/

/** The storage named as code: `localStorage.setItem`, `window.sessionStorage`, `{ localStorage }`. */
const STORAGE = /\b(local|session)Storage\b/

/** The storage named in brackets: `window['localStorage']`. */
const BRACKET = /\[\s*(['"`])(local|session)Storage\1\s*\]/

/** A line that starts as a comment in JavaScript, TypeScript or HTML. */
const COMMENT = /^\s*(\/\/|\*|\/\*|<!--)/

/** Quoted string literals, template literals, and what is left of a line after a comment starts on it. */
const QUOTED = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g
const TEMPLATE = /`(?:\\.|[^`\\])*`/g
const INTERPOLATION = /\$\{[^}]*\}/g
const TAIL_COMMENT = /\/\/.*$|\/\*.*?\*\//g

export function isSource(path: string): boolean {
  return SOURCE.test(path)
}

/** The line without its string text; a template literal keeps its `${...}` parts, which are code. */
function codeOf(line: string): string {
  return line
    .replace(TEMPLATE, t => (t.match(INTERPOLATION) ?? []).join(' '))
    .replace(QUOTED, '""')
    .replace(TAIL_COMMENT, '')
}

/** Whether the line uses the storage as code; a word inside a string or a comment is not a use. */
function usesStorage(line: string): boolean {
  if (COMMENT.test(line)) return false
  return BRACKET.test(line) || STORAGE.test(codeOf(line))
}

/** The reported lines the file still uses the storage on; a line now commented out counts as fixed. */
export function stillUsed(text: string, lines: string[]): string[] {
  const used = text.split('\n').filter(usesStorage)
  return lines.filter(l => used.some(u => u.includes(l)))
}

/** The trimmed lines of `after` that use the storage, without those `before` already had. */
export function storageLines(before: string, after: string): string[] {
  const old = new Set(before.split('\n').map(l => l.trim()))
  const found = after.split('\n').filter(usesStorage).map(l => l.trim())
  return [...new Set(found)].filter(l => l !== '' && !old.has(l))
}

/** The 1-based number of the first line of `text` that holds `line`; an Edit's text can be part of a line. */
export function lineOf(text: string, line: string): number | undefined {
  const i = text.split('\n').findIndex(l => l.includes(line))
  return i < 0 ? undefined : i + 1
}

/** Each line as a place in the file: `file:line`, or the file alone when the text was not read. */
export function placesOf(shown: string, text: string | undefined, lines: string[]): string[] {
  return lines.map(l => {
    const n = text === undefined ? undefined : lineOf(text, l)
    return n === undefined ? shown : `${shown}:${n}`
  })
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
  return `storage-guard: this edit stores data in the browser with localStorage or sessionStorage: ${namedPlaces(places)}. Store it in a cookie instead (document.cookie, or the server's Set-Cookie).`
}

/**
 * The note the model reads at the next prompt while a finding stands, so a finding it did not close
 * reaches it again instead of standing in the pane alone. The person reads the pane and needs no line.
 */
export function openNote(places: string[]): string {
  return `storage-guard: ${places.length} place(s) still store data in localStorage or sessionStorage: ${namedPlaces(places)}. Move the data to a cookie, or take the lines out.`
}

/** The transcript line: the places alone, without the instruction the model reads. The engine adds the mod name. */
export function logText(places: string[]): string {
  return `browser storage instead of a cookie: ${namedPlaces(places)}`
}

/** A sidebar line of a finding or its closing; the count of the places left unnamed is faint. */
export type Line = { text: string; kind: 'error' | 'ok' | 'dim' }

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
  return `the browser storage is gone from ${file}: ${namedPlaces(places)}`
}

/** The sidebar lines of a closed finding: the file, then the places the storage left. */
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

/** The mode of the mod: a note only, or a note and a gate on git commit, push and merge. */
export type Mode = 'note' | 'deny'

/**
 * An engine failure without the prefixes the engine puts in front of it. A `$` call fails as
 * `storage-guard: $.<call> ...`, and a failure beneath a Write hook comes behind `HooksError: `; the engine
 * already prints the mod's name in front of each line, so neither prefix is said again.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^storage-guard: /, '')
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

/** The mode a `/storage-guard mode <word>` argument names, or undefined when it is not one. */
export function modeOf(arg: string): Mode | undefined {
  return arg === 'note' || arg === 'deny' ? arg : undefined
}

/** The deny text both the model and the person read: where the storage is used, and the one way out. */
export function denyText(places: readonly string[]): string {
  return `stopped: ${places.length} place(s) store data in localStorage or sessionStorage: ${namedPlaces([...places])}. Move the data to a cookie, then run the command again; there is no way around this gate.`
}

/** A sidebar section key: the subject cut to what the sidebar takes, so one file keeps one section. */
export function sectionKey(text: string): string {
  return text.replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 64) || 'note'
}
