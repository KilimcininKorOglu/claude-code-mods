/**
 * What every filter shares: its input and result, and the small line tools the ecosystem files build on.
 * A filter is a pure function of the command's arguments and its output; it never runs anything.
 */

/** The output a filter reads: stdout and stderr as the model would have read them, and the exit code. */
export type FilterInput = {
  args: string[]
  /** The subcommand, which `args` does not hold: a filter keyed by its tool alone reads it here. */
  sub?: string
  /** stdout, then stderr after a newline when there is any: the text the model would have read. */
  text: string
  exitCode: number
}

/**
 * The filtered text, and whether it left out something the full output file still holds. `redacted`
 * marks a text with credential values masked: it always replaces the output, whatever it saves, and no
 * full output file is kept for it, because that file would hold the values the filter masked.
 */
export type FilterResult = { text: string; elided: boolean; redacted?: true }

/**
 * One entry of a filter table: the filter, and the flags it asks for (`--tb=short -q` for `pytest`), or
 * undefined when the arguments already choose a format the filter cannot read. A flag never switches a
 * tool to a larger format: a failed command's text reaches the hook cut at 10,000 characters.
 */
export type Filter = {
  run: (input: FilterInput) => FilterResult
  flags?: (args: string[]) => string[] | undefined
  /** `NAME=value` words the command runs with, for a filter that reads only one language of output. */
  env?: (args: string[]) => string[] | undefined
}

/** A table keyed by `tool sub` (`git status`) or by `tool` alone for every subcommand. */
export type FilterTable = Record<string, Filter>

/** How many list rows, errors and warnings a filter shows before it counts the rest. */
export const CAP_LIST = 20
export const CAP_INVENTORY = 50
export const CAP_ERRORS = 20
export const CAP_WARNINGS = 10

const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)

/**
 * The index after an OSC sequence (`ESC ] ... BEL`, or `ESC \` at its end). One that was cut short ends at
 * its line or at the next escape, so the text after it stays.
 */
function oscEnd(text: string, at: number): number {
  let i = at + 2
  while (i < text.length && text[i] !== BEL && text[i] !== ESC && text[i] !== '\n') i += 1
  if (text[i] === BEL) return i + 1
  return text[i] === ESC && text[i + 1] === '\\' ? i + 2 : i
}

/** The index after an escape sequence that starts at `at`: CSI (`ESC [ ... final`), OSC, or two bytes. */
function sequenceEnd(text: string, at: number): number {
  const kind = text[at + 1]
  if (kind === '[') {
    let i = at + 2
    while (i < text.length && !/[@-~]/.test(text[i] ?? '')) i += 1
    return i + 1
  }
  if (kind === ']') return oscEnd(text, at)
  return at + (kind === '(' || kind === ')' ? 3 : 2)
}

/** The text with every terminal escape sequence (colours, cursor moves, titles) removed. */
export function stripAnsi(text: string): string {
  if (!text.includes(ESC)) return text
  let out = ''
  let i = 0
  while (i < text.length) {
    const esc = text.indexOf(ESC, i)
    if (esc < 0) { out += text.slice(i); break }
    out += text.slice(i, esc)
    i = sequenceEnd(text, esc)
  }
  return out
}

/**
 * A progress line redrawn with carriage returns keeps only what the terminal showed last: `10%\r50%\rdone`
 * is `done`.
 */
export function lastRedraw(line: string): string {
  const parts = line.split('\r').filter(p => p !== '')
  return parts[parts.length - 1] ?? ''
}

/** The text's lines, ANSI and carriage-return redraws gone, with no trailing empty line. */
export function linesOf(text: string): string[] {
  const lines = stripAnsi(text).split('\n').map(lastRedraw)
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') lines.pop()
  return lines
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * The first `count` characters of `text` as the screen draws them: a flag, a joined emoji or a letter
 * with a separate accent is one, so a cut never splits one. It reads no further than it keeps.
 */
function headOf(text: string, count: number): string {
  let seen = 0
  for (const { index } of GRAPHEMES.segment(text)) {
    if (seen === count) return text.slice(0, index)
    seen++
  }
  return text
}

/** A line cut to `max` characters, with an ellipsis where it was cut. */
export function cutLine(line: string, max: number): string {
  return headOf(line, max) === line ? line : `${headOf(line, max - 1)}…`
}

/** Whether `cutLine` at `max` would shorten any of the lines, so the result left something out. */
export const anyLonger = (lines: readonly string[], max: number): boolean => lines.some(l => headOf(l, max) !== l)

/** The first `cap` items and a count of the rest, or all of them when they fit. */
export function capped(items: string[], cap: number, noun = 'more'): { lines: string[]; elided: boolean } {
  if (items.length <= cap) return { lines: items, elided: false }
  return { lines: [...items.slice(0, cap), `… +${items.length - cap} ${noun}`], elided: true }
}

/** Consecutive equal lines as one, with the count: `retrying (×12)`. Blank lines are left to `collapseBlanks`. */
export function collapseRepeats(lines: string[]): string[] {
  const out: string[] = []
  let count = 0
  for (let i = 0; i < lines.length; i += 1) {
    count += 1
    if (lines[i] === lines[i + 1] && (lines[i] ?? '').trim() !== '') continue
    out.push(count > 1 ? `${lines[i]} (×${count})` : (lines[i] ?? ''))
    count = 0
  }
  return out
}

/** Runs of blank lines as one blank line. */
export function collapseBlanks(lines: string[]): string[] {
  return lines.filter((l, i) => l.trim() !== '' || (i > 0 && (lines[i - 1] ?? '').trim() !== ''))
}

/**
 * Whether any argument is one of `names`, starts with one of them followed by `=`, or is a one-letter name
 * with more letters or its value attached (`-vv`, `-n5`, `-Sfoo`).
 */
export function hasArg(args: string[], ...names: string[]): boolean {
  return args.some(a => names.some(n => a === n || a.startsWith(`${n}=`) || (/^-[a-zA-Z]$/.test(n) && a.startsWith(n))))
}

/** Whether the arguments hold `--verbose`, `-v`, or a short-option bundle with `v` in it (`-rv`, `-sfv`). */
export function asksVerbose(args: readonly string[]): boolean {
  return args.some(a => a === '--verbose' || /^-[a-zA-Z]*v[a-zA-Z]*$/.test(a))
}

/** A result that keeps every line, only joined. */
export function whole(lines: string[]): FilterResult {
  return { text: lines.join('\n'), elided: false }
}

/** The text for an output that is empty after filtering. */
export function orOk(lines: string[], ok: string): string {
  return lines.length === 0 ? ok : lines.join('\n')
}

/**
 * The options of a command that reads them as getopt does and stops at its first operand. `values` take the
 * next word unless the value is attached (`-uNAME`, `--unset=NAME`); `stops` turn the command into something
 * other than what its caller reads it as; `loneDash` reads `-` as an option.
 */
export type OptionSpec = { values: readonly string[]; stops?: readonly string[]; loneDash?: boolean }

/**
 * `env`'s options, from macOS env(1) (`-C`, `-P`, `-S`, `-u`) and GNU `env --help` (`-a`, `-C`, `-S`, `-u`
 * and their long forms). `-S` runs the command its string holds, so env neither wraps a following word nor
 * prints the environment.
 */
export const ENV_OPTIONS: OptionSpec = {
  values: ['-a', '-C', '-P', '-S', '-u', '--argv0', '--chdir', '--split-string', '--unset'],
  stops: ['-S', '--split-string'],
  loneDash: true,
}

/** How many words one option takes: 0 when the word is no option, undefined when it is one of `stops`. */
function optionStep(word: string, spec: OptionSpec): number | undefined {
  if (word === '-') return spec.loneDash === true ? 1 : 0
  if (!word.startsWith('-')) return 0
  if (word.startsWith('--')) {
    const name = word.split('=')[0] ?? word
    if (spec.stops?.includes(name)) return undefined
    return spec.values.includes(name) && !word.includes('=') ? 2 : 1
  }
  return bundleStep(word, spec)
}

/** A bundle of short options (`-iu`): a value option ends it, taking the rest of the word or the next one. */
function bundleStep(word: string, spec: OptionSpec): number | undefined {
  for (let k = 1; k < word.length; k += 1) {
    const flag = `-${word[k]}`
    if (spec.stops?.includes(flag)) return undefined
    if (spec.values.includes(flag)) return k === word.length - 1 ? 2 : 1
  }
  return 1
}

/**
 * How many of `words` are options, a closing `--` included, or undefined when one of them is in `stops`.
 * A value option at the end counts only the words there are.
 */
export function optionWords(words: readonly string[], spec: OptionSpec): number | undefined {
  let i = 0
  while (i < words.length) {
    const word = words[i] ?? ''
    if (word === '--') return i + 1
    const step = optionStep(word, spec)
    if (step === undefined) return undefined
    if (step === 0) break
    i += step
  }
  return Math.min(i, words.length)
}
