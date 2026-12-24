import {
  ANCHOR_TYPES,
  AUDIENCE_KEYS,
  CONTEXT_POLICIES,
  KINDS,
  MAX_NOTE_CHARS,
  PERSISTENCES,
  SCOPES,
  SOURCE_TYPES,
  STRUCTURAL_KINDS,
  TOOL_TRIGGER_EVENTS,
  TRIGGER_EVENTS,
  type Anchor,
  type Audience,
  type Kind,
  type RememberInput,
  type Scope,
  type Source,
} from '../hooks/shared/model.ts'
import { collapseSpace, tokenize, withoutHidden } from '../hooks/shared/text.ts'
import { refused } from './errors.ts'
import { messageOf } from './log.ts'

/**
 * The rules a memory is written under: what is refused, what is capped, and when two texts are
 * the same memory. Pure code, ported from SAGE's store helpers.
 */

export const MAX_TEXT_CHARS = 20_000
export const MIN_TEXT_CHARS = 4
export const MAX_ITEMS = 128
const MAX_VALUE_CHARS = 256

/** Where no such value starts: a path, a variable, a placeholder, a call, or a dotted or underscored name. */
const NO_NAME = '(?![/.~<{*]|\\$[A-Za-z_{(])(?![\\w.]+\\()(?!(?:[A-Za-z]+[._])+[A-Za-z]+(?![\\w.-]))'

/** A credential's value: eight characters or more that are no such name. */
const VALUE = `${NO_NAME}[^\\s'"\`,;]{8,}`

/**
 * Provider credential shapes and `key: value` secrets. A match refuses the write; nothing is
 * masked, so no half-redacted secret is ever stored.
 */
const SECRET = new RegExp(
  [
    '-----BEGIN [A-Z ]*PRIVATE KEY-----',
    '\\b(?:api[_-]?key|secret|token|password)\\b\\s*[:=]\\s*[\'"]?[A-Za-z0-9_\\-./+=]{8,}',
    '\\b[A-Za-z0-9_]{20,}\\.[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{20,}\\b',
    '\\b(?:sk-(?:ant-)?|gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{16,}\\b',
    '\\bAKIA[0-9A-Z]{16}\\b',
    '\\bAIza[0-9A-Za-z_-]{35}\\b',
    '\\bhf_[A-Za-z0-9]{20,}\\b',
    '\\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\\b',
    '\\bnpm_[A-Za-z0-9]{36,}\\b',
    '\\b[MNO][A-Za-z\\d]{23,}\\.[A-Za-z\\d_-]{6,}\\.[A-Za-z\\d_-]{27,}\\b',
    // A value that starts like a path, a variable or a placeholder, or that is a name (`config.token`), is no credential.
    `\\b\\w*(?:PASSWORD|PASSWD|SECRET|TOKEN|(?:API|ACCESS|PRIVATE|AUTH)_?KEY)\\s*=\\s*['"]?${VALUE}`,
    `(?:^|\\s)--(?:password|passwd|secret|token|api-key|access-key)[=\\s]\\s*['"]?(?=\\S*\\d)${VALUE}`,
    '\\bBearer\\s+(?=[\\w.~+/-]*\\d)[\\w.~+/-]{16,}',
    '\\b[a-z][a-z0-9+.-]{1,20}://[^\\s:@/]{0,128}:(?!(?:pass|password|pw|pwd|secret|x+)@)[^\\s@/$<{*][^\\s@/]{3,128}@',
  ].join('|'),
  'i',
)

function stringsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) value.forEach(item => stringsOf(item, out))
  else if (value !== null && typeof value === 'object') Object.values(value).forEach(item => stringsOf(item, out))
  return out
}

/**
 * Refuses an input any string of which looks like a secret or a credential, as written or without
 * its invisible characters. Both are read, because dropping one can join a key to the next word.
 */
export function rejectSecrets(value: unknown): void {
  if (stringsOf(value).some(text => SECRET.test(text) || SECRET.test(withoutHidden(text)))) {
    throw refused('the input looks like it holds a secret or a credential, so nothing was stored')
  }
}

/**
 * Progress chatter that does not belong in long-term memory. A leading WIP/TODO word is chatter
 * only as a marker ("TODO implement retries"), not as the subject ("Todo list items sync with the
 * board").
 */
const EPHEMERAL: readonly RegExp[] = [
  /^(wip|todo|fixme|hack)\b(?![\s-]*(?:lists?|items?|tools?|boards?|panels?|sync(?:s|ing)?|entr(?:y|ies)|comments?|markers?|tracking|widgets?|views?|state|mode)\b)/i,
  /\b(still working on|looking into|need to (?:fix|check|investigate)|will (?:fix|look|check) (?:this|that|it) later)\b/i,
  /^(debugging|investigating|checking|reading) (the )?(file|code|issue|bug)\b/i,
  /^(fixed|updated|changed) (the )?(bug|issue|test|file)\.?$/i,
]

export function isEphemeral(text: string): boolean {
  return EPHEMERAL.some(pattern => pattern.test(text))
}

export const EPHEMERAL_REFUSAL =
  'the text reads as progress chatter (WIP, TODO, "still working on"), which only the session scope keeps; store a durable fact, decision, convention or root cause, and keep task state in the task list'

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function oneOf<T extends string>(values: readonly T[], value: unknown, name: string): void {
  if (value !== undefined && !values.includes(value as T)) throw refused(`${name} must be one of: ${values.join(', ')}`)
}

/** The collapsed text, refused when it is not a string, too long, empty or too short. */
export function checkedText(text: unknown): string {
  if (typeof text !== 'string') throw refused('text must be a string')
  if (text.length > MAX_TEXT_CHARS) throw refused(`the text is over ${MAX_TEXT_CHARS} characters`)
  const collapsed = collapseSpace(text)
  if (collapsed === '') throw refused('the text is empty')
  if (collapsed.length < MIN_TEXT_CHARS) throw refused(`the text is under ${MIN_TEXT_CHARS} characters, too short for a memory`)
  if (collapsed.length > MAX_NOTE_CHARS) {
    throw refused(`the text is ${collapsed.length} characters; a memory holds at most ${MAX_NOTE_CHARS}, so shorten it or split it into several memories, each stating one fact on its own`)
  }
  return collapsed
}

function checkListLengths(lists: Record<string, unknown>): void {
  for (const [name, list] of Object.entries(lists)) {
    if (list === undefined) continue
    if (!Array.isArray(list)) throw refused(`${name} must be an array`)
    if (list.length > MAX_ITEMS) throw refused(`${name} holds more than ${MAX_ITEMS} items`)
  }
}

export function checkTags(tags: unknown): void {
  if (tags === undefined) return
  if (!Array.isArray(tags) || tags.some(tag => typeof tag !== 'string' || tag.length > MAX_VALUE_CHARS)) {
    throw refused(`every tag is a string of at most ${MAX_VALUE_CHARS} characters`)
  }
}

export function checkIds(ids: unknown, name: string): void {
  if (ids === undefined) return
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || id.trim() === '')) throw refused(`${name} must be an array of memory ids`)
}

/** A score is a finite number; the store keeps it clamped to 0..1. */
export function checkScore(value: unknown, name: string): void {
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) throw refused(`${name} must be a number from 0 to 1`)
}

const AGENT_ROLE = /^[a-z0-9][a-z0-9._:-]{0,95}$/i

function filled(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}

function checkPathAnchor(anchor: Anchor): void {
  if (!filled(anchor.path)) throw refused(`a ${anchor.type} anchor needs a path`)
  if (anchor.type === 'symbol' && !filled(anchor.symbol)) throw refused('a symbol anchor needs a symbol')
}

/** What each anchor type needs besides its type: a command, a role, or a path. */
const TARGET_CHECKS: Partial<Record<Anchor['type'], (anchor: Anchor) => void>> = {
  command: anchor => {
    if (!filled(anchor.command)) throw refused('a command anchor needs a command')
  },
  agent: anchor => {
    if (typeof anchor.role !== 'string' || !AGENT_ROLE.test(anchor.role.trim())) throw refused("an agent anchor needs a role of 1 to 96 letters, digits, '.', '_', ':' or '-'")
  },
  glob: anchor => checkPattern(anchor.pattern),
  trigger: checkTrigger,
}

const MAX_TOOLS = 200
const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$.:]{0,127}$/u

/** The most repeats (`*`, `+`, `{`) a tools pattern holds: each open one multiplies the time a name that fails to match takes. */
const MAX_REPEATS = 4

/**
 * A trigger's tools pattern as the regular expression a whole tool name is held against. It runs in
 * the daemon every session shares, so a pattern that can take minutes on one name is refused: one
 * that repeats a group (`(a+)+`), or that holds many repeats.
 */
export function toolPattern(tools: string): RegExp {
  refuseSlow(tools, MAX_REPEATS, 'tool name')
  return new RegExp(`^(?:${tools})$`)
}

function refuseSlow(source: string, repeats: number, what: string): void {
  const bare = source.replace(/\\.|\[(?:\\.|[^\]\\])*\]/gs, 'x')
  if (/\)[*+{]/.test(bare) || (bare.match(/[*+{]/g)?.length ?? 0) > repeats) {
    throw new Error(`it repeats a group or holds more than ${repeats} repeats, which can take minutes on one ${what}`)
  }
}

const MAX_MATCH = 200

/** A match names a command with the spaces around it, so it holds more repeats than a tools pattern; the daemon also cuts its run short. */
const MAX_MATCH_REPEATS = 12

/** A trigger's match as the regular expression a tool input is held against, with no flags: `$` is the input's end. */
export function matchPattern(match: string): RegExp {
  refuseSlow(match, MAX_MATCH_REPEATS, 'tool input')
  return new RegExp(match)
}

/** A trigger's match: on a `tool` trigger only, short, and one the engine can compile. */
function checkMatch(anchor: Anchor): void {
  if (anchor.on !== 'tool') throw refused('only a tool trigger takes a match')
  if (typeof anchor.match !== 'string' || anchor.match === '') throw refused('a trigger match is a non-empty regular expression')
  if (anchor.match.length > MAX_MATCH) throw refused(`a trigger match is at most ${MAX_MATCH} characters`)
  try {
    matchPattern(anchor.match)
  } catch (err) {
    throw refused(`a trigger match must be a valid regular expression: ${messageOf(err)}`)
  }
}

/** A tool trigger's tool name regex: short, and one the engine can compile. */
function checkTools(tools: unknown): void {
  if (typeof tools !== 'string' || tools.trim() === '') throw refused('a trigger tools field is a non-empty regular expression')
  if (tools.length > MAX_TOOLS) throw refused(`a trigger tools field is at most ${MAX_TOOLS} characters`)
  try {
    toolPattern(tools)
  } catch (err) {
    throw refused(`a trigger tools field must be a valid regular expression: ${messageOf(err)}`)
  }
}

/** The narrowing fields a trigger holds, which only a tool trigger can take. */
function narrows(anchor: Anchor): boolean {
  return anchor.tools !== undefined || anchor.pattern !== undefined || anchor.symbol !== undefined
}

/**
 * A trigger anchor names a known event; a tool trigger may narrow it by the tool's name, the file's
 * pattern and a symbol the edited text names, and no other event takes those fields.
 */
function checkTrigger(anchor: Anchor): void {
  if (typeof anchor.on !== 'string' || !(TRIGGER_EVENTS as readonly string[]).includes(anchor.on)) throw refused(`a trigger anchor needs on: ${TRIGGER_EVENTS.join(', ')}`)
  if (!TOOL_TRIGGER_EVENTS.includes(anchor.on) && narrows(anchor)) throw refused('only a tool or tool_error trigger takes tools, pattern or symbol')
  if (anchor.path !== undefined) throw refused('a trigger anchor takes a pattern, never a path')
  checkNarrowing(anchor)
}

function checkNarrowing(anchor: Anchor): void {
  if (anchor.match !== undefined) checkMatch(anchor)
  if (anchor.tools !== undefined) checkTools(anchor.tools)
  if (anchor.pattern !== undefined) checkPattern(anchor.pattern)
  if (anchor.symbol !== undefined && (typeof anchor.symbol !== 'string' || !IDENTIFIER.test(anchor.symbol.trim()))) throw refused('a trigger symbol is one identifier of at most 128 characters')
}

/** The longest pattern a glob anchor holds. */
const MAX_PATTERN = 256

/**
 * A glob anchor's pattern is relative to the project root: an absolute one, or one with a `..`
 * segment, names files outside every project, and a path would be the wrong anchor type.
 */
function checkPattern(pattern: unknown): void {
  if (typeof pattern !== 'string' || pattern.trim() === '') throw refused('a glob anchor needs a pattern')
  const text = pattern.trim().replace(/\\/g, '/')
  if (text.length > MAX_PATTERN) throw refused(`a glob pattern is at most ${MAX_PATTERN} characters`)
  if (text.startsWith('/') || /^[a-z]:/i.test(text) || text.startsWith('~')) throw refused('a glob pattern is relative to the project root, never absolute')
  if (text.split('/').includes('..')) throw refused("a glob pattern holds no '..' segment")
}

function checkAnchorTarget(anchor: Anchor): void {
  const check = TARGET_CHECKS[anchor.type]
  if (check) check(anchor)
  else checkPathAnchor(anchor)
}

function checkAnchorLengths(anchor: Anchor): void {
  const long = (anchor.path?.length ?? 0) > 4096 || (anchor.symbol?.length ?? 0) > 1024 || (anchor.command?.length ?? 0) > 8192
  if (long) throw refused('an anchor path is at most 4096 characters, a symbol 1024 and a command 8192')
}

export function checkAnchors(anchors: unknown): void {
  if (anchors === undefined) return
  if (!Array.isArray(anchors)) throw refused('anchors must be an array')
  for (const anchor of anchors as Anchor[]) {
    if (anchor === null || typeof anchor !== 'object') throw refused('every anchor is an object')
    oneOf(ANCHOR_TYPES, anchor.type ?? '', 'anchor type')
    checkAnchorTarget(anchor)
    checkAnchorLengths(anchor)
  }
}

function checkSources(sources: unknown): void {
  for (const source of (sources ?? []) as Source[]) {
    if (source === null || typeof source !== 'object') throw refused('every source is an object')
    oneOf(SOURCE_TYPES, source.type ?? '', 'source type')
  }
}

function normalizedValues(values: unknown, key: string): string[] {
  if (!Array.isArray(values) || values.some(item => typeof item !== 'string')) throw refused(`audience.${key} must be an array of strings`)
  if (values.length > MAX_ITEMS) throw refused(`audience.${key} holds more than ${MAX_ITEMS} items`)
  const items = [...new Set((values as string[]).map(item => item.normalize('NFKC').trim().toLowerCase()).filter(Boolean))]
  if (items.some(item => item.length > MAX_VALUE_CHARS)) throw refused(`audience values are at most ${MAX_VALUE_CHARS} characters`)
  return items.sort()
}

/**
 * The audience with lowercased, distinct and sorted values, so one audience has one stored form;
 * undefined when it names nobody (`{}` included).
 */
export function normalizeAudience(value: unknown): Audience | undefined {
  if (value === undefined) return undefined
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw refused('audience must be an object')
  const unknown = Object.keys(value).filter(key => !(AUDIENCE_KEYS as readonly string[]).includes(key))
  if (unknown.length > 0) throw refused(`audience takes ${AUDIENCE_KEYS.join(' and ')} only, not ${unknown.join(', ')}`)
  const audience: Audience = {}
  for (const key of AUDIENCE_KEYS) {
    const values = (value as Audience)[key]
    if (values === undefined) continue
    const items = normalizedValues(values, key)
    if (items.length > 0) audience[key] = items
  }
  return Object.keys(audience).length > 0 ? audience : undefined
}

function checkEnums(input: RememberInput): void {
  oneOf(SCOPES, input.scope, 'scope')
  oneOf(KINDS, input.kind, 'kind')
  oneOf(PERSISTENCES, input.persistence, 'persistence')
  oneOf(CONTEXT_POLICIES, input.contextPolicy, 'contextPolicy')
}

function checkShape(input: RememberInput): void {
  checkListLengths({ tags: input.tags, anchors: input.anchors, sources: input.sources, supersedes: input.supersedes, contradicts: input.contradicts, related: input.related })
  checkTags(input.tags)
  checkIds(input.supersedes, 'supersedes')
  checkIds(input.contradicts, 'contradicts')
  checkIds(input.related, 'related')
  for (const name of ['importance', 'confidence', 'freshness'] as const) checkScore(input[name], name)
  checkExpiresAt(input.expiresAt)
}

/** An end date is an ISO-8601 time. */
export function checkExpiresAt(value: unknown): void {
  if (value !== undefined && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) throw refused('expiresAt must be an ISO-8601 time')
}

/** What a memory needs besides its text, read as it will be stored. */
export type Requirements = { scope: Scope; kind: Kind; anchors: readonly Anchor[]; persistence?: string; expiresAt?: string; audience?: Audience }

/** Only a short_lived memory and a session memory end on a date; any other one is deleted by a person or a review. */
export function takesEndDate(memory: { scope: Scope; persistence?: string }): boolean {
  return memory.persistence === 'short_lived' || memory.scope === 'session'
}

const REQUIREMENTS: readonly ((memory: Requirements) => string | undefined)[] = [
  memory => (STRUCTURAL_KINDS.includes(memory.kind) && memory.anchors.length === 0 ? `a ${memory.kind} needs at least one anchor` : undefined),
  memory =>
    memory.persistence === 'short_lived' && memory.expiresAt === undefined
      ? 'a short_lived memory needs expiresAt: the ISO date the state it describes is expected to end, after which it is deleted'
      : undefined,
  memory => (memory.expiresAt !== undefined && !takesEndDate(memory) ? `expiresAt goes with a short_lived or session memory, not a ${memory.persistence ?? 'long_lived'} one` : undefined),
  memory => (memory.kind === 'role_operational' && (memory.audience?.roles ?? []).length === 0 ? 'a role_operational memory needs audience.roles: the subagent types it is for' : undefined),
]

/** Refuses a memory whose kind, scope or persistence lacks what it needs: an anchor, an end date or an audience. */
export function checkRequirements(memory: Requirements): void {
  for (const rule of REQUIREMENTS) {
    const reason = rule(memory)
    if (reason !== undefined) throw refused(reason)
  }
}

function checkMeaning(input: RememberInput, text: string): void {
  const scope: Scope = input.scope ?? 'project'
  if (scope === 'session' && !input.ownerSessionId) throw refused('a session memory needs ownerSessionId, the session it belongs to')
  checkRequirements({ scope, kind: input.kind ?? 'fact', anchors: input.anchors ?? [], persistence: input.persistence, expiresAt: input.expiresAt, audience: input.audience })
  if (scope !== 'session' && isEphemeral(text)) throw refused(EPHEMERAL_REFUSAL)
}

/** Refuses an input `remember` cannot store; answers its collapsed text. */
export function checkRemember(input: RememberInput): string {
  if (input === null || typeof input !== 'object') throw refused('the input must be an object')
  const text = checkedText(input.text)
  checkEnums(input)
  checkShape(input)
  checkMeaning(input, text)
  normalizeAudience(input.audience)
  checkAnchors(input.anchors)
  checkSources(input.sources)
  return text
}

export type Caps = { confidence: number; importance: number; reasons: string[] }

type QualityInput = { text: string; kind: Kind; anchors: readonly Anchor[]; tags: readonly string[]; scope: Scope }

/**
 * Caps for scores the caller left to their defaults, so unanchored, short or chatty memories rank
 * below anchored, durable ones. A score the caller gave is never capped.
 */
export function assessQuality(input: QualityInput): Caps {
  const caps: Caps = { confidence: 1, importance: 1, reasons: [] }
  const cap = (confidence: number, importance: number, reason: string): void => {
    caps.confidence = Math.min(caps.confidence, confidence)
    caps.importance = Math.min(caps.importance, importance)
    caps.reasons.push(reason)
  }
  const unanchored = input.anchors.length === 0
  if (input.text.length < 12) cap(0.55, 0.55, 'short_text')
  if (tokenize(input.text).length < 3) cap(0.6, 0.6, 'few_tokens')
  if (unanchored) cap(0.75, input.scope === 'session' || input.scope === 'global' ? 1 : 0.7, 'unanchored')
  if (input.tags.length === 0) caps.reasons.push('untagged')
  if (input.kind === 'bug_root_cause' && unanchored) cap(0.65, 0.75, 'root_cause_unanchored')
  if (isEphemeral(input.text)) cap(0.35, 0.35, 'ephemeral_pattern')
  return caps
}

/** Shared terms over the terms of the smaller text (the overlap coefficient). */
export function tokenOverlap(a: string, b: string): number {
  const left = new Set(tokenize(a))
  const right = new Set(tokenize(b))
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const term of left) if (right.has(term)) shared++
  return shared / Math.min(left.size, right.size)
}

const NEAR_DUPLICATE = 0.88
const NEAR_DUPLICATE_ANCHORED = 0.72
const NEAR_DUPLICATE_MIN_TERMS = 5

/** The identity of an anchor for "the same file, symbol, command or agent". */
const TARGET_KEYS: Partial<Record<Anchor['type'], (anchor: Anchor) => string | undefined>> = {
  command: anchor => (anchor.command ? `command:${anchor.command.normalize('NFKC').trim().toLowerCase()}` : undefined),
  agent: anchor => (anchor.role ? `agent:${anchor.role.toLowerCase()}` : undefined),
  glob: anchor => (anchor.pattern ? `glob:${anchor.pattern}` : undefined),
  trigger: triggerKey,
}

/** A trigger's identity: its event and every condition it narrows by. */
function triggerKey(anchor: Anchor): string | undefined {
  if (!anchor.on) return undefined
  // A match joins the key only when the anchor has one, so every trigger written before it keeps its key.
  const match = anchor.match === undefined ? '' : `|${anchor.match}`
  return `trigger:${anchor.on}|${anchor.tools ?? ''}|${anchor.pattern ?? ''}|${anchor.symbol ?? ''}${match}`
}

function pathKey(anchor: Anchor): string | undefined {
  const path = anchor.path?.toLowerCase()
  if (anchor.type === 'symbol' && anchor.symbol) return `symbol:${path ?? ''}#${anchor.symbol.trim().toLowerCase()}`
  return path ? `${anchor.type}:${path}` : undefined
}

export function structuralKey(anchor: Anchor): string | undefined {
  const key = TARGET_KEYS[anchor.type]
  return key ? key(anchor) : pathKey(anchor)
}

function shareAnchor(a: readonly Anchor[], b: readonly Anchor[]): boolean {
  const keys = new Set(a.map(structuralKey).filter(key => key !== undefined))
  return b.some(anchor => {
    const key = structuralKey(anchor)
    return key !== undefined && keys.has(key)
  })
}

type Comparable = { text: string; kind: Kind; anchors: readonly Anchor[] }

/**
 * Two memories of one kind are the same memory in other words when their terms overlap by 0.88,
 * or by 0.72 while they share an anchor. Short texts never match.
 */
export function isNearDuplicate(left: Comparable, right: Comparable): boolean {
  if (left.kind !== right.kind) return false
  if (tokenize(left.text).length < NEAR_DUPLICATE_MIN_TERMS || tokenize(right.text).length < NEAR_DUPLICATE_MIN_TERMS) return false
  const overlap = tokenOverlap(left.text, right.text)
  return overlap >= NEAR_DUPLICATE || (overlap >= NEAR_DUPLICATE_ANCHORED && shareAnchor(left.anchors, right.anchors))
}

/** Negation cues; contraction stems count because tokenizing splits "doesn't" into "doesn" and "t". */
const NEGATIONS = new Set([
  'not',
  'never',
  'none',
  'neither',
  'nor',
  'cannot',
  'cant',
  'no_longer',
  'don',
  'doesn',
  'isn',
  'aren',
  'wasn',
  'weren',
  'hasn',
  'haven',
  'didn',
  'couldn',
  'shouldn',
  'wouldn',
])

/** The numbers a text states, in their order: every run of digits with its decimal parts, however short. */
function numbersOf(text: string): string {
  return (text.normalize('NFKC').match(/\p{Nd}+(?:\.\p{Nd}+)*/gu) ?? []).join(' ')
}

/**
 * Two near-identical claims that cannot both hold: both of at least five terms, overlapping by
 * 0.72, and either stating other numbers ("3 times" and "5 times", numbers the terms leave out
 * when they are short) or of opposite polarity ("is stable" and "is not stable", a negation cue
 * among the terms only one of them has). Such a pair is never merged.
 */
export function isPossiblyContradictory(a: string, b: string): boolean {
  const left = new Set(tokenize(a))
  const right = new Set(tokenize(b))
  if (left.size < 5 || right.size < 5) return false
  if (tokenOverlap(a, b) < NEAR_DUPLICATE_ANCHORED) return false
  if (numbersOf(a) !== numbersOf(b)) return true
  const onlyLeft = [...left].filter(term => !right.has(term))
  const onlyRight = [...right].filter(term => !left.has(term))
  const negates = (terms: string[]): boolean => terms.some(term => NEGATIONS.has(term))
  if (onlyLeft.length === 0) return negates(onlyRight)
  if (onlyRight.length === 0) return negates(onlyLeft)
  return negates(onlyLeft) !== negates(onlyRight)
}
