/**
 * Reads a Bash command: the git calls it makes, each with the directory it
 * runs in, and the bodies of its heredocs.
 */

/** One heredoc of a command: its end word, the text in front of it on its line, its body, and the file its command writes. */
export type Heredoc = { tag: string; opener: string; body: string; target?: string }

/** The file a heredoc's own command writes with `>`, as the command names it; `at` is where the heredoc opens on the line. */
function targetOf(line: string, at: number): string | undefined {
  const own = `${line.slice(0, at).split(/[;&|]/).pop() ?? ''} ${line.slice(at).split(/[;&|]/)[0] ?? ''}`
  return /(?<![<>\d])>\s*["']?([^\s"'<>]+)/.exec(own)?.[1]
}

/** Whether a command writes a file, named the way `file` names it, with a redirection. */
export function writesFile(command: string, file: string): boolean {
  return command.split('>').slice(1).some(rest => rest.replace(/^\s*["']?/, '').startsWith(file))
}

/** A heredoc's `<<`; the `<<<` of a here-string opens none. */
const HEREDOC = /(?<!<)<<(?!<)(-?)\s*(['"]?)([A-Za-z_]\w*)\2/

/** Drops the body and the end line of every heredoc, so text inside a commit message is not read as a command. */
export function stripHeredocs(text: string): string {
  const out: string[] = []
  let end: string | undefined
  for (const line of text.split('\n')) {
    if (end !== undefined) {
      if (line.trim() === end) end = undefined
      continue
    }
    out.push(line)
    end = HEREDOC.exec(line)?.[3]
  }
  return out.join('\n')
}

/** The heredocs of a command, in the order they appear; `<<-` drops the leading tabs of the body. */
export function heredocsOf(text: string): Heredoc[] {
  const out: Heredoc[] = []
  let open: { tag: string; opener: string; target?: string; tabs: boolean; lines: string[] } | undefined
  for (const line of text.split('\n')) {
    if (open === undefined) {
      const m = HEREDOC.exec(line)
      if (m !== null) open = { tag: m[3] ?? '', opener: line.slice(0, m.index), target: targetOf(line, m.index), tabs: m[1] === '-', lines: [] }
      continue
    }
    if (line.trim() !== open.tag) {
      open.lines.push(open.tabs ? line.replace(/^\t+/, '') : line)
      continue
    }
    out.push({ tag: open.tag, opener: open.opener, body: open.lines.join('\n'), target: open.target })
    open = undefined
  }
  return out
}

type Scan = { segments: string[][]; tokens: string[]; token: string; started: boolean; quote: string | undefined }

function endToken(s: Scan): void {
  if (s.started) s.tokens.push(s.token)
  s.token = ''
  s.started = false
}

function endSegment(s: Scan): void {
  endToken(s)
  if (s.tokens.length > 0) s.segments.push(s.tokens)
  s.tokens = []
}

/** What the scan writes for a `$` or a backquote the shell leaves alone, so a word keeps apart the ones it expands. */
const LITERAL: Partial<Record<string, string>> = { $: '\uE000', '`': '\uE001' }

/** A scanned word as the program receives it. */
const plain = (word: string): string => word.replaceAll('\uE000', '$').replaceAll('\uE001', '`')

/** Whether the shell builds a part of a scanned word when the command runs. */
const isBuilt = (word: string): boolean => /\$[\w({@*#?!$-]|`/.test(word)

/**
 * A backslash and the character after it. One at the end of a line joins the next line to it and is no
 * character; inside double quotes only `$`, a backquote, `"` and `\` lose theirs.
 */
function escaped(s: Scan, next: string): number {
  if (next === '\n') return 2
  s.token += s.quote === '"' && !'$`"\\'.includes(next) ? `\\${next}` : (LITERAL[next] ?? next)
  s.started = true
  return 2
}

/** One character inside quotes; returns how many characters it used. */
function quoted(s: Scan, text: string, i: number): number {
  const c = text[i] ?? ''
  if (c === s.quote) s.quote = undefined
  else s.token += s.quote === "'" ? (LITERAL[c] ?? c) : c
  return 1
}

const SEPARATORS = new Set([';', '&', '|', '\n', '(', ')'])

/** An `&` that belongs to a redirection (`2>&1`, `<&3`, `&>out`), not a separator. */
function isRedirectAmp(text: string, i: number): boolean {
  return text[i] === '&' && (text[i - 1] === '>' || text[i - 1] === '<' || text[i + 1] === '>')
}

/** One character outside quotes; returns how many characters it used. */
function unquoted(s: Scan, text: string, i: number): number {
  const c = text[i] ?? ''
  if (SEPARATORS.has(c) && !isRedirectAmp(text, i)) {
    endSegment(s)
    if (c === '(' || c === ')') s.segments.push([c])
  } else if (c === ' ' || c === '\t') endToken(s)
  else if (c === '"' || c === "'") {
    s.quote = c
    s.started = true
  } else {
    s.token += c
    s.started = true
  }
  return 1
}

/** The length of a comment, up to the end of its line: an apostrophe in it opens no quote. */
function commentLength(text: string, i: number): number {
  const end = text.indexOf('\n', i)
  return (end < 0 ? text.length : end) - i
}

/** One step over the text; returns how many characters it used. A backslash is a character of its own only inside single quotes. */
function step(s: Scan, text: string, i: number): number {
  if (text[i] === '#' && s.quote === undefined && !s.started) return commentLength(text, i)
  if (text[i] === '\\' && s.quote !== "'" && i + 1 < text.length) return escaped(s, text[i + 1] ?? '')
  return s.quote === undefined ? unquoted(s, text, i) : quoted(s, text, i)
}

/** A redirection such as `>out`, `2>&1`, `&>out`, `<in`; with a bare operator the target is the next word. */
const REDIRECT = /^(?:\d*|&)[<>]/
const BARE_REDIRECT = /^(?:\d*|&)[<>]+$/

function withoutRedirections(words: readonly string[]): string[] {
  const kept: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? ''
    if (!REDIRECT.test(word)) kept.push(word)
    else if (BARE_REDIRECT.test(word)) i++
  }
  return kept
}

/** Whether a segment is a parenthesis on its own: the start or the end of a subshell. */
const isParen = (words: readonly string[]): boolean => words.length === 1 && (words[0] === '(' || words[0] === ')')

/** The simple commands of a command line, each as its words with the quotes and redirections removed. */
export function splitCommand(text: string): string[][] {
  return segmentsOf(text).filter(words => !isParen(words)).map(words => words.map(plain))
}

/** The simple commands as scanned and, each as a segment of its own, the parentheses between them. */
function segmentsOf(text: string): string[][] {
  const s: Scan = { segments: [], tokens: [], token: '', started: false, quote: undefined }
  const source = stripHeredocs(text)
  for (let i = 0; i < source.length; ) i += step(s, source, i)
  endSegment(s)
  return s.segments.map(withoutRedirections).filter(words => words.length > 0)
}

/**
 * One git call of a command. `where` is the directory it runs in, relative to the directory the command
 * starts in ('' for that directory itself) or absolute, and null when a `cd` went somewhere the command
 * text does not say (`cd -`, `cd $DIR`) or the call names its repository another way (`--git-dir`,
 * `GIT_DIR=`). `built` holds the arguments the shell builds a part of (`$X`, `$(...)`), and `fromXargs`
 * marks a call whose last arguments `xargs` reads, when the command runs.
 */
export type GitCall = { env: string[]; configs: string[]; where: string | null; sub: string; args: string[]; built: string[]; fromXargs: boolean }

/** Words that run the command after them, the shell's own keywords among them, each with the options that take the next word as their value. */
const WRAPPERS = new Map<string, readonly string[]>([
  ...['command', 'builtin', 'eval', 'coproc', 'nohup', 'setsid', 'if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', '}'].map((name): [string, string[]] => [name, []]),
  ['exec', ['-a']],
  ['time', ['-f', '-o', '--format', '--output']],
  ['env', ['-u', '-C', '-P', '--unset', '--chdir']],
  ['sudo', ['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-r', '-t', '--user', '--group', '--host', '--prompt', '--chdir']],
  ['nice', ['-n', '--adjustment']],
  ['timeout', ['-k', '-s', '--kill-after', '--signal']],
  ['gtimeout', ['-k', '-s', '--kill-after', '--signal']],
  ['caffeinate', ['-t', '-w']],
  ['stdbuf', ['-i', '-o', '-e', '--input', '--output', '--error']],
  ['xargs', ['-a', '-d', '-E', '-I', '-J', '-L', '-n', '-P', '-R', '-S', '-s']],
])

/** A wrapper's option that runs the command in another directory. */
const MOVING = /^(?:env (?:-C|--chdir)|sudo (?:-D|--chdir|-i|--login))/

/** The index of the command a wrapper runs, from the word after the wrapper, and whether an option moves it to another directory. */
function pastOptions(words: readonly string[], start: number, name: string): { at: number; moved: boolean } {
  let at = start
  let moved = false
  while ((words[at] ?? '').startsWith('-')) {
    const option = words[at] ?? ''
    moved ||= MOVING.test(`${name} ${option}`)
    at += WRAPPERS.get(name)?.includes(option) ? 2 : 1
  }
  // The first operand of a timeout is its duration.
  return { at: name.endsWith('timeout') ? at + 1 : at, moved }
}

/** Where the command's words begin: past the wrappers and the leading variable assignments (`NAME=value`). */
function commandStart(words: readonly string[]): { env: string[]; at: number; fromXargs: boolean; moved: boolean } {
  const start = { env: [] as string[], at: 0, fromXargs: false, moved: false }
  for (;;) {
    const word = words[start.at] ?? ''
    const name = word.slice(word.lastIndexOf('/') + 1)
    if (/^[A-Za-z_]\w*=/.test(word)) start.env.push(words[start.at++] ?? '')
    else if (WRAPPERS.has(name)) {
      const past = pastOptions(words, start.at + 1, name)
      start.at = past.at
      start.moved ||= past.moved
      start.fromXargs ||= name === 'xargs'
    } else return start
  }
}

/** git's own options that take the next word as their value. */
const GIT_VALUES = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix'])

/** An option or a variable that names the repository apart from the directory git runs in. */
const OTHER_REPO = /^--(?:git-dir|work-tree)(?:=|$)/
const REPO_ENV = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE)=/

/** The longest directory followed: no system opens a longer path, and a chain of `cd`s would read it again at each step. */
const MAX_DIR = 4096

function follow(base: string, rel: string): string | null {
  const dir = joinPath(base, rel)
  return dir.length > MAX_DIR ? null : dir
}

/**
 * The directory a `cd` or `-C` word leads to from `base`, or null when the command text does not say.
 * `home` is what the shell puts in place of `~`.
 */
function dirAfter(base: string | null, word: string, home: string | undefined): string | null {
  if (/^~(?:\/|$)/.test(word)) return home ? follow(home, word.slice(2)) : null
  if (word === '-' || word.startsWith('~') || isBuilt(word)) return null
  if (word.startsWith('/')) return follow('', plain(word))
  return base === null ? null : follow(base, plain(word))
}

type GitHead = { where: string | null; configs: string[]; at: number }

/** Takes one of git's own options with its value: the directory of a `-C`, or a setting of the call. */
function takeOption(head: GitHead, option: string, value: string, home: string | undefined): void {
  if (option === '-C') head.where = dirAfter(head.where, value, home)
  else if (option === '-c' || option === '--config-env') head.configs.push(value)
}

/** git's own options before the subcommand, from `start`: the directory `-C` leads to, the `-c` and `--config-env` settings, and where the subcommand is. */
function gitOptions(words: readonly string[], start: number, cwd: string | null, home: string | undefined): GitHead {
  const head: GitHead = { where: cwd, configs: [], at: start }
  let isElsewhere = false
  while ((words[head.at] ?? '').startsWith('-')) {
    const option = words[head.at++] ?? ''
    isElsewhere ||= OTHER_REPO.test(option)
    if (GIT_VALUES.has(option)) takeOption(head, option, words[head.at++] ?? '', home)
    else if (option.startsWith('--config-env=')) takeOption(head, '--config-env', option.slice(13), home)
  }
  return isElsewhere ? { ...head, where: null } : head
}

/** The shell a segment runs in: its directory, and the variables it exported so far by name, each as `NAME=value`. */
type Shell = { cwd: string | null; exported: Map<string, string> }

/** Sets each assignment (`NAME=value`) over the variables and gives them back. */
function setVars(vars: Map<string, string>, assignments: readonly string[]): Map<string, string> {
  for (const a of assignments) vars.set(a.slice(0, a.indexOf('=')), a)
  return vars
}

/** The assignments of an `export` (or `declare -x`), which every later command of the shell receives. */
function exportsOf([name, ...rest]: readonly string[]): string[] {
  const isExport = name === 'export' || ((name === 'declare' || name === 'typeset') && rest.some(w => /^-\w*x/.test(w)))
  return isExport ? rest.filter(w => /^[A-Za-z_]\w*=/.test(w)) : []
}

/** The git call of one simple command, or undefined when it runs no git subcommand. */
function gitCall(words: readonly string[], { cwd, exported }: Shell, home: string | undefined): GitCall | undefined {
  const { env: own, at, fromXargs, moved } = commandStart(words)
  if (!/(^|\/)git$/.test(words[at] ?? '')) return undefined
  const env = [...setVars(new Map(exported), own).values()]
  const head = gitOptions(words, at + 1, cwd, home)
  const sub = words[head.at]
  if (sub === undefined) return undefined
  const where = moved || env.some(v => REPO_ENV.test(v)) ? null : head.where
  const args = words.slice(head.at + 1)
  return { env: env.map(plain), configs: head.configs.map(plain), where, sub, args: args.map(plain), built: args.filter(isBuilt).map(plain), fromXargs }
}

/** The shell's own commands that move it to another directory. */
const MOVES = new Set(['cd', 'pushd', 'popd'])

/** Where a `cd` (home when it names none) or a `pushd <dir>` leads; the directory stack itself is not followed. */
function movedTo([name, dir, ...rest]: readonly string[], cwd: string | null, home: string | undefined): string | null {
  if (rest.length > 0 || name === 'popd') return null
  if (name === 'pushd' && !/^[^+-]/.test(dir ?? '')) return null
  return dirAfter(cwd, dir ?? '~', home)
}

/** The shell after a segment: a `cd` moves it, also behind `if`, `{` or `builtin`, an `export` sets its variables, and a subshell's end brings back the shell it started in. */
function shellAfter(words: readonly string[], shell: Shell, outer: Shell[], home: string | undefined): Shell {
  if (isParen(words)) {
    if (words[0] === ')') return outer.pop() ?? shell
    outer.push(shell)
    return { ...shell, exported: new Map(shell.exported) }
  }
  const command = words.slice(commandStart(words).at)
  if (MOVES.has(command[0] ?? '')) return { ...shell, cwd: movedTo(command, shell.cwd, home) }
  setVars(shell.exported, exportsOf(command))
  return shell
}

/** The git calls of a command in the order they run, each with the directory it runs in; `home` resolves `~`. */
export function gitCalls(command: string, home?: string): GitCall[] {
  const calls: GitCall[] = []
  const outer: Shell[] = []
  let shell: Shell = { cwd: '', exported: new Map() }
  for (const words of segmentsOf(command)) {
    shell = shellAfter(words, shell, outer, home)
    const call = gitCall(words, shell, home)
    if (call !== undefined) calls.push(call)
  }
  return calls
}

/** Adds one path segment: `.` and empty ones drop, `..` takes the last segment back where there is one. */
function pushPart(parts: string[], part: string, absolute: boolean): void {
  if (part === '' || part === '.') return
  const last = parts[parts.length - 1]
  if (part !== '..') parts.push(part)
  else if (last !== undefined && last !== '..') parts.pop()
  else if (!absolute) parts.push(part)
}

/** `rel` read from `base`, with `.` and `..` resolved; an absolute `rel` stands alone, and '' is `base` itself. */
export function joinPath(base: string, rel: string): string {
  const start = rel.startsWith('/') || base === '' ? rel : `${base}/${rel}`
  const absolute = start.startsWith('/')
  const parts: string[] = []
  for (const part of start.split('/')) pushPart(parts, part, absolute)
  const joined = parts.join('/')
  return absolute ? `/${joined}` : joined
}
