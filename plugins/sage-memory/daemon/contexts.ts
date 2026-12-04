import type { DatabaseSync } from 'node:sqlite'
import type { Op } from './op.ts'
import { selectIds, sql } from './rows.ts'

/**
 * Context epochs: which memories each loop of a session (the main loop, or a subagent by its id)
 * was already reminded of since its context last started over. A compaction or `/clear` starts a
 * new epoch, so a memory goes to one context once. Kept in the project's store for the memories
 * of both stores; a memory id is unique across them. Hygiene drops a session's records once Claude
 * Code deleted its transcript, since the session can no longer be resumed.
 */

const EPOCH = 'SELECT epoch FROM contexts WHERE session_id = ? AND loop_id = ?'

const NEXT_EPOCH = `
  INSERT INTO contexts (session_id, loop_id, epoch, updated_at) VALUES (?, ?, 1, ?)
  ON CONFLICT (session_id, loop_id) DO UPDATE SET epoch = epoch + 1, updated_at = excluded.updated_at
  RETURNING epoch`

const DROP_EARLIER = 'DELETE FROM reminders WHERE session_id = ? AND loop_id = ? AND epoch < ?'

const REMINDED = 'SELECT memory_id FROM reminders WHERE session_id = ? AND loop_id = ? AND epoch = ?'

/** A memory reminded again in one epoch (its text changed since) keeps its first trigger and takes the new time. */
const MARK = `
  INSERT INTO reminders (session_id, loop_id, epoch, memory_id, trigger, at) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (session_id, loop_id, epoch, memory_id) DO UPDATE SET at = excluded.at`

const REMINDED_AT = 'SELECT memory_id, at FROM reminders WHERE session_id = ? AND loop_id = ? AND epoch = ?'

/** A loop's current epoch; one that never started over is at 0. */
export function epochOf(db: DatabaseSync, sessionId: string, loop: string): number {
  const row = sql(db, EPOCH).get(sessionId, loop) as { epoch: number } | undefined
  return row?.epoch ?? 0
}

/** Starts a loop's context over, and forgets what the earlier epochs were reminded of. */
export function nextEpoch(op: Op, sessionId: string, loop: string): number {
  const { epoch } = sql(op.store.db, NEXT_EPOCH).get(sessionId, loop, op.now) as { epoch: number }
  sql(op.store.db, DROP_EARLIER).run(sessionId, loop, epoch)
  return epoch
}

/** The memories this loop's current context was already reminded of; none without a session and a loop. */
export function remindedIn(db: DatabaseSync, sessionId: string | undefined, loop: string | undefined): Set<string> {
  if (sessionId === undefined || loop === undefined) return new Set()
  const rows = sql(db, REMINDED).all(sessionId, loop, epochOf(db, sessionId, loop)) as Array<{ memory_id: string }>
  return new Set(rows.map(row => row.memory_id))
}

/** When this loop's current context was last reminded of each memory, by memory id. */
export function remindedAt(db: DatabaseSync, sessionId: string, loop: string): Map<string, string> {
  const rows = sql(db, REMINDED_AT).all(sessionId, loop, epochOf(db, sessionId, loop)) as Array<{ memory_id: string; at: string }>
  return new Map(rows.map(row => [row.memory_id, row.at]))
}

/** Records that the loop's current context was reminded of these memories. */
export function markReminded(op: Op, reminder: { sessionId: string; loop: string; ids: readonly string[]; trigger: string }): void {
  const epoch = epochOf(op.store.db, reminder.sessionId, reminder.loop)
  for (const id of new Set(reminder.ids)) sql(op.store.db, MARK).run(reminder.sessionId, reminder.loop, epoch, id, reminder.trigger, op.now)
}

/** A loop's role and mode, kept apart from its epoch, which only a new context moves. */
const SET_AUDIENCE = `
  INSERT INTO contexts (session_id, loop_id, epoch, updated_at, role, mode) VALUES (?, ?, 0, ?, ?, ?)
  ON CONFLICT (session_id, loop_id) DO UPDATE SET role = excluded.role, mode = excluded.mode`

const AUDIENCE = 'SELECT role, mode FROM contexts WHERE session_id = ? AND loop_id = ?'

/** The role a subagent loop was spawned as, and its permission mode when it had one. */
export type LoopAudience = { role: string; mode?: string }

/** Records the role and mode a subagent loop was spawned with. */
export function setLoopAudience(op: Op, sessionId: string, loop: string, audience: LoopAudience): void {
  sql(op.store.db, SET_AUDIENCE).run(sessionId, loop, op.now, audience.role, audience.mode ?? null)
}

/** The role and mode a loop was spawned with; none for the main loop or a loop spawned before roles were kept. */
export function loopAudience(db: DatabaseSync, sessionId: string, loop: string): LoopAudience | undefined {
  const row = sql(db, AUDIENCE).get(sessionId, loop) as { role: string | null; mode: string | null } | undefined
  if (row?.role == null) return undefined
  return row.mode === null ? { role: row.role } : { role: row.role, mode: row.mode }
}

const RECORDED = 'SELECT session_id AS id FROM reminders UNION SELECT session_id FROM contexts'

/** Every session the store keeps reminder records of. */
export function recordedSessions(db: DatabaseSync): string[] {
  return selectIds(db, RECORDED)
}

/** Drops every reminder record of the sessions; answers how many of them had any. */
export function forgetSessions(op: Op, sessionIds: readonly string[]): number {
  let forgotten = 0
  for (const id of sessionIds) {
    const reminders = Number(sql(op.store.db, 'DELETE FROM reminders WHERE session_id = ?').run(id).changes)
    const contexts = Number(sql(op.store.db, 'DELETE FROM contexts WHERE session_id = ?').run(id).changes)
    if (reminders + contexts > 0) forgotten++
  }
  return forgotten
}
