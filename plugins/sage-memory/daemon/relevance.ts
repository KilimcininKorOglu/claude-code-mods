import type { Anchor, Kind, Memory, Persistence, SearchHit } from '../hooks/shared/model.ts'
import { clamp01 } from './rules.ts'
import type { WordEvidence } from './words.ts'

/**
 * How strongly a memory relates to what a reminder is about, on the one scale every retrieval
 * channel shares, and the reminder score that ranks the candidates. Ported from SAGE's retrieval
 * scoring, whose gates are calibrated to a relation floor of 0.85.
 */

export type Relevance = { strength: number; reasons: string[] }

const NONE: Relevance = { strength: 0, reasons: [] }

/** A tool reminder carries only a memory related at least this strongly. */
export const RELATION_FLOOR = 0.85
/** A tool reminder carries only a memory whose reminder score reaches this. */
export const MIN_SCORE = 0.65
/** A tool reminder carries only a memory at least this important. */
export const MIN_IMPORTANCE = 0.5
/** A prompt reminder needs this much relevance before its score counts. */
export const TURN_MIN_RELEVANCE = 0.62

/** An anchor's own value as a query would spell it; too short a value matches by accident. */
export function exactAnchorValue(anchor: Anchor): string | undefined {
  const value = anchor.symbol ?? anchor.command ?? anchor.path ?? anchor.role
  if (!value) return undefined
  const normalized = value.normalize('NFKC').toLowerCase().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (normalized === '.' || normalized.length < 4) return undefined
  return isCommonWord(anchor, normalized) ? undefined : normalized
}

/**
 * A directory right under the project root is one word, which a file tool's query spells for every path
 * below it; a branch named by one word, such as `main`, is a word of many prompts that do not mean it.
 */
function isCommonWord(anchor: Anchor, value: string): boolean {
  if (value.includes('/')) return false
  return anchor.type === 'directory' || (anchor.type === 'git' && /^\p{L}+$/u.test(value))
}

const WORD_CHARACTER = /[\p{L}\p{N}_$]/u

/** Whether the query spells the value out as a whole: `src/a.ts` is no part of `src/a.tsx`, nor `run` of `prune`. */
function spelledOut(query: string, value: string): boolean {
  for (let at = query.indexOf(value); at !== -1; at = query.indexOf(value, at + 1)) {
    if (!WORD_CHARACTER.test(query.charAt(at - 1)) && !WORD_CHARACTER.test(query.charAt(at + value.length))) return true
  }
  return false
}

function exactAnchorMatch(memory: Memory, normalizedQuery: string): Relevance | undefined {
  for (const anchor of memory.anchors) {
    const exact = exactAnchorValue(anchor)
    if (exact && spelledOut(normalizedQuery, exact)) {
      return { strength: anchor.type === 'symbol' || anchor.type === 'command' ? 0.98 : 0.96, reasons: [`query:exact-${anchor.type}`] }
    }
  }
  return undefined
}

/**
 * What a query names of a memory: one of its anchor values spelled out in the query. Shared words are
 * weighed against the store they come from (`daemon/words.ts`), so a memory alone has no word evidence.
 */
export function memoryQueryRelevance(memory: Memory, query: string): Relevance {
  return exactAnchorMatch(memory, query.normalize('NFKC').toLowerCase().replace(/\\/g, '/')) ?? NONE
}

/** The relevance of word evidence: enough for a prompt reminder, never for a tool reminder's relation floor. */
function wordRelevance(words: WordEvidence | undefined): Relevance {
  return words ? { strength: TURN_MIN_RELEVANCE, reasons: [`query:words:${words.terms.slice(0, 4).join(',')}`] } : NONE
}

function stronger(first: Relevance, second: Relevance): Relevance {
  return { strength: Math.max(first.strength, second.strength), reasons: [...first.reasons, ...second.reasons] }
}

/**
 * The cosine at which a vector hit is as strong as the relation floor. A hit's cosine is the best of
 * the memory's whole text and each of its sentences. Measured on mpnet with 333 real memories, 30
 * Turkish questions on a later sentence, 20 on a memory's topic and 30 unrelated ones: 16 of 30 and
 * 12 of 20 reach it with their own memory, and no unrelated question finds a memory there.
 */
export const SEMANTIC_PIVOT_COSINE = 0.6
/**
 * The cosine at which a vector hit is as strong as a prompt reminder's relevance floor: 20 of 30
 * sentence questions and 15 of 20 topic questions reach it with their own memory, and 1 of 30
 * unrelated ones with some memory (the whole-text vector alone at 0.46: 11 of 30, 11 of 20 and 5 of
 * 30). On a file tool's reminder a vector hit below it can pass no gate; a prompt and a search take
 * memories from the lower `MEANING_FLOOR_COSINE` up.
 */
export const SEMANTIC_FLOOR_COSINE = 0.55
const SEMANTIC_SLOPE = (RELATION_FLOOR - TURN_MIN_RELEVANCE) / (SEMANTIC_PIVOT_COSINE - SEMANTIC_FLOOR_COSINE)
/** Semantics never claims the certainty of an exact anchor match. */
const SEMANTIC_MAX_STRENGTH = 0.94

/**
 * A vector hit's cosine on the scale every channel shares: the line through the floor (0.62) and
 * the pivot (0.85), capped below an exact anchor. SAGE's line was calibrated for MiniLM, whose
 * cosines run higher; on the multilingual model it would put 0.62 at a cosine of 0.155, where
 * unrelated questions already find memories.
 */
export function memorySemanticRelevance(cosine: number | null): Relevance {
  if (cosine === null || !Number.isFinite(cosine)) return NONE
  const strength = Math.min(SEMANTIC_MAX_STRENGTH, RELATION_FLOOR + (cosine - SEMANTIC_PIVOT_COSINE) * SEMANTIC_SLOPE)
  return strength > 0 ? { strength, reasons: [`query:semantic-cosine:${cosine.toFixed(2)}`] } : NONE
}

/** A search hit's relevance: the stronger of its lexical and semantic evidence, with the reasons of both. */
export function hitRelevance(hit: Pick<SearchHit, 'memory' | 'vectorScore'>, query: string): Relevance {
  const lexical = memoryQueryRelevance(hit.memory, query)
  const semantic = memorySemanticRelevance(hit.vectorScore)
  return { strength: Math.max(lexical.strength, semantic.strength), reasons: [...lexical.reasons, ...semantic.reasons] }
}

/**
 * The highest cosine an unrelated question reached on this model: 0.33 to 0.40 for 10 questions in each
 * of English, Turkish, German, Russian, Japanese and Chinese against the same memories. A memory whose
 * meaning stays at or under it shares no topic with the prompt, whatever words they share.
 */
export const NOISE_COSINE = 0.4

/**
 * The cosine above which a memory reaches a prompt or a search on its meaning alone. At 0.55, 16 of
 * 48 bench questions in English, Turkish and Japanese lost a memory whose cosine was 0.40 to 0.55. At
 * the noise floor (0.40), on 300 bench memories, each question also brought 1.54 to 1.97 memories of
 * another topic and 5 of 40 topic-less messages brought some memory; at 0.45, 0.56 to 0.75 and 4 of
 * 40, with 32, 27 and 31 of 48 questions reaching their memory against 36, 31 and 32 at 0.40.
 */
export const MEANING_FLOOR_COSINE = 0.45

/**
 * A prompt hit's relevance. With embeddings the meaning decides: a memory whose cosine is above the
 * meaning floor (`floor`) is relevant enough for a prompt, whatever words it shares; between the noise
 * floor and the meaning floor its shared words decide; at or under the noise floor only an anchor the
 * prompt names (a file, a symbol, a command) counts. Words alone admitted a memory in any language they
 * happened to match: in 57 measured prompts, 230 of 253 unwanted memories came with word evidence.
 * Without embeddings the words are the only evidence there is. `words` is the memory's word evidence
 * from the store (`wordEvidence`), undefined when its shared words are too common to single it out.
 */
export function promptRelevance(hit: Pick<SearchHit, 'memory' | 'vectorScore'>, query: string, words: WordEvidence | undefined, withMeaning: boolean, floor: number): Relevance {
  const exact = memoryQueryRelevance(hit.memory, query)
  const lexical = stronger(exact, wordRelevance(words))
  // A memory without a current vector waits for its fill; until then its words are the evidence, as without embeddings.
  if (!withMeaning || hit.vectorScore === null) return lexical
  if (hit.vectorScore <= NOISE_COSINE) return exact
  if (hit.vectorScore <= floor) return lexical
  const semantic = memorySemanticRelevance(hit.vectorScore)
  const strength = Math.max(TURN_MIN_RELEVANCE, lexical.strength, semantic.strength)
  return { strength, reasons: [...lexical.reasons, `query:semantic-cosine:${hit.vectorScore.toFixed(2)}`] }
}

function structuralKeys(memory: Memory): Set<string> {
  const keys = new Set<string>()
  for (const anchor of memory.anchors) {
    const value = exactAnchorValue(anchor)
    if (value) keys.add(`${anchor.type}:${value}`)
  }
  return keys
}

/** The seed a `related` link joins to the memory, in either direction. */
function relatedSeed(memory: Memory, seeds: readonly Memory[]): Memory | undefined {
  return seeds.find(seed => (memory.related ?? []).includes(seed.id) || (seed.related ?? []).includes(memory.id))
}

/**
 * The corroboration a graph neighbour needs: a `related` link to a seed, an anchor it shares with
 * a seed, or two shared tags.
 */
export function memoryStructuralRelevance(memory: Memory, seeds: readonly Memory[]): Relevance {
  const linked = relatedSeed(memory, seeds)
  if (linked) return { strength: 0.88, reasons: [`graph:related:${linked.id}`] }
  const keys = structuralKeys(memory)
  const tagsOf = (owner: Memory): string[] => owner.tags.map(tag => tag.normalize('NFKC').toLowerCase())
  const tags = new Set(tagsOf(memory))
  for (const seed of seeds) {
    const shared = [...structuralKeys(seed)].find(key => keys.has(key))
    if (shared) return { strength: 0.86, reasons: [`graph:shared-anchor:${shared}`] }
    const sharedTags = [...new Set(tagsOf(seed))].filter(tag => tags.has(tag))
    if (sharedTags.length >= 2) return { strength: 0.72, reasons: [`graph:shared-tags:${sharedTags.slice(0, 3).join(',')}`] }
  }
  return NONE
}

/**
 * A directory anchor relates to the paths below it as far down as the directory itself lies under the
 * project root: a top-level directory to the files right under it, a directory two levels down to two
 * levels below it. Within that reach a file right under it relates at 0.94, less for each level
 * deeper, never below 0.86, so it passes the reminder's relation floor (0.85) while the closer
 * directory still ranks first. Past that reach the relation falls below the floor, 0.05 for each
 * level, because a directory near the root holds most of the project, and its memories then come
 * only when the query or the embeddings find them.
 */
const ANCESTOR_START = 0.96
const ANCESTOR_DECAY_PER_LEVEL = 0.02
const ANCESTOR_MIN = RELATION_FLOOR + 0.01
const PAST_REACH_DECAY = 0.05

function ancestorStrength(anchorDepth: number, distance: number): number {
  const past = distance - anchorDepth
  if (past > 0) return Math.max(0, RELATION_FLOOR - past * PAST_REACH_DECAY)
  return Math.max(ANCESTOR_MIN, ANCESTOR_START - distance * ANCESTOR_DECAY_PER_LEVEL)
}

function anchorPathRelation(anchor: Anchor, relPath: string, depth: number): Relevance | undefined {
  const path = anchor.path
  if (!path) return undefined
  if (path === relPath) {
    return { strength: anchor.type === 'symbol' || anchor.type === 'command' ? 0.98 : 0.95, reasons: [`anchor:exact-${anchor.type}:${path}`] }
  }
  if (!relPath.startsWith(`${path}/`)) return undefined
  const anchorDepth = path.split('/').filter(Boolean).length
  const distance = depth - anchorDepth
  return { strength: ancestorStrength(anchorDepth, distance), reasons: [`anchor:ancestor:${path}+${distance}`] }
}

/**
 * How strongly a memory's anchors relate to a path the tool touched: the path itself (a symbol in
 * it the strongest), or a directory above it, weaker with each level. Every anchor that carries a
 * path counts, and the strongest wins whatever the anchor order.
 */
export function pathAnchorRelation(memory: Memory, relPath: string): Relevance | undefined {
  if (!relPath || relPath === '.') return undefined
  const depth = relPath.split('/').filter(Boolean).length
  let best: Relevance | undefined
  for (const anchor of memory.anchors) {
    const found = anchorPathRelation(anchor, relPath, depth)
    if (found && (!best || found.strength > best.strength)) best = found
  }
  return best === undefined ? undefined : withinReach(memory, best)
}

/** The importance from which a directory's memory reaches every file below it. */
export const DEEP_REACH_IMPORTANCE = 0.9

/**
 * A memory of importance 0.9 or more on a directory states a rule for all of it, so a file past the
 * directory's reach still relates at the floor's edge (0.86): it comes, yet a file's own anchor and
 * every closer directory still rank before it. A note of default importance keeps the reach, because
 * a directory near the root holds most of the project.
 */
function withinReach(memory: Memory, found: Relevance): Relevance {
  const pastReach = found.strength < RELATION_FLOOR && found.reasons.some(reason => reason.startsWith('anchor:ancestor:'))
  if (!pastReach || memory.importance < DEEP_REACH_IMPORTANCE) return found
  return { strength: ANCESTOR_MIN, reasons: [...found.reasons, 'anchor:important-reach'] }
}

/** The memory's own weight, before any relation: importance counts most. */
export function metadataScore(memory: Memory): number {
  return (memory.importance * 3 + memory.confidence * 2 + memory.freshness) / 6
}

const PERSISTENCE_BOOST: Record<Persistence, number> = { permanent: 0.08, long_lived: 0.04, short_lived: -0.08 }

const DURABLE_KINDS: ReadonlySet<Kind> = new Set<Kind>([
  'fact',
  'decision',
  'convention',
  'warning',
  'anti_pattern',
  'workflow',
  'bug_root_cause',
  'file_note',
  'symbol_note',
  'command_note',
  'tool_outcome',
  'error_pattern',
  'role_operational',
  'security_signal',
  'fleet_convention',
])

/**
 * A memory the model drew on gains. A memory with no counted use loses nothing: a use is only what
 * the plugin could see, so a reminded memory the model followed without a visible trace is no
 * evidence against the memory.
 */
function usageTerm(memory: Memory): number {
  const uses = memory.useCount ?? 0
  return uses > 0 ? Math.min(0.14, 0.05 + uses * 0.02) : 0
}

/**
 * The score a tool reminder ranks and gates by: metadata and relation weigh alike, then
 * persistence, a durable kind, use, and anchoring move it a little. Clamped to 0..1.
 */
export function reminderScore(memory: Memory, relationStrength: number): number {
  const raw =
    metadataScore(memory) * 0.48 +
    relationStrength * 0.48 +
    PERSISTENCE_BOOST[memory.persistence] +
    (DURABLE_KINDS.has(memory.kind) ? 0.04 : 0) +
    usageTerm(memory) +
    (memory.anchors.length > 0 ? 0.04 : -0.05)
  return clamp01(raw)
}

/** How much of a prompt reminder's score the metadata alone carries; relevance carries the rest. */
const METADATA_WEIGHT = 0.3

/** The score a prompt reminder gates by: the metadata scaled by relevance, then use and anchoring; no counted use costs nothing (see `usageTerm`). */
export function turnScore(memory: Memory, relevance: number): number {
  const uses = memory.useCount ?? 0
  const useBoost = uses > 0 ? Math.min(0.1, 0.04 + uses * 0.015) : 0
  const anchorBoost = memory.anchors.length > 0 ? 0.03 : -0.04
  return clamp01(metadataScore(memory) * (METADATA_WEIGHT + relevance * (1 - METADATA_WEIGHT)) + useBoost + anchorBoost)
}
