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

/** The parse error of a JSON text, or undefined when it parses. */
export function jsonError(text: string): string | undefined {
  try {
    JSON.parse(text)
    return undefined
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * Whether a JSON file is read by its tool as JSON with comments: a `.jsonc` file, a TypeScript or
 * JavaScript project file, a VS Code setting and a dev container file, where `//`, `/* *\/` and a trailing
 * comma are valid.
 */
export function isJsonc(path: string): boolean {
  const name = path.split('/').at(-1) ?? ''
  return /\.jsonc$/i.test(name)
    || /^[tj]sconfig(\..+)?\.json$/i.test(name)
    || /^\.?devcontainer\.json$/i.test(name)
    || /(^|\/)\.vscode\/[^/]+\.json$/i.test(path)
}

/** A JSON string, kept as it is, or a comment, blanked; one pass, so `//` inside a string stays text. */
const STRING_OR_COMMENT = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g

/** A JSON string, kept as it is, or a comma before a closing bracket, blanked. */
const STRING_OR_TRAILING_COMMA = /("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g

/** Every character but a line break as a space, so a parse error still names the right line and column. */
const blank = (text: string): string => text.replace(/[^\n]/g, ' ')

/** A JSON-with-comments text as plain JSON: comments and trailing commas blanked, every position kept. */
export function jsoncText(text: string): string {
  const keepString = (m: string, str: string | undefined): string => str ?? blank(m)
  return text.replace(STRING_OR_COMMENT, keepString).replace(STRING_OR_TRAILING_COMMA, keepString)
}

/** A line of a .env file that is not a comment, an empty line or `KEY=value`. */
const ENV_LINE = /^\s*(export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/

/** The first line of a .env text that is not a setting, or undefined when every line is one. */
export function envError(text: string): string | undefined {
  const lines = text.split('\n')
  for (const [i, line] of lines.entries()) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#') || ENV_LINE.test(line)) continue
    return `line ${i + 1} is not a setting: ${trimmed.slice(0, 60)}`
  }
  return undefined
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
 * `!vault`) builds nothing instead of failing, because both are valid YAML that `safe_load` refuses.
 */
const YAML_CODE = [
  ...SAFE_PATH,
  'import yaml',
  'class L(yaml.SafeLoader):pass',
  'L.add_multi_constructor("",lambda l,s,n:None)',
  'for _ in yaml.load_all(open(sys.argv[1],"rb"),L):pass',
].join('\n')

const TOML_CODE = [...SAFE_PATH, 'import tomllib', 'tomllib.load(open(sys.argv[1],"rb"))'].join('\n')

/** The python program that parses one file of this kind; it prints nothing and fails on a bad file. */
export function pythonCode(kind: 'yaml' | 'toml'): string {
  return kind === 'yaml' ? YAML_CODE : TOML_CODE
}

/**
 * Whether a run that never started failed because its program was not found. The engine rejects such a run
 * with `posix_spawn '<program>' ... ENOENT`, which also comes from a working directory that is gone, so the
 * caller runs python in `/`, which always exists; a timeout is not this.
 */
export function isSpawnMissing(message: string): boolean {
  return /\bENOENT\b/.test(message)
}

/** Whether the failure is a missing python or a missing module, so the kind is skipped instead of reported. */
export function isMissingTool(stderr: string): boolean {
  return /ModuleNotFoundError|No module named|command not found|ImportError/.test(stderr)
}

/** The line a python exception starts at, `yaml.scanner.ScannerError: ...`, not a `raise` line of the traceback. */
const EXCEPTION_LINE = /^[\w.]*(Error|Exception):\s/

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

/** The global flags git takes before the subcommand, so `git -c user.name=x commit` is still a commit. */
const GIT_FLAG = String.raw`(?:\s+-[cC]\s+\S+|\s+--(?:git-dir|work-tree|namespace)=\S+|\s+--(?:no-pager|no-replace-objects|bare|literal-pathspecs|paginate))`

/** A `git commit`, `git push` or `git merge` the model runs, not one it only asks about. */
const GUARDED = new RegExp(String.raw`(^|[\s;&|(])git(?:${GIT_FLAG})*\s+(commit|push|merge)\b`)

/**
 * Whether the gate stops this command while a finding is open: a commit, a push or a merge, unless the
 * command is that one call alone and its own options only ask (`isAsking`).
 */
export function isGuarded(command: string): boolean {
  return GUARDED.test(command) && !isAsking(command)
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

/**
 * Inside double quotes, a `\` escape or a `$(` opening read as two characters; 0 when it is neither. A `\` before
 * a newline joins the two lines; before any other character it stays in the word, as bash(1) keeps it before
 * every character but `$`, `` ` ``, `"`, `\` and a newline. The word keeps it before those four too: a word that
 * starts with any of them or with `\` is never an option, so no answer here changes. At the last character the
 * quote is still open, so the text is refused whichever way that character is read.
 */
function stepPair(s: Scan, c: string, next: string | undefined): number {
  if (s.quote !== '"') return 0
  if (c === '\\') s.word += next === '\n' ? '' : c + (next ?? '')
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

/**
 * One character outside quotes, or undefined when it ends the simple command. A `\` keeps the next character,
 * and a `\` before a newline joins the two lines and starts no word.
 */
function stepBare(s: Scan, c: string, next: string | undefined): number | undefined {
  if (c === '\\' && next !== undefined) {
    if (next !== '\n') {
      s.word += next
      s.started = true
    }
    return 2
  }
  if (BREAKS.has(c)) return undefined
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
function soleWords(command: string): string[] | undefined {
  const s: Scan = { words: [], word: '', started: false, quote: '', depth: 0 }
  const text = command.trim()
  for (let i = 0; i < text.length;) {
    const c = text[i] ?? ''
    const step = s.quote === '' ? stepBare(s, c, text[i + 1]) : stepQuoted(s, c, text[i + 1])
    if (step === undefined) return undefined
    i += step
  }
  if (s.quote !== '') return undefined
  // The trimmed text ends in a character that starts a word, and an empty text gives one empty word that no git
  // call matches, so the last word is pushed as it stands.
  s.words.push(s.word)
  return s.words
}

/** git's own options that take the next word as their value, from git(1). */
const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--attr-source'])
/** git's own options that point it at another repository or work tree than the session's. */
const ELSEWHERE = /^(?:-C|--git-dir|--work-tree)(?:=|$)/
/** Environment variables that point git at another repository, work tree or index file, from git(1). */
const ELSEWHERE_ENV = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)=/

/** A git invocation: its subcommand, the words after it, and whether it runs on another repository. */
type GitCall = { sub: string; args: string[]; isElsewhere: boolean }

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
function gitCall(words: readonly string[]): GitCall | undefined {
  const env = pastAssignments(words)
  if (!/(?:^|\/)git$/.test(words[env.at] ?? '')) return undefined
  const options = pastGitOptions(words, env.at + 1)
  // A bare `git` has no subcommand; the empty name matches none.
  const sub = words[options.at] ?? ''
  return { sub, args: words.slice(options.at + 1), isElsewhere: env.isElsewhere || options.isElsewhere }
}

/** git commit's long options that take the next word as their value, from git-commit(1). */
const COMMIT_VALUE = new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author', '--date', '--fixup', '--squash', '--trailer', '--cleanup'])
/** git commit's long options that make the commit take files the index does not hold, from git-commit(1). */
const FILE_OPTIONS = ['all', 'include', 'only', 'interactive', 'patch', 'pathspec-from-file']

/**
 * Whether the word ends the options or is a long option that takes files. git reads a long option cut to a
 * prefix no other option shares as the whole option (gitcli(7)), so `--patc` is `--patch`; a prefix several
 * options share fails in git, and counts here too. `--` has the empty name, a prefix of every option, so it
 * counts as well.
 */
function takesFiles(word: string): boolean {
  if (!word.startsWith('--')) return false
  const name = word.slice(2).split('=')[0] ?? ''
  return FILE_OPTIONS.some(o => o.startsWith(name))
}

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
    if (takesFiles(w) || !w.startsWith('-')) return false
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

/**
 * The options of each guarded command, from its `-h` usage: the long ones that take the next word as their
 * value, the short ones that take the rest of their cluster or else the next word, and the short ones whose
 * value is optional and only ever the rest of their cluster (`-Sh` signs with the key `h`).
 */
const ASK_OPTIONS: Record<string, { long: readonly string[]; short: string; attached: string }> = {
  commit: {
    long: ['file', 'author', 'date', 'message', 'reedit-message', 'reuse-message', 'squash', 'fixup', 'trailer', 'template', 'cleanup', 'pathspec-from-file', 'unified', 'inter-hunk-context'],
    short: 'FmcCtU',
    attached: 'Su',
  },
  push: { long: ['repo', 'receive-pack', 'exec', 'push-option', 'recurse-submodules'], short: 'o', attached: '' },
  merge: { long: ['cleanup', 'strategy', 'strategy-option', 'message', 'file', 'into-name'], short: 'sXmF', attached: 'S' },
}

/** What one word says to git: help (git prints it and stops), a dry run or its cancel, or a value in the next word. */
type AskStep = 'help' | 'dry' | 'wet' | 'value' | undefined

/** A cluster of short options: `h` before any letter that takes a value asks for help. */
function shortStep(word: string, options: { short: string; attached: string }): AskStep {
  for (let i = 1; i < word.length; i++) {
    const c = word[i] ?? ''
    if (c === 'h') return 'help'
    if (options.attached.includes(c)) return undefined
    if (options.short.includes(c)) return i === word.length - 1 ? 'value' : undefined
  }
  return undefined
}

/**
 * One word among a guarded command's arguments. Only `--dry-run` and `--help` in full ask; git also takes a
 * long option cut to a prefix (gitcli(7)), so a prefix of `--no-dry-run` cancels the dry run and a prefix of
 * an option that takes a value takes the next word. A prefix several options share fails in git, so reading
 * it either way leaves the gate shut.
 */
function askStep(word: string, options: (typeof ASK_OPTIONS)[string]): AskStep {
  if (word === '--help') return 'help'
  if (word === '--dry-run') return 'dry'
  if (!word.startsWith('-')) return undefined
  if (!word.startsWith('--')) return shortStep(word, options)
  const name = word.slice(2)
  if ('no-dry-run'.startsWith(name)) return 'wet'
  return options.long.some(o => o.startsWith(name)) ? 'value' : undefined
}

/**
 * Characters the shell may rewrite before git reads the words: a comment, a parameter, command or arithmetic
 * expansion, a `$'…'` string, a brace expansion and a glob. Each turned a `--dry-run` call into a real commit
 * in zsh and in bash (`# --dry-run`, `$X` holding `--no-dry-run`, `--{no-dry-run,quiet}`, `--no-dry-r*` beside
 * a file of that name), so a command holding one is never read as only asking. A backquote is here too, because
 * `BREAKS` reads it only outside quotes, and ``"`echo --no-dry-run`"`` made a real commit in both shells. A zsh
 * `(…)` glob group is refused by `BREAKS`; a `~` expands to a directory, never to an option.
 */
const REWRITTEN = /[#$*?[{`]/

/**
 * Whether the command is one `git commit`, `git push` or `git merge` alone whose own options only ask: a
 * `-h` or `--help` among them, or a `--dry-run` no later `--no-dry-run` cancels. A word after `--` and an
 * option's value are not options, and a call joined to another command is not asked alone.
 */
function isAsking(command: string): boolean {
  if (REWRITTEN.test(command)) return false
  const words = soleWords(command)
  const call = words === undefined ? undefined : gitCall(words)
  const options = call === undefined ? undefined : ASK_OPTIONS[call.sub]
  return call !== undefined && options !== undefined && onlyAsks(call.args, options)
}

/** Whether these arguments, up to `--`, hold a help option or a dry run that is not cancelled after it. */
function onlyAsks(args: readonly string[], options: (typeof ASK_OPTIONS)[string]): boolean {
  let isDry = false
  for (let i = 0; i < args.length && args[i] !== '--'; i++) {
    const step = askStep(args[i] ?? '', options)
    if (step === 'help') return true
    if (step === 'dry' || step === 'wet') isDry = step === 'dry'
    if (step === 'value') i++
  }
  return isDry
}

/** What the deny says: why the command stopped, and the one setting that turns the gate off. */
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
export type Line = { text: string; kind: 'error' | 'ok'; parts?: Part[] }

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

function label(kind: Kind): string {
  return kind === 'env' ? 'a .env file' : kind.toUpperCase()
}

/** A sidebar section key: the subject cut to what the sidebar takes, so one file keeps one section. */
export function sectionKey(text: string): string {
  return text.replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 64) || 'note'
}
