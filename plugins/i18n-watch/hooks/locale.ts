/** The keys each language's locale files define, and the keys an edit uses that a language lacks. */
import { unescape } from './keys'

/** Directories under the session directory that hold locale files. */
export const LOCALE_DIRS = ['locales', 'lang', 'i18n', 'translations', 'locale', 'config/locales', 'resources/lang', 'src/locales', 'src/i18n', 'public/locales']

export const LOCALE_EXT = /\.(json|php|ya?ml|po)$/

/** A language code: two letters, with an optional region or script (`tr`, `en-US`, `pt_BR`, `zh-Hant`). */
const LANG = /^[a-z]{2}(?:[_-][A-Za-z]{2,4})?$/

/** Defined keys per language code. */
export type Catalog = Map<string, Set<string>>

/** A key and the languages that lack it, `all` when no language has it. */
export type Missing = { key: string; langs: string[] | 'all' }

/** No language is excluded from the missing check. */
const EMPTY_LANGS: ReadonlySet<string> = new Set()

/** Whether an edit of `path` can change the catalog. */
export function isLocalePath(path: string): boolean {
  return LOCALE_EXT.test(path) && LOCALE_DIRS.some(d => path.includes(`/${d}/`))
}

/**
 * The language of a locale file and its namespace, from its path relative to the locale directory:
 * `tr/messages.php` and `tr/LC_MESSAGES/django.po` by directory, `tr.json` and `messages.tr.yaml` by name.
 */
export function fileLang(rel: string): { lang: string; ns?: string } | undefined {
  const parts = rel.split('/')
  const stem = (parts.pop() ?? '').replace(LOCALE_EXT, '')
  const dirLang = parts.find(p => LANG.test(p))
  if (dirLang !== undefined) return { lang: dirLang, ns: stem }
  const dotted = stem.split('.')
  const lang = dotted.pop() ?? ''
  if (!LANG.test(lang)) return undefined
  return dotted.length > 0 ? { lang, ns: dotted.join('.') } : { lang }
}

/** i18next plural forms: `item_one` also defines `item`, the key `t('item', { count })` names. */
const PLURAL = /_(zero|one|two|few|many|other)$/

function flatten(value: unknown, prefix: string, out: string[]): void {
  if (prefix !== '') out.push(prefix)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return
  for (const [k, v] of Object.entries(value)) flatten(v, prefix === '' ? k : `${prefix}.${k}`, out)
}

/** Nested JSON keys as dotted paths; a parse error throws. */
export function jsonKeys(text: string): string[] {
  const out: string[] = []
  flatten(JSON.parse(text) as unknown, '', out)
  return out.flatMap(k => (PLURAL.test(k) ? [k, k.replace(PLURAL, '')] : [k]))
}

const PHP_KEY = /^\s*(['"])(.+?)\1\s*=>\s*(.*)$/
const PHP_OPEN = /^(\[|array\()\s*(\/\/.*)?$/
const PHP_CLOSE = /^\s*[\])]/

/** Keys of a PHP array file, one `'key' => ...` per line; an array that opens at the end of a line nests. */
export function phpKeys(text: string): string[] {
  const stack: string[] = []
  const out: string[] = []
  for (const line of text.split('\n')) {
    const m = PHP_KEY.exec(line)
    if (m === null) {
      if (PHP_CLOSE.test(line)) stack.pop()
      continue
    }
    const key = m[2] ?? ''
    out.push([...stack, key].join('.'))
    if (PHP_OPEN.test((m[3] ?? '').trim())) stack.push(key)
  }
  return out
}

const YAML_KEY = /^( *)(["']?)([^\s#'"-][^:]*?)\2:(?:\s|$)/

/** Keys of a YAML mapping by indent; a Rails file's top key, the language, is also left out. */
export function yamlKeys(text: string, lang: string): string[] {
  const stack: { indent: number; key: string }[] = []
  const out: string[] = []
  for (const line of text.split('\n')) {
    const m = YAML_KEY.exec(line)
    if (m === null) continue
    const indent = (m[1] ?? '').length
    while (stack.length > 0 && (stack.at(-1)?.indent ?? 0) >= indent) stack.pop()
    stack.push({ indent, key: m[3] ?? '' })
    out.push(stack.map(s => s.key).join('.'))
  }
  return out.flatMap(k => (k.startsWith(`${lang}.`) ? [k, k.slice(lang.length + 1)] : [k]))
}

/** The `msgid` strings of a gettext file, with continuation lines joined. */
export function poKeys(text: string): string[] {
  const out: string[] = []
  let current: string | undefined
  for (const line of text.split('\n')) {
    const id = /^msgid\s+"(.*)"\s*$/.exec(line)
    const more = /^"(.*)"\s*$/.exec(line)
    if (id !== null) current = unescape(id[1] ?? '')
    else if (more !== null && current !== undefined) current += unescape(more[1] ?? '')
    else {
      if (current) out.push(current)
      current = undefined
    }
  }
  if (current) out.push(current)
  return out
}

function fileKeys(rel: string, text: string, lang: string): string[] {
  if (rel.endsWith('.json')) return jsonKeys(text)
  if (rel.endsWith('.php')) return phpKeys(text)
  if (rel.endsWith('.po')) return poKeys(text)
  return yamlKeys(text, lang)
}

/** Adds one locale file; a key of a namespace file is also added as `ns.key` and `ns:key`. A JSON parse error throws. */
export function addFile(catalog: Catalog, rel: string, text: string): void {
  const where = fileLang(rel)
  if (where === undefined) return
  // Keys first, so a file that does not parse adds no empty language.
  const keys = fileKeys(rel, text, where.lang)
  const set = catalog.get(where.lang) ?? new Set<string>()
  catalog.set(where.lang, set)
  for (const key of keys) {
    set.add(key)
    if (where.ns !== undefined) set.add(`${where.ns}.${key}`).add(`${where.ns}:${key}`)
  }
}

/** The keys some language lacks; nothing when the catalog has no language. */
export function missingKeys(catalog: Catalog, keys: string[], excluded: ReadonlySet<string> = EMPTY_LANGS): Missing[] {
  const langs = [...catalog.keys()].sort()
  // A language with a skipped file might hold the key in the part that was not read, so it cannot be counted
  // lacking. While any language is excluded the key reads by the languages that lack it, never "every locale":
  // an excluded language may be absent from the catalog (its only file was skipped), so `all` would hide it.
  const checkable = langs.filter(l => !excluded.has(l))
  const out: Missing[] = []
  for (const key of keys) {
    const lacking = checkable.filter(l => catalog.get(l)?.has(key) !== true)
    if (lacking.length > 0) out.push({ key, langs: excluded.size === 0 && lacking.length === langs.length ? 'all' : lacking })
  }
  return out
}

/** At most this many keys are named in the note, the rest counted. */
const MAX_NAMED = 10

/** Where each key is called, by line, so a finding says which line holds it. */
export type Lines = Record<string, number>

/**
 * The line a key was called on, or undefined. hasOwnProperty, not `lines[key]`: a key named like a prototype
 * member (toString, constructor) would otherwise read the inherited function in place of a line number.
 */
function lineOf(lines: Lines, key: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(lines, key) ? lines[key] : undefined
}

/** One key as every text names it: the key, and the line it is called on when that was measured. */
function at(key: string, lines: Lines): string {
  const line = lineOf(lines, key)
  return line === undefined ? key : `${key}:${line}`
}

function namedKeys(missing: Missing[], lines: Lines): string {
  const named = missing.slice(0, MAX_NAMED).map(m => `${at(m.key, lines)} (missing in ${m.langs === 'all' ? 'every locale' : m.langs.join(', ')})`)
  if (missing.length > MAX_NAMED) named.push(`${missing.length - MAX_NAMED} more`)
  return named.join(' · ')
}

export function noteText(missing: Missing[], lines: Lines): string {
  return `i18n-watch: this edit uses translation keys the locale files lack: ${namedKeys(missing, lines)}. Add them to each locale file.`
}

/**
 * The transcript line: the file and its keys, without the instruction the model reads. The engine adds
 * the mod name. The file is named because the person, unlike the model, did not see the edit.
 */
export function logText(file: string, missing: Missing[], lines: Lines): string {
  return `keys ${file} uses that the locale files lack: ${namedKeys(missing, lines)}`
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A sidebar line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/** One missing key's row: the key red, its line faint, every locale red and a partial list of locales yellow. */
function missingLine(m: Missing, lines: Lines): Line {
  const line = lineOf(lines, m.key)
  const where = line === undefined ? [] : [part(`:${line}`, 'dim')]
  const langs = m.langs === 'all' ? part('every locale', 'error') : part(m.langs.join(', '), 'warn')
  return partsLine([part(m.key, 'error'), ...where, part(' (missing in ', 'dim'), langs, part(')', 'dim')])
}

/** The sidebar lines of a finding: the file, then one line per missing key, as the closing lines read. */
export function sidebarLines(file: string, missing: Missing[], lines: Lines): Line[] {
  const rows = missing.slice(0, MAX_NAMED).map(m => missingLine(m, lines))
  if (missing.length > MAX_NAMED) rows.push({ text: `${missing.length - MAX_NAMED} more`, kind: 'dim' })
  return [{ text: file, kind: 'error' }, ...rows]
}

function namedPlain(keys: string[]): string {
  const named = keys.slice(0, MAX_NAMED)
  if (keys.length > MAX_NAMED) named.push(`${keys.length - MAX_NAMED} more`)
  return named.join(' · ')
}

/**
 * What a reported file's keys read as now: the ones a locale still lacks, the ones the code stopped
 * calling, and the ones every locale gained. `used` is the keys the file calls now, or undefined when
 * the file could not be read, where every key counts as still called.
 */
export type Verdict = { missing: Missing[]; gone: string[]; added: string[]; cleared: string[] }

/** A key an excluded language might still hold in its skipped file: it is neither missing nor proven added. */
function unprovable(catalog: Catalog, key: string, excluded: ReadonlySet<string>): boolean {
  for (const lang of excluded) if (catalog.get(lang)?.has(key) !== true) return true
  return false
}

export function verdict(catalog: Catalog, claim: readonly string[], used: Set<string> | undefined, complete = true, excluded: ReadonlySet<string> = EMPTY_LANGS): Verdict {
  const gone = used === undefined ? [] : claim.filter(k => !used.has(k))
  const alive = claim.filter(k => !gone.includes(k))
  const missing = alive.length === 0 ? [] : missingKeys(catalog, alive, excluded)
  const settled = complete ? alive.filter(k => !missing.some(m => m.key === k)) : []
  // A key is added only when it is proven present everywhere; a key no longer missing only because an excluded
  // language's skipped file might still hold it is `cleared`, not added, so a finding never closes as a false
  // "every locale now has the keys". Neither counts while a locale file is unread (incomplete).
  const added = settled.filter(k => !unprovable(catalog, k, excluded))
  const cleared = settled.filter(k => unprovable(catalog, k, excluded))
  return { missing, gone, added, cleared }
}

/**
 * The keys a finding holds after a measure: the missing ones, and while a locale file is unread also every
 * key it held before that the code still calls, because only the code can prove a key gone then.
 */
export function heldKeys(v: Verdict, prior: readonly string[], complete: boolean): string[] {
  const missing = v.missing.map(m => m.key)
  if (complete) return missing
  return [...new Set([...missing, ...prior.filter(k => !v.gone.includes(k))])]
}

/** The sentence that names the locale files no measure could read, empty when every one was read. */
function unreadText(unread: readonly string[]): string {
  if (unread.length === 0) return ''
  const named = unread.slice(0, MAX_NAMED)
  if (unread.length > MAX_NAMED) named.push(`${unread.length - MAX_NAMED} more`)
  return ` These locale files could not be read, so no key counts as added until they are repaired: ${named.join(' · ')}.`
}

/**
 * The title of a closed finding, by what closed it. `cleared` keys closed it without proof a locale has them,
 * because a scan limit left the only language that could lack them unread, so the title names no gain there.
 */
export function doneTitle(added: readonly string[], gone: readonly string[], cleared: readonly string[] = []): string {
  if (added.length === 0 && gone.length === 0) return 'translation keys no longer reported missing'
  if (gone.length === 0 && cleared.length === 0) return 'translation keys added'
  if (added.length === 0 && cleared.length === 0) return 'translation keys gone'
  return 'translation keys resolved'
}

function doneParts(file: string, added: string[], gone: string[], cleared: string[]): string[] {
  const parts: string[] = []
  if (added.length > 0) parts.push(`every locale now has the keys ${file} lacked: ${namedPlain(added)}`)
  if (gone.length > 0) parts.push(`${file} no longer uses: ${namedPlain(gone)}`)
  if (cleared.length > 0) parts.push(`${file} keys no longer reported missing, a scan limit left some locales unchecked: ${namedPlain(cleared)}`)
  return parts
}

/** The transcript line of a finding that closed: the keys the locales gained, dropped, or no longer flag. */
export function doneLog(file: string, added: string[], gone: string[], cleared: string[] = []): string {
  return doneParts(file, added, gone, cleared).join(' · ')
}

/** The sidebar lines of a closed finding: the file, then each key with what happened to it. */
export function doneLines(file: string, added: string[], gone: string[], cleared: string[] = []): Line[] {
  const addedRows = added.slice(0, MAX_NAMED).map((text): Line => ({ text, kind: 'ok' }))
  const goneRows = gone.slice(0, MAX_NAMED).map(k => partsLine([part(k, 'ok'), part(' (no longer used)', 'dim')]))
  const clearedRows = cleared.slice(0, MAX_NAMED).map(k => partsLine([part(k, 'ok'), part(' (no longer reported missing)', 'dim')]))
  return [{ text: file, kind: 'ok' }, ...addedRows, ...goneRows, ...clearedRows]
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
  return message.replace(/^HooksError: /, '').replace(/^i18n-watch: /, '')
}

/** A thrown value as one line of a failure the person reads. */
export function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/** The mode of the mod: a note only, or a note and a gate on git commit, push and merge. */
export type Mode = 'note' | 'deny'

/** The mode a `/i18n-watch mode <word>` argument names, or undefined when it is not one. */
export function modeOf(arg: string): Mode | undefined {
  return arg === 'note' || arg === 'deny' ? arg : undefined
}

/** The deny text both the model and the person read: which file lacks which keys, and the one way out. */
export function denyText(open: readonly { file: string; keys: string[]; lines: Lines }[], unread: readonly string[] = []): string {
  const named = open.slice(0, MAX_NAMED).map(o => `${o.file} (${namedPlain(o.keys.map(k => at(k, o.lines)))})`)
  if (open.length > MAX_NAMED) named.push(`${open.length - MAX_NAMED} more`)
  return `stopped: ${open.length} file(s) use translation keys the locale files lack: ${named.join(' · ')}.${unreadText(unread)} Add the keys to every locale file, then run the command again; there is no way around this gate.`
}

/**
 * The note the model reads at the next prompt while a finding stands, so a finding it did not close
 * reaches it again instead of standing in the pane alone. The person reads the pane and needs no line.
 */
export function openNote(open: readonly { file: string; keys: string[]; lines: Lines }[], unread: readonly string[] = []): string {
  const named = open.slice(0, MAX_NAMED).map(o => `${o.file} (${namedPlain(o.keys.map(k => at(k, o.lines)))})`)
  if (open.length > MAX_NAMED) named.push(`${open.length - MAX_NAMED} more`)
  return `i18n-watch: ${open.length} file(s) still use translation keys the locale files lack: ${named.join(' · ')}.${unreadText(unread)} Add the keys to every locale file, or take the calls out.`
}

/** `path` shown relative to the session's directory when it is inside it. */
export function shownPath(path: string, cwd: string): string {
  const base = `${cwd.replace(/\/+$/, '')}/`
  return path.startsWith(base) ? path.slice(base.length) : path
}

/** An FNV-1a hash of the text as eight hex digits, so a cut or lossy key keeps the whole text apart. */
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
