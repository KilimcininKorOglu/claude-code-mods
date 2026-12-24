/** Which files are configuration, how each one is parsed, and the two texts a finding is written as. */

export type Kind = 'json' | 'yaml' | 'toml' | 'env'

/** The kind of a path, or undefined when the file is not configuration this mod reads. */
export function kindOf(path: string): Kind | undefined {
  const name = path.split('/').at(-1) ?? ''
  if (/\.jsonc?$/i.test(name)) return 'json'
  if (/\.ya?ml$/i.test(name)) return 'yaml'
  if (/\.toml$/i.test(name)) return 'toml'
  return /^\.env(\.[\w.-]+)?$/.test(name) ? 'env' : undefined
}

/**
 * The `Chart.yaml` whose presence makes this path a Helm template: Helm renders every file under a chart's
 * `templates/` as a Go template first, so the file on disk is no YAML yet. One path for each `templates`
 * directory on the way, because a chart may hold deeper ones.
 */
export function chartFiles(path: string): string[] {
  return [...path.matchAll(/\/templates(?=\/)/g)].map(m => `${path.slice(0, m.index)}/Chart.yaml`)
}

/**
 * The parse error of a JSON text, or undefined when it parses. A byte order mark in front is dropped, as
 * RFC 8259 lets a parser do: Windows tools write one, and npm, TypeScript and .NET read past it.
 */
export function jsonError(text: string): string | undefined {
  try {
    JSON.parse(text.replace(/^\uFEFF/, ''))
    return undefined
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * The files their tool reads as JSON with comments, where `//` and `/* *\/` are valid: names VS Code opens as
 * `jsonc`, each checked against the parser of the tool that reads it. VS Code's own settings files count under
 * `.vscode/` alone, because a `settings.json` or `tasks.json` elsewhere is an ordinary name.
 */
const JSONC_PATHS = [
  /\.jsonc$/i,
  /(?:^|\/)[tj]sconfig(?:[.-][^/]+)?\.json$/i,
  /(?:^|\/)\.?devcontainer\.json$/i,
  /(?:^|\/)(?:babel\.config|\.babelrc|\.eslintrc|typedoc)\.json$/i,
  /(?:language-configuration|icon-theme|color-theme)\.json$/i,
  /(?:^|\/)\.vscode\/[^/]+\.json$/i,
]

export function isJsonc(path: string): boolean {
  return JSONC_PATHS.some(p => p.test(path))
}

/** ESLint strips the comments of its `.eslintrc.json` and parses the rest strictly, so a trailing comma breaks it. */
export function allowsTrailingComma(path: string): boolean {
  return !/(?:^|\/)\.eslintrc\.json$/i.test(path)
}

/** A JSON string, kept as it is, or a comment, blanked; one pass, so `//` inside a string stays text. */
const STRING_OR_COMMENT = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g

/** A JSON string, kept as it is, or a comma before a closing bracket, blanked. */
const STRING_OR_TRAILING_COMMA = /("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g

/** Every character but a line break as a space, so a parse error still names the right line and column. */
const blank = (text: string): string => text.replace(/[^\n]/g, ' ')

/** A JSON-with-comments text as plain JSON: comments, and trailing commas its tool takes, blanked, every position kept. */
export function jsoncText(text: string, trailingCommas = true): string {
  const keepString = (m: string, str: string | undefined): string => str ?? blank(m)
  const bare = text.replace(STRING_OR_COMMENT, keepString)
  return trailingCommas ? bare.replace(STRING_OR_TRAILING_COMMA, keepString) : bare
}

/**
 * A setting line of a .env file: `KEY=value`, or a bare `KEY` with an optional comment, `export` in front. A
 * key may hold a dot or a hyphen and start with a digit (`spring.profile`, `my-key`), which python-dotenv and
 * Compose take, though a shell does not.
 */
const ENV_LINE = /^\s*(export\s+)?[\w.-]+\s*(?:=|#|$)/

/** A setting whose value starts with a quote after `=` and spaces, which python-dotenv reads across lines. */
const QUOTED = /^\s*(?:export\s+)?[\w.-]+\s*=[ \t]*(["'])/

/**
 * The rest of a quoted value through its closing quote, read from where the quote opened. A backslash
 * escapes the next character inside double quotes only: python-dotenv also reads `\'` inside single
 * quotes, but the shell and Compose do not, and a closed `'C:\dir\'` read as open would stop every commit.
 */
const DOUBLE_CLOSE = /(?:\\[\s\S]|[^"\\])*"/y
const SINGLE_CLOSE = /[^']*'/y

/** The first line of a .env text that is not a setting, or undefined when every line is one. */
export function envError(text: string): string | undefined {
  let start = 0
  let skip = 0
  for (const [i, line] of text.split('\n').entries()) {
    const lineStart = start
    start += line.length + 1
    if (skip > 0) {
      skip--
      continue
    }
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    if (!ENV_LINE.test(line)) return `line ${i + 1} is not a setting: ${trimmed.slice(0, 60)}`
    const more = linesAfter(text, line, lineStart)
    if (more === undefined) return `line ${i + 1} opens a quote that is never closed`
    skip = more
  }
  return undefined
}

/** How many lines past its own a setting's quoted value runs, or undefined when the quote never closes. */
function linesAfter(text: string, line: string, start: number): number | undefined {
  const open = QUOTED.exec(line)
  if (open === null) return 0
  const closing = open[1] === "'" ? SINGLE_CLOSE : DOUBLE_CLOSE
  closing.lastIndex = start + open[0].length
  const closed = closing.exec(text)
  return closed === null ? undefined : closed[0].split('\n').length - 1
}

/**
 * The first lines of every python program. `python3 -c` puts '' (the working directory, which is the
 * repository) first on the module path, so a planted `yaml.py` or `tomllib.py` would run in place of the
 * real module; `sys` is a builtin and loads from no directory. `-P` would do the same, but python before
 * 3.11 fails on it, and `-I` would also hide a PyYAML installed with `pip --user`.
 */
const SAFE_PATH = ['import sys', 'sys.path[:]=[p for p in sys.path if p]']

/**
 * The YAML program: every document of a `---` stream is read, and an application tag (`!Ref`, `!GetAtt`,
 * `!vault`) builds nothing instead of failing, because both are valid YAML that `safe_load` refuses. A
 * scalar stays its own text: PyYAML turns `2026-13-45` into a date and fails, where another reader takes the
 * string, and a value is not what this mod checks.
 */
const YAML_CODE = [
  ...SAFE_PATH,
  'import yaml',
  'class L(yaml.SafeLoader):pass',
  'L.add_multi_constructor("",lambda l,s,n:None)',
  'for t in "int float timestamp binary bool null".split():L.add_constructor("tag:yaml.org,2002:"+t,lambda l,n:l.construct_scalar(n))',
  'for _ in yaml.load_all(open(sys.argv[1],"rb"),L):pass',
].join('\n')

/** The TOML program: `utf-8-sig` drops a byte order mark, which Cargo reads past and `tomllib` refuses. */
const TOML_CODE = [...SAFE_PATH, 'import tomllib', 'tomllib.loads(open(sys.argv[1],"rb").read().decode("utf-8-sig"))'].join('\n')

/** The python program that parses one file of this kind; it prints nothing and fails on a bad file. */
export function pythonCode(kind: 'yaml' | 'toml'): string {
  return kind === 'yaml' ? YAML_CODE : TOML_CODE
}

/**
 * Whether a run that never started failed because its program was not found. The engine rejects such a run
 * with `config-parse: $.process.run(<program>) failed to start: ENOENT: ...`, which also comes from a working
 * directory that is gone, so the caller runs python in `/`, which always exists; a timeout is not this.
 */
export function isSpawnMissing(message: string): boolean {
  return /\bENOENT\b/.test(message)
}

/**
 * An engine failure without the prefixes the engine puts in front of it. A `$` call fails as
 * `config-parse: $.<call> ...`, and a failure beneath a Write hook comes behind `HooksError: `; the engine
 * already prints the mod's name in front of each line, so neither prefix is said again.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^config-parse: /, '')
}

/** The line a python exception starts at, `yaml.scanner.ScannerError: ...`, not a `raise` line of the traceback. */
const EXCEPTION_LINE = /^[\w.]*(Error|Exception):\s/

/** The exception that ended a python run, or undefined when python printed none. */
const exceptionLine = (stderr: string): string | undefined =>
  stderr.split('\n').map(l => l.trim()).findLast(l => EXCEPTION_LINE.test(l))

/**
 * Whether the failure is a missing python or a missing module, so the kind is skipped instead of reported.
 * Read from the exception alone: a path or an alias in the text around it may hold the same words.
 */
export function isMissingTool(stderr: string): boolean {
  const line = exceptionLine(stderr)
  return line === undefined ? /command not found/.test(stderr) : /^(ModuleNotFoundError|ImportError):/.test(line)
}

/**
 * Whether the run failed before it parsed the file, which proves nothing about it: python printed no
 * exception (it was killed, or a stub stands in its place), or the file did not open (`[Errno 13]`).
 */
export function isUnparsed(stderr: string): boolean {
  const line = exceptionLine(stderr)
  return line === undefined || /^\w+: \[Errno -?\d+\]/.test(line)
}

/** A PyYAML mark line, `in "<file>", line 1, column 5`, whose position is kept and whose file name is not. */
const MARK_LINE = /^in ".*", (line \d+, column \d+)$/

/**
 * The parse error python printed: the exception and every line after it, each mark folded into the line
 * before it without the file name python repeats. PyYAML prints the mark last, so the last line alone
 * would be the position without the error.
 */
export function pythonError(stderr: string): string {
  const lines = stderr.split('\n').map(l => l.trim()).filter(l => l !== '')
  const start = lines.findLastIndex(l => EXCEPTION_LINE.test(l))
  // Without an exception line (a message from python itself), the last line is the message.
  const from = start >= 0 ? start : Math.max(lines.length - 1, 0)
  const parts: string[] = []
  for (const line of lines.slice(from)) {
    const mark = MARK_LINE.exec(line)
    if (mark !== null && parts.length > 0) parts[parts.length - 1] += ` (${mark[1]})`
    else parts.push(line)
  }
  const text = parts.join('; ') || 'the file was not parsed'
  return text.replace(/^\w*(Error|Exception):\s*/, '').slice(0, 300)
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

/** What the deny says: why the command stopped, and that nothing but fixing the files opens the gate. */
export function denyText(open: readonly string[]): string {
  const named = open.slice(0, MAX_NAMED)
  if (open.length > MAX_NAMED) named.push(`${open.length - MAX_NAMED} more`)
  return `stopped: ${open.length} file(s) do not parse: ${named.join(' · ')}. Fix them and run the command again; there is no way around this gate.`
}

/**
 * The note the model reads at the next prompt while a finding stands, so a finding it did not close
 * reaches it again instead of standing in the pane alone. The person reads the pane and needs no line.
 */
export function openNote(open: readonly string[]): string {
  const named = open.slice(0, MAX_NAMED)
  if (open.length > MAX_NAMED) named.push(`${open.length - MAX_NAMED} more`)
  return `config-parse: ${open.length} file(s) still do not parse: ${named.join(' · ')}. Fix them.`
}

/** At most this many files are named in the deny text, the rest counted. */
const MAX_NAMED = 8

/** The mode of the mod: a note only, or a note and a gate on git commit, push and merge. */
export type Mode = 'note' | 'deny'

/** The mode a `/config-parse mode <word>` argument names, or undefined when it is not one. */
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

/** `path` shown relative to `root` when it is inside it; both spelled the same way, so a link is resolved first. */
export function shownPath(path: string, root: string): string {
  const base = `${root.replace(/\/+$/, '')}/`
  return path.startsWith(base) ? path.slice(base.length) : path
}

export function noteText(kind: Kind, shown: string, error: string): string {
  return `config-parse: ${shown} does not parse as ${label(kind)} after this edit: ${error}. Fix the file before you go on; a build or a service that reads it fails on this.`
}

/** The transcript line: the file and the error, without the instruction the model reads. */
export function logText(kind: Kind, shown: string, error: string): string {
  return `${shown} does not parse as ${label(kind)}: ${error}`
}

export function doneLog(kind: Kind, shown: string): string {
  return `${shown} parses as ${label(kind)} again`
}

/** A piece of a sidebar line in its own colour. */
type Part = { text: string; kind: 'error' | 'warn' }

/** A sidebar line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind: 'error' | 'ok' | 'warn'; parts?: Part[] }

/** Where a parser says the error is: `line 2`, `(line 3, column 5)`, `(at line 1, column 5)`. */
const POSITION = /\(?(?:at )?line \d+(?:,? column \d+)?\)?/

/** The parse error, its position in yellow inside the red, so where to look stands out. */
function errorLine(error: string): Line {
  const text = error.slice(0, 200)
  const at = POSITION.exec(text)
  if (at === null) return { text, kind: 'error' }
  const end = at.index + at[0].length
  const parts: Part[] = [{ text: text.slice(0, at.index), kind: 'error' }, { text: at[0], kind: 'warn' }, { text: text.slice(end), kind: 'error' }]
  return { text, kind: 'error', parts: parts.filter(p => p.text !== '') }
}

/**
 * The finding's sidebar lines: the file first, because the pane draws the section's title and not its
 * key, then the parse error.
 */
export const sidebarLines = (shown: string, error: string): Line[] => [{ text: shown, kind: 'error' }, errorLine(error)]

export const doneLines = (shown: string): { text: string; kind: 'ok' }[] => [{ text: `${shown} parses again`, kind: 'ok' }]

/** The closing of a file that was deleted: nothing reads it any more, so nothing fails on it. */
export function goneLog(shown: string): string {
  return `${shown} is gone, and its parse error with it`
}

export const goneLines = (shown: string): { text: string; kind: 'ok' }[] => [{ text: goneLog(shown), kind: 'ok' }]

/** The closing of a file whose chart was written after it: Helm renders it, so it is not parsed as it stands. */
export function templateLog(shown: string): string {
  return `${shown} is a Helm template, so it is not parsed`
}

export const templateLines = (shown: string): { text: string; kind: 'ok' }[] => [{ text: templateLog(shown), kind: 'ok' }]

function label(kind: Kind): string {
  return kind === 'env' ? 'a .env file' : kind.toUpperCase()
}

/** FNV-1a over the whole subject, 8 hex digits, so a lossy or long key stays one per subject. */
function hashOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * A sidebar section key. The sidebar takes 1 to 64 of [A-Za-z0-9._:-] (board.ts isName), and the replace
 * is lossy (`/` and `-` both map to `-`), so two different files could key the same and overwrite each
 * other's section. A subject the replace leaves unchanged and inside the limit keys as itself; any other
 * keeps a 55-character prefix and the hash of the whole subject, so one file keeps one section.
 */
export function sectionKey(text: string): string {
  const key = text.replace(/[^A-Za-z0-9._:-]+/g, '-')
  return key === text && key.length > 0 && key.length <= 64 ? key : `${key.slice(0, 55) || 'note'}-${hashOf(text)}`
}
