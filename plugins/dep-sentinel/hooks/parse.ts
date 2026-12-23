/** The packages a shell command installs, read without a shell. */

export type Ecosystem = 'npm' | 'PyPI' | 'Go' | 'crates.io' | 'Packagist'

/** One package to install: its name as the registry knows it, and the version asked for when one is. */
export type Install = { ecosystem: Ecosystem; name: string; version?: string; exact: boolean }

/** What a command installs; `skipped` when it carries the DEP_SENTINEL_SKIP=1 prefix. */
export type Plan = { skipped: boolean; installs: Install[] }

/** One piece of a shell word: a quoted run, an escaped character or plain characters. */
const PIECE = String.raw`(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'\\;|&<>()]+)`

/**
 * What a command line is read as, in this order: a heredoc with its end word (1), any other redirection
 * with its target, a comment, what ends a simple command (2), and a word (3). A redirection and a comment
 * are in no group, so they are dropped. `1<<2` is arithmetic, so an end word does not begin with a digit.
 */
const TOKEN = String.raw`\d*<<-?(?!<)[ \t]*(?!\d)(${PIECE}+)|(?:\d+|&)?[<>]+[&|]?[ \t]*${PIECE}*|#[^\n]*|(\n|;+|&&?|\|[|&]?|[()])|(${PIECE}+)`

/** A word with its quotes and backslashes removed, as bash hands it to the program. */
function unquoted(word: string): string {
  return word.replace(/"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])/g, (_run: string, double?: string, single?: string, escaped?: string) =>
    double?.replace(/\\(["\\$`])/g, '$1') ?? single ?? escaped ?? '')
}

/** Where the text goes on after the heredoc bodies that begin at `from`, one for each end word. */
function afterBodies(text: string, from: number, ends: readonly string[]): number {
  let at = from
  for (const end of ends) {
    let line: string | undefined
    while (line !== end && at < text.length) {
      const stop = text.indexOf('\n', at)
      const next = stop === -1 ? text.length : stop + 1
      line = text.slice(at, next).replace(/^\t+/, '').replace(/\n$/, '')
      at = next
    }
  }
  return at
}

/** The words of each simple command of a command line. A heredoc's body is text, so it holds no command. */
function simpleCommands(command: string): string[][] {
  const text = command.replace(/\\\n/g, '')
  const re = new RegExp(TOKEN, 'g')
  const out: string[][] = [[]]
  let ends: string[] = []
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m[1] !== undefined) ends.push(unquoted(m[1]))
    if (m[3] !== undefined) out.at(-1)?.push(unquoted(m[3]))
    if (m[2] !== undefined) out.push([])
    if (m[2] !== '\n') continue
    re.lastIndex = afterBodies(text, re.lastIndex, ends)
    ends = []
  }
  return out
}

/** The simple commands of a command line, each without its leading `VAR=value` words. */
function commands(command: string): { env: string[]; argv: string[] }[] {
  return simpleCommands(command).map(all => {
    const first = all.findIndex(w => !/^[A-Za-z_]\w*=/.test(w))
    return first === -1 ? { env: all, argv: [] } : { env: all.slice(0, first), argv: all.slice(first) }
  }).filter(c => c.argv.length > 0)
}

const EXACT = /^v?\d+\.\d+\.\d+([-+][\w.]+)?$/

/** Options whose next word is their value, so that word is not read as a package. */
const VALUE_FLAGS = new Set(['-r', '--requirement', '-c', '--constraint', '-e', '--editable', '-i', '--index-url', '--extra-index-url', '--registry', '--prefix', '-C', '--dir', '--filter', '-w', '--workspace', '--features', '-F', '--package', '-p', '--target', '--python', '--group', '-G', '--optional'])

/** The words after `from` that are packages: options and the values they take are left out. */
function operands(argv: readonly string[], from: number): string[] {
  const out: string[] = []
  for (let i = from; i < argv.length; i++) {
    const w = argv[i] ?? ''
    if (VALUE_FLAGS.has(w)) i++
    else if (!w.startsWith('-')) out.push(w)
  }
  return out
}

/** A requirement file or an editable install is not checked, so a command with one is read as having none. */
const hasFileInstall = (argv: readonly string[]): boolean => argv.some(w => ['-r', '--requirement', '-e', '--editable'].includes(w))

const isLocal = (spec: string): boolean => /^(\.|\/|~|file:|git[+:]|https?:|link:|workspace:|npm:)/.test(spec) || /\.(tgz|tar\.gz|whl|zip)$/.test(spec)

export function npmSpec(spec: string): Install | undefined {
  if (isLocal(spec)) return undefined
  const m = /^((?:@[\w.-]+\/)?[\w.-]+)(?:@(.+))?$/.exec(spec)
  if (m === null) return undefined
  const version = m[2]?.replace(/^=/, '')
  return { ecosystem: 'npm', name: (m[1] ?? '').toLowerCase(), ...(version === undefined ? {} : { version }), exact: version !== undefined && EXACT.test(version) }
}

/** A PyPI name in its normalized form (PEP 503). */
export const pypiName = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-')

export function pySpec(spec: string): Install | undefined {
  if (isLocal(spec) || spec.includes('/')) return undefined
  const m = /^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*(==|===|>=|<=|~=|!=|>|<)?\s*([^;,\s]*)/.exec(spec)
  if (m === null) return undefined
  const exact = (m[2] === '==' || m[2] === '===') && /^\d+(\.\d+)*$/.test(m[3] ?? '')
  return { ecosystem: 'PyPI', name: pypiName(m[1] ?? ''), ...(exact ? { version: m[3] } : {}), exact }
}

export function goSpec(spec: string): Install | undefined {
  const [path = '', version] = spec.split('@')
  if (!/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(path) || path.includes('...')) return undefined
  const exact = version !== undefined && EXACT.test(version)
  return { ecosystem: 'Go', name: path, ...(exact ? { version } : {}), exact }
}

export function crateSpec(spec: string): Install | undefined {
  const m = /^([A-Za-z0-9_-]+)(?:@(=?)(.+))?$/.exec(spec)
  if (m === null) return undefined
  const exact = m[2] === '=' && EXACT.test(m[3] ?? '')
  return { ecosystem: 'crates.io', name: (m[1] ?? '').toLowerCase(), ...(m[3] === undefined ? {} : { version: m[3] }), exact }
}

export function composerSpec(spec: string, next?: string): Install | undefined {
  const [name = '', inline] = spec.split(':')
  if (!/^[\w.-]+\/[\w.-]+$/.test(name)) return undefined
  const version = inline ?? (next !== undefined && /^[v\d^~*<>=]/.test(next) ? next : undefined)
  return { ecosystem: 'Packagist', name: name.toLowerCase(), ...(version === undefined ? {} : { version }), exact: version !== undefined && EXACT.test(version) }
}

type Reader = { at: (argv: readonly string[]) => number | undefined; spec: (spec: string, next?: string) => Install | undefined }

const after = (argv: readonly string[], lead: readonly string[][], verbs: readonly string[]): number | undefined => {
  const hit = lead.find(l => l.every((w, i) => argv[i] === w))
  if (hit === undefined) return undefined
  return verbs.includes(argv[hit.length] ?? '') ? hit.length + 1 : undefined
}

/** Where each installer's packages start, and how one of its package words reads. */
const READERS: Reader[] = [
  { at: a => after(a, [['npm'], ['pnpm'], ['bun']], ['i', 'install', 'add', 'in']) ?? after(a, [['yarn']], ['add']), spec: npmSpec },
  { at: a => after(a, [['pip'], ['pip3'], ['python', '-m', 'pip'], ['python3', '-m', 'pip'], ['uv', 'pip']], ['install']) ?? after(a, [['uv'], ['poetry']], ['add']), spec: pySpec },
  { at: a => after(a, [['go']], ['get', 'install']), spec: goSpec },
  { at: a => after(a, [['cargo']], ['add']), spec: crateSpec },
  { at: a => after(a, [['composer']], ['require']), spec: composerSpec },
]

function installsOf(argv: readonly string[]): Install[] {
  if (hasFileInstall(argv)) return []
  for (const reader of READERS) {
    const from = reader.at(argv)
    if (from === undefined) continue
    const specs = operands(argv, from)
    return specs.map((s, i) => reader.spec(s, specs[i + 1])).filter((p): p is Install => p !== undefined)
  }
  return []
}

/** The packages a command installs, at most `limit`, and whether it carries the skip prefix. */
export function planOf(command: string, limit = 10): Plan {
  const cmds = commands(command)
  const skipped = cmds.some(c => c.env.includes('DEP_SENTINEL_SKIP=1'))
  const installs = cmds.flatMap(c => installsOf(c.argv))
  const unique = installs.filter((p, i) => installs.findIndex(q => q.ecosystem === p.ecosystem && q.name === p.name) === i)
  return { skipped, installs: unique.slice(0, limit) }
}
