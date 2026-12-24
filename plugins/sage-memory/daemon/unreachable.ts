import type { Memory, Unreachable } from '../hooks/shared/model.ts'
import { memoryNode } from './graph.ts'
import type { Op } from './op.ts'
import { exactAnchorValue, MIN_IMPORTANCE, MIN_SCORE, reminderScore } from './relevance.ts'
import { selectMemories, sql } from './rows.ts'

/**
 * The memories no reminder can bring, whatever a prompt asks or a tool touches: the gates of
 * `remind.ts` hold them back or no channel looks for them. A memory that only waits for its subject
 * is not one of them.
 */

const LIVE = "SELECT id, data FROM memories WHERE status IN ('active', 'stale') AND scope != 'session' ORDER BY id"

const RELATED = "SELECT 1 FROM edges WHERE relation = 'related' AND (from_node = ? OR to_node = ?) LIMIT 1"

/** The strongest relation a stale memory can reach: a symbol or a command, named exactly. */
const BEST_RELATION = 0.98

function tooLight(memory: Memory): string | undefined {
  return memory.importance < MIN_IMPORTANCE ? `importance ${memory.importance} is below ${MIN_IMPORTANCE}, so every reminder holds it back` : undefined
}

/** An active memory: a global rule and a trigger rule pass no gate, the rest need the importance. */
function activeReason(memory: Memory): string | undefined {
  if (memory.scope === 'global' || memory.anchors.some(anchor => anchor.type === 'trigger')) return undefined
  return tooLight(memory)
}

/** A stale memory comes only with an edit, by the place it is anchored to or by a memory it is linked to. */
function staleReason(op: Op, memory: Memory): string | undefined {
  const light = tooLight(memory)
  if (light !== undefined) return light
  const node = memoryNode(memory.id)
  const isFound = memory.anchors.some(anchor => exactAnchorValue(anchor) !== undefined) || sql(op.store.db, RELATED).get(node, node) !== undefined
  if (!isFound) return 'it is stale and has no anchor an edit could reach it by'
  const best = reminderScore(memory, BEST_RELATION)
  return best < MIN_SCORE ? `it is stale and its best score, ${best.toFixed(2)}, is below ${MIN_SCORE}` : undefined
}

function reasonOf(op: Op, memory: Memory): string | undefined {
  if (memory.contextPolicy === 'never') return 'its policy is never'
  if (memory.audience !== undefined) return memory.status === 'active' ? undefined : 'it is stale, and a subagent starts with active memories only'
  // A glob rule goes with every touch of a file it matches, past every gate, a stale one with an edit.
  if (memory.anchors.some(anchor => anchor.type === 'glob')) return undefined
  return memory.status === 'active' ? activeReason(memory) : staleReason(op, memory)
}

/** The memories of one store that no reminder can bring, each with the reason. */
export function unreachableIn(op: Op): Unreachable[] {
  return selectMemories(op.store.db, LIVE).flatMap(memory => {
    const reason = reasonOf(op, memory)
    return reason === undefined ? [] : [{ memory, reason }]
  })
}
