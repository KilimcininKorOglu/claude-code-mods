/**
 * The memory record and the inputs that write one: the contract the hooks module and the daemon
 * share. Pure types and constants.
 */

export const SCOPES = ['project', 'global', 'session'] as const
export type Scope = (typeof SCOPES)[number]

export const KINDS = [
  'fact',
  'decision',
  'convention',
  'preference',
  'warning',
  'anti_pattern',
  'workflow',
  'bug_root_cause',
  'file_note',
  'symbol_note',
  'command_note',
  'memory_review',
  'tool_outcome',
  'error_pattern',
  'role_operational',
  'security_signal',
  'fleet_convention',
] as const
export type Kind = (typeof KINDS)[number]

/**
 * What each kind a writer may choose means, in the words the model reads in the remember tool and
 * the consolidator prompt. `memory_review` is left out: only a review candidate carries it.
 */
export const KIND_MEANINGS: Readonly<Record<Exclude<Kind, 'memory_review'>, string>> = {
  fact: 'a verified fact about the project or its environment that lasts',
  decision: 'a choice that was made, with its reason',
  convention: 'a standard every change in this project follows',
  preference: 'how the user wants something done',
  warning: 'what causes damage or a failure when done wrong',
  anti_pattern: 'an approach that failed and must not be repeated, with why',
  workflow: 'the ordered steps of a task that recurs',
  bug_root_cause: 'the verified cause of a bug, with its symptom',
  file_note: 'the job or contract of one file or directory; needs a file or directory anchor',
  symbol_note: 'the contract of one function, class or other symbol; needs a symbol anchor',
  command_note: 'what a command does or verifies; needs a command anchor',
  tool_outcome: 'what the successful output of a command showed',
  error_pattern: 'an error message and what it means in this project',
  role_operational: 'knowledge only one subagent type needs; needs audience.roles',
  security_signal: 'a security finding: an exposed secret, an unsafe pattern or an open risk',
  fleet_convention: 'a rule every agent of a multi-agent team follows',
}

/** The kinds a memory writer may choose. */
export const MODEL_KINDS = Object.keys(KIND_MEANINGS) as Exclude<Kind, 'memory_review'>[]

/** The kinds as `kind: meaning` lines. */
export function kindGuide(): string {
  return Object.entries(KIND_MEANINGS)
    .map(([kind, meaning]) => `${kind}: ${meaning}`)
    .join('; ')
}

/** Kinds that mean nothing without an anchor to bind them. */
export const STRUCTURAL_KINDS: readonly Kind[] = ['file_note', 'symbol_note', 'command_note']

export const STATUSES = ['active', 'stale', 'superseded', 'contradicted', 'archived', 'deleted'] as const
export type Status = (typeof STATUSES)[number]

/** `permanent` is never removed by an automatic pass; `long_lived` is the default. */
export const PERSISTENCES = ['permanent', 'long_lived', 'short_lived'] as const
export type Persistence = (typeof PERSISTENCES)[number]

/** `never` keeps a memory out of every automatic path to the model, `auto` lets relevance decide. */
export const CONTEXT_POLICIES = ['never', 'auto'] as const
export type ContextPolicy = (typeof CONTEXT_POLICIES)[number]

/**
 * Why a memory is stale: `verification` failed its anchors and a later passing check may restore
 * it; `manual` and `review` were decided by a person or a review, and no automatic pass restores
 * them.
 */
export const STALE_REASONS = ['verification', 'manual', 'review'] as const
export type StaleReason = (typeof STALE_REASONS)[number]

export const ANCHOR_TYPES = ['file', 'directory', 'symbol', 'package', 'command', 'test', 'git', 'agent', 'glob', 'trigger'] as const
export type AnchorType = (typeof ANCHOR_TYPES)[number]

/**
 * The events a trigger anchor names, each one the engine hands the model text with: a typed prompt,
 * a tool's result (any result, or only a failed one), a subagent's start, and a context's start.
 */
export const TRIGGER_EVENTS = ['prompt', 'tool', 'tool_error', 'subagent', 'session'] as const
export type TriggerEvent = (typeof TRIGGER_EVENTS)[number]

/** The trigger events a tool's name, path or edited text can narrow. */
export const TOOL_TRIGGER_EVENTS: readonly TriggerEvent[] = ['tool', 'tool_error']

/** Anchor types that name a path in the project, which a `global` memory cannot hold. */
export const PATH_ANCHOR_TYPES: readonly AnchorType[] = ['file', 'directory', 'symbol', 'package', 'test', 'git']

export type Anchor = {
  type: AnchorType
  /** Relative to the project root once stored. */
  path?: string
  symbol?: string
  command?: string
  /** The subagent type an `agent` anchor names. */
  role?: string
  /**
   * The file pattern a `glob` anchor names, relative to the root of whichever project the session
   * works in (`**\/*_test.go`); one with no `/` matches a file's name in any directory. It is never a
   * path, so no root rebases it and no move carries it.
   */
  pattern?: string
  /**
   * The event a `trigger` anchor fires on: each match brings the memory again, outside every budget.
   * Its conditions (`tools`, `pattern`, `symbol`) all hold at once; a memory's anchors are alternatives.
   */
  on?: TriggerEvent
  /** A regular expression the tool's name matches in full, for a `tool` or `tool_error` trigger. */
  tools?: string
  /**
   * A regular expression, with no flags, on what a `tool` trigger's call holds: a Bash command, or each
   * text an edit writes or replaces. Such a trigger is a check before the call: a matching call is
   * refused once with the memory, and no result brings it.
   */
  match?: string
  contentHash?: string
  gitBlobHash?: string
  lineStart?: number
  lineEnd?: number
}

export const SOURCE_TYPES = ['user', 'session', 'tool_result', 'project_instruction', 'file', 'test', 'command', 'legacy_memory'] as const
export type SourceType = (typeof SOURCE_TYPES)[number]

/** The sources a memory writer names for a fact; a fact it concluded itself is from its session. */
export const MODEL_SOURCES = ['user', 'tool_result', 'file', 'test', 'command', 'project_instruction'] as const satisfies readonly SourceType[]

/** `value` when it is one of `allowed`, else `fallback`: how a model's free-form answer maps onto a closed list. */
export function oneOf<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return (allowed as readonly unknown[]).includes(value) ? (value as T) : fallback
}

/** The source a writer named, or `session` for anything else. */
export function sourceTypeOf(value: unknown): SourceType {
  return oneOf<SourceType>(MODEL_SOURCES, value, 'session')
}

export type Source = { type: SourceType; sessionId?: string; toolUseId?: string; path?: string; command?: string; excerptHash?: string }

/** Who gets a memory automatically: subagent types (`roles`) and permission modes (`modes`). */
export type Audience = { roles?: string[]; modes?: string[] }
export const AUDIENCE_KEYS = ['roles', 'modes'] as const

export type Memory = {
  id: string
  revision: number
  scope: Scope
  kind: Kind
  status: Status
  contextPolicy: ContextPolicy
  persistence: Persistence
  text: string
  importance: number
  confidence: number
  freshness: number
  tags: string[]
  anchors: Anchor[]
  audience?: Audience
  sources: Source[]
  supersedes?: string[]
  supersededBy?: string
  contradicts?: string[]
  /** Memories of the same store that are read together with this one; the tool reminder walks to them. */
  related?: string[]
  createdAt: string
  updatedAt: string
  lastAccessedAt?: string
  lastVerifiedAt?: string
  lastUsedAt?: string
  staleReason?: StaleReason
  expiresAt?: string
  reminderCount?: number
  useCount?: number
  /** The Claude Code session a `session` memory belongs to. */
  ownerSessionId?: string
}

/**
 * The most characters a memory's text holds, spaces and punctuation included (the user's choice). Ten
 * memories of this size fit a reminder block whole, and no text passes the embedding model's 512
 * tokens, so no memory is left out of a block or a vector for its length.
 */
export const MAX_NOTE_CHARS = 250

/** How long a state lasts when nobody named its end: a consolidated state without a date, a recovered expired one. */
export const STATE_DAYS = 30

/** Whether a memory holds a trigger anchor, which brings it at its own events instead of with the global rules. */
export function isTriggered(memory: Pick<Memory, 'anchors'>): boolean {
  return memory.anchors.some(anchor => anchor.type === 'trigger')
}

/**
 * Whether a trigger brings the memory at its own events, so the global block leaves it out. A trigger
 * with a `match` only stops a matching call, so a rule that holds no other trigger opens the context
 * with the global rules.
 */
export function comesAtEvents(memory: Pick<Memory, 'anchors'>): boolean {
  return memory.anchors.some(anchor => anchor.type === 'trigger' && anchor.match === undefined)
}

/** The trigger events a subagent's loop raises: its spawn prompt, and its tool results. */
const SUBAGENT_EVENTS: readonly string[] = ['subagent', 'tool', 'tool_error']

/**
 * Whether a rule's trigger can fire in a subagent, which then brings it at its own events: a spawn
 * block that held it too would send it twice. A rule bound only to prompts or context starts cannot.
 */
export function firesInSubagent(memory: Pick<Memory, 'anchors'>): boolean {
  return memory.anchors.some(anchor => anchor.type === 'trigger' && anchor.match === undefined && SUBAGENT_EVENTS.includes(anchor.on ?? ''))
}

/**
 * Whether a memory is stale by a person's or a review's decision, which only an explicit status change
 * undoes: writing its text again does not make it active, unlike a memory a failed anchor check staled.
 */
export function heldStale(memory: Pick<Memory, 'status' | 'staleReason'>): boolean {
  return memory.status === 'stale' && (memory.staleReason === 'manual' || memory.staleReason === 'review')
}

/**
 * A memory that is permanent, of importance 0.9 or more, or a rule with a trigger. The consolidator
 * never names it in `supersedes`, the curator never deletes, rewrites, merges away, splits or lowers
 * it, compact never deletes or merges it away, triage never lets it lose a merge or discards it, and
 * no review deletes it on its own. Hygiene's dedupe still folds a same-text copy of it into the copy
 * it keeps, and a trigger rule that is short_lived is deleted once its end date passes.
 */
export function isProtected(memory: Pick<Memory, 'persistence' | 'importance' | 'anchors'>): boolean {
  return memory.persistence === 'permanent' || memory.importance >= 0.9 || isTriggered(memory)
}

export type RememberInput = {
  text: string
  scope?: Scope
  kind?: Kind
  persistence?: Persistence
  contextPolicy?: ContextPolicy
  tags?: string[]
  audience?: Audience
  importance?: number
  confidence?: number
  freshness?: number
  anchors?: Anchor[]
  sources?: Source[]
  /** Ids this memory replaces; the ones still active or stale become superseded by it. */
  supersedes?: string[]
  contradicts?: string[]
  related?: string[]
  ownerSessionId?: string
  expiresAt?: string
  /**
   * The writer read the similar memories an earlier write answered and states a different fact, so
   * the meaning check is skipped and the memory is written.
   */
  distinct?: boolean
}

/**
 * A live memory close to a new write: in meaning, by the cosine of their embeddings, or by words
 * alone, when `cosine` is absent.
 */
export type SimilarMemory = { id: string; kind: Kind; text: string; cosine?: number }

/** Two live memories of one store whose meaning is close, by their best whole or sentence cosine. */
export type ClosePair = { a: string; b: string; cosine: number }

/**
 * What `remember` did: a new memory, a merge into one with the same text, or nothing, because
 * memories close by words or in meaning exist (`similar`): the writer then updates one of them, or
 * writes again with `distinct`.
 */
export type RememberResult =
  | {
      memory: Memory
      outcome: 'added' | 'merged'
      reactivated: boolean
      /** The ids this write moved to `superseded`. */
      superseded: string[]
    }
  | { outcome: 'similar'; similar: SimilarMemory[] }

/** A `remember` answer that wrote a memory. */
export type RememberWritten = Extract<RememberResult, { memory: Memory }>

export type UpdatePatch = {
  /** Moves a project memory to the global store or back, keeping its id; no other scope moves. */
  scope?: 'project' | 'global'
  text?: string
  tags?: string[]
  persistence?: Persistence
  contextPolicy?: ContextPolicy
  kind?: Kind
  anchors?: Anchor[]
  /** `{}` removes the audience. */
  audience?: Audience
  importance?: number
  confidence?: number
  freshness?: number
  /** The ISO date a short_lived memory's state is expected to end. */
  expiresAt?: string
  status?: Status
  /** Why a move to `stale` happened: `manual` (the default) or `review`. */
  staleReason?: 'manual' | 'review'
  supersedes?: string[]
  contradicts?: string[]
  related?: string[]
  /** The memory that replaces this one; needs the resulting status `superseded`. */
  supersededBy?: string
  /** Needed for `status: 'deleted'`, which then takes no other field. */
  force?: boolean
}

/** What `update` did: the record as stored, and the ids a new `supersedes` entry moved to `superseded`. */
export type UpdateResult = { memory: Memory; superseded: string[] }

export const CANDIDATE_STATUSES = ['pending', 'accepted', 'rejected'] as const
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number]

export const DECISIONS = ['delete', 'archive', 'keep'] as const
export type Decision = (typeof DECISIONS)[number]

export const SUGGESTED_ACTIONS = ['delete', 'archive', 'keep', 'investigate', 'update'] as const
export type SuggestedAction = (typeof SUGGESTED_ACTIONS)[number]

/**
 * A proposal: a new memory to accept, or (kind `memory_review`) a review of an existing memory
 * that a decision resolves.
 */
export type Candidate = {
  id: string
  status: CandidateStatus
  text: string
  kind: Kind
  scope: Scope
  confidence: number
  importance: number
  tags: string[]
  anchors: Anchor[]
  audience?: Audience
  sources: Source[]
  createdAt: string
  updatedAt: string
  /** The memory an accepted proposal became. */
  memoryId?: string
  /** Why the candidate was rejected or how it was resolved. */
  reason?: string
  targetMemoryId?: string
  reviewReason?: string
  suggestedAction?: SuggestedAction
  ownerSessionId?: string
}

export type ProposeInput = Omit<RememberInput, 'persistence' | 'contextPolicy' | 'supersedes' | 'contradicts' | 'freshness' | 'expiresAt'> & {
  targetMemoryId?: string
  reviewReason?: string
  suggestedAction?: SuggestedAction
}

export type Resolution = {
  candidateId: string
  decision: Decision
  targetMemoryId?: string
  /** Whether the target changed: false for a permanent target of `delete`, or a candidate without a target. */
  applied: boolean
  alreadyResolved?: boolean
}

/** The reason of a contradiction's review, with the other memory's id: `flagContradictions` (daemon) and `conflictProposal` (triage) write it. */
export const CONTRADICTED = /^(?:Possible contradiction|the job model found it cannot hold together) with memory (\w+)/

/** An open review as the person is asked about it: the memory it reviews, and the live one it cannot hold together with. */
export type OpenReview = { candidate: Candidate; memory: Memory; other?: Memory }

/** At most this many versions are listed on each side of a memory's history. */
export const MAX_HISTORY = 64

/** A memory with the versions it replaced and the ones that replaced it, each list oldest first. */
export type MemoryHistory = { memory: Memory; older: Memory[]; newer: Memory[] }

/** A memory no reminder can bring, and why. */
export type Unreachable = { memory: Memory; reason: string }

export type BackfillFilter = {
  ids?: string[]
  kinds?: Kind[]
  scopes?: Scope[]
  updatedAfter?: string
  updatedBefore?: string
  /** Skip tombstones with no sources and no anchors. Default true. */
  requireProvenance?: boolean
}

export type BackfillRecord = {
  originalId: string
  newActiveId?: string
  reason: string
  kind: Kind
  scope: Scope
  textPreview: string
  deletedAt: string
}

export type BackfillReport = {
  apply: boolean
  examined: number
  recoverable: number
  recovered: number
  skipped: number
  recoverableRecords: BackfillRecord[]
  skippedRecords: BackfillRecord[]
  byReason: Record<string, number>
}

export type AuditEntry = { at: string; action: string; memoryId?: string; sessionId?: string; detail?: unknown }

/**
 * A memory a reminder may carry: how strongly it relates to the request (0 to 1), its reminder
 * score, and the evidence that brought it (`anchor:`, `query:` and `graph:` reasons).
 */
export type Ranked = { memory: Memory; relationStrength: number; score: number; reasons: string[] }

/** A candidate a gate held back from a reminder, and why. */
export type Rejection = { id: string; gate: 'duplicate' | 'belowScore' | 'reminded' | 'visible' | 'claimed' | 'budget'; reason: string }

/**
 * What the daemon ranks for one reminder, best first, and what its gates held back. `held` lists,
 * uncut, the memories an anchor found that a gate other than `reminded` held back: the evidence of
 * why a note anchored where the tool worked did not come.
 */
export type Ranking = { candidates: Ranked[]; rejected: Rejection[]; held?: Rejection[]; glob?: Ranked[] }

/** The memories a subagent starts with: the ones written for its role or mode, then the ones about its task. */
export type SubagentRanking = { audience: Memory[]; task: Ranked[] }

/** One edge of the memory graph. */
export type GraphEdge = { from: string; to: string; relation: string; weight: number; createdAt: string }

/** One search hit with its score per channel; the vector channel stays empty until embeddings are set up. */
export type SearchHit = { memory: Memory; lexicalScore: number | null; vectorScore: number | null; finalScore: number; source: 'lexical' | 'vector' | 'both' }

export type FileMatchVia = 'anchor_file' | 'anchor_symbol' | 'anchor_directory' | 'mention'

/** A pending review of a memory, shown beside it. */
export type PendingReview = { candidateId: string; reason: string; suggestedAction: 'delete' | 'archive' | 'update' | 'investigate'; ageDays: number }

/** The last time a reminder held a memory back, and why. */
export type HeldBack = { at: string; gate: string; reason: string }

export type FileMatch = { memory: Memory; matchedVia: FileMatchVia; matchStrength: number; supersededByActiveId?: string; pendingReview?: PendingReview; lastHeld?: HeldBack }

/** The memories about one file: anchored to it or its directories, to a symbol in it, or naming it. */
export type FileMemories = {
  filePath: string
  primaryMatches: FileMatch[]
  symbolMatches: FileMatch[]
  relatedMatches: FileMatch[]
  totalCount: number
  activeCount: number
  supersededCount: number
  reviewPendingCount: number
}

/** One page of a listing, newest change first; `nextCursor` reads the next page. */
export type MemoryPage = { memories: Memory[]; nextCursor: string | null; total: number; statusCounts: Record<string, number> }

/** A page of memories with the graph edges of its first ten. */
export type GatheredPage = MemoryPage & { relations: GraphEdge[]; relationsScanned: number }

export type StoreStats = { total: number; byStatus: Record<Status, number>; byKind: Record<string, number>; edges: number }

/**
 * How deep a check reads an anchor: `existence` whether its path is there and of the right kind,
 * `content` also its content hash, symbol, command and agent, `git` also its git blob.
 */
export const VERIFY_DEPTHS = ['existence', 'content', 'git'] as const
export type VerifyDepth = (typeof VERIFY_DEPTHS)[number]

/** `verified` passed every check its depth runs, `stale` found the anchor broken, `unknown` could not tell. */
export type VerificationStatus = 'verified' | 'stale' | 'unknown'

export type AnchorVerification = { anchor: Anchor; status: VerificationStatus; reason: string; contentHash?: string; gitBlobHash?: string }

export type MemoryVerification = { memoryId: string; status: VerificationStatus; checkedAt: string; anchors: AnchorVerification[] }

/** What a verification found and changed: the memories it moved to stale, and the ones it moved back to active. */
export type VerifyReport = { results: MemoryVerification[]; staled: string[]; reactivated: string[] }

/** The settings of a hygiene run; a field left out takes SAGE's default. */
export type HygieneOptions = {
  /** Check the anchors of the active memories and of the ones verification made stale. Default true. */
  verify?: boolean
  /** Default `existence`. */
  verifyDepth?: VerifyDepth
  /** A stale memory untouched this many days gets a review. Default 90. */
  staleReviewDays?: number
  /** A memory under 0.5 confidence untouched this many days gets a review. Default 30. */
  lowConfidenceReviewDays?: number
  /** A session memory without `expiresAt` is deleted this many days after its last change. Default 7. */
  sessionRetentionDays?: number
  /** Tombstones this many days old are removed for good. Off unless given. */
  purgeDeletedAfterDays?: number
}

/** What one hygiene run changed in one store; every count is of memories written, or of sessions for `sessionsForgotten`. */
export type HygieneReport = {
  store: 'project' | 'global'
  automatic: boolean
  startedAt: string
  completedAt: string
  depth: VerifyDepth | 'off'
  checked: number
  verified: number
  staled: number
  reactivated: number
  /** Superseded by an active memory of the same text. */
  merged: number
  /** Embedded because they lacked a current vector; 0 while embeddings are not set up. */
  embedded: number
  contradictions: number
  reviewsOpened: number
  sessionDeleted: number
  /** States (short_lived, not session) whose end date passed, deleted recoverably. */
  expiredDeleted: number
  /** Pending reviews closed because the memory they review is gone. */
  reviewsClosed: number
  purged: number
  /** Sessions whose transcripts Claude Code deleted, and whose reminder records went with them. */
  sessionsForgotten: number
  /** What the run left undone, and why. */
  notes: string[]
  /** The daemon closed before the run ended; the counts are what it did until then. */
  stopped?: boolean
}

/** What a hygiene request did in one store: ran it, started it in the background, or found one that runs now or ran within the hour. */
export type HygieneRun = { state: 'done'; report: HygieneReport } | { state: 'started' } | { state: 'running' } | { state: 'recent'; lastAt: string }

/** A move that took anchors with it, as paths relative to the project root, and the memories whose anchors moved. */
export type RemapMove = { from: string; to: string; memories: string[] }

/**
 * What a remap did: the moves that took anchors with them, how many moves the hourly limit held
 * back, and what checking the moved memories again changed.
 */
export type RemapReport = { moves: RemapMove[]; limited: number; staled: string[]; reactivated: string[] }
