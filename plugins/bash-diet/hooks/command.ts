import { asksVerbose, ENV_OPTIONS, optionWords, type OptionSpec } from './filters/common'
import { hidesStdout, isAssignment, parse, type Segment, type Stage, type Token } from './shell'

/** The variable that leaves one call's output as it is: `BASH_DIET_RAW=1 git diff`. */
export const RAW_VARIABLE = 'BASH_DIET_RAW'

/**
 * The command whose output the model reads, as far as a filter needs it: its words after every
 * variable and wrapper (`timeout 60`, `nice`, `command`), and the token each word came from, so a flag
 * can be put into the original text at the right place.
 */
export type Target = {
  words: string[]
  tokens: Token[]
  /** False when a flag must not be added: a pipeline, a chain, a redirect, `sudo`, or an opaque part. */
  canAddFlags: boolean
  /**
   * Whether a variable may go in front of the command word: a flag may be added, no wrapper stands
   * before the command (it would read the variable as its own argument), and no variable already sets
   * the command's language.
   */
  canAddEnv: boolean
  /**
   * Whether the call's exit code is this command's: false in a pipe (the last stage's code) and in a
   * chain (the last command's code), true behind `sudo` or with a redirect, which keep the command's own.
   */
  ownsExit: boolean
}

/** What the reading found: the command to filter, or why there is none. */
export type Reading =
  | { kind: 'raw' }
  | { kind: 'opaque' }
  | { kind: 'mixed' }
  | { kind: 'target'; target: Target }

/** Commands that print nothing worth a filter; a chain around one command is still that command's output. */
const QUIET = new Set([
  'cd', 'pushd', 'popd', 'export', 'unset', 'set', 'source', '.', 'mkdir', 'rm', 'rmdir', 'mv', 'cp', 'ln',
  'chmod', 'chown', 'touch', 'true', 'false', ':', 'sleep', 'wait', 'trap', 'alias', 'umask', 'shopt',
])

/** A wrapper: its options, read as getopt reads them, and how many operands it takes before the command. */
type Wrapper = OptionSpec & { operands?: number }

/**
 * The wrappers a command is read through, with the options that take a value from their man pages: timeout
 * (GNU), nice (BSD and GNU), sudo, time (BSD and GNU), env, and bash's `exec [-cl] [-a name]` and `command
 * [-pVv]`. A `stops` option makes the wrapper run no command of its own: `command -v` names where a command
 * is, `sudo -l` lists rights, `sudo -e` edits a file.
 */
const WRAPPERS = new Map<string, Wrapper>([
  ['command', { values: [], stops: ['-v', '-V'] }],
  ['builtin', { values: [] }],
  ['exec', { values: ['-a'] }],
  ['noglob', { values: [] }],
  ['nocorrect', { values: [] }],
  ['nohup', { values: [] }],
  ['time', { values: ['-f', '-o', '--format', '--output'] }],
  ['sudo', {
    values: ['-C', '-D', '-g', '-p', '-R', '-r', '-T', '-t', '-U', '-u', '--chdir', '--chroot', '--close-from', '--command-timeout', '--group', '--host', '--other-user', '--prompt', '--role', '--type', '--user'],
    stops: ['-e', '-h', '-K', '-l', '-V', '-v', '--edit', '--help', '--list', '--remove-timestamp', '--validate', '--version'],
  }],
  ['env', ENV_OPTIONS],
  ['nice', { values: ['-n', '--adjustment'] }],
  ['timeout', { values: ['-k', '-s', '--kill-after', '--signal'], operands: 1 }],
])

/** A command word's name without its directory: `/usr/bin/env` is `env`. */
const baseName = (word: string): string => word.split('/').pop() ?? word

/** Stages after a producer that only cut its output, so the producer's filter still reads it. */
const CUTTERS = new Set(['cat', 'head', 'tail'])

/** Where a flag may follow `sudo` no more than it may follow a pipe. */
const NO_FLAG_WRAPPERS = new Set(['sudo'])

const valueOf = (words: Token[], name: string): string | undefined =>
  words.find(w => isAssignment(w.text) && w.text.startsWith(`${name}=`))?.text.slice(name.length + 1)

/** Whether any stage sets the raw variable to a value other than empty or `0`. */
function asksRaw(segments: Segment[]): boolean {
  return segments.some(g => g.stages.some(st => {
    const v = valueOf(st.words, RAW_VARIABLE)
    return v !== undefined && v !== '' && v !== '0'
  }))
}

/**
 * How many words a wrapper takes before the command it wraps, itself included, or 0 when the word is no
 * wrapper. A wrapper wraps only when a command follows its options, operands and variables; alone, or with
 * one of its `stops`, it is the command (`env` alone prints the environment).
 */
function wrapperLength(words: Token[], at: number): number {
  const wrapper = WRAPPERS.get(baseName(words[at]?.text ?? ''))
  if (wrapper === undefined) return 0
  const rest = words.slice(at + 1).map(w => w.text)
  const options = optionWords(rest, wrapper)
  if (options === undefined) return 0
  const taken = options + (wrapper.operands ?? 0)
  return rest.slice(taken).some(w => !isAssignment(w)) ? taken + 1 : 0
}

/** The stage's words after its variables and wrappers, and whether a wrapper forbids a flag. */
export function peel(words: Token[]): { words: Token[]; noFlags: boolean } {
  let at = 0
  let noFlags = false
  for (let guard = 0; guard < 16 && at < words.length; guard += 1) {
    const text = words[at]?.text ?? ''
    if (isAssignment(text)) { at += 1; continue }
    const n = wrapperLength(words, at)
    if (n === 0) break
    noFlags ||= NO_FLAG_WRAPPERS.has(baseName(text))
    at += n
  }
  return { words: words.slice(at), noFlags }
}

const nameOf = (st: Stage): string => (peel(st.words).words[0]?.text ?? '').split('/').pop() ?? ''

/** A `tail` that keeps following a file never ends; its output is not a producer's. */
const isCutter = (st: Stage): boolean =>
  CUTTERS.has(nameOf(st)) && !st.words.some(w => /^-[a-zA-Z]*[fF]/.test(w.text) || w.text === '--follow')

/**
 * The stage whose output a filter reads: the only one, a final `grep` or `rg` (its matches are what
 * the model reads), or a producer followed only by `cat`, `head` or `tail`.
 */
function stageOf(g: Segment): { stage: Stage; alone: boolean } | undefined {
  const [first, ...rest] = g.stages
  if (first === undefined) return undefined
  if (rest.length === 0) return { stage: first, alone: true }
  const last = rest[rest.length - 1] as Stage
  if (['grep', 'rg'].includes(nameOf(last))) return { stage: last, alone: false }
  return rest.every(isCutter) ? { stage: first, alone: false } : undefined
}

/** Quiet commands that print one line per path with `-v`; with it they are the output. */
const VERBOSE_WHEN_ASKED = new Set(['rm', 'mv', 'cp', 'ln'])

/** A quiet command, unless it is one of `VERBOSE_WHEN_ASKED` given `-v` (also in `-rv`) or `--verbose`. */
function isQuiet(st: Stage): boolean {
  const name = nameOf(st)
  if (!QUIET.has(name)) return false
  return !VERBOSE_WHEN_ASKED.has(name) || !asksVerbose(st.words.map(w => w.text))
}

/** The segments that print something: a chain of `cd x && cargo test` is `cargo test`'s output. */
const loud = (segments: Segment[]): Segment[] =>
  segments.filter(g => g.background || !g.stages.every(isQuiet))

/** Reads a command: raw, opaque, a chain of several commands, or the one command to filter. */
export function read(command: string): Reading {
  const { segments, opaque } = parse(command)
  if (asksRaw(segments)) return { kind: 'raw' }
  if (opaque) return { kind: 'opaque' }
  const printing = loud(segments)
  const only = printing.length === 1 ? printing[0] : undefined
  if (only === undefined || only.background) return { kind: 'mixed' }
  return readSegment(only, segments.length === 1)
}

/** Reads the one segment that prints: its stage, and whether a flag may be added to it. */
function readSegment(only: Segment, single: boolean): Reading {
  const picked = stageOf(only)
  if (picked === undefined) return { kind: 'mixed' }
  if (picked.stage.redirects.some(hidesStdout)) return { kind: 'opaque' }
  const { words, noFlags } = peel(picked.stage.words)
  if (words.length === 0) return { kind: 'mixed' }
  const canAddFlags = !noFlags && picked.alone && single && picked.stage.redirects.length === 0
  const leading = picked.stage.words.slice(0, picked.stage.words.length - words.length)
  const canAddEnv = canAddFlags && takesEnv(leading)
  const ownsExit = picked.alone && single
  return { kind: 'target', target: { words: words.map(w => w.text), tokens: words, canAddFlags, canAddEnv, ownsExit } }
}

/** Variables that choose the language a command prints in. */
const LOCALE_VARIABLE = /^(LC_[A-Z]+|LANG|LANGUAGE)=/

/** Whether the words before the command are only variables, none of them choosing its language. */
const takesEnv = (leading: Token[]): boolean =>
  leading.every(w => isAssignment(w.text) && !LOCALE_VARIABLE.test(w.text))

/**
 * The command with flags put right after the word at `after` (the subcommand), where they cannot land
 * behind a `--` or a pathspec. Every flag is one plain word, so it needs no quoting.
 */
export function withFlags(command: string, target: Target, after: number, flags: string[]): string {
  const token = target.tokens[after]
  if (token === undefined || flags.length === 0) return command
  return `${command.slice(0, token.end)} ${flags.join(' ')}${command.slice(token.end)}`
}

/**
 * The command with variables put right before its command word, after any the command already sets.
 * Each variable is one plain `NAME=value` word, so it needs no quoting.
 */
export function withEnv(command: string, target: Target, env: string[]): string {
  const token = target.tokens[0]
  if (token === undefined || env.length === 0) return command
  return `${command.slice(0, token.start)}${env.join(' ')} ${command.slice(token.start)}`
}
