import { BUILTIN_RULES } from './builtin-rules'
import { read, type Target } from './command'
import { applyRule, ruleFor, type Rule } from './dsl'
import type { Filter, FilterResult } from './filters/common'
import { cleanup, GENERIC } from './filters/generic'
import { filterFor } from './filters/index'
import { baseName, classify, type Classified } from './rules'

/** What to do with one Bash call: which filter reads its output, and the flags it asks for. */
export type Plan = {
  /** The family a gain record is counted under: `git status`, `cargo test`, or `other`. */
  family: string
  filter: Filter
  args: string[]
  flags: string[]
  /** The variables put in front of the command, as `NAME=value` words. */
  env: string[]
  target?: Target
  /** The index, in the target's words, of the word the flags follow. */
  nameEnd: number
}

const OTHER = (args: string[] = []): Plan => ({ family: 'other', filter: GENERIC, args, flags: [], env: [], nameEnd: -1 })

/**
 * Commands that print the lines of a file the model chose: their output is the file's own text, so even
 * the cleanup, which folds repeated and blank lines, would change what the model reads.
 */
const FILE_READERS = new Set(['cat', 'head', 'tail', 'awk', 'sed'])

/** Whether a command's words print a file's lines: `cat`, `head`, `tail`, `awk` or `sed`, by its base name. */
export const readsFile = (words: readonly string[]): boolean => FILE_READERS.has(baseName(words[0] ?? ''))

/**
 * The plan for a command: undefined for one that is left alone (raw, opaque, a file's lines), the generic
 * cleanup for a chain, else the first of: the person's rules, the command's own filter, a built-in rule,
 * the cleanup.
 */
export function planFor(command: string, rules: readonly Rule[] = []): Plan | undefined {
  const reading = read(command)
  if (reading.kind === 'raw' || reading.kind === 'opaque') return undefined
  if (reading.kind === 'mixed') return OTHER()
  return targetPlan(reading.target, rules)
}

/**
 * A filter of the mod's own whose empty text stands only for an empty output: where it left nothing, the
 * model reads the cleaned output instead, because a blank result says the command printed nothing. A rule
 * of the person's may leave nothing on purpose.
 */
const neverBlank = (run: Filter['run']): Filter['run'] => input => {
  const r = run(input)
  return r.text.trim() === '' ? cleanup(input.text) : r
}

/** A plan that runs a data rule; a rule asks for no flags and no variables. */
function rulePlan(rule: Rule, target: Target): Plan {
  return { family: `${rule.source} rule ${rule.name}`, filter: { run: input => applyRule(rule, input.text, input.exitCode) }, args: target.words.slice(1), flags: [], env: [], target, nameEnd: -1 }
}

/**
 * The plan for one command: the person's rule, none for a file's lines, its table's filter and flags, a
 * built-in rule, or the cleanup.
 */
function targetPlan(target: Target, rules: readonly Rule[]): Plan | undefined {
  const own = ruleFor(rules, target.words)
  if (own !== undefined) return rulePlan(own, target)
  if (readsFile(target.words)) return undefined
  const c = classify(target.words)
  const filter = c === undefined ? undefined : filterFor(c)
  if (c !== undefined && filter !== undefined) return tablePlan(c, filter, target)
  const builtin = ruleFor(BUILTIN_RULES, target.words)
  if (builtin === undefined) return { ...OTHER(target.words.slice(1)), target }
  const plan = rulePlan(builtin, target)
  return { ...plan, filter: { run: neverBlank(plan.filter.run) } }
}

/** A plan that runs a table's filter, with the flags and variables it asks for when the command may take them. */
function tablePlan(c: Classified, filter: Filter, target: Target): Plan {
  const flags = target.canAddFlags ? (filter.flags?.(c.args) ?? []) : []
  const env = target.canAddEnv ? (filter.env?.(c.args) ?? []) : []
  const family = c.sub === '' ? c.tool : `${c.tool} ${c.sub}`
  return { family, filter: { ...filter, run: neverBlank(input => filter.run({ ...input, sub: c.sub })) }, args: c.args, flags, env, target, nameEnd: c.nameEnd }
}

/**
 * The exit code a filter reads when the call's code is not the command's own (a pipe or a chain). Every
 * filter treats a code other than 0 as no proof of success, so none writes a line that claims one.
 */
export const UNKNOWN_EXIT = -1

/**
 * Runs a plan's filter; a filter that throws leaves the output to the generic cleanup. A command whose
 * exit code the call does not carry gets `UNKNOWN_EXIT`, so `ok`, `no issues` or `on_empty` stays out.
 */
export function runFilter(plan: Plan, text: string, exitCode: number, flagged: boolean): FilterResult {
  const ownCode = plan.target?.ownsExit === false ? UNKNOWN_EXIT : exitCode
  try {
    return plan.filter.run({ args: flagged ? [...plan.args, ...plan.flags] : plan.args, text, exitCode: ownCode })
  } catch {
    // A filter that cannot read this output: the cleanup still drops escapes and repeats.
    return GENERIC.run({ args: plan.args, text, exitCode: ownCode })
  }
}

/** The least a filter must save for its text to replace the output: a share of it, and characters. */
export const MIN_SAVED_SHARE = 0.05
export const MIN_SAVED_CHARS = 40

/**
 * Whether the filtered text replaces the output: only when it saves at least `MIN_SAVED_SHARE` of the
 * output and `MIN_SAVED_CHARS` characters, trailing whitespace left out, because a smaller saving only
 * changes what the model reads and counts a shrink nobody gains from. Flags that changed the command's
 * format always replace it, because then the raw output is a format the model did not ask for.
 */
export function replaces(raw: string, filtered: string, flagged: boolean): boolean {
  const before = raw.trimEnd().length
  const saved = before - filtered.trimEnd().length
  return flagged || (saved >= MIN_SAVED_CHARS && saved >= before * MIN_SAVED_SHARE)
}

/** A failed call's error text split into its exit code and output: `Exit code 3\n...`; else undefined. */
export function failureOf(text: string): { exitCode: number; output: string } | undefined {
  const m = /^Exit code (\d+)\n?/.exec(text)
  return m === null ? undefined : { exitCode: Number(m[1]), output: text.slice(m[0].length) }
}

/**
 * Whether a failed call's error text is a run the person stopped: Claude Code puts its interrupt line
 * right under the `Exit code N` header. A failed command whose own first output line is that exact text
 * reads as stopped too and comes back as printed; one that prints it on a later line is still filtered.
 */
export function isStopped(text: string): boolean {
  return /^Exit code \d+\n\[Request interrupted by user for tool use\](\n|$)/.test(text)
}

/** Whether a failed `$` call was cut by the person's Escape: the engine ends its message with `: aborted`. */
export function isAborted(message: string): boolean {
  return /: aborted$/.test(message)
}

/** Thrown by a write the person's Escape cut after the command ended: the call is then left as it came. */
export class StoppedCall extends Error {}

/** The path of the full output the engine kept when a result was too large, from its model text. */
export function persistedPathOf(text: string): string | undefined {
  return /<persisted-output>[\s\S]*?Full output saved to: (\S+)/.exec(text)?.[1]
}

/** The full output the model would have read: stdout, then stderr on its own line when there is any. */
export function joined(stdout: string, stderr: string): string {
  if (stderr === '') return stdout
  return stdout === '' ? stderr : `${stdout.replace(/\n$/, '')}\n${stderr}`
}
