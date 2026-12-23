import type { Anchor, Candidate, FileMatch, FileMatchVia, FileMemories, HeldBack, Memory, PendingReview, Status } from '../hooks/shared/model.ts'
import type { Op } from './op.ts'
import { descending } from './order.ts'
import { globMatches } from './remind.ts'
import { readMemory, selectCandidates, selectMemories, sql } from './rows.ts'

/**
 * The memories about one file, grouped by how they match it, as an editor shows them beside the
 * file: anchored to it, to a pattern it matches or to a directory above it, anchored to a symbol in it (a symbol under the
 * cursor first), or naming it in their text. Ported from SAGE's `findMemoriesForFile`; reading
 * never changes the store.
 */

export type ForFileOptions = {
  lineStart?: number
  lineEnd?: number
  /** Per group. */
  limit: number
  includeSuperseded: boolean
  includeDeleted: boolean
  sessionId?: string
  allSessions?: boolean
}

type Found = { via: FileMatchVia; strength: number }

const IN_REACH = `
  SELECT m.id AS id, m.data AS data FROM memories m
  WHERE m.status IN (SELECT value FROM json_each(?)) AND (? = 1 OR m.scope != 'session' OR m.owner_session_id = ?)`

function statusesOf(options: ForFileOptions): Status[] {
  const statuses: Status[] = ['active', 'stale', 'contradicted', 'archived']
  if (options.includeSuperseded) statuses.push('superseded')
  if (options.includeDeleted) statuses.push('deleted')
  return statuses
}

function overlaps(options: ForFileOptions, lineStart: number | undefined, lineEnd: number | undefined): boolean {
  const { lineStart: start, lineEnd: end } = options
  if (start === undefined || end === undefined || lineStart === undefined || lineEnd === undefined) return false
  return start <= lineEnd && end >= lineStart
}

/** A symbol anchor under the cursor matches best; one anywhere in the file still matches. */
function symbolMatch(underCursor: boolean): Found {
  return { via: 'anchor_symbol', strength: underCursor ? 0.95 : 0.75 }
}

/** A directory or package anchor at the root or above the file. */
function holdsFile(anchor: Anchor, target: string): boolean {
  if (anchor.type !== 'directory' && anchor.type !== 'package') return false
  return anchor.path === '.' || target.startsWith(`${anchor.path}/`)
}

function matchOfAnchor(anchor: Anchor, target: string, options: ForFileOptions): Found | undefined {
  if (anchor.type === 'glob') return globMatches(anchor.pattern ?? '', target) ? { via: 'anchor_file', strength: 0.85 } : undefined
  if (anchor.path === target) return anchor.type === 'symbol' ? symbolMatch(overlaps(options, anchor.lineStart, anchor.lineEnd)) : { via: 'anchor_file', strength: 0.9 }
  return anchor.path && holdsFile(anchor, target) ? { via: 'anchor_directory', strength: 0.5 } : undefined
}

/** The strongest match among a memory's anchors, whatever order they were written in. */
function anchorMatch(memory: Memory, target: string, options: ForFileOptions): Found | undefined {
  return memory.anchors.flatMap(anchor => matchOfAnchor(anchor, target, options) ?? []).sort((left, right) => right.strength - left.strength)[0]
}

function matchOf(memory: Memory, target: string, basename: string, options: ForFileOptions): Found | undefined {
  const anchored = anchorMatch(memory, target, options)
  if (anchored) return anchored
  return basename !== '' && memory.text.toLowerCase().includes(basename.toLowerCase()) ? { via: 'mention', strength: 0.3 } : undefined
}

const PENDING_REVIEWS = "SELECT id, data FROM candidates WHERE status = 'pending' AND target_memory_id IS NOT NULL ORDER BY created_at"

function reviewOf(candidate: Candidate, now: number): PendingReview {
  const action = candidate.suggestedAction
  return {
    candidateId: candidate.id,
    reason: candidate.reviewReason ?? candidate.kind,
    suggestedAction: action === 'delete' || action === 'archive' || action === 'update' ? action : 'investigate',
    ageDays: Math.max(0, Math.floor((now - Date.parse(candidate.createdAt)) / 86_400_000)),
  }
}

function pendingReviews(op: Op): Map<string, PendingReview> {
  const now = Date.parse(op.now)
  const reviews = new Map<string, PendingReview>()
  for (const candidate of selectCandidates(op.store.db, PENDING_REVIEWS)) {
    if (candidate.targetMemoryId !== undefined) reviews.set(candidate.targetMemoryId, reviewOf(candidate, now))
  }
  return reviews
}

/** The active memory a superseded one points to, when there is one. */
function activeSuccessor(op: Op, memory: Memory): string | undefined {
  if (memory.status !== 'superseded' || memory.supersededBy === undefined) return undefined
  return readMemory(op.store.db, memory.supersededBy)?.status === 'active' ? memory.supersededBy : undefined
}

/** The matches of one store; `target` is the file's path relative to the project root. */
export function fileMatches(op: Op, target: string, options: ForFileOptions): FileMatch[] {
  const basename = target === '.' ? '' : (target.split('/').at(-1) ?? '')
  const reviews = pendingReviews(op)
  const memories = selectMemories(op.store.db, IN_REACH, JSON.stringify(statusesOf(options)), options.allSessions === true ? 1 : 0, options.sessionId ?? null)
  const matches: FileMatch[] = []
  for (const memory of memories) {
    const found = matchOf(memory, target, basename, options)
    if (!found) continue
    const successor = activeSuccessor(op, memory)
    const review = reviews.get(memory.id)
    matches.push({ memory, matchedVia: found.via, matchStrength: found.strength, ...(successor ? { supersededByActiveId: successor } : {}), ...(review ? { pendingReview: review } : {}) })
  }
  return matches
}

const LAST_HELD = `
  SELECT memory_id AS id, at, detail FROM audit_log
  WHERE action = 'memory.held' AND memory_id IN (SELECT value FROM json_each(?))
  ORDER BY id DESC`

/** Each match with the last time a reminder held it back, which the project's log records. */
export function withLastHeld(log: Op, matches: readonly FileMatch[]): FileMatch[] {
  const rows = sql(log.store.db, LAST_HELD).all(JSON.stringify(matches.map(match => match.memory.id))) as Array<{ id: string; at: string; detail: string }>
  const last = new Map<string, HeldBack>()
  for (const row of rows) {
    if (last.has(row.id)) continue
    const detail = JSON.parse(row.detail) as { gate: string; reason: string }
    last.set(row.id, { at: row.at, gate: detail.gate, reason: detail.reason })
  }
  return matches.map(match => {
    const held = last.get(match.memory.id)
    return held === undefined ? match : { ...match, lastHeld: held }
  })
}

function byStrength(left: FileMatch, right: FileMatch): number {
  return right.matchStrength - left.matchStrength || descending(left.memory.updatedAt, right.memory.updatedAt)
}

/** The matches of every store grouped, strongest and newest first, each group cut to the limit. */
export function groupFileMatches(target: string, matches: readonly FileMatch[], limit: number): FileMemories {
  const group = (vias: readonly FileMatchVia[]): FileMatch[] =>
    matches
      .filter(match => vias.includes(match.matchedVia))
      .sort(byStrength)
      .slice(0, limit)
  const primaryMatches = group(['anchor_file', 'anchor_directory'])
  const symbolMatches = group(['anchor_symbol'])
  const relatedMatches = group(['mention'])
  const returned = [...primaryMatches, ...symbolMatches, ...relatedMatches]
  return {
    filePath: target,
    primaryMatches,
    symbolMatches,
    relatedMatches,
    totalCount: returned.length,
    activeCount: returned.filter(match => match.memory.status === 'active').length,
    supersededCount: returned.filter(match => match.memory.status === 'superseded').length,
    reviewPendingCount: returned.filter(match => match.pendingReview !== undefined).length,
  }
}
