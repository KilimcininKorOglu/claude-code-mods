/**
 * What session-watch reads and how it draws it: the token totals it adds up, the git status it parses,
 * and the sidebar and status lines. Nothing here reads the engine or the clock.
 */

/** The tokens of every turn so far, by kind. `thinking` is a part of `output`, read from the transcripts alone. */
export type Split = { input: number; output: number; cacheRead: number; cacheWrite: number; thinking: number }

export const NO_SPLIT: Split = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 }

/**
 * The token counts one turn carries, as `turn.complete` names them. A transcript line also carries
 * `output_tokens_details.thinking_tokens`, which no hook's usage holds.
 */
export type Usage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  output_tokens_details?: { thinking_tokens?: unknown } | null
}

/**
 * An engine failure's text without the error class and the mod's name the engine puts in front of it,
 * which the engine already prints in front of every line the mod logs.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^session-watch: /, '')
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** A count read from a usage record, which a transcript line makes untrusted; another value reads as 0. */
const countOf = (v: unknown): number => (isCount(v) ? v : 0)

/** A split with one more turn's tokens added. */
export function addSplit(split: Split, usage: Usage | undefined): Split {
  if (usage === undefined) return split
  return {
    input: split.input + countOf(usage.input_tokens),
    output: split.output + countOf(usage.output_tokens),
    cacheRead: split.cacheRead + countOf(usage.cache_read_input_tokens),
    cacheWrite: split.cacheWrite + countOf(usage.cache_creation_input_tokens),
    thinking: split.thinking + thinkingIn(usage),
  }
}

/** The thinking tokens a usage record names; 0 where it names none, as every hook's usage does. */
export function thinkingIn(usage: Usage): number {
  return countOf(usage.output_tokens_details?.thinking_tokens)
}

/**
 * The usage a model call's or a compaction's result carries, or undefined where it made no request (a
 * fork with nothing to fork, a skipped compaction, a compaction a hook answered).
 */
export function usageOf(result: unknown): Usage | undefined {
  const usage = typeof result === 'object' && result !== null ? (result as { usage?: unknown }).usage : undefined
  return typeof usage === 'object' && usage !== null ? (usage as Usage) : undefined
}

/** The value an op event's result carries (`{ value }`), or undefined for a `{ deny }`. */
export function valueOf(result: unknown): unknown {
  return typeof result === 'object' && result !== null ? (result as { value?: unknown }).value : undefined
}

/** Two splits added. */
export function sumSplits(a: Split, b: Split): Split {
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, thinking: a.thinking + b.thinking }
}

const totalOf = (s: Split): number => s.input + s.output + s.cacheRead + s.cacheWrite

/** A token count as `830`, `245k`, `1.2M` or `3.1B`. */
export function fmtTok(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
}

/**
 * A transcript read piece by piece: the usage of each model response, by message id. The engine writes
 * one line per content block of a response, each with the response's usage, so a response counts once;
 * its last line wins, because a streamed response's earlier lines can carry a smaller output count.
 */
export type UsageScanner = { rest: string; byId: Map<string, Usage>; noId: Split; since: number }

/** A scanner that leaves out the rows written before `since`: a fork's transcript starts with its parent's rows. */
export const usageScannerOf = (since = 0): UsageScanner => ({ rest: '', byId: new Map(), noId: NO_SPLIT, since })

type UsageRow = { type?: unknown; timestamp?: unknown; forkedFrom?: unknown; message?: { id?: unknown; usage?: unknown } }

/** The row a line holds, or undefined for a line that is not JSON (a line cut at the snapshot's end). */
function rowOf(line: string): UsageRow | undefined {
  try {
    return JSON.parse(line) as UsageRow
  } catch {
    return undefined
  }
}

/** Whether a row is a response of this conversation; a branch marks the rows it copied from its parent. */
const isOwnResponse = (row: UsageRow | undefined): row is UsageRow => row?.type === 'assistant' && row.forkedFrom === undefined

/** A model response's id, usage and time, from a transcript line that is no branch's copy of its parent's, or undefined for a line of another kind. */
function responseOf(line: string): { id: unknown; usage: Usage; at: number } | undefined {
  // Parsing every row of a long transcript costs more than it needs: only a response's own row counts.
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return undefined
  const row = rowOf(line)
  const usage = row?.message?.usage
  if (!isOwnResponse(row) || typeof usage !== 'object' || usage === null) return undefined
  return { id: row.message?.id, usage: usage as Usage, at: Date.parse(String(row.timestamp)) }
}

function takeUsageLine(s: UsageScanner, line: string): void {
  const r = responseOf(line)
  if (r === undefined || r.at < s.since) return
  if (typeof r.id === 'string') s.byId.set(r.id, r.usage)
  else s.noId = addSplit(s.noId, r.usage)
}

/** Reads the next piece of a transcript; a line cut between pieces waits for the rest. */
export function scanUsage(s: UsageScanner, text: string): void {
  const lines = (s.rest + text).split('\n')
  s.rest = lines.pop() ?? ''
  for (const line of lines) takeUsageLine(s, line)
}

/** Reads what is left after a file's last piece, so the next file starts on a line of its own. */
export function endFile(s: UsageScanner): void {
  if (s.rest.trim() !== '') takeUsageLine(s, s.rest)
  s.rest = ''
}

/** The totals of every transcript read so far. */
export function usageTotal(s: UsageScanner): Split {
  endFile(s)
  return [...s.byId.values()].reduce(addSplit, s.noId)
}

/** The thinking tokens of every response a scanner has read, each response once. */
export function thinkingOf(s: UsageScanner): number {
  return [...s.byId.values()].reduce((a, u) => a + thinkingIn(u), s.noId.thinking)
}

/** A stored split with its five counts, copied so a stored value carries no other field into the totals. */
function splitOf(v: unknown): Split | undefined {
  const s = v as Partial<Split> | null
  if (typeof s !== 'object' || s === null) return undefined
  const { input, output, cacheRead, cacheWrite, thinking } = s
  const counts = [input, output, cacheRead, cacheWrite, thinking]
  if (!counts.every(isCount)) return undefined
  return { input: input as number, output: output as number, cacheRead: cacheRead as number, cacheWrite: cacheWrite as number, thinking: thinking as number }
}

/** How many sessions' totals the store keeps, so the file does not grow with every session. */
const KEPT_SESSIONS = 20

/** The totals the store keeps, by session id; a value of another shape reads as none. */
export function storedSplits(value: unknown): Record<string, Split> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).flatMap(([id, s]) => {
    const split = splitOf(s)
    return split === undefined ? [] : [[id, split]]
  }))
}

/** The stored totals with this session's written last, the oldest dropped past the kept number. */
export function withSplit(stored: Record<string, Split>, sid: string, split: Split): Record<string, Split> {
  const others = Object.entries(stored).filter(([id]) => id !== sid)
  return Object.fromEntries([...others, [sid, split] as const].slice(-KEPT_SESSIONS))
}

/** The working tree as `git status --porcelain=v2 --branch` reports it. */
export type Tree = {
  kind: 'repo'
  /** The branch, or `detached at <sha>`. */
  head: string
  /** Commits ahead of and behind the upstream, or undefined when the branch has none. */
  ab?: { ahead: number; behind: number }
  staged: number
  modified: number
  untracked: number
  conflicted: number
}

/** The git state: a tree, no repository, or why git did not answer. */
export type GitState = Tree | { kind: 'none' } | { kind: 'error'; message: string }

const EMPTY_TREE: Tree = { kind: 'repo', head: '', staged: 0, modified: 0, untracked: 0, conflicted: 0 }

/** One header line (`# branch.head main`) read into the tree. */
function readHeader(tree: Tree, line: string, oid: string): Tree {
  const [, key = '', ...rest] = line.split(' ')
  const value = rest.join(' ')
  if (key === 'branch.head') return { ...tree, head: value === '(detached)' ? `detached at ${oid.slice(0, 7)}` : value }
  const ab = /^\+(\d+) -(\d+)$/.exec(value)
  return key === 'branch.ab' && ab !== null ? { ...tree, ab: { ahead: Number(ab[1]), behind: Number(ab[2]) } } : tree
}

/** One entry line (`1 .M ...`, `? path`) counted into the tree. */
function readEntry(tree: Tree, line: string): Tree {
  if (line.startsWith('? ')) return { ...tree, untracked: tree.untracked + 1 }
  if (line.startsWith('u ')) return { ...tree, conflicted: tree.conflicted + 1 }
  if (!line.startsWith('1 ') && !line.startsWith('2 ')) return tree
  const [x = '.', y = '.'] = line.slice(2, 4)
  return { ...tree, staged: tree.staged + (x === '.' ? 0 : 1), modified: tree.modified + (y === '.' ? 0 : 1) }
}

/** The tree `git status --porcelain=v2 --branch` printed. */
export function parseStatus(stdout: string): Tree {
  const lines = stdout.split('\n').filter(l => l !== '')
  const oid = lines.find(l => l.startsWith('# branch.oid '))?.slice('# branch.oid '.length) ?? ''
  return lines.reduce((tree, line) => (line.startsWith('# ') ? readHeader(tree, line, oid) : readEntry(tree, line)), EMPTY_TREE)
}

/** The git state of a git run that failed: no repository here, or git's own first line. */
export function failedGit(stderr: string): GitState {
  if (/not a git repository/i.test(stderr)) return { kind: 'none' }
  return { kind: 'error', message: stderr.split('\n').find(l => l.trim() !== '')?.trim() ?? 'git failed' }
}

const isDirty = (t: Tree): boolean => t.staged + t.modified + t.untracked + t.conflicted > 0

/** The effort setting of the main loop's last request: a level, a budget, none for a model without one, or not read yet. */
export type Effort = string | number | null | undefined

/** A level or a budget as settings or a transcript line spell it, or undefined for anything else. */
function effortValue(v: unknown): string | number | undefined {
  return (typeof v === 'string' && v !== '') || typeof v === 'number' ? v : undefined
}

type AssistantRow = { type?: unknown; effort?: unknown; message?: { model?: unknown; usage?: unknown } }

/**
 * Whether a row is a model's response. The engine writes assistant lines of its own too, with zero usage and
 * no effort: an API error, and `No response requested.` at each `/resume` (measured).
 */
const isModelResponse = (row: AssistantRow): boolean => row.type === 'assistant' && row.message?.model !== '<synthetic>'

/** The last response of a transcript's tail that `pick` finds a value on; a line the tail cut in two is skipped. */
function lastAssistant<T>(tail: string, pick: (row: AssistantRow) => T | undefined): T | undefined {
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? ''
    if (!line.includes('"assistant"')) continue
    try {
      const d = JSON.parse(line) as AssistantRow
      const found = isModelResponse(d) ? pick(d) : undefined
      if (found !== undefined) return found
    } catch {
      // A line the tail cut in two is not a record.
    }
  }
  return undefined
}

/** The effort the last response of a transcript's tail recorded, the engine's `effort` field on each response. */
export function lastEffortOf(tail: string): string | number | undefined {
  return lastAssistant(tail, d => effortValue(d.effort))
}

/**
 * The split of the last response a transcript's tail recorded: the request that holds the context window,
 * so the context line has it before the session's next request.
 */
export function lastSplitOf(tail: string): Split | undefined {
  const usage = lastAssistant(tail, d => usageOf(d.message))
  return usage === undefined ? undefined : addSplit(NO_SPLIT, usage)
}

/** The effort settings name: `effortLevel`, as `/effort` writes it; undefined when none is set. */
export function settingsEffort(settings: Readonly<Record<string, unknown>>): string | number | undefined {
  return effortValue(settings.effortLevel)
}

/** A link of the chain beneath a hook, as `next.trace` lists it: its place, and the request it received. */
export type StepLink = { readonly index: number; readonly received: { readonly effort?: string | number } }

/**
 * The effort a request went out with: what the deepest link beneath received, the engine's own end, so a
 * hook beneath this one that changed the effort (effort-auto) is read too; the request's own effort, or none,
 * when nothing beneath is listed.
 */
export function sentEffort(trace: readonly StepLink[], asked: string | number | undefined): Effort {
  const deepest = trace.reduce<StepLink | undefined>((d, link) => (d === undefined || link.index > d.index ? link : d), undefined)
  return (deepest === undefined ? asked : deepest.received.effort) ?? null
}

/** Everything one reading shows. */
export type Reading = {
  context: { tokens?: number; window: number; percent?: number }
  costUsd?: number
  split: Split
  /** The split of the last main-loop request, which holds the context window now; unknown before one. */
  last?: Split
  /** Whether the session's transcripts are still being read into the totals. */
  seeding: boolean
  model: string
  /** The session's effort setting, as the main loop's last request was asked with it. */
  effort: Effort
  /** The effort that request of this turn went out with, which a hook beneath may have changed; unknown before one. */
  sent?: Effort
  version: string
  git?: GitState
  /** The other live sessions on this machine, which share the account's usage limits. */
  others?: readonly OtherSession[]
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/** The context's colour: green under 50%, yellow from 50% to 80%, red above 80%. */
export function contextTone(percent: number): Tone {
  if (percent < 50) return 'ok'
  return percent <= 80 ? 'warn' : 'error'
}

/** The window's fill in tokens: ` · 557k / 1.0M`. */
function fillText(c: Reading['context']): string {
  return ` · ${fmtTok(c.tokens ?? 0)} / ${fmtTok(c.window)}`
}

/**
 * The context line: the window's fill, then the split of the last main-loop request, the one that holds the
 * window now, when it is known. Only the percentages are coloured.
 */
function contextLine(c: Reading['context'], last: Split | undefined): Line {
  if (c.percent === undefined) return { text: 'ctx: no reply yet', kind: 'dim' }
  const fill = [part('ctx ', undefined), part(`${c.percent}%`, contextTone(c.percent)), part(fillText(c), undefined)]
  return partsLine(last === undefined ? fill : [...fill, ...windowParts(last)])
}

/**
 * The window's own split: its cache read and cache write, and the request's cache hit. The uncached input
 * (the few tokens past the cache) and the output are left to the tokens line.
 */
function windowParts(s: Split): Part[] {
  const kinds = part(` · CR ${fmtTok(s.cacheRead)} · CW ${fmtTok(s.cacheWrite)}`, undefined)
  const hit = cacheHit(s)
  return hit === undefined ? [kinds] : [kinds, part(' · CH ', undefined), part(`${hit}%`, cacheHitTone(hit))]
}

/**
 * The share of the input tokens read from the cache, in whole percent rounded down, so a session with any
 * cold write never reads 100%; undefined before any input.
 */
export function cacheHit(s: Split): number | undefined {
  const input = s.input + s.cacheRead + s.cacheWrite
  return input === 0 ? undefined : Math.floor((100 * s.cacheRead) / input)
}

/** The cache hit's colour: green from 90%, yellow from 70% to 90%, red under 70%. */
export function cacheHitTone(percent: number): Tone {
  if (percent >= 90) return 'ok'
  return percent >= 70 ? 'warn' : 'error'
}

/** A split by kind, then its cache hit with only the percentage coloured; no hit before any input. */
function splitParts(s: Split): Part[] {
  const kinds = part(` · I ${fmtTok(s.input)} · O ${fmtTok(s.output)} · TH ${fmtTok(s.thinking)} · CR ${fmtTok(s.cacheRead)} · CW ${fmtTok(s.cacheWrite)}`, undefined)
  const hit = cacheHit(s)
  return hit === undefined ? [kinds] : [kinds, part(' · CH ', undefined), part(`${hit}%`, cacheHitTone(hit))]
}

function tokensLine(s: Split, seeding: boolean): Line {
  if (seeding) return { text: 'tokens: reading the transcripts', kind: 'dim' }
  const [kinds, ...hit] = splitParts(s)
  const totals = part(`tokens T ${fmtTok(totalOf(s))}${kinds?.text ?? ''}`, undefined)
  return hit.length === 0 ? { text: totals.text } : partsLine([totals, ...hit])
}

function costLine(usd: number | undefined): Line {
  return usd === undefined ? { text: 'cost: no ledger in this host', kind: 'dim' } : { text: `cost $${usd.toFixed(2)}` }
}

/** The model as a line names it: without the vendor prefix and the date a full id carries. */
export function shortModel(model: string): string {
  return model.replace(/^claude-/, '').replace(/-\d{8}$/, '')
}

/** The model's colour by family, the dearest the warmest: opus red, fable yellow, sonnet green, haiku faint. */
export function modelTone(model: string): Tone | undefined {
  const families: [RegExp, Tone][] = [[/opus/i, 'error'], [/fable/i, 'warn'], [/sonnet/i, 'ok'], [/haiku/i, 'dim']]
  return families.find(([family]) => family.test(model))?.[1]
}

/** The effort level's colour: low faint, medium green, high yellow, xhigh and max red; a budget has none. */
export function effortTone(effort: Effort): Tone | undefined {
  const tones = new Map<Effort, Tone>([['low', 'dim'], ['medium', 'ok'], ['high', 'warn'], ['xhigh', 'error'], ['max', 'error']])
  return tones.get(effort)
}

/** One effort value: the label and the value, only the value coloured. */
function effortValueParts(effort: Effort): Part[] {
  if (effort === undefined) return [part('effort: not read yet', 'dim')]
  if (effort === null) return [part('no effort setting', 'dim')]
  if (typeof effort === 'number') return [part(`effort budget ${effort}`, undefined)]
  return [part('effort ', undefined), part(effort, effortTone(effort))]
}

/**
 * The effort part: the effort the request went out with, and the session's setting beside it, faint, when
 * a hook beneath changed it (`effort low (session medium)`); the setting alone when they agree.
 */
function effortParts(effort: Effort, sent: Effort): Part[] {
  const changed = effort !== undefined && effort !== null && sent !== undefined && sent !== null && sent !== effort
  return changed ? [...effortValueParts(sent), part(` (session ${effort})`, 'dim')] : effortValueParts(effort)
}

function modelLine(model: string, effort: Effort, sent: Effort): Line {
  return partsLine([part('model ', undefined), part(shortModel(model), modelTone(model)), part(' · ', undefined), ...effortParts(effort, sent)])
}

/** The changes as `2 staged, 3 modified, 1 untracked`, each count yellow and a conflict red, or a green `clean`. */
function changesParts(t: Tree): Part[] {
  const counts = [[t.staged, 'staged'], [t.modified, 'modified'], [t.untracked, 'untracked'], [t.conflicted, 'conflicted']] as const
  const named = counts.filter(([n]) => n > 0).map(([n, what]) => part(`${n} ${what}`, what === 'conflicted' ? 'error' : 'warn'))
  return named.length === 0 ? [part('clean', 'ok')] : named.flatMap((p, i) => (i === 0 ? [p] : [part(', ', undefined), p]))
}

/** The commits ahead of and behind the upstream, `↑2 ↓0`, each count yellow above zero and faint at zero. */
function upstreamParts(ab: Tree['ab']): Part[] {
  if (ab === undefined) return [part('no upstream', 'dim')]
  const count = (arrow: string, n: number): Part => part(`${arrow}${n}`, n > 0 ? 'warn' : 'dim')
  return [count('↑', ab.ahead), part(' ', undefined), count('↓', ab.behind)]
}

/** The git line: branch, changes and upstream, with the branch and the separators uncoloured. */
export function gitLine(git: GitState | undefined): Line {
  if (git === undefined) return { text: 'git: not read yet', kind: 'dim' }
  if (git.kind === 'none') return { text: 'git: this folder is not a git repository', kind: 'dim' }
  if (git.kind === 'error') return { text: `git: ${git.message}`, kind: 'dim' }
  return partsLine([part(`${git.head} · `, undefined), ...changesParts(git), part(' · ', undefined), ...upstreamParts(git.ab)])
}

/** Another live session, from its registry file under `<config dir>/sessions/<pid>.json`. */
export type OtherSession = { pid: number; sessionId: string; busy: boolean; place: string }

/**
 * A positive 32-bit pid, or undefined: a registry file's pid field is not trusted to be one, and `kill -0`
 * checks no pid at all when one of them is out of that range.
 */
function intPid(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 0x7fff_ffff ? v : undefined
}

/**
 * The pids `kill -0` names as gone. A process of another user answers `Operation not permitted`, so it runs.
 */
export function gonePids(stderr: string): Set<number> {
  const lines = stderr.split('\n').filter(l => l.includes('No such process'))
  return new Set(lines.flatMap(l => l.match(/\d+/g) ?? []).map(Number))
}

/** The longest name another session is shown by. */
const MAX_PLACE = 60

/** A name on one line of the section: no control character, and no longer than fits. */
function placeText(name: string): string {
  const clean = name.replace(/\p{Cc}+/gu, ' ').trim()
  return clean.length > MAX_PLACE ? `${clean.slice(0, MAX_PLACE - 1)}…` : clean
}

/**
 * A registry file of another session, or undefined for this session's own, a file of another shape, or
 * one without a pid. `place` is the session's name, else its start directory's last part.
 */
export function otherSessionOf(text: string, ownId: string): OtherSession | undefined {
  let j: { pid?: unknown; sessionId?: unknown; status?: unknown; name?: unknown; cwd?: unknown }
  try {
    j = JSON.parse(text) as typeof j
  } catch {
    return undefined
  }
  const pid = intPid(j.pid)
  if (pid === undefined || typeof j.sessionId !== 'string' || j.sessionId === ownId) return undefined
  const dir = typeof j.cwd === 'string' ? (j.cwd.split('/').filter(Boolean).at(-1) ?? j.cwd) : '?'
  return { pid, sessionId: j.sessionId, busy: j.status === 'busy', place: placeText(typeof j.name === 'string' && j.name !== '' ? j.name : dir) }
}

/** At most this many busy sessions are named on the line; the rest are counted. */
const MAX_BUSY_NAMED = 3

/**
 * The other live sessions: one line with how many, the busy count in yellow, because they spend the same
 * usage limits now, and the idle ones counted; then each busy one by name on its own indented line.
 * Empty while no other session runs.
 */
export function sessionsLines(others: readonly OtherSession[]): Line[] {
  if (others.length === 0) return []
  const busy = others.filter(o => o.busy)
  const busyParts = busy.length === 0 ? [] : [part(' · ', undefined), part(`${busy.length} busy`, 'warn')]
  const idle = others.length - busy.length
  const head = partsLine([part(`sessions: ${others.length} other${others.length === 1 ? '' : 's'}`, undefined), ...busyParts, ...(idle === 0 ? [] : [part(` · ${idle} idle`, 'dim')])])
  const names = busy.slice(0, MAX_BUSY_NAMED).map(o => ({ text: `  ${o.place}`, kind: 'dim' as const }))
  const rest = busy.length > MAX_BUSY_NAMED ? [{ text: `  +${busy.length - MAX_BUSY_NAMED} more`, kind: 'dim' as const }] : []
  return [head, ...names, ...rest]
}

/** The reading as the sidebar section's lines, in the order the person reads them. */
export function sidebarLines(r: Reading): Line[] {
  return [contextLine(r.context, r.last), tokensLine(r.split, r.seeding), costLine(r.costUsd), modelLine(r.model, r.effort, r.sent), { text: `Claude Code ${r.version}` }, ...sessionsLines(r.others ?? []), gitLine(r.git)]
}

/**
 * What a transcript line stands for: the context's colour and the git state. A fill or a cost that drifts
 * inside the same colour writes no new line. The cache hit's colour is left out: in a measured session it
 * changed about 15 times an hour, which would fill the transcript.
 */
export function logKey(r: Reading): string {
  const tone = r.context.percent === undefined ? '-' : contextTone(r.context.percent)
  const git = r.git?.kind === 'repo' ? `${r.git.head}${isDirty(r.git) ? '*' : ''}` : (r.git?.kind ?? '')
  return `${tone} ${git}`
}

/**
 * The transcript line while the sidebar does not take the section: the window's fill, the cost, the last
 * request's cache split and the branch, `ctx 56% · 557k / 1.0M · $0.11 · CR 557k · CW 502 · CH 99% · main*`.
 */
export function statusText(r: Reading): string {
  const ctx = r.context.percent === undefined ? 'ctx -' : `ctx ${r.context.percent}%${fillText(r.context)}`
  const cost = r.costUsd === undefined ? '' : ` · $${r.costUsd.toFixed(2)}`
  const split = r.last === undefined || r.context.percent === undefined ? '' : windowParts(r.last).map(p => p.text).join('')
  const git = r.git?.kind === 'repo' ? ` · ${r.git.head}${isDirty(r.git) ? '*' : ''}` : ''
  return `${ctx}${cost}${split}${git}`
}
