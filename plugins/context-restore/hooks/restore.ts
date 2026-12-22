/** How the engine expands a skill or command file for the model, and the texts this mod writes. */

/**
 * An engine failure without the error class and the mod name the engine puts in front of it: the engine
 * already names the mod in front of every line the mod logs.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^context-restore: /, '')
}

/** The line the engine puts in front of a skill's text, which its file does not hold. */
const BASE_DIR = /^Base directory for this skill: ([^\n]+)\n+/

/** The directory a skill's text names in its first line, or undefined for a text that names none. */
export function skillDirOf(text: string): string | undefined {
  return BASE_DIR.exec(text)?.[1]
}

/**
 * The frontmatter as the engine takes it off (measured): a byte order mark in front and CRLF line ends are
 * fine, an empty block counts, the first `---` after the opening one ends it, and the blanks after it go too.
 */
const FRONTMATTER = /^\uFEFF?---[^\S\n]*\n[\s\S]*?---\s*/
const RULE_HEADER = /^Contents of (.+?)(?: \(|:$)/gm
/** What the engine adds after a file none of whose placeholders took an argument when the call carries some. */
const ARGUMENTS_TAIL = '\n\nARGUMENTS: '

/** A skill or command file as the engine hands it to the model: no frontmatter, a skill's directory line first. */
export function bodyOfFile(fileText: string, engineText: string): string {
  return `${BASE_DIR.exec(engineText)?.[0] ?? ''}${fileText.replace(FRONTMATTER, '')}`
}

/**
 * The argument names a file's frontmatter declares: a list, or one text of names with blanks between them.
 * A longer name comes first, so `$issue` does not take the front of `$issues`.
 */
export function argumentNames(declared: unknown): string[] {
  const names = typeof declared === 'string' ? declared.split(/[\s,]+/) : Array.isArray(declared) ? declared.map(String) : []
  return names.filter(n => n !== '').sort((a, b) => b.length - a.length)
}

/**
 * What the engine fills in when it expands a file: a shell command's output (a block or in line), a `${...}`
 * variable, and an argument, all of them (`$ARGUMENTS`), by its place or by its name. A backslash in front
 * keeps an argument as text and goes away itself. A placeholder the engine left as it is fits as well.
 */
function placeholders(names: readonly string[]): RegExp {
  const named = names.map(n => `|${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).join('')
  return new RegExp(`\`\`\`![\\s\\S]*?\\n\`\`\`|!\`[^\`\\n]*\`|\\\\?\\$(?:\\{[^{}\\n]*\\}|ARGUMENTS(?:\\[\\d+\\])?|\\d+${named})`, 'g')
}

/**
 * The note that follows the call's text when the file changed. The call's text stays, because the arguments
 * and what other plugins added to it (git-commit's repository state, slash-chain's note) are not in the file.
 */
export function appendedNote(path: string, body: string, names: readonly string[] = []): string {
  const unfilled = placeholders(names).test(body) ? ', with its placeholders not filled in' : ''
  return `context-restore: ${path} changed on disk after this session loaded it. Its current text follows${unfilled}. It replaces the instructions of this skill or command above; the arguments and anything else added above still apply.\n\n${body}`
}

/**
 * Whether the text holds the parts in their order, the first at its start and the last at its end, with any
 * text between two of them. Each middle part is taken where it first comes, so the look stays linear.
 */
function fits(text: string, parts: readonly string[]): boolean {
  const first = parts[0] ?? ''
  const last = parts.at(-1) ?? ''
  if (parts.length === 1) return text === first
  if (!text.startsWith(first) || !text.endsWith(last)) return false
  let at = first.length
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at)
    if (found < 0) return false
    at = found + part.length
  }
  return at <= text.length - last.length
}

/**
 * Whether the engine's own text of a call (the hook's input, before any plugin beneath added to it) is older
 * than the file. The file is read as a template: every part word for word, each placeholder any text, and
 * after it the call's arguments when no placeholder took one. The file's times say nothing here, because the
 * engine loads a changed file again by itself, a few seconds after the write.
 */
export function isStale(engineText: string, fileBody: string, names: readonly string[] = []): boolean {
  const parts = fileBody.split(placeholders(names))
  return !fits(engineText, parts) && !fits(engineText, [...parts.slice(0, -1), `${parts.at(-1) ?? ''}${ARGUMENTS_TAIL}`, ''])
}

/** The text the model reads for a call whose file changed: the call's text as it came, the file's current text after it. */
export function withCurrent(callText: string, fileBody: string, path: string, names: readonly string[] = []): string {
  return `${callText.trimEnd()}\n\n${appendedNote(path, fileBody, names)}`
}

/**
 * The watched files an attachment of instructions carries, by the line each starts with, `Contents of <path> (`
 * or, for one loaded on demand, `Contents of <path>:`: every rules file, and every file under the host's
 * config directory, which holds the user's global CLAUDE.md and the files it links with `@`. A project's
 * CLAUDE.md is not watched. No config directory yet (`''`) adds nothing, because every path starts with `/`.
 */
export function rulePathsOf(text: string, config: string): string[] {
  const inConfig = (p: string) => config !== '' && p.startsWith(`${config}/`)
  return [...text.matchAll(RULE_HEADER)].map(m => m[1] ?? '').filter(p => watchable(p) && (p.includes('/rules/') || inConfig(p)))
}

/**
 * A file body sits in the same attachment as the headers, so a line of it can forge one: only a markdown
 * file with no `..` segment is watched, and never a key or credentials file a forged path points at.
 */
function watchable(path: string): boolean {
  return path.endsWith('.md') && !path.split('/').includes('..')
}

/** The files a skill's directory holds besides its SKILL.md, out of `paths`, relative to the directory. */
export function skillFilesIn(paths: Iterable<string>, dir: string): string[] {
  return [...paths].filter(p => p.startsWith(`${dir}/`) && p !== `${dir}/SKILL.md`).map(p => p.slice(dir.length + 1))
}

/** The line a skill call ends with when files of its directory the model read changed on disk since. */
export function rereadNote(files: readonly string[]): string {
  return `context-restore: these files of this skill's base directory changed on disk after this session read them, so the copies read earlier are out of date; read them again before you use them: ${files.join(', ')}`
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A sidebar line, as the sidebar mod's contract names it; `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/**
 * A line the person reads: what the mod did about files that changed on disk, faint, and which files, in
 * `tone`. Its `text` is the transcript line.
 */
function onDisk(done: string, names: readonly string[], tone?: Tone, tail: Part[] = []): Line {
  return partsLine([part(`changed on disk${done}: `, 'dim'), part(names.join(', '), tone), ...tail])
}

/** The line the person reads when a skill call asked the model to read changed files again; the files are yellow. */
export function rereadLog(skill: string, files: readonly string[]): Line {
  return onDisk(' since the model read it, the call asks to read again', files, 'warn', [part(` (${skill})`, 'dim')])
}

/** The last part of a path, as the texts name a file. */
export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** The line the person reads when a call got the file's current text in place of the engine's older copy. */
export function currentLog(name: string): Line {
  return onDisk(', the call got the current text', [name])
}

/** The line the person reads when rules files changed on disk: what the model was handed again. */
export function changedLog(labels: readonly string[]): Line {
  return onDisk(', the new text went to the model', labels)
}

/** The note the model reads for one rules file that changed on disk after the session read it. */
export function changedNote(label: string, path: string, text: string): string {
  return `context-restore: ${label} (${path}) changed on disk after this session read it. Its current text follows and replaces the earlier one; follow it from now on.\n\n${text}`
}

/** A sidebar section key: the subject cut to what the sidebar takes. */
export function sectionKey(text: string): string {
  return text.replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 64) || 'restore'
}

/** The `/context-restore` answer: the setting, what is watched, and the last thing done. */
export function statusText(enabled: boolean, rules: number, last: string | undefined): string {
  const done = last === undefined ? '' : ` · last: ${last}`
  return `${enabled ? 'on' : 'off'} · every skill and command call is checked against its file, ${rules} rules file(s) watched${done}`
}
