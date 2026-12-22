/**
 * A unified diff with its bulk cut: file headers become the path with a `+added -removed` count, context
 * lines go except the three right before a change, and a hunk shows at most 100 changed lines, a diff
 * 500. The result reads as the change, not as a patch; `BASH_DIET_RAW=1` gives the patch.
 */

const MAX_HUNK_LINES = 100
const MAX_DIFF_LINES = 500
const LEADING_CONTEXT = 3

type Diff = {
  out: string[]
  file: string
  added: number
  removed: number
  inHunk: boolean
  hunkShown: number
  total: number
  skippedAdd: number
  skippedDel: number
  context: string[]
  elided: boolean
}

/** The path a `diff --git a/x b/y` header names: the new side, without its `b/`. */
function pathOf(header: string): string {
  const m = /^diff --(?:git|cc|combined) (?:"?a\/)?(.*?)"? "?b\/(.*?)"?$/.exec(header)
  if (m !== null) return m[2] === m[1] ? (m[2] ?? '') : `${m[1]} → ${m[2]}`
  return header.replace(/^diff --\S+ /, '')
}

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

/** Writes the note for changed lines a hunk left out, and the file's count when the file ends. */
function closeHunk(d: Diff): void {
  const parts = [d.skippedDel > 0 ? plural(d.skippedDel, 'deletion') : '', d.skippedAdd > 0 ? plural(d.skippedAdd, 'addition') : ''].filter(p => p !== '')
  if (parts.length > 0) {
    d.out.push(`  ... (${parts.join(', ')} left out)`)
    d.elided = true
  }
  d.skippedAdd = 0
  d.skippedDel = 0
  d.context = []
}

function closeFile(d: Diff): void {
  closeHunk(d)
  if (d.file !== '' && (d.added > 0 || d.removed > 0)) d.out.push(`  +${d.added} -${d.removed}`)
}

function openFile(d: Diff, header: string): void {
  closeFile(d)
  d.file = pathOf(header)
  d.out.push('', d.file)
  d.added = 0
  d.removed = 0
  d.inHunk = false
}

/** Header lines that repeat what the path line says, or name git's own objects. */
const META_NOISE = /^(index |--- |\+\+\+ |(dis)?similarity index |rename (from|to) |$)/

/** A line between a file header and its first hunk: a mode change or any other line git writes there stays. */
function fileMeta(d: Diff, line: string): void {
  if (META_NOISE.test(line)) return
  const kind = /^(new|deleted) file mode/.exec(line)?.[1]
  if (kind !== undefined) d.out.push(`  (${kind} file)`)
  else d.out.push(line.startsWith('Binary files') ? '  (binary)' : `  ${line}`)
}

function change(d: Diff, line: string): void {
  const isAdd = line.startsWith('+')
  if (isAdd) d.added += 1
  else d.removed += 1
  if (d.hunkShown >= MAX_HUNK_LINES || d.total >= MAX_DIFF_LINES) {
    if (isAdd) d.skippedAdd += 1
    else d.skippedDel += 1
    return
  }
  d.out.push(...d.context, line)
  d.total += d.context.length + 1
  d.hunkShown += 1
  d.context = []
}

/** A context line waits in a ring of three; it shows only when a change follows it. */
function context(d: Diff, line: string): void {
  d.context.push(line)
  if (d.context.length > LEADING_CONTEXT) d.context.shift()
}

/** `\ No newline at end of file` belongs to the line above it, so it shows when that line is a change shown. */
function noNewline(d: Diff, line: string): void {
  if (d.context.length === 0 && d.skippedAdd + d.skippedDel === 0) d.out.push(line)
}

function hunkLine(d: Diff, line: string): void {
  if (line.startsWith('\\')) return noNewline(d, line)
  if (line.startsWith('+') || line.startsWith('-')) return change(d, line)
  context(d, line)
}

/** A line outside every file, such as a warning on stderr or the next commit's header, stays as it is. */
function outside(d: Diff, line: string): void {
  if (d.inHunk) closeFile(d)
  d.inHunk = false
  d.file = ''
  d.out.push(line)
}

function step(d: Diff, line: string): void {
  if (line.startsWith('diff --')) return openFile(d, line)
  if (line.startsWith('@@')) {
    closeHunk(d)
    d.out.push(line)
    d.inHunk = true
    d.hunkShown = 0
    return
  }
  if (d.inHunk && /^([ +\\-]|$)/.test(line)) return hunkLine(d, line)
  if (d.inHunk || d.file === '') return outside(d, line)
  fileMeta(d, line)
}

/** The diff part of an output condensed; `elided` when a hunk or the diff hit its cap. */
export function compactDiff(lines: string[]): { lines: string[]; elided: boolean } {
  const d: Diff = { out: [], file: '', added: 0, removed: 0, inHunk: false, hunkShown: 0, total: 0, skippedAdd: 0, skippedDel: 0, context: [], elided: false }
  for (const line of lines) step(d, line)
  closeFile(d)
  while (d.out[0] === '') d.out.shift()
  return { lines: d.out, elided: d.elided }
}

/**
 * Whether a diff compares more than two sides (`diff --cc` of a merge): its lines carry one mark per side,
 * so a change can begin with a space, which `compactDiff` would read as context.
 */
export const isCombined = (lines: string[]): boolean => lines.some(l => /^diff --(cc|combined) /.test(l))

/** Splits an output at its first `diff --` header: what comes before (a commit header) and the diff. */
export function splitAtDiff(lines: string[]): { head: string[]; diff: string[] } {
  const at = lines.findIndex(l => l.startsWith('diff --'))
  return at < 0 ? { head: lines, diff: [] } : { head: lines.slice(0, at), diff: lines.slice(at) }
}
