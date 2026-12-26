/**
 * The memory tools the model can call: the spec each is declared with, and the daemon route and body
 * each call becomes. The model reads the text of a `listed` tool on each request and of any other once
 * ToolSearch brought it, so each says what the tool does, when to call it and the rule the daemon holds
 * it to, and nothing more. Pure code; `register.tsx` makes every call.
 */
import { openingOf, scopeLabel, wordLine, type Line } from './link'
import { cutAt } from './shared/text'
import { ANCHOR_TYPES, heldStale, kindGuide, KINDS, MAX_NOTE_CHARS, MODEL_KINDS, MODEL_SOURCES, PERSISTENCES, SCOPES, sourceTypeOf, STATUSES, TRIGGER_EVENTS, VERIFY_DEPTHS, type Memory, type RememberResult, type SimilarMemory } from './shared/model'

type Schema = Record<string, unknown>

export type ToolDef = { name: string; description: string; inputSchema: Schema; listed: boolean }

/** The prefix the engine gives every tool this plugin declares. */
export const TOOL_PREFIX = 'mcp__sage-memory__'

const object = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: 'object', properties, required, additionalProperties: false })
const describedObject = (description: string, properties: Record<string, Schema>): Schema => ({ ...object(properties), description })
const text = (description: string): Schema => ({ type: 'string', minLength: 1, description })
const number = (minimum: number, maximum: number, description?: string): Schema => ({ type: 'number', minimum, maximum, ...(description === undefined ? {} : { description }) })
const choice = (values: readonly string[], description?: string): Schema => ({ type: 'string', enum: [...values], ...(description === undefined ? {} : { description }) })
const texts = (description: string): Schema => ({ type: 'array', items: { type: 'string' }, description })
const yes = (description: string): Schema => ({ type: 'boolean', description })

const ANCHORS: Schema = {
  type: 'array',
  description:
    'What the memory is about: it is checked against these and comes back when they are used, and a memory without one is never checked. Name the narrowest. symbol: a function or class; file: one file; directory: a module; command: a CLI command; test: a test file; package: a dependency directory; git: a branch, tag or commit; agent: a subagent type; glob: a rule for every file of a kind, sent with each read or edit of a match; trigger: a rule sent at every matching event, with no limit.',
  items: object(
    {
      type: choice(ANCHOR_TYPES),
      path: text('For file, directory, symbol, package and test: the path from the project root. For git: a branch, tag or commit, or the path of a file.'),
      symbol: text('For symbol, beside its path. For a tool trigger: a function the edited text must name.'),
      command: text('For command, such as make test.'),
      role: text('For agent: the subagent type.'),
      pattern: text('For glob or a tool trigger: a glob from the project root, such as **/*_test.go; without a / it matches a file name anywhere.'),
      on: choice(TRIGGER_EVENTS, 'For trigger: the event. tool and tool_error can be narrowed with tools, pattern and symbol; all given must hold.'),
      tools: text('For a tool trigger: a regex for the whole tool name, such as Write|Edit.'),
      match: text('Only with on: tool: a regex on a Bash command or on each text an edit writes. A matching call is refused once with the memory, and no other call brings it.'),
    },
    ['type'],
  ),
}

/** The anchors where remember's schema already says what each type and field means: the shape alone, so its text goes out once. */
const anchorsAsInRemember = (description: string): Schema => ({
  type: 'array',
  description: `${description} The types and fields are those of remember.`,
  items: object(
    {
      type: choice(ANCHOR_TYPES),
      on: choice(TRIGGER_EVENTS),
      ...Object.fromEntries(['path', 'symbol', 'command', 'role', 'pattern', 'tools', 'match'].map(field => [field, { type: 'string' }])),
    },
    ['type'],
  ),
})

const AUDIENCE: Schema = {
  ...object({
    roles: texts('Subagent types, such as Explore. Each gets the memory at its start and after a compaction; search and reminders leave it out.'),
    modes: texts('Permission modes, such as plan for a rule that holds only while planning.'),
  }),
  description: 'Who the memory is for; leave it out for every reader.',
}

const PERSISTENCE = choice(
  PERSISTENCES,
  'permanent: an invariant that never changes; long_lived (default): durable knowledge; short_lived: a state that holds now (a running version, a broken service, a workaround) and needs expiresAt.',
)

const EXPIRES_AT = text('Required with short_lived: the ISO date the state is expected to end. The daily cleanup deletes the memory then.')

const KIND = choice(MODEL_KINDS, `The most specific kind. ${kindGuide()}.`)

const SCOPE = choice(
  SCOPES,
  'project (default): this repository; global: a rule the person stated for every project, never a fact you learned or concluded; session: this session only, deleted after 7 days. Tie a memory to one file or function with an anchor, not a scope.',
)

const SOURCE = choice(MODEL_SOURCES, 'Where the fact comes from: user (the person said it), tool_result, file, test, command, project_instruction (CLAUDE.md or another instruction file). Leave it out for what you concluded yourself.')

const IMPORTANCE = number(0, 1, '0.9 or more: breaking it causes damage; 0.6: default; 0.3: rarely needed.')
const CONFIDENCE = number(0, 1, '1: verified in code or output; 0.8: default; 0.5: inferred.')

const REMEMBER_DESCRIPTION = [
  'Save one durable fact for later sessions: a convention, a decision with its reason, a warning, a bug root cause, a command, or a user preference.',
  'Not for task progress (WIP or TODO text is refused), one-off debugging, or what the code already shows. To change a memory, call update.',
  `Write in English, at most ${MAX_NOTE_CHARS} characters with spaces (a longer text is refused). Give the exact paths, symbols or commands and anchor the memory to them. Put every fact about one subject in one memory, and split a subject into several memories only when its facts do not fit one.`,
  'Write the fact or rule itself: "UI uses solid colors, never gradients", not "the user dislikes gradients". Leave out who said or decided it (no name, no "the user wants", no "Decision:" label) and the day it was learned, because the record keeps both. Keep a date that is part of the fact, such as a deadline or a release day.',
  'A fact a stored memory already states is not saved again, and new information joins the memory on its subject when both fit; the answer says which happened.',
].join(' ')

export const TOOLS: readonly ToolDef[] = [
  {
    name: 'remember',
    listed: true,
    description: REMEMBER_DESCRIPTION,
    inputSchema: object(
      {
        text: text(`The fact, in English, at most ${MAX_NOTE_CHARS} characters.`),
        kind: KIND,
        scope: SCOPE,
        tags: texts('1-3 stable tags, without #.'),
        anchors: ANCHORS,
        audience: AUDIENCE,
        importance: IMPORTANCE,
        confidence: CONFIDENCE,
        persistence: PERSISTENCE,
        expiresAt: EXPIRES_AT,
        source: SOURCE,
        supersedes: texts('Ids of older memories this one replaces; they become superseded.'),
        contradicts: texts('Ids this contradicts.'),
      },
      ['text'],
    ),
  },
  {
    name: 'search',
    listed: true,
    description: "Search memories by the words of their text and tags, and by meaning once embeddings are set up. Call it before you write a memory, and when you need what the store holds on a topic, symbol or command. Anchors are not searched: for a file's memories call for_file.",
    inputSchema: object({ query: text('Words, a name, a tag or a question.'), limit: number(1, 100, '20 by default.'), include_stale: yes('Include stale memories.') }, ['query']),
  },
  {
    name: 'search_explain',
    listed: false,
    description: "search, with each result's lexical, vector and fused score. Call it to say why a result matched.",
    inputSchema: object({ query: text('Words, a name, a tag or a question.'), limit: number(1, 100, '20 by default.'), include_stale: yes('Include stale memories.') }, ['query']),
  },
  {
    name: 'for_file',
    listed: true,
    description: 'Every memory on a file: anchored to it, to a glob it matches or to its directory, anchored to its symbols (those in lineStart-lineEnd first), and the ones that mention it. Call it before you change the file, once per file.',
    inputSchema: object(
      {
        path: text('Project-relative file path.'),
        lineStart: { type: 'integer', minimum: 1, description: 'First line of the range.' },
        lineEnd: { type: 'integer', minimum: 1, description: 'Last line of the range.' },
        limit: number(1, 200, 'Per group, 50 by default.'),
        showSuperseded: yes('true by default.'),
        showDeleted: yes('false by default.'),
      },
      ['path'],
    ),
  },
  {
    name: 'for_path',
    listed: false,
    description: 'Memories on a path and its parent directories.',
    inputSchema: object({ path: text('Project-relative file or directory path.'), limit: number(1, 50, '20 by default.') }, ['path']),
  },
  {
    name: 'graph',
    listed: false,
    description: 'Walk the links between memories, files, symbols and commands.',
    inputSchema: object({ query: text('Memory id, path, symbol or search text.'), depth: number(1, 6, 'Link steps to follow, 2 by default.'), limit: number(1, 500, 'Edges at most, 100 by default.') }, ['query']),
  },
  {
    name: 'close_pairs',
    listed: false,
    description: 'List pairs of this project and global memories the embeddings find semantically close, each with its cosine, so a merge can be reviewed. It merges nothing, needs embeddings set up, and leaves out pairs that share a subject but are worded too differently.',
    inputSchema: object({}),
  },
  {
    name: 'gather',
    listed: false,
    description: 'List memories page by page by status, kind or text, for bulk review; the first ten carry their links.',
    inputSchema: object({
      statuses: { type: 'array', items: choice(STATUSES), description: 'All but deleted by default.' },
      kind: choice(KINDS, 'Only memories of this kind.'),
      query: text('Substring of the text, any case.'),
      limit: number(1, 500, 'Memories per page, 50 by default.'),
      cursor: text("The previous page's nextCursor."),
      includeRelations: yes('true by default.'),
    }),
  },
  {
    name: 'update',
    listed: true,
    description:
      'Change one memory by id; a field you leave out stays as it is. When a memory states a value you confirmed is out of date, rewrite its text here; when no correct value replaces it, call delete.',
    inputSchema: object(
      {
        id: text('The memory id.'),
        scope: choice(['project', 'global'], 'Move it to this scope; the id stays. A move to global drops path anchors, so a file_note or symbol_note left without one needs a new kind in the same call.'),
        text: text(`Replacement text, by the rules of remember, at most ${MAX_NOTE_CHARS} characters.`),
        tags: texts('The whole new list, without #; it replaces the old one.'),
        kind: choice(MODEL_KINDS, 'The kinds are those of remember.'),
        anchors: anchorsAsInRemember('The whole new list: it replaces the old one, so give the anchors to keep too.'),
        audience: { ...object({ roles: { type: 'array', items: { type: 'string' } }, modes: { type: 'array', items: { type: 'string' } } }), description: 'Replaces the old one, as in remember; {} makes the memory for every reader.' },
        importance: IMPORTANCE,
        confidence: CONFIDENCE,
        freshness: number(0, 1, '1: just checked against its source; a lower value marks it as aging.'),
        persistence: choice(PERSISTENCES, 'The values are those of remember.'),
        expiresAt: text('ISO date the state ends; required with short_lived.'),
        contextPolicy: choice(['never', 'auto'], 'never: no automatic reminder; auto: when relevant.'),
        status: choice(STATUSES, 'The new state, such as stale for a memory that needs a check against its source; deleted needs force.'),
        supersedes: texts('Ids this replaces, added to those it already replaces.'),
        contradicts: texts('Ids this contradicts; the list replaces the old one.'),
        force: yes('Required for status deleted.'),
      },
      ['id'],
    ),
  },
  {
    name: 'delete',
    listed: true,
    description: 'Delete one memory you confirmed is wrong or obsolete when no correct value replaces it. Needs force: true; the reason goes to the audit log, and recover undoes it for 90 days.',
    inputSchema: object(
      {
        id: text('The memory id.'),
        reason: text('Why, for the audit log.'),
        force: yes('Must be true.'),
        neverRemind: yes('Never show this memory to the model again (privacy ban).'),
      },
      ['id', 'force'],
    ),
  },
  {
    name: 'forget',
    listed: false,
    description: 'Delete every memory of a scope whose text, tag or anchor holds the query, in any case. Needs force: true. Call search first to see the matches; for one memory, call delete.',
    inputSchema: object(
      {
        query: { type: 'string', minLength: 3, description: 'Substring, tag or id; 3 characters or more.' },
        scope: choice(SCOPES, 'project by default.'),
        force: yes('Must be true.'),
      },
      ['query', 'force'],
    ),
  },
  {
    name: 'recover',
    listed: false,
    description: 'Make a deleted memory active again. A superseded id answers with its newest version.',
    inputSchema: object({ id: text('The memory id.'), reason: text('Why, for the audit log.') }, ['id']),
  },
  {
    name: 'backfill_recoverable',
    listed: false,
    description: 'Find deleted memories that can still be restored. It previews them; with apply: true it restores each as a new active version that supersedes the original.',
    inputSchema: object({
      filter: describedObject('Which deleted memories to look at; leave it out for all.', {
        kinds: { type: 'array', items: choice(KINDS), description: 'Only these kinds.' },
        scopes: { type: 'array', items: choice(SCOPES), description: 'Only these scopes.' },
        updatedAfter: text('ISO-8601 lower bound of the update time.'),
        updatedBefore: text('ISO-8601 upper bound of the update time.'),
        requireProvenance: yes('true by default: skip a record with no source and no anchor.'),
      }),
      apply: yes('false by default (preview).'),
    }),
  },
  {
    name: 'verify',
    listed: false,
    description: "Check memories' anchors: a failed check marks a memory stale, a passing one makes it active again.",
    inputSchema: object({ memory_id: text('One memory; leave it out for all.') }),
  },
  {
    name: 'hygiene',
    listed: false,
    description:
      'Clean the store: check anchors, merge memories with the same text, mark contradictions, open reviews for stale and low-confidence memories, and remove expired session memories and expired states (short_lived, recoverable). It never deletes any other live project or global memory.',
    inputSchema: object({
      verify: yes('true by default.'),
      verifyDepth: choice(VERIFY_DEPTHS, 'existence (default): the anchored path exists; content: also its content, symbols, commands and agents; git: also the git blob.'),
      staleReviewDays: number(0, 3650, 'Open a review for a memory stale this many days, 90 by default.'),
      lowConfidenceReviewDays: number(0, 3650, 'Open a review for a low-confidence memory this old, 30 by default.'),
      sessionRetentionDays: number(0, 3650, 'Remove session memories older than this, 7 by default.'),
      purgeDeletedAfterDays: number(0, 3650, 'Remove the deleted memories older than this for good; leave it out to keep them.'),
    }),
  },
  {
    name: 'candidates',
    listed: false,
    description: "The review queue: list, accept, reject, propose (file a review of a memory) or resolve (apply delete, archive or keep to the review's memory). Prefer propose and resolve to a direct delete.",
    inputSchema: object({
      action: choice(['list', 'accept', 'reject', 'propose', 'resolve'], 'list by default.'),
      candidate_id: text('For accept, reject and resolve.'),
      reason: text('The rejection reason, the review reason (propose) or the resolution note (resolve).'),
      include_resolved: yes('List resolved reviews too.'),
      text: text('For propose, required: the text of the proposal.'),
      kind: choice(MODEL_KINDS, 'For propose; the kinds are those of remember.'),
      scope: choice(SCOPES, 'For propose; the scopes are those of remember.'),
      tags: texts('For propose.'),
      anchors: anchorsAsInRemember('For propose.'),
      importance: IMPORTANCE,
      confidence: CONFIDENCE,
      suggested_action: choice(['delete', 'archive', 'investigate', 'update'], 'For propose.'),
      memory_id: text('The memory the review is about (propose).'),
      decision: choice(['delete', 'archive', 'keep'], 'For resolve.'),
    }),
  },
]

export type Input = Record<string, unknown>

/** A daemon call a tool makes: the route and its body, without the project and session every body carries. */
export type Call = { path: string; body: Record<string, unknown> }

const MIN_FORGET = 3

function required(input: Input, key: string): string {
  const value = input[key]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${key} is required`)
  return value
}

function forced(input: Input, what: string): void {
  if (input.force !== true) throw new Error(`force: true is required to ${what}. Pass force: true to authorize; the override is audit-logged.`)
}

/** Only the keys the input gave, so the daemon reads its own defaults for the rest. */
function picked(input: Input, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter(key => input[key] !== undefined).map(key => [key, input[key]]))
}

const REMEMBER_KEYS = ['text', 'kind', 'scope', 'tags', 'anchors', 'audience', 'importance', 'confidence', 'persistence', 'expiresAt', 'supersedes', 'contradicts']
const PATCH_KEYS = ['scope', 'text', 'tags', 'kind', 'anchors', 'audience', 'importance', 'confidence', 'freshness', 'persistence', 'expiresAt', 'contextPolicy', 'status', 'supersedes', 'contradicts', 'force']
const HYGIENE_KEYS = ['verify', 'verifyDepth', 'staleReviewDays', 'lowConfidenceReviewDays', 'sessionRetentionDays', 'purgeDeletedAfterDays']

/** A memory the model writes: a session memory belongs to this session, and each carries its source and this session. */
function rememberCall(input: Input, sessionId: string): Call {
  const memory = picked(input, REMEMBER_KEYS)
  const owner = memory.scope === 'session' ? { ownerSessionId: sessionId } : {}
  return { path: '/memory/remember', body: { input: { ...memory, ...owner, sources: [{ type: sourceTypeOf(input.source), sessionId }] } } }
}

function updateCall(input: Input): Call {
  const patch = picked(input, PATCH_KEYS)
  if (Object.keys(patch).filter(key => key !== 'force').length === 0) throw new Error('at least one field to update is required')
  return { path: '/memory/update', body: { id: required(input, 'id'), patch } }
}

function forgetCall(input: Input): Call {
  const query = required(input, 'query').trim()
  if (query.length < MIN_FORGET) throw new Error(`query must be at least ${MIN_FORGET} characters; a shorter query deletes nearly everything in the scope. Use delete with an id for one memory.`)
  forced(input, 'bulk-delete memories')
  return { path: '/memory/forget', body: { query, scope: input.scope, force: true } }
}

function deleteCall(input: Input): Call {
  forced(input, 'delete a memory')
  return { path: '/memory/delete', body: { id: required(input, 'id'), reason: input.reason, force: true, neverRemind: input.neverRemind === true } }
}

function proposeCall(input: Input): Call {
  const proposal = { ...picked(input, ['text', 'kind', 'scope', 'tags', 'anchors', 'importance', 'confidence']), targetMemoryId: input.memory_id, reviewReason: input.reason, suggestedAction: input.suggested_action }
  required(input, 'text')
  return { path: '/candidates/propose', body: { input: proposal } }
}

function resolveCall(input: Input): Call {
  const decision = required(input, 'decision')
  return { path: '/candidates/resolve', body: { id: required(input, 'candidate_id'), decision, reason: input.reason } }
}

const CANDIDATE_CALLS: Record<string, (input: Input) => Call> = {
  list: input => ({ path: '/candidates/list', body: { includeResolved: input.include_resolved === true } }),
  accept: input => ({ path: '/candidates/accept', body: { id: required(input, 'candidate_id') } }),
  reject: input => ({ path: '/candidates/reject', body: { id: required(input, 'candidate_id'), reason: input.reason ?? 'rejected by the model' } }),
  propose: proposeCall,
  resolve: resolveCall,
}

function candidatesCall(input: Input): Call {
  const action = typeof input.action === 'string' ? input.action : 'list'
  const call = Object.hasOwn(CANDIDATE_CALLS, action) ? CANDIDATE_CALLS[action] : undefined
  if (call === undefined) throw new Error(`unknown action ${action}`)
  return call(input)
}

const statuses = (input: Input): string[] => (input.include_stale === true ? ['active', 'stale'] : ['active'])

const CALLS: Record<string, (input: Input, sessionId: string) => Call> = {
  remember: rememberCall,
  search: input => ({ path: '/memory/search', body: { query: required(input, 'query'), limit: input.limit, includeStale: statuses(input).length > 1 } }),
  search_explain: input => ({ path: '/memory/explain', body: { query: required(input, 'query'), limit: input.limit, includeStale: statuses(input).length > 1 } }),
  for_file: input => ({ path: '/memory/for-file', body: { ...picked(input, ['lineStart', 'lineEnd', 'limit', 'showSuperseded', 'showDeleted']), path: required(input, 'path') } }),
  for_path: input => ({ path: '/memory/for-path', body: { path: required(input, 'path'), limit: input.limit } }),
  graph: input => ({ path: '/memory/graph', body: { query: required(input, 'query'), depth: input.depth, limit: input.limit } }),
  close_pairs: () => ({ path: '/memory/close-pairs', body: {} }),
  gather: input => ({ path: '/memory/gather', body: picked(input, ['statuses', 'kind', 'query', 'limit', 'cursor', 'includeRelations']) }),
  update: updateCall,
  delete: deleteCall,
  forget: forgetCall,
  recover: input => ({ path: '/memory/recover', body: { id: required(input, 'id'), reason: input.reason } }),
  backfill_recoverable: input => ({ path: '/memory/backfill', body: { filter: input.filter, apply: input.apply === true } }),
  verify: input => ({ path: '/memory/verify', body: { id: input.memory_id } }),
  hygiene: input => ({ path: '/memory/hygiene', body: { options: picked(input, HYGIENE_KEYS) } }),
  candidates: candidatesCall,
}

/** The keys the engine carries beside a tool's own arguments. */
const RESERVED = new Set(['tool', 'tool_use_id', 'agentId'])

/**
 * Refuses a field the tool's schema does not name. The engine does not hold a call to the schema, and a
 * dropped field made a wrong call answer as a success (an update with a scope it then took no field for).
 */
function checkFields(name: string, input: Input): void {
  const properties = (TOOLS.find(tool => tool.name === name)?.inputSchema.properties ?? {}) as Record<string, unknown>
  const unknown = Object.keys(input).filter(key => !RESERVED.has(key) && input[key] !== undefined && !Object.hasOwn(properties, key))
  if (unknown.length > 0) throw new Error(`${name} takes no ${unknown.join(', ')}; its fields are ${Object.keys(properties).join(', ')}`)
}

/** The daemon call a tool call becomes; a call the tool's own rules refuse throws with the reason. */
export function callOf(name: string, input: Input, sessionId: string): Call {
  const call = CALLS[name]
  if (call === undefined) throw new Error(`sage-memory has no tool ${name}`)
  checkFields(name, input)
  return call(input, sessionId)
}

/** A line about a change the model made; only the verb is coloured: an addition green, a change yellow, a deletion red. */
const modelLine = (verb: string, kind: 'ok' | 'warn' | 'error', after: string): Line => wordLine('the model ', verb, kind, after)

/** Whether a call wrote a new memory (an accepted proposal is one), which the session counts as added. */
export function addedBy(name: string, value: unknown): boolean {
  if (name === 'candidates') return (value as { memory?: Memory }).memory !== undefined
  return name === 'remember' && (value as Partial<RememberResult>).outcome === 'added'
}

/** The similar memories a remember answered instead of writing, or undefined for any other answer. */
function similarOf(value: unknown): SimilarMemory[] | undefined {
  const result = value as Partial<{ outcome: string; similar: SimilarMemory[] }>
  return result.outcome === 'similar' && Array.isArray(result.similar) ? result.similar : undefined
}

function rememberedLine(input: Input, value: unknown): Line | undefined {
  const similar = similarOf(value)
  if (similar !== undefined) return modelLine('held', 'warn', ` a memory close to ${similar.map(memory => memory.id).join(', ')}: ${openingOf(String(input.text ?? ''))}`)
  const memory = (value as { memory?: Memory }).memory
  if (memory === undefined) return undefined
  const opening = openingOf(memory.text)
  return addedBy('remember', value) ? modelLine('added', 'ok', ` (${scopeLabel(memory.scope)}): ${opening}`) : modelLine('merged', 'warn', ` into ${memory.id}: ${opening}`)
}

/** `: <reason>` when the model gave one. */
function reasonOf(input: Input): string {
  const reason = String(input.reason ?? '').trim()
  return reason === '' ? '' : `: ${reason}`
}

function forgotLine(input: Input, value: unknown): Line | undefined {
  const removed = (value as { removed?: unknown }).removed
  return Array.isArray(removed) && removed.length > 0 ? modelLine('forgot', 'error', ` ${removed.length} memory(ies) matching "${String(input.query).trim()}"`) : undefined
}

/** What accepting a proposal or deciding a review did to a memory; nothing when it changed none. */
function reviewedLine(_input: Input, value: unknown): Line | undefined {
  const { memory, resolution = value } = value as { memory?: Memory; resolution?: unknown }
  if (memory !== undefined) return modelLine('added', 'ok', ` (${scopeLabel(memory.scope)}): ${openingOf(memory.text)}`)
  const { applied, decision, targetMemoryId } = resolution as { applied?: boolean; decision?: string; targetMemoryId?: string }
  if (applied !== true || decision === 'keep') return undefined
  return decision === 'delete' ? modelLine('deleted', 'error', ` ${targetMemoryId}: review`) : modelLine('archived', 'warn', ` ${targetMemoryId}: review`)
}

function backfilledLine(_input: Input, value: unknown): Line | undefined {
  const { recovered = 0 } = value as { recovered?: number }
  return recovered > 0 ? modelLine('recovered', 'ok', ` ${recovered} deleted memory(ies) as new ones`) : undefined
}

const EDIT_LINES: Record<string, (input: Input, value: unknown) => Line | undefined> = {
  remember: rememberedLine,
  update: input => modelLine('updated', 'warn', ` ${String(input.id)}${typeof input.text === 'string' ? `: "${cutAt(input.text, 80)}"` : ''}`),
  delete: input => modelLine('deleted', 'error', ` ${String(input.id)}${reasonOf(input)}`),
  forget: forgotLine,
  recover: input => modelLine('recovered', 'ok', ` ${String(input.id)}${reasonOf(input)}`),
  backfill_recoverable: backfilledLine,
  candidates: reviewedLine,
}

/** The line the person reads after the model added, merged, rewrote, deleted, forgot or recovered memories, or undefined for any other call. */
export function editLine(name: string, input: Input, value: unknown): Line | undefined {
  return EDIT_LINES[name]?.(input, value)
}

/** The tool's short name from the name the engine lists, or undefined for another plugin's tool. */
export function toolName(listed: string): string | undefined {
  return listed.startsWith(TOOL_PREFIX) ? listed.slice(TOOL_PREFIX.length) : undefined
}

/** The most characters of a tool's answer the model reads. */
const MAX_RESULT = 60_000

/** A daemon answer as the model reads it: JSON, cut with a note past `MAX_RESULT`. */
export function resultText(value: unknown): string {
  const text = JSON.stringify(value, null, 1) ?? 'null'
  return text.length <= MAX_RESULT ? text : `${cutAt(text, MAX_RESULT)}\n[cut at ${MAX_RESULT} of ${text.length} characters; narrow the request with limit or a filter]`
}

/**
 * The sentence the model reads before a remember's answer when its text joined a memory a person or a
 * review marked stale: the write leaves that decision standing, which the JSON alone does not say.
 */
export function keptStaleText(name: string, value: unknown): string | undefined {
  const result = value as Partial<{ outcome: string; memory: Memory }>
  if (name !== 'remember' || result.outcome !== 'merged' || result.memory === undefined || !heldStale(result.memory)) return undefined
  const { id, staleReason } = result.memory
  return `Memory ${id} already holds this text and stays stale (marked by ${staleReason === 'review' ? 'a review' : 'a person'}); the new anchors and tags joined it. Only update with status active makes it active again, and only if it holds again.`
}

/** The answer a call gets while the mod is off. */
export const OFF_TEXT = 'sage-memory is off; the person turns it on with /sage-memory on.'
