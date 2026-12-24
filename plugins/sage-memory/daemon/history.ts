import type { DatabaseSync } from 'node:sqlite'
import { MAX_HISTORY, type Memory, type MemoryHistory } from '../hooks/shared/model.ts'
import { ascending } from './order.ts'
import { SUCCESSORS } from './recover.ts'
import { readMemory, selectMemories } from './rows.ts'

/**
 * The versions of a memory, read from the `supersedes` links. A merge has several older versions and a
 * split several newer ones, of which only the first is named by `supersededBy`, so both directions
 * read the links of both sides. A text rewritten in place leaves no version behind.
 */

const PREDECESSORS = "SELECT id, data FROM memories WHERE json_extract(data, '$.supersededBy') = ?"

function readAll(db: DatabaseSync, ids: readonly string[]): Memory[] {
  return ids.map(id => readMemory(db, id)).filter(memory => memory !== undefined)
}

function olderOf(db: DatabaseSync, memory: Memory): Memory[] {
  return [...readAll(db, memory.supersedes ?? []), ...selectMemories(db, PREDECESSORS, memory.id)]
}

function newerOf(db: DatabaseSync, memory: Memory): Memory[] {
  return [...readAll(db, memory.supersededBy === undefined ? [] : [memory.supersededBy]), ...selectMemories(db, SUCCESSORS, memory.id)]
}

/** Every memory `next` leads to from `start`, each once, at most `MAX_HISTORY`, oldest first. */
function chain(start: Memory, next: (memory: Memory) => Memory[]): Memory[] {
  const found = new Map([[start.id, start]])
  // A Map walks the entries added while it is walked, so each found memory is followed in its turn.
  for (const memory of found.values()) {
    for (const linked of next(memory)) if (found.size <= MAX_HISTORY && !found.has(linked.id)) found.set(linked.id, linked)
  }
  found.delete(start.id)
  return [...found.values()].sort((left, right) => ascending(left.createdAt, right.createdAt) || ascending(left.id, right.id))
}

/** The history of a memory in the store that holds it, or null when this one does not. */
export function historyIn(db: DatabaseSync, id: string): MemoryHistory | null {
  const memory = readMemory(db, id)
  if (memory === undefined) return null
  return { memory, older: chain(memory, one => olderOf(db, one)), newer: chain(memory, one => newerOf(db, one)) }
}
