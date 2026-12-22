import { anyLonger, CAP_INVENTORY, CAP_LIST, CAP_WARNINGS, capped, collapseBlanks, cutLine, hasArg, linesOf, orOk, whole, type FilterResult, type FilterTable } from './common'
import { cleanup } from './generic'
import { compactDiff, isCombined, splitAtDiff } from './diff'

/**
 * The long status options that pick a format, and whether that format is git's own compact or machine one,
 * which the filter leaves alone. git takes any prefix of a name that names one option.
 */
const STATUS_FORMATS: [name: string, isOwn: boolean][] = [
  ['short', true], ['porcelain', true], ['null', true], ['long', false], ['no-short', false], ['no-porcelain', false],
]

/**
 * The format one status argument picks: own, long, or none. A bundle of short options picks git's own format
 * when it holds `s` or `z`; no `-u` mode git takes has either letter.
 */
function statusFormatOf(arg: string): boolean | undefined {
  if (arg.startsWith('--')) {
    const name = arg.slice(2).split('=')[0] ?? ''
    return STATUS_FORMATS.find(([n]) => n.startsWith(name))?.[1]
  }
  return /^-[a-zA-Z]*[sz]/.test(arg) ? true : undefined
}

/** Whether git status prints a format of its own: the last format option before `--` decides, as in git. */
function isOwnStatusFormat(args: string[]): boolean {
  let own = false
  for (const arg of args) {
    if (arg === '--') break
    own = statusFormatOf(arg) ?? own
  }
  return own
}
const DIFF_OWN_FORMAT = ['--stat', '--numstat', '--shortstat', '--name-only', '--name-status', '--summary', '--word-diff', '--color-words', '--raw', '--check', '--dirstat', '--compact-summary', '--binary', '-z', '--quiet', '--exit-code', '--no-patch', '-s']
const LOG_OWN_FORMAT = ['--oneline', '--pretty', '--format', '--graph', '-p', '--patch', '-u', '--stat', '--numstat', '--shortstat', '--name-only', '--name-status', '--raw', '-z']
const LOG_LIMIT = ['-n', '--max-count', '--since', '--after', '--until', '--before', '--author', '--grep', '-S', '-G', '-L', '--reverse']

/** How many commits a bare `git log` shows. */
export const LOG_DEFAULT = 10

// ---------------------------------------------------------------------------------------------- status

const SECTIONS: Record<string, string> = {
  'Changes to be committed:': 'staged:',
  'Changes not staged for commit:': 'unstaged:',
  'Untracked files:': 'untracked:',
  'Unmerged paths:': 'conflicts:',
  'Ignored files:': 'ignored:',
}

const ENTRY_KINDS: Record<string, string> = {
  'modified': 'M', 'new file': 'A', 'deleted': 'D', 'renamed': 'R', 'copied': 'C', 'typechange': 'T',
  'both modified': 'UU', 'both added': 'AA', 'both deleted': 'DD', 'added by us': 'AU', 'added by them': 'UA',
  'deleted by us': 'DU', 'deleted by them': 'UD',
}

/** In-progress states, as git words them above the file lists, and the short form kept. */
const STATES: [RegExp, string][] = [
  [/All conflicts fixed but you are still merging/, 'merge in progress, no conflicts'],
  [/You have unmerged paths/, 'merge in progress, unresolved conflicts'],
  [/currently cherry-picking/, 'cherry-pick in progress'],
  [/currently reverting/, 'revert in progress'],
  [/currently bisecting/, 'bisect in progress'],
  [/middle of an am session/, 'am session in progress'],
  [/in a sparse checkout/, 'sparse checkout enabled'],
  [/rebase in progress|currently (rebasing|editing|splitting)|^(Last command done|Next commands? to do|No commands remaining)/, 'rebase in progress'],
]

/** A hint git prints to a terminal user: `(use "git add <file>..." to update ...)`. */
const isHint = (t: string): boolean => /^\((use|create\/copy|fix conflicts|all conflicts|commit or discard)\b/.test(t) || /^no changes added to commit/.test(t) || /^nothing added to commit/.test(t)

/** `Your branch is ahead of 'origin/main' by 2 commits.` as `ahead 2`, and the other three wordings. */
function tracking(t: string): string | undefined {
  const ahead = /is ahead of '(.+)' by (\d+)/.exec(t)
  if (ahead !== null) return `ahead ${ahead[2]}`
  const behind = /is behind '(.+)' by (\d+)/.exec(t)
  if (behind !== null) return `behind ${behind[2]}`
  const diverged = /have (\d+) and (\d+) different commits/.exec(t)
  if (diverged !== null) return `ahead ${diverged[1]}, behind ${diverged[2]}`
  return /is up to date with/.test(t) ? '' : undefined
}

/**
 * A long-format status as read so far. `open` is whether the last section still takes file lines; `clean`
 * is whether git said there is nothing to commit; `lost` is whether a file line had no section to go to,
 * which happens with another language or with `status.short` set in the git config.
 */
type Status = {
  head: string
  track: string
  states: string[]
  sections: { name: string; items: string[] }[]
  other: string[]
  open: boolean
  clean: boolean
  lost: boolean
}

function entry(t: string): string {
  const m = /^([a-z ]+):\s+(.*)$/.exec(t)
  const kind = m === null ? undefined : ENTRY_KINDS[m[1] ?? '']
  return kind === undefined ? t : `${kind} ${m?.[2] ?? ''}`
}

/** A line above the file lists: the branch, a detached HEAD, the tracking state or an operation in progress. */
function headerLine(s: Status, t: string): boolean {
  const head = /^On branch (.+)$/.exec(t)?.[1] ?? (t.startsWith('HEAD detached') ? t : undefined)
  if (head !== undefined) s.head = head
  const track = tracking(t)
  if (track !== undefined) s.track = track
  const state = STATES.find(([re]) => re.test(t))?.[1]
  if (state !== undefined && !s.states.includes(state)) s.states.push(state)
  return [head, track, state].some(v => v !== undefined)
}

/** One line of a long-format status into its part of the summary. */
function statusLine(s: Status, raw: string): void {
  const t = raw.trim()
  if (t === '' || isHint(t) || headerLine(s, t)) return
  if (SECTIONS[t] !== undefined) { s.sections.push({ name: SECTIONS[t] ?? t, items: [] }); s.open = true; return }
  if (/^\s/.test(raw)) { indentedLine(s, t); return }
  // A heading this table does not know (a submodule summary, another language) takes the lines below it.
  s.open = false
  if (/^nothing to commit/.test(t)) s.clean = true
  else if (!/^(Your branch|and have|\(use)/.test(t)) s.other.push(t)
}

/**
 * An indented line: a file of the open section, or, above every section, a rebase todo entry, which the
 * state line already names. Any other indented line belongs to nothing the filter read.
 */
function indentedLine(s: Status, t: string): void {
  const section = s.open ? s.sections[s.sections.length - 1] : undefined
  if (section !== undefined) section.items.push(entry(t))
  else if (s.states.length === 0) s.lost = true
}

/** The long-format summary; a status with a file line it could not place is left whole to the cleanup. */
function statusFilter(text: string): FilterResult {
  const s: Status = { head: '', track: '', states: [], sections: [], other: [], open: false, clean: false, lost: false }
  for (const line of linesOf(text)) statusLine(s, line)
  if (s.lost) return cleanup(text)
  const top = s.head === '' ? [] : [`* ${s.head}${s.track === '' ? '' : ` [${s.track}]`}`]
  const out = [...s.states, ...top]
  let elided = false
  for (const sec of s.sections) {
    const c = capped(sec.items.map(i => `  ${i}`), CAP_INVENTORY)
    out.push(sec.name, ...c.lines)
    elided ||= c.elided
  }
  if (s.sections.length === 0 && s.clean) out.push('clean, nothing to commit')
  return { text: [...out, ...s.other].join('\n'), elided }
}

function status(input: { args: string[]; text: string }): FilterResult {
  return isOwnStatusFormat(input.args) ? cleanup(input.text) : statusFilter(input.text)
}

// ------------------------------------------------------------------------------------------ diff, show

/** A diff condensed, with every line before it; an output with no two-sided diff in it is left to the cleanup. */
function diff(input: { args: string[]; text: string }): FilterResult {
  const { head, diff: body } = splitAtDiff(linesOf(input.text))
  if (hasArg(input.args, ...DIFF_OWN_FORMAT) || body.length === 0 || isCombined(body)) return cleanup(input.text)
  const d = compactDiff(body)
  return { text: [...head, ...d.lines].join('\n'), elided: d.elided }
}

/**
 * A commit as `git show` prints it: the header lines kept, the message's blank lines folded, the diff
 * condensed. `git show <rev>:<file>` prints a file's own lines, which stay as they are.
 */
function show(input: { args: string[]; text: string }): FilterResult {
  if (hasArg(input.args, ...DIFF_OWN_FORMAT, '--oneline', '--pretty', '--format')) return cleanup(input.text)
  const { head, diff: body } = splitAtDiff(linesOf(input.text))
  if (!/^(commit|tag) /.test(head[0] ?? '')) return { text: input.text, elided: false }
  if (isCombined(body)) return cleanup(input.text)
  const d = compactDiff(body)
  const top = collapseBlanks(head.map(l => cutLine(l, SHOW_LINE)))
  return { text: [...top, ...d.lines].join('\n').trim(), elided: d.elided || anyLonger(head, SHOW_LINE) }
}

// ------------------------------------------------------------------------------------------------- log

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `Thu Sep 25 14:00:00 2026 +0300` as `2026-09-25`; anything else as it is. */
function shortDate(date: string): string {
  const m = /^\w{3} (\w{3}) (\d{1,2}) [\d:]+ (\d{4})/.exec(date.trim())
  if (m === null) return date.trim()
  const month = MONTHS.indexOf(m[1] ?? '') + 1
  return `${m[3]}-${String(month).padStart(2, '0')}-${(m[2] ?? '').padStart(2, '0')}`
}

/** A commit as read so far; `lost` is whether it held a line its short form does not show (`Merge:`, a note). */
type Commit = { hash: string; refs: string; author: string; date: string; message: string[]; lost: boolean }

const TRAILER = /^(Signed-off-by|Co-authored-by|Reviewed-by|Acked-by|Change-Id):/i

/** How long a commit's line, a body or own-format line and a `show` header line may be, and how many body lines show. */
const LOG_HEAD = 160
const LOG_LINE = 120
const SHOW_LINE = 200
const LOG_BODY = 3

/**
 * A commit of the default format as `hash subject (date) <author>` and up to three body lines; `cut` when a
 * line was cut short or lines were left out.
 */
function commitLines(c: Commit): { lines: string[]; cut: boolean } {
  const lost = c.lost || c.message.some(l => TRAILER.test(l))
  const [subject = '', ...body] = c.message.filter(l => l !== '' && !TRAILER.test(l))
  const refs = c.refs === '' ? '' : ` ${c.refs}`
  const head = `${c.hash.slice(0, 7)}${refs} ${subject} (${shortDate(c.date)}) <${c.author}>`
  const kept = body.slice(0, LOG_BODY)
  const lines = [cutLine(head, LOG_HEAD), ...kept.map(l => `  ${cutLine(l, LOG_LINE)}`)]
  const cut = lost || head.length > LOG_HEAD || body.length > LOG_BODY || anyLonger(kept, LOG_LINE)
  return { lines: body.length > LOG_BODY ? [...lines, `  [+${body.length - LOG_BODY} lines]`] : lines, cut }
}

function logLine(commits: Commit[], line: string): void {
  const start = /^commit ([0-9a-f]{7,40})(?: \((.*)\))?/.exec(line)
  if (start !== null) { commits.push({ hash: start[1] ?? '', refs: start[2] === undefined ? '' : `(${start[2]})`, author: '', date: '', message: [], lost: false }); return }
  const c = commits[commits.length - 1]
  if (c === undefined) return
  const author = /^Author:\s+(.*?)(?: <.*>)?$/.exec(line)
  if (author !== null) { c.author = author[1] ?? ''; return }
  if (line.startsWith('Date:')) { c.date = line.slice(5); return }
  if (line.startsWith('    ') || line === '') c.message.push(line.trim())
  else c.lost = true
}

/** A log as one line per commit. `-L`, `-U3` or a config option can print each commit's diff too, which then stays. */
function log(input: { args: string[]; text: string }): FilterResult {
  const lines = linesOf(input.text)
  if (hasArg(input.args, ...LOG_OWN_FORMAT) || lines.some(l => l.startsWith('diff --'))) return { text: lines.map(l => cutLine(l, LOG_LINE)).join('\n'), elided: anyLonger(lines, LOG_LINE) }
  const commits: Commit[] = []
  for (const line of lines) logLine(commits, line)
  if (commits.length === 0) return cleanup(input.text)
  const each = commits.map(commitLines)
  const out = each.flatMap(c => c.lines)
  const limited = input.args.includes(`-${LOG_DEFAULT}`) && commits.length === LOG_DEFAULT
  return { text: (limited ? [...out, `(the ${LOG_DEFAULT} newest commits; pass -n <count> for more)`] : out).join('\n'), elided: each.some(c => c.cut) }
}

/** The limit a bare `git log` gets, unless the arguments already bound it or pick their own format. */
function logFlags(args: string[]): string[] | undefined {
  if (hasArg(args, ...LOG_OWN_FORMAT, ...LOG_LIMIT)) return undefined
  if (args.some(a => /^-\d+$/.test(a) || a.includes('..'))) return undefined
  return [`-${LOG_DEFAULT}`]
}

// ------------------------------------------------------------------------------ remote and write ops

/** Progress lines git prints while it talks to a remote. */
const PROGRESS = /^(remote: )?(Enumerating|Counting|Compressing|Writing|Receiving|Resolving|Unpacking|Delta compression|Total|Finding sources)\b|^remote:\s*$|^remote: (Counting|Compressing|Total|Enumerating)/

/** `   a1b2..c3d4  main -> main` as `main (a1b2..c3d4)`. */
const REF_UPDATE = /^\s*(?:[+*=!-]\s*)?([\da-f]+\.\.\.?[\da-f]+|\[new (?:branch|tag)\]|\[deleted\])\s+(\S+)\s+->\s+(\S+)/

function refLine(line: string): string | undefined {
  const m = REF_UPDATE.exec(line)
  return m === null ? undefined : `${m[3]} (${m[1]})`
}

function remoteOp(verb: string) {
  return (input: { text: string; exitCode: number }): FilterResult => {
    const kept: string[] = []
    const refs: string[] = []
    for (const line of linesOf(input.text)) {
      if (PROGRESS.test(line) || /^(To|From) /.test(line)) continue
      const ref = refLine(line)
      if (ref !== undefined) refs.push(ref)
      else if (line.trim() !== '') kept.push(line)
    }
    if (input.exitCode !== 0) return whole([...kept, ...refs])
    const up = kept.some(l => /Everything up-to-date|Already up to date/.test(l))
    const head = refs.length > 0 ? [`ok ${verb} ${refs.join(', ')}`] : up ? [`ok ${verb} (up to date)`] : []
    return whole([...head, ...kept.filter(l => !/Everything up-to-date|Already up to date/.test(l))])
  }
}

/** A row that names one changed file: its stat bar, or the mode it was created or deleted with. */
const isFileRow = (line: string): boolean => /^\s.*\|\s+(\d+|Bin)/.test(line) || /^\s*(create|delete) mode /.test(line)

/** A pull: the ref move, then `N files changed, +a -r` instead of the row of each file, which the full output keeps. */
function pull(input: { text: string; exitCode: number }): FilterResult {
  const all = linesOf(input.text).filter(l => !PROGRESS.test(l) && !/^From /.test(l) && !/^\s*\*\s+branch\s/.test(l))
  const lines = all.filter(l => refLine(l) === undefined)
  if (input.exitCode !== 0) return whole(all)
  const stat = lines.find(l => /\d files? changed/.test(l))
  const moved = lines.find(l => /^Updating [0-9a-f]+\.\.[0-9a-f]+/.test(l))
  const range = moved?.replace('Updating ', '').trim()
  // The move of the pulled branch is on git's own `Updating` line; every other ref is left out.
  const refsLeft = all.some(l => refLine(l) !== undefined && (range === undefined || !l.includes(range)))
  if (lines.some(l => /Already up to date/.test(l))) return { text: 'ok pull (up to date)', elided: refsLeft }
  const rest = lines.filter(l => !isFileRow(l) && l !== stat && l !== moved && l.trim() !== 'Fast-forward')
  const summary = stat === undefined ? 'ok pull' : `ok pull ${stat.trim()}`
  return { text: [range === undefined ? summary : `${summary} (${range})`, ...rest].join('\n'), elided: refsLeft || lines.some(isFileRow) }
}

/** `[main a1b2c3d4] message` and its stat as `ok a1b2c3d main: message` and the one stat line. */
function commit(input: { text: string; exitCode: number }): FilterResult {
  const lines = linesOf(input.text)
  const at = lines.findIndex(l => /^\[.+ [0-9a-f]{7,}\] /.test(l))
  if (input.exitCode !== 0 || at < 0) return cleanup(input.text)
  const m = /^\[(.+?)(?: \(root-commit\))? ([0-9a-f]{7,})\] (.*)$/.exec(lines[at] ?? '')
  const stat = lines.slice(at).find(l => /\d files? changed/.test(l))
  const before = lines.slice(0, at).filter(l => l.trim() !== '')
  const head = m === null ? lines[at] ?? '' : `ok ${(m[2] ?? '').slice(0, 7)} ${m[1]}: ${m[3]}`
  const left = lines.slice(at + 1).some(l => l !== stat && l.trim() !== '')
  return { text: [...before, head, ...(stat === undefined ? [] : [`  ${stat.trim()}`])].join('\n'), elided: left }
}

/** A branch list: the current branch, local ones, and remote-only branches capped. A list that marks none (`-r`) stays. */
function branch(input: { args: string[]; text: string }): FilterResult {
  if (input.args.some(a => !a.startsWith('-')) || hasArg(input.args, '-v', '-vv', '--format', '--contains', '--merged', '--no-merged', '--show-current')) return cleanup(input.text)
  let current = ''
  const local: string[] = []
  const remote = new Set<string>()
  for (const raw of linesOf(input.text)) {
    const t = raw.trim()
    if (t.startsWith('* ')) current = t.slice(2)
    else if (t.startsWith('remotes/')) { const b = t.replace(/^remotes\/[^/]+\//, ''); if (!b.startsWith('HEAD ')) remote.add(b) }
    else if (t !== '') local.push(t)
  }
  if (current === '') return cleanup(input.text)
  const only = [...remote].filter(r => r !== current && !local.includes(r))
  const c = capped(only.map(r => `    ${r}`), CAP_WARNINGS)
  const tail = only.length === 0 ? [] : [`  remote-only (${only.length}):`, ...c.lines]
  return { text: [`* ${current}`, ...local.map(b => `  ${b}`), ...tail].join('\n'), elided: c.elided }
}

/** `stash@{0}: WIP on main: a1b2c3d message` as `stash@{0}: main: message`. */
function stash(input: { args: string[]; text: string; exitCode: number }): FilterResult {
  const sub = input.args.find(a => !a.startsWith('-')) ?? 'push'
  if (sub === 'show') return diff({ args: input.args, text: input.text })
  if (sub !== 'list') return checkout(input)
  const rows = linesOf(input.text).map(l => l.replace(/: (?:WIP on|On) ([^:]+): [0-9a-f]{7,} /, ': $1: '))
  const c = capped(rows, CAP_LIST)
  return { text: c.lines.join('\n'), elided: c.elided }
}

/** Status noise after a switch or a restore; the one line of what happened stays. */
function checkout(input: { text: string; exitCode: number }): FilterResult {
  if (input.exitCode !== 0) return cleanup(input.text)
  const lines = linesOf(input.text).filter(l => !isHint(l.trim()) && !/^Your branch is up to date/.test(l) && !/^\s*$/.test(l))
  return whole([orOk(lines, 'ok')])
}

// ------------------------------------------------------------------------------------------ tag, remote

/** `git tag` options that write or check a tag instead of listing. */
const TAG_WRITE = ['-a', '--annotate', '-s', '--sign', '-u', '--local-user', '-m', '--message', '-F', '--file', '-d', '--delete', '-f', '--force', '-v', '--verify']

/** `git tag` options that list, some with a value of their own (`--contains v1`). */
const TAG_LIST = ['-l', '--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort']

/** How many tags each end of a long list keeps. */
const TAG_ENDS = 10

/**
 * A tag list as both ends and a count: git sorts tags by name unless `--sort` says otherwise, so the
 * newest can stand at either end.
 */
function tag(input: { args: string[]; text: string }): FilterResult {
  const names = input.args.some(a => !a.startsWith('-'))
  if (hasArg(input.args, ...TAG_WRITE) || (names && !hasArg(input.args, ...TAG_LIST))) return cleanup(input.text)
  const rows = linesOf(input.text).filter(l => l.trim() !== '')
  if (rows.length <= TAG_ENDS * 2) return whole(rows)
  const between = `… +${rows.length - TAG_ENDS * 2} tags`
  return { text: [...rows.slice(0, TAG_ENDS), between, ...rows.slice(-TAG_ENDS), `${rows.length} tags`].join('\n'), elided: true }
}

/** One `git remote -v` row: `origin<TAB>https://x (fetch)`. */
const REMOTE_ROW = /^(\S+)\s+(\S+) \((fetch|push)\)$/

/** A remote's lines: one when it fetches and pushes to the same URL, else both with their role. */
function remoteLines(name: string, urls: Map<string, string>): string[] {
  const fetch = urls.get('fetch')
  const push = urls.get('push')
  if (fetch === push) return [`${name}  ${fetch ?? ''}`]
  return [...(fetch === undefined ? [] : [`${name}  ${fetch} (fetch)`]), ...(push === undefined ? [] : [`${name}  ${push} (push)`])]
}

/** `git remote -v`: the fetch and push rows of a remote as one line when they name the same URL. */
function remote(input: { args: string[]; text: string }): FilterResult {
  if (!hasArg(input.args, '-v', '--verbose') || input.args.some(a => !a.startsWith('-'))) return cleanup(input.text)
  const rows = linesOf(input.text).filter(l => l.trim() !== '').map(l => REMOTE_ROW.exec(l))
  if (rows.some(m => m === null)) return cleanup(input.text)
  const remotes = new Map<string, Map<string, string>>()
  for (const m of rows as RegExpExecArray[]) {
    const urls = remotes.get(m[1] ?? '') ?? new Map<string, string>()
    remotes.set(m[1] ?? '', urls.set(m[3] ?? '', m[2] ?? ''))
  }
  return whole([...remotes].flatMap(([name, urls]) => remoteLines(name, urls)))
}

export const GIT: FilterTable = {
  // The long format is read by git's English lines; a format of its own reads the same in every language.
  'git status': { run: status, env: args => (isOwnStatusFormat(args) ? undefined : ['LC_ALL=C']) },
  'git diff': { run: diff },
  'git show': { run: show },
  'git log': { run: log, flags: logFlags },
  'git push': { run: remoteOp('push') },
  'git fetch': { run: remoteOp('fetch') },
  'git pull': { run: pull },
  'git commit': { run: commit },
  'git branch': { run: branch },
  'git stash': { run: stash },
  'git checkout': { run: checkout },
  'git switch': { run: checkout },
  'git restore': { run: checkout },
  'git add': { run: ({ text }) => cleanup(text) },
  'git worktree': { run: ({ text }) => cleanup(text) },
  'git tag': { run: tag },
  'git remote': { run: remote },
  'yadm status': { run: status },
  'yadm diff': { run: diff },
  'yadm log': { run: log, flags: logFlags },
}
