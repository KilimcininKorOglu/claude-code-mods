/**
 * The words of `/sage-memory`: its argument split into words and flags, the flags turned into the
 * input `remember` and `update` take, the lines the answers print, and the bullets `import` reads
 * from a markdown file. Pure code; `register.tsx` asks the daemon.
 */
import type { Settled } from './rule'
import {
  CONTEXT_POLICIES,
  MAX_HISTORY,
  MODEL_KINDS,
  PERSISTENCES,
  SCOPES,
  STATUSES,
  type Anchor,
  type AuditEntry,
  type Candidate,
  type ContextPolicy,
  type FileMemories,
  type GraphEdge,
  type HygieneReport,
  type Kind,
  type Memory,
  type MemoryHistory,
  type Persistence,
  type RememberInput,
  type Scope,
  type Status,
  type StoreStats,
  type Unreachable,
  type UpdatePatch,
  type VerifyReport,
} from './shared/model'
import { cutAt } from './shared/text'

/** One word of an argument: `value` without its quotes, and `raw` as it was typed, with the space before it. */
export type Word = { value: string; raw: string }

/** Splits an argument into words; a word in double or single quotes keeps its spaces. */
export function typedWords(args: string): Word[] {
  return [...args.matchAll(/\s*(?:"([^"]*)"|'([^']*)'|(\S+))/g)].map(match => ({ value: match[1] ?? match[2] ?? match[3] ?? '', raw: match[0] }))
}

/** The words of an argument without their quotes. */
export function wordsOf(args: string): string[] {
  return typedWords(args).map(word => word.value)
}

/** The text a run of words makes: as it was typed, quotes included, or without them when the whole text is one quoted word. */
function textOf(words: readonly Word[]): string {
  const [first, ...rest] = words
  return (rest.length === 0 ? (first?.value ?? '') : words.map(word => word.raw).join('')).trim()
}

/** What the flags of `remember` and `update` say; `errors` names each flag it could not read. */
export type Flags = {
  text: string
  kind?: Kind
  scope?: Scope
  status?: Status
  persistence?: Persistence
  contextPolicy?: ContextPolicy
  tags?: string[]
  anchors?: Anchor[]
  roles?: string[]
  modes?: string[]
  importance?: number
  confidence?: number
  freshness?: number
  expiresAt?: string
  supersedes?: string[]
  contradicts?: string[]
  /** `--distinct`, a flag with no value: write the memory even when similar ones exist. */
  distinct?: boolean
  errors: string[]
}

const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)$/

/** An end date: an ISO date or time, kept as the person wrote it. */
function endDate(flags: Flags, value: string): string | undefined {
  if (/^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(Date.parse(value))) return value
  flags.errors.push(`--expires must be an ISO date such as 2026-12-01 (got "${value}")`)
  return undefined
}

const csv = (value: string): string[] =>
  value
    .split(',')
    .map(part => part.trim())
    .filter(part => part !== '')

function choice<T extends string>(flags: Flags, name: string, values: readonly T[], value: string): T | undefined {
  if ((values as readonly string[]).includes(value)) return value as T
  flags.errors.push(`--${name} must be one of: ${values.join(', ')}`)
  return undefined
}

function score(flags: Flags, name: string, value: string): number | undefined {
  const parsed = DECIMAL.test(value) ? Number(value) : Number.NaN
  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) return parsed
  flags.errors.push(`--${name} must be a number from 0 to 1 (got "${value}")`)
  return undefined
}

function symbolAnchor(flags: Flags, value: string): Anchor | undefined {
  const hash = value.lastIndexOf('#')
  if (hash > 0 && hash < value.length - 1) return { type: 'symbol', path: value.slice(0, hash), symbol: value.slice(hash + 1) }
  flags.errors.push('--symbol must be path#SymbolName')
  return undefined
}

function addAnchor(flags: Flags, anchor: Anchor | undefined): void {
  if (anchor !== undefined) flags.anchors = [...(flags.anchors ?? []), anchor]
}

const FLAG_READERS: Record<string, (flags: Flags, value: string) => void> = {
  kind: (f, v) => (f.kind = choice(f, 'kind', MODEL_KINDS, v)),
  expires: (f, v) => (f.expiresAt = endDate(f, v)),
  scope: (f, v) => (f.scope = choice(f, 'scope', SCOPES, v)),
  status: (f, v) => (f.status = choice(f, 'status', STATUSES, v)),
  persistence: (f, v) => (f.persistence = choice(f, 'persistence', PERSISTENCES, v)),
  policy: (f, v) => (f.contextPolicy = choice(f, 'policy', CONTEXT_POLICIES, v)),
  tag: (f, v) => (f.tags = [...(f.tags ?? []), ...csv(v)]),
  anchor: (f, v) => addAnchor(f, { type: 'file', path: v }),
  directory: (f, v) => addAnchor(f, { type: 'directory', path: v }),
  symbol: (f, v) => addAnchor(f, symbolAnchor(f, v)),
  command: (f, v) => addAnchor(f, { type: 'command', command: v }),
  agent: (f, v) => addAnchor(f, { type: 'agent', role: v }),
  role: (f, v) => (f.roles = [...(f.roles ?? []), ...csv(v)]),
  mode: (f, v) => (f.modes = [...(f.modes ?? []), ...csv(v)]),
  importance: (f, v) => (f.importance = score(f, 'importance', v)),
  confidence: (f, v) => (f.confidence = score(f, 'confidence', v)),
  freshness: (f, v) => (f.freshness = score(f, 'freshness', v)),
  supersedes: (f, v) => (f.supersedes = [...(f.supersedes ?? []), ...csv(v)]),
  contradicts: (f, v) => (f.contradicts = [...(f.contradicts ?? []), ...csv(v)]),
}

const FLAG_ALIASES: Record<string, string> = { tags: 'tag', file: 'anchor', dir: 'directory', roles: 'role', modes: 'mode', 'context-policy': 'policy' }

/** The reader of a flag or of its alias; a name every object carries (`constructor`) has none. */
function readerOf(name: string): ((flags: Flags, value: string) => void) | undefined {
  const flag = Object.hasOwn(FLAG_ALIASES, name) ? (FLAG_ALIASES[name] ?? name) : name
  return Object.hasOwn(FLAG_READERS, flag) ? FLAG_READERS[flag] : undefined
}

/** Reads `--flag value` pairs; every other word is text, and a lone `--` makes every word after it text, so a text can hold `--word`. */
export function flagsOf(words: readonly Word[]): Flags {
  const { flags, text } = readFlags(words)
  return { ...flags, text: textOf(text) }
}

function readFlags(words: readonly Word[]): { flags: Flags; text: Word[] } {
  const flags: Flags = { text: '', errors: [] }
  const text: Word[] = []
  let next = 0
  for (const [i, typed] of words.entries()) {
    if (i < next) continue
    const word = typed.raw.trim()
    if (word === '--') {
      text.push(...words.slice(i + 1))
      break
    }
    if (!word.startsWith('--')) {
      text.push(typed)
      continue
    }
    const name = word.slice(2).toLowerCase()
    if (name === 'distinct') {
      flags.distinct = true
      continue
    }
    const reader = readerOf(name)
    const value = words[i + 1]
    if (reader === undefined) flags.errors.push(`unknown flag ${word} (a text that holds it goes after --)`)
    else if (value === undefined || value.raw.trim().startsWith('--')) flags.errors.push(`${word} needs a value`)
    else {
      reader(flags, value.value)
      next = i + 2
    }
  }
  return { flags, text }
}

function audienceOf(flags: Flags): RememberInput['audience'] {
  if (flags.roles === undefined && flags.modes === undefined) return undefined
  return { ...(flags.roles !== undefined ? { roles: flags.roles } : {}), ...(flags.modes !== undefined ? { modes: flags.modes } : {}) }
}

/** Only the fields the flags gave, so the daemon keeps its defaults for the rest. */
function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>
}

/** A memory the person writes: a session memory belongs to this session, and the person is its source. */
export function rememberInputOf(flags: Flags, sessionId: string): RememberInput {
  const input = {
    text: flags.text,
    kind: flags.kind,
    scope: flags.scope,
    persistence: flags.persistence,
    contextPolicy: flags.contextPolicy,
    tags: flags.tags,
    anchors: flags.anchors,
    audience: audienceOf(flags),
    importance: flags.importance,
    confidence: flags.confidence,
    freshness: flags.freshness,
    expiresAt: flags.expiresAt,
    supersedes: flags.supersedes,
    contradicts: flags.contradicts,
    distinct: flags.distinct,
    ownerSessionId: flags.scope === 'session' ? sessionId : undefined,
    sources: [{ type: 'user' as const, sessionId }],
  }
  return defined(input) as RememberInput
}

/** The patch of `update`; a scope other than project or global reaches the daemon, which refuses it with the reason. */
export function patchOf(flags: Flags): UpdatePatch {
  const patch = {
    scope: flags.scope,
    text: flags.text === '' ? undefined : flags.text,
    kind: flags.kind,
    status: flags.status,
    persistence: flags.persistence,
    contextPolicy: flags.contextPolicy,
    tags: flags.tags,
    anchors: flags.anchors,
    audience: audienceOf(flags),
    importance: flags.importance,
    confidence: flags.confidence,
    freshness: flags.freshness,
    expiresAt: flags.expiresAt,
    supersedes: flags.supersedes,
    contradicts: flags.contradicts,
  }
  return defined(patch) as UpdatePatch
}

// ── Lines ──────────────────────────────────────────────────────────────

export function memoryLine(m: Memory): string {
  return `${m.id} [${m.kind} · ${m.scope} · ${m.status}] ${cutAt(m.text.replace(/\s+/g, ' '), 160)}`
}

export function listText(memories: readonly Memory[], empty: string): string {
  return memories.length === 0 ? empty : memories.map(memoryLine).join('\n')
}

function anchorText(a: Anchor): string {
  return [a.type, a.path, a.symbol !== undefined ? `#${a.symbol}` : undefined, a.command, a.role, a.pattern, a.match !== undefined ? `match ${a.match}` : undefined].filter(part => part !== undefined).join(' ')
}

/** The optional lines of a memory's detail, each present only when the memory carries the field. */
function detailExtras(m: Memory): (string | undefined)[] {
  return [
    m.tags.length > 0 ? `  tags: ${m.tags.join(', ')}` : undefined,
    m.anchors.length > 0 ? `  anchors: ${m.anchors.map(anchorText).join('; ')}` : undefined,
    m.audience !== undefined ? `  audience: ${JSON.stringify(m.audience)}` : undefined,
    (m.supersedes ?? []).length > 0 ? `  supersedes: ${(m.supersedes ?? []).join(', ')}` : undefined,
    m.supersededBy !== undefined ? `  superseded by: ${m.supersededBy}` : undefined,
    m.staleReason !== undefined ? `  stale for: ${m.staleReason}` : undefined,
  ]
}

export function detailText(m: Memory): string {
  const lines = [
    memoryLine(m),
    `  importance ${m.importance} · confidence ${m.confidence} · freshness ${m.freshness} · ${m.persistence} · policy ${m.contextPolicy} · revision ${m.revision}`,
    `  reminded ${m.reminderCount ?? 0}x · used ${m.useCount ?? 0}x · updated ${m.updatedAt}${m.lastVerifiedAt !== undefined ? ` · verified ${m.lastVerifiedAt}` : ''}`,
    ...detailExtras(m),
    `  ${m.text}`,
  ]
  return lines.filter((line): line is string => line !== undefined).join('\n')
}

/** A match's line, and under it why a reminder last held it back, when one did. */
function matchLines(match: FileMemories['primaryMatches'][number]): string[] {
  const line = `  ${memoryLine(match.memory)} (${match.matchedVia})`
  const held = match.lastHeld
  return held === undefined ? [line] : [line, `    last held back ${held.at} by ${held.gate}: ${held.reason}`]
}

export function fileText(f: FileMemories): string {
  const group = (title: string, matches: FileMemories['primaryMatches']): string[] => (matches.length === 0 ? [] : [`${title}:`, ...matches.flatMap(matchLines)])
  const lines = [...group('attached', f.primaryMatches), ...group('symbols', f.symbolMatches), ...group('mentioned in', f.relatedMatches)]
  return lines.length === 0 ? `no memory about ${f.filePath}` : [`${f.filePath}: ${f.activeCount} active of ${f.totalCount}`, ...lines].join('\n')
}

export function graphText(edges: readonly GraphEdge[]): string {
  return edges.length === 0 ? 'no relation found' : edges.map(edge => `${edge.from} ${edge.relation} ${edge.to}`).join('\n')
}

export function auditText(entries: readonly AuditEntry[]): string {
  return entries.length === 0 ? 'the audit log is empty' : entries.map(e => `${e.at} ${e.action}${e.memoryId !== undefined ? ` ${e.memoryId}` : ''}`).join('\n')
}

/** The rows about one memory with their details, such as the reason of its delete. */
export function memoryAuditText(id: string, entries: readonly AuditEntry[]): string {
  if (entries.length === 0) return `the audit log holds nothing about ${id}`
  return entries.map(e => `${e.at} ${e.action}${e.detail === undefined ? '' : ` ${JSON.stringify(e.detail)}`}`).join('\n')
}

/** The side of a history that reached the daemon's limit, said so instead of looking complete. */
function cappedLine(versions: readonly Memory[], what: string): string[] {
  return versions.length < MAX_HISTORY ? [] : [`only ${MAX_HISTORY} ${what} versions are listed`]
}

/** The versions of a memory, oldest first, the asked one marked, and what the list cannot show. */
export function historyText({ memory, older, newer }: MemoryHistory): string {
  const line = (m: Memory): string => `${m === memory ? '>' : ' '} ${m.createdAt} [${m.status}] ${m.id} ${cutAt(m.text.replace(/\s+/g, ' '), 160)}`
  const isCutOff = (newer.at(-1) ?? memory).status === 'superseded'
  return [
    ...[...older, memory, ...newer].map(line),
    ...cappedLine(older, 'older'),
    ...cappedLine(newer, 'newer'),
    ...(isCutOff ? ['the memory that replaced the last one was deleted or moved to the other store'] : []),
    'a text rewritten in place keeps no older version',
  ].join('\n')
}

/** The memories no reminder can bring, each with its reason, and what to do about them. */
export function unreachableText(items: readonly Unreachable[]): string {
  if (items.length === 0) return 'every memory can reach the model'
  return [
    `no reminder can bring ${items.length} ${items.length === 1 ? 'memory' : 'memories'}:`,
    ...items.flatMap(({ memory, reason }) => [memoryLine(memory), `  ${reason}`]),
    'raise one with /sage-memory update <id> --importance 0.6, bind it with --anchor <path>, or remove it with /sage-memory delete <id>',
  ].join('\n')
}

function statsLine(name: string, s: StoreStats): string {
  const statuses = Object.entries(s.byStatus)
    .filter(([, n]) => n > 0)
    .map(([status, n]) => `${n} ${status}`)
    .join(', ')
  return `${name}: ${s.total} memories (${statuses || 'none'}), ${s.edges} graph edges`
}

export function statsText(stats: { project: StoreStats; global: StoreStats }): string {
  return [statsLine('project', stats.project), statsLine('global', stats.global)].join('\n')
}

export function candidatesText(candidates: readonly Candidate[]): string {
  if (candidates.length === 0) return 'no pending candidate'
  return candidates.map(c => `${c.id} [${c.kind}${c.suggestedAction !== undefined ? ` · ${c.suggestedAction}` : ''}${c.targetMemoryId !== undefined ? ` · for ${c.targetMemoryId}` : ''}] ${cutAt(c.text, 120)}${c.reviewReason !== undefined ? ` (${c.reviewReason})` : ''}`).join('\n')
}

export function verifyText(report: VerifyReport): string {
  const unknown = report.results.filter(r => r.status === 'unknown').length
  return `checked ${report.results.length} memories: ${report.staled.length} went stale, ${report.reactivated.length} came back, ${unknown} could not be checked`
}

export function hygieneText(report: HygieneReport): string {
  const counts = `${report.checked} checked, ${report.staled} staled, ${report.reactivated} reactivated, ${report.merged} merged, ${report.embedded} embedded, ${report.contradictions} contradiction(s), ${report.reviewsOpened} review(s) opened, ${report.sessionDeleted} session memory(ies) deleted, ${report.expiredDeleted} expired state(s) deleted, ${report.reviewsClosed} review(s) of deleted or replaced memories closed, ${report.purged} purged`
  return [`${report.store}: ${counts}`, ...report.notes.map(note => `  ${note}`)].join('\n')
}

// ── Import ─────────────────────────────────────────────────────────────

/** The lines under a heading, up to the next heading of the same or a higher level; the whole text without one. */
function sectionOf(markdown: string, heading: string | undefined): string[] | undefined {
  const lines = markdown.split('\n')
  if (heading === undefined) return lines
  const wanted = heading.trim().toLowerCase()
  const start = lines.findIndex(line => /^#{1,6}\s/.test(line) && line.replace(/^#{1,6}\s+/, '').trim().toLowerCase() === wanted)
  if (start === -1) return undefined
  const level = /^#+/.exec(lines[start] ?? '')?.[0].length ?? 1
  const end = lines.findIndex((line, i) => i > start && new RegExp(`^#{1,${level}}\\s`).test(line))
  return lines.slice(start + 1, end === -1 ? undefined : end)
}

/** The level of a heading line, or 0 for any other line. */
function headingLevel(line: string): number {
  return /^(#{1,6})\s/.exec(line)?.[1]?.length ?? 0
}

/**
 * The lines left once every section whose heading names a retired rule is taken out, with its
 * subsections: a rule the person retired is history, never a memory to remind.
 */
function withoutRetired(lines: readonly string[]): string[] {
  const kept: string[] = []
  let retiredAt = 0
  for (const line of lines) {
    const level = headingLevel(line)
    if (level > 0 && retiredAt > 0 && level <= retiredAt) retiredAt = 0
    if (level > 0 && retiredAt === 0 && /\bretired\b/i.test(line)) retiredAt = level
    if (retiredAt === 0) kept.push(line)
  }
  return kept
}

/** The bullets of a section: each `- ` or `* ` line at the start, its indented lines joined to it; a retired section's are left out. */
export function bulletsOf(markdown: string, heading: string | undefined): string[] | undefined {
  const lines = sectionOf(markdown, heading)
  if (lines === undefined) return undefined
  const bullets: string[] = []
  for (const line of withoutRetired(lines)) {
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    if (bullet !== null) bullets.push(bullet[1] ?? '')
    else if (/^\s+\S/.test(line) && bullets.length > 0) bullets[bullets.length - 1] = `${bullets.at(-1)} ${line.trim()}`
  }
  return bullets.map(bullet => bullet.trim()).filter(bullet => bullet !== '')
}

/**
 * An imported memory is a rule the person kept by hand, so it starts trusted enough for a prompt
 * reminder: with `remember`'s own 0.6 and 0.75, an anchorless memory the question named stayed just
 * under the 0.65 gate (measured on an imported site note).
 */
export const IMPORT_IMPORTANCE = 0.8
export const IMPORT_CONFIDENCE = 0.9

/** The flags of `import`: the file, the section, and what every imported memory becomes. */
export type ImportFlags = Pick<Flags, 'kind' | 'contextPolicy' | 'tags' | 'importance' | 'confidence'> & { path: string; section?: string; scope: 'project' | 'global'; errors: string[] }

function importErrors(section: string | undefined, at: number, flags: Flags, path: string): string[] {
  const errors = [...flags.errors]
  if (at !== -1 && (section === undefined || section.startsWith('--'))) errors.push('--section needs a heading')
  if (flags.scope !== undefined && flags.scope !== 'project' && flags.scope !== 'global') errors.push('--scope must be project or global')
  if (path === '') errors.push('import takes one file path, in quotes when it holds a space')
  return errors
}

/** Takes `--section <heading>` out of the words; the rest are the path and the flags every imported memory takes. */
export function importFlagsOf(words: readonly Word[]): ImportFlags {
  const at = words.findIndex(word => word.value === '--section')
  const { flags, text: paths } = readFlags(words.filter((_, i) => at === -1 || (i !== at && i !== at + 1)))
  const path = paths.length === 1 ? (paths[0]?.value ?? '') : ''
  const section = at === -1 ? undefined : words[at + 1]?.value
  const { kind, contextPolicy, tags, importance, confidence } = flags
  return { path, section, kind, contextPolicy, tags, importance, confidence, scope: flags.scope === 'global' ? 'global' : 'project', errors: importErrors(section, at, flags, path) }
}

/** One imported bullet as a memory, with the file as its source. */
export function importInput(text: string, flags: ImportFlags, sessionId: string): RememberInput {
  return {
    text,
    scope: flags.scope,
    kind: flags.kind ?? 'convention',
    persistence: 'long_lived',
    contextPolicy: flags.contextPolicy,
    tags: flags.tags,
    importance: flags.importance ?? IMPORT_IMPORTANCE,
    confidence: flags.confidence ?? IMPORT_CONFIDENCE,
    sources: [{ type: 'legacy_memory', path: flags.path, sessionId }],
  }
}

/**
 * What an import did with its bullets: written anew, folded into a memory with the same text, added to
 * the memory it belongs to, already stated by a stored memory, left unwritten for want of a verdict, refused.
 */
export type ImportTally = { added: number; exact: number; extended: number; covered: string[]; similar: string[]; refused: string[] }

/** Counts what the rule question made of an imported bullet the daemon answered with related memories. */
export function tallySettled(tally: ImportTally, text: string, settled: Settled): void {
  if (settled.outcome === 'added') tally.added += 1
  else if (settled.outcome === 'extended') tally.extended += 1
  else if (settled.outcome === 'same') tally.covered.push(`"${cutAt(text, 60)}" is stated by ${settled.id}`)
  else tally.similar.push(`"${cutAt(text, 60)}": the job model gave no verdict on its related memories`)
}

/** The line of an imported bullet the store refused: its start and why. */
export function refusedLine(text: string, reason: string): string {
  return `${cutAt(text, 60)}: ${reason}`
}

/** The report of an import; each bullet that was not written is named. */
export function importReport(path: string, total: number, t: ImportTally): string {
  const done = total - t.refused.length - t.similar.length - t.covered.length
  const head = `imported ${done} of ${total} bullet(s) from ${path}: ${t.added} added, ${t.extended} added to a memory, ${t.exact} already there, ${t.covered.length} stated by a memory, ${t.similar.length} not judged, ${t.refused.length} refused`
  return [head, ...t.covered.map(line => `  not written: ${line}`), ...t.similar.map(line => `  not written: ${line}`), ...t.refused.map(line => `  refused: ${line}`)].join('\n')
}
