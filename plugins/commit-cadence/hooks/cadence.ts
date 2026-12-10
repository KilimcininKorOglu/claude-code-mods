/** What the working tree holds at the end of a turn, and how the two texts read. */

/**
 * An engine failure's text without the error class and the mod's name the engine puts in front of it,
 * which the engine already prints in front of every line the mod logs.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^commit-cadence: /, '')
}

/** Paths the texts name; the rest are counted. */
export const NAMED = 6

/** The statuses `git status --porcelain` gives a path that is only ignored or unreadable. */
const SKIP = /^!!|^\?\? \.claude\//

/**
 * The paths `git status --porcelain=v1 -z` names, staged or not. The records are NUL separated, and a
 * rename carries its old path as a second record, which is read and dropped.
 */
export function pathsOf(out: string): string[] {
  const records = out.split('\0')
  const paths: string[] = []
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i] ?? ''
    // A rename or a copy spends the next record on the path it came from, however short that path is,
    // so the skip comes before any record is dropped.
    if (/^[RC]|^.[RC]/.test(record)) i += 1
    if (record.length <= 3 || SKIP.test(record)) continue
    paths.push(record.slice(3))
  }
  return [...new Set(paths)].sort()
}

/** The short escapes git's C quoting writes; every other quoted character is written in octal. */
const ESCAPES: Readonly<Record<string, string>> = {
  '\u0007': '\\a', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\v': '\\v', '\f': '\\f', '\r': '\\r', '"': '\\"', '\\': '\\\\',
}

/**
 * A character that can break a line or turn the writing direction: the line and paragraph separators
 * (U+2028, U+2029) and the bidirectional embeddings, overrides and isolates (U+202A-202E, U+2066-2069).
 */
function isLayout(c: number): boolean {
  return (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)
}

/**
 * A character git quotes: a C0 or C1 control character, DEL, a double quote, a backslash, or a separator or
 * direction character.
 */
function isQuoted(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0
  return c < 0x20 || (c >= 0x7f && c <= 0x9f) || ch === '"' || ch === '\\' || isLayout(c)
}

/** The UTF-8 bytes of a quoted character: one below 0x80, two up to 0x7FF, three for the separators above. */
function utf8Bytes(c: number): number[] {
  if (c < 0x80) return [c]
  if (c < 0x800) return [0xc0 | (c >> 6), 0x80 | (c & 0x3f)]
  return [0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)]
}

/** One quoted character as git writes it: its short escape, or the octal of each of its UTF-8 bytes. */
function escaped(ch: string): string {
  const named = ESCAPES[ch]
  if (named !== undefined) return named
  return utf8Bytes(ch.codePointAt(0) ?? 0).map(b => `\\${b.toString(8).padStart(3, '0')}`).join('')
}

/**
 * A path as `git status` shows it: one that holds a control character, a double quote, a backslash, or a
 * separator or direction character is C-quoted, so a crafted file name cannot start a new line, a terminal
 * sequence or a reversed run of text in a text that names it.
 */
export function quotePath(path: string): string {
  const chars = [...path]
  if (!chars.some(isQuoted)) return path
  return `"${chars.map(ch => (isQuoted(ch) ? escaped(ch) : ch)).join('')}"`
}

/** The paths the texts name, and how many were left out. */
function shown(paths: readonly string[]): string {
  const first = paths.slice(0, NAMED).map(quotePath).join(', ')
  const rest = paths.length - NAMED
  return rest > 0 ? `${first} and ${rest} more` : first
}

/** The note the model reads: what is uncommitted, and what to do with it. */
export function noteText(paths: readonly string[]): string {
  return `commit-cadence: the working tree holds ${paths.length} uncommitted file(s): ${shown(paths)}. Commit each piece of work that is finished and verified now, one commit per change, instead of leaving it for the end of the session. Leave out only a step that would break the tree on its own.`
}

/** The transcript line the person reads: the finding alone. The engine adds the mod name. */
export function logText(paths: readonly string[]): string {
  return `${paths.length} uncommitted file(s): ${shown(paths)}`
}

/** The line that closes the finding, once the tree holds nothing uncommitted. */
export function doneText(): string {
  return 'the working tree is clean again'
}

/** A sidebar line, as the sidebar mod's contract names it. */
type Line = { text: string; kind: 'error' | 'ok' }

export function sidebarLines(paths: readonly string[]): Line[] {
  return [{ text: logText(paths), kind: 'error' }]
}

export function doneLines(): Line[] {
  return [{ text: doneText(), kind: 'ok' }]
}

/** The paths last reported for one repository, and the sidebar keys of the red entries written for them. */
export type Open = { paths: string[]; keys: string[] }

/** The `$.store` key of a repository's open finding; the store is one file for every project. */
export function openKey(root: string): string {
  return `open:${root}`
}

function isStrings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(x => typeof x === 'string')
}

/** A stored open finding, or undefined for a value of any other shape. */
export function openOf(value: unknown): Open | undefined {
  const v = value as Partial<Open> | undefined
  return v !== undefined && v !== null && isStrings(v.paths) && isStrings(v.keys) ? { paths: v.paths, keys: v.keys } : undefined
}

/** A sidebar section key: the subject cut to what the sidebar takes. */
export function sectionKey(text: string): string {
  return text.replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 64) || 'tree'
}

/** The `/commit-cadence` answer: the setting and what the tree holds right now. */
export function statusText(enabled: boolean, paths: readonly string[] | undefined): string {
  if (paths === undefined) return `${enabled ? 'on' : 'off'} · no git repository was read here`
  const tree = paths.length === 0 ? 'the working tree is clean' : logText(paths)
  return `${enabled ? 'on' : 'off'} · ${tree}`
}
