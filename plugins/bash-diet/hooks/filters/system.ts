import { plural } from './blocks'
import { anyLonger, asksVerbose, CAP_ERRORS, CAP_INVENTORY, capped, cutLine, ENV_OPTIONS, hasArg, linesOf, optionWords, type FilterInput, type FilterResult, type FilterTable } from './common'
import { cleanup } from './generic'

/** Directories whose contents are generated or vendored; a listing names them without their size or rows. */
export const NOISE_DIRS = new Set(['node_modules', '.git', 'target', 'dist', 'build', '.next', '.nuxt', '__pycache__', '.venv', 'venv', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.turbo', '.parcel-cache', '.gradle', 'DerivedData', 'Pods', 'coverage', '.cache'])

/** How many matches a search shows per file and in all, and how long a match line may be. */
const GREP_PER_FILE = 25
const GREP_TOTAL = 200
const GREP_LINE = 160

/** How long one directory's line of a listing or a find may be, and how many find errors show. */
const DIR_LINE = 400
const FIND_ERRORS = 5

// ------------------------------------------------------------------------------------------------ ls

/** One `ls -l` row: its type, size and name; the date, owner and link count go. */
function longRow(line: string): string | undefined {
  const m = /^([dlcbps-])[rwxsStT-]{9}[@+.]?\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\w+\s+\d+\s+[\d:]+\s+(.+)$/.exec(line)
  if (m === null) return undefined
  const name = m[3] ?? ''
  if (name === '.' || name === '..') return ''
  if (m[1] === 'd') return `${name}/`
  if (m[1] === 'l') return name.replace(' -> ', ' → ')
  return `${name}  ${humanSize(Number(m[2]))}`
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`
  return `${(bytes / 1024 / 1024).toFixed(1)}M`
}

/** Whether the caller asked for an order of its own: by time, by size, by extension, by version, unsorted or reversed. */
const isSorted = (args: string[]): boolean => args.some(a => /^-[a-zA-Z0-9]*[tSUfrXv]/.test(a) || /^--(sort|reverse)/.test(a))

/**
 * A listing: directories first with a slash unless the caller chose the order, files with their size, noise
 * directories named only. A long row's mode, owner and date stay in the full output.
 */
function ls(input: { args: string[]; text: string }): FilterResult {
  const all = linesOf(input.text)
  if (all.some((_, i) => isSectionHeader(all, i))) return lsSections(input.args, all)
  const lines = all.filter(l => !/^total \d+/.test(l) && l.trim() !== '')
  const rows = lines.map(l => longRow(l) ?? l).filter(r => r !== '')
  const noise = rows.filter(r => NOISE_DIRS.has(r.replace(/\/$/, '')))
  const kept = rows.filter(r => !noise.includes(r))
  const sorted = isSorted(input.args) ? kept : [...kept.filter(r => r.endsWith('/')), ...kept.filter(r => !r.endsWith('/'))]
  const c = capped(sorted, CAP_INVENTORY, 'entries')
  return { text: [...c.lines, ...(noise.length > 0 ? [`(${noise.join(' ')} not listed)`] : [])].join('\n'), elided: c.elided || hasLongRow(lines) }
}

const hasLongRow = (lines: string[]): boolean => lines.some(l => longRow(l) !== undefined)

type Section = { dir: string; rows: string[] }

/** A `dir:` line that opens a section of `ls -R` or of `ls a b`: the first line, or one after a blank line. */
function isSectionHeader(lines: string[], i: number): boolean {
  return /^.+:$/.test(lines[i] ?? '') && (i === 0 || lines[i - 1] === '')
}

/** The sections of a listing. BSD ls prints the first one without a header, so it is named `first`. */
function sectionsOf(lines: string[], first: string): Section[] {
  const out: Section[] = [{ dir: first, rows: [] }]
  lines.forEach((l, i) => {
    if (isSectionHeader(lines, i)) out.push({ dir: l.slice(0, -1), rows: [] })
    else if (l.trim() !== '' && !/^total \d+/.test(l)) out[out.length - 1]?.rows.push(l)
  })
  return out.filter(s => s.rows.length > 0)
}

/** A section's entries: a long row as its name and size, `.` and `..` left out. */
function entriesOf(rows: string[]): string[] {
  return rows.map(l => (longRow(l) ?? l).replace(/ {2}(\S+)$/, ' ($1)')).filter(r => r !== '' && r !== '.' && r !== '..')
}

const isNoisePath = (dir: string): boolean => dir.split('/').some(p => NOISE_DIRS.has(p))

/**
 * A recursive or multi-directory listing as one line per directory. A directory under a noise directory
 * (`node_modules`, `.git`) is counted, not listed.
 */
function lsSections(args: string[], lines: string[]): FilterResult {
  const operands = args.filter(a => !a.startsWith('-'))
  const sections = sectionsOf(lines, operands.length === 1 ? (operands[0] ?? '.') : '.')
  const kept = sections.filter(s => !isNoisePath(s.dir))
  const entries = kept.map(s => entriesOf(s.rows))
  const rows = kept.map((s, i) => `${s.dir.replace(/\/$/, '')}/ ${entries[i]?.join(' ') ?? ''}`)
  const c = capped(rows.map(r => cutLine(r, DIR_LINE)), CAP_INVENTORY, 'directories')
  const skipped = sections.length - kept.length
  const total = `${plural(entries.flat().length, 'entry', 'entries')} in ${plural(kept.length, 'directory', 'directories')}`
  const noise = skipped === 0 ? '' : `; ${plural(skipped, 'directory', 'directories')} under noise directories not listed`
  return { text: [...c.lines, total + noise].join('\n'), elided: c.elided || skipped > 0 || anyLonger(rows, DIR_LINE) || hasLongRow(lines) }
}

// ------------------------------------------------------------------------------ cp, mv, rm, ln -v

/** An error line of a file operation: `rm: x: No such file or directory`, `gcp: cannot stat 'x'`. */
const FILE_OP_ERROR = /^g?(cp|mv|rm|ln): /

/** How many paths a verbose file operation shows before it counts the rest. */
const FILE_OP_SHOWN = 5

/**
 * `cp`, `mv`, `rm` and `ln` with `-v`, which print one line per path: every error, the first paths, and
 * the count. Without `-v` they print only errors, which the cleanup keeps.
 */
function fileOp(verb: string) {
  return (input: FilterInput): FilterResult => {
    if (!asksVerbose(input.args)) return cleanup(input.text)
    const lines = linesOf(input.text).filter(l => l.trim() !== '')
    const errors = capped(lines.filter(l => FILE_OP_ERROR.test(l)), CAP_ERRORS, 'errors')
    const done = lines.filter(l => !FILE_OP_ERROR.test(l))
    const shown = capped(done.map(l => cutLine(l, 160)), FILE_OP_SHOWN, 'more')
    return { text: [...errors.lines, ...shown.lines, `${plural(done.length, 'path')} ${verb}`].join('\n'), elided: errors.elided || shown.elided || anyLonger(done.slice(0, FILE_OP_SHOWN), 160) }
  }
}

// ---------------------------------------------------------------------------------------------- find

/** find's options whose output is not one path a line. */
const FIND_OWN_FORMAT = ['-exec', '-execdir', '-print0', '-printf', '-fprintf', '-ls', '-fls', '-delete', '-ok', '-okdir']

/** Adds a value to a key's list in place: a copied list per value takes seconds on tens of thousands of lines. */
function addTo(groups: Map<string, string[]>, key: string, value: string): void {
  const list = groups.get(key)
  if (list === undefined) groups.set(key, [value])
  else list.push(value)
}

/** Paths grouped by their directory, with a count per extension. */
function find(input: { args: string[]; text: string }): FilterResult {
  if (hasArg(input.args, ...FIND_OWN_FORMAT)) return cleanup(input.text)
  const paths = linesOf(input.text).filter(l => l.trim() !== '' && !l.startsWith('find: '))
  const errors = linesOf(input.text).filter(l => l.startsWith('find: '))
  const dirs = new Map<string, string[]>()
  for (const p of paths) {
    const slash = p.lastIndexOf('/')
    const dir = slash < 0 ? '.' : p.slice(0, slash) || '/'
    addTo(dirs, dir, p.slice(slash + 1))
  }
  const rows = [...dirs].map(([dir, names]) => `${dir}/ ${names.join(' ')}`)
  const c = capped(rows.map(r => cutLine(r, DIR_LINE)), CAP_INVENTORY, 'directories')
  const total = `${plural(paths.length, 'path')} in ${plural(dirs.size, 'directory', 'directories')}`
  return { text: [...errors.slice(0, FIND_ERRORS), ...c.lines, total].join('\n'), elided: c.elided || errors.length > FIND_ERRORS || anyLonger(rows, DIR_LINE) }
}

// ---------------------------------------------------------------------------------------------- grep

/** grep's and rg's options whose output is not `file:line:text`. */
const GREP_OWN_FORMAT = ['-l', '-L', '-c', '-o', '-q', '--files-with-matches', '--files-without-match', '--count', '--only-matching', '--quiet', '--files', '--json', '--count-matches', '-A', '-B', '-C', '--context', '--after-context', '--before-context', '--heading', '--vimgrep', '-Z', '--null']

type Match = { file: string; rest: string }

/** `path:12:text` or `path:text`, as grep -rn, grep -r and rg print it without a terminal. */
function matchOf(line: string): Match | undefined {
  const m = /^([^:\n]+?):(\d+:)?(.*)$/.exec(line)
  if (m === null || /^\s/.test(line)) return undefined
  return { file: m[1] ?? '', rest: `${m[2] ?? ''}${m[3] ?? ''}` }
}

/** Options that take the next word, and those among them that give the pattern, so the first operand is a path. */
const GREP_PATTERN = new Set(['-e', '--regexp', '-f', '--file', '-p', '--pattern'])
const GREP_VALUES = new Set([...GREP_PATTERN, '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '-m', '--max-count', '-j', '--threads', '-M', '--max-columns', '--include', '--exclude', '--exclude-dir', '--sort'])

/** The paths a search was given: its operands without the pattern. */
function searchPaths(args: string[]): string[] {
  const operands = args.filter((a, i) => !a.startsWith('-') && !GREP_VALUES.has(args[i - 1] ?? ''))
  return args.some(a => GREP_PATTERN.has(a)) ? operands : operands.slice(1)
}

/** Whether a name the search printed can come from a path as written: that file, one below it, or one its glob takes. */
function isUnder(path: string, file: string): boolean {
  if (/[$`~]/.test(path)) return true
  const glob = /^([^*?[{]*)[*?[{](?:.*[*?\]}])?([^*?\]}]*)$/.exec(path)
  if (glob !== null) return file.startsWith(glob[1] ?? '') && file.endsWith(glob[2] ?? '')
  const dir = path.replace(/\/+$/, '')
  return file === path || file.startsWith(`${dir}/`)
}

/**
 * Whether the text before each match's colon names a file. A search of one file or of a pipe prints no names,
 * so there it is a line number or a part of the line (`ERROR: ...`).
 */
function namesFiles(args: string[], files: string[]): boolean {
  const paths = searchPaths(args)
  return files.every(f => (paths.length === 0 ? /^\S*[./]\S*$/.test(f) : paths.some(p => isUnder(p, f))))
}

/** Matches grouped by file, each file capped, long lines cut, and a count of what was left out. */
function grep(input: { args: string[]; text: string }): FilterResult {
  if (hasArg(input.args, ...GREP_OWN_FORMAT)) return cleanup(input.text)
  const lines = linesOf(input.text).filter(l => l !== '')
  const matches = lines.map(matchOf)
  if (matches.some(m => m === undefined)) return cleanup(input.text)
  const files = new Map<string, string[]>()
  for (const m of matches as Match[]) addTo(files, m.file, m.rest)
  if (files.size < 2 || !namesFiles(input.args, [...files.keys()])) return cleanup(input.text)
  const g = byFile(files)
  const left = g.shown < matches.length
  return { text: [...g.out, `${plural(matches.length, 'match', 'matches')} in ${plural(files.size, 'file')}${left ? `, ${g.shown} shown` : ''}`].join('\n'), elided: left || g.cut }
}

/** Each file's matches under its name, capped per file and in all; `cut` when a match line was cut short. */
function byFile(files: Map<string, string[]>): { out: string[]; shown: number; cut: boolean } {
  let shown = 0
  let cut = false
  const out: string[] = []
  for (const [file, rows] of files) {
    const room = Math.max(0, Math.min(GREP_PER_FILE, GREP_TOTAL - shown))
    if (room === 0) break
    const kept = rows.slice(0, room)
    out.push(`${file} (${rows.length}):`, ...kept.map(r => `  ${cutLine(r, GREP_LINE)}`), ...(rows.length > room ? [`  … +${rows.length - room} more in this file`] : []))
    cut ||= anyLonger(kept, GREP_LINE)
    shown += kept.length
  }
  return { out, shown, cut }
}

// ------------------------------------------------------------------------------------ env and processes

/**
 * A variable whose value may be a credential. The short words count only as the name's last part after an
 * underscore, because `PWD` and `OLDPWD` name directories.
 */
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|PRIVATE|CREDENTIAL|API_?KEY|ACCESS_?KEY|AUTH|SESSION|COOKIE|_(KEY|PASS|PWD|PAT|DSN)$/i

/** A word with the login of its URL (`postgres://user:password@host`) masked, which any variable may hold. */
function withoutLogin(word: string): string {
  const scheme = word.indexOf('://')
  const at = word.lastIndexOf('@')
  return scheme === -1 || at < scheme ? word : `${word.slice(0, scheme + 3)}***${word.slice(at)}`
}

/** A `NAME=value` word or line. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** A `NAME=value` row with a credential masked: the whole value by its name, a URL's login by its shape. */
function maskedRow(row: string): string {
  const at = row.indexOf('=')
  if (SECRET_NAME.test(row.slice(0, at)) && row.slice(at + 1) !== '') return `${row.slice(0, at)}=***`
  return row.replace(/\S+/g, withoutLogin)
}

/**
 * `env` and `printenv`: sorted, credentials masked, long values cut. `env FOO=1` and `env -u FOO` list the
 * whole environment too; a name (`printenv HOME`) prints one value and `env -S 'cmd'` runs a command, both
 * left to the cleanup. `env -0` ends each row with a NUL, so every row is read apart from the next.
 */
function env(input: { args: string[]; text: string }): FilterResult {
  const options = optionWords(input.args, ENV_OPTIONS)
  if (options === undefined || input.args.slice(options).some(a => !ASSIGNMENT.test(a))) return cleanup(input.text)
  const lines = linesOf(input.text.split('\0').join('\n')).filter(l => l.trim() !== '')
  const rows = lines.filter(l => ASSIGNMENT.test(l)).sort()
  const safe = rows.map(maskedRow)
  const masked = safe.some((s, i) => s !== rows[i])
  return { text: safe.map(s => cutLine(s, 160)).join('\n'), elided: masked || rows.length < lines.length || anyLonger(safe, 160), ...(masked ? { redacted: true as const } : {}) }
}

/** `ps` rows cut to one line each and capped. */
function ps(input: { text: string }): FilterResult {
  const c = capped(linesOf(input.text).map(l => cutLine(l, 160)), CAP_INVENTORY, 'processes')
  return { text: c.lines.join('\n'), elided: c.elided || input.text.split('\n').some(l => l.length > 160) }
}

/** `tree`: the first lines and the summary line. */
function tree(input: { text: string }): FilterResult {
  const lines = linesOf(input.text)
  const summary = lines.filter(l => /^\d+ director(y|ies)(, \d+ files?)?$/.test(l.trim()))
  const body = lines.filter(l => !summary.includes(l))
  const c = capped(body, CAP_INVENTORY * 2, 'lines')
  return { text: [...c.lines, ...summary].join('\n'), elided: c.elided }
}

export const SYSTEM: FilterTable = {
  ls: { run: ls },
  find: { run: find },
  grep: { run: grep },
  egrep: { run: grep },
  rg: { run: grep },
  'ast-grep': { run: grep },
  env: { run: env },
  printenv: { run: env },
  ps: { run: ps },
  tree: { run: tree },
  ...Object.fromEntries(Object.entries({ cp: 'copied', mv: 'moved', rm: 'removed', ln: 'linked' }).flatMap(([tool, verb]) => [[tool, { run: fileOp(verb) }], [`g${tool}`, { run: fileOp(verb) }]])),
}
