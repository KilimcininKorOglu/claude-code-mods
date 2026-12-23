import { describe, expect, test, tier } from 'claude-code/testing'
import { actionOf, containedMerge, containsVerdictOf, judgedOf, judgedTimes, mergeOf, mergePatch, mergesOf, mergeVerdictOf, oldestFirst, pairKey, pairsOf, patchOf, preFilter, proposalsToFile, ratingOf, valueScore } from '../hooks/triage'
import type { Candidate, Memory } from '../hooks/shared/model'

tier('user')

const NOW = Date.parse('2026-09-28T12:00:00Z')

function memory(id: string, extra: Partial<Memory> = {}): Memory {
  return {
    id, revision: 1, scope: 'project', kind: 'fact', status: 'active', contextPolicy: 'auto', persistence: 'long_lived', text: `Memory ${id} states one durable project fact.`,
    importance: 0.6, confidence: 0.8, freshness: 1, tags: [], anchors: [], sources: [], createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', ...extra,
  }
}

describe('triage', () => {
  test('phase 1 keeps the strong cases first and discards only clear debris', () => {
    expect(preFilter(memory('a', { importance: 0.95, text: 'wip: x' }), NOW).verdict).toBe('keep')
    // An answer that names a memory to say it is wrong counts as a use, so a use keeps nothing by itself.
    expect(preFilter(memory('u', { useCount: 1, text: 'The daemon needs an explicit reload to reconnect.' }), NOW).verdict).toBe('uncertain')
    expect(preFilter(memory('b', { text: 'Test suite must run from the repository root.' }), NOW).verdict).toBe('uncertain')
    expect(preFilter(memory('c', { text: 'WIP: try the other parser today' }), NOW)).toEqual({ verdict: 'discard', reasons: ['text starts with a transient marker'] })
    expect(preFilter(memory('d', { expiresAt: '2026-09-01T00:00:00Z' }), NOW).reasons).toEqual(['expired at 2026-09-01T00:00:00Z'])
  })

  test('a rule with a trigger is protected: phase 1 keeps it whatever its text, and it never loses a merge', () => {
    const trigger = { anchors: [{ type: 'trigger' as const, on: 'tool' as const, tools: 'Bash' }] }
    expect(preFilter(memory('r', { ...trigger, text: 'wip: always run rg' }), NOW)).toEqual({ verdict: 'keep', reasons: ['trigger rule'] })
    const rule = memory('rule', { ...trigger, text: 'Search with rg.' })
    const longer = memory('long', { text: 'Search code and files with rg, never grep, in every Bash command of every project.' })
    expect(mergeOf({ a: longer, b: rule })).toMatchObject({ keeper: { id: 'rule' }, loser: { id: 'long' } })
  })

  test('a merge stays inside one store: a global memory and a project memory never merge, whichever question answered', () => {
    const local = memory('local', { text: 'Search code with rg in this repository.' })
    const shared = memory('shared', { scope: 'global', text: 'Search code with rg, never grep, in every Bash command.' })
    expect(mergeOf({ a: local, b: shared })).toBe(undefined)
    expect(containedMerge({ a: local, b: shared, close: true }, true, false)).toBe(undefined)
    expect(containedMerge({ a: local, b: shared, close: true }, false, true)).toBe(undefined)
    expect(containedMerge({ a: local, b: shared, close: true }, true, true)).toBe(undefined)
    // A session memory lives in the project store, so it still merges with a project memory.
    expect(mergeOf({ a: local, b: memory('session', { scope: 'session' }) })).not.toBe(undefined)
  })

  test("the keeper takes an active loser's anchors, but not a stale loser's, whose file may be gone", () => {
    const keeper = memory('k', { anchors: [{ type: 'file', path: 'a.ts' }], supersedes: ['old'] })
    const loser = memory('l', { anchors: [{ type: 'file', path: 'a.ts' }, { type: 'command', command: 'make serve' }] })
    expect(mergePatch(keeper, loser)).toEqual({ supersedes: ['old', 'l'], anchors: [{ type: 'file', path: 'a.ts' }, { type: 'command', command: 'make serve' }] })
    expect(mergePatch(keeper, { ...loser, status: 'stale' })).toEqual({ supersedes: ['old', 'l'], anchors: [{ type: 'file', path: 'a.ts' }] })
  })

  test('phase 1 keeps a state until its end date, so the model never rates it down as transient before then', () => {
    const state = { persistence: 'short_lived' as const, text: 'Staging still runs 3.4.1 until the database migration lands.' }
    expect(preFilter(memory('s', { ...state, expiresAt: '2026-10-15T00:00:00Z' }), NOW)).toEqual({ verdict: 'keep', reasons: ['state until 2026-10-15T00:00:00Z'] })
    expect(preFilter(memory('t', { ...state, expiresAt: '2026-09-15T00:00:00Z' }), NOW).verdict).toBe('discard')
  })

  test('a state past its end date is discarded whatever its kind or trigger, as the daily hygiene deletes it; importance 0.9 keeps it', () => {
    const ended = { persistence: 'short_lived' as const, expiresAt: '2026-09-15T00:00:00Z' }
    const decision = memory('d', { ...ended, kind: 'decision', text: 'Releases are frozen until the audit ends.' })
    expect(preFilter(decision, NOW)).toEqual({ verdict: 'discard', reasons: ['expired at 2026-09-15T00:00:00Z'] })
    const rule = memory('r', { ...ended, anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash' }], text: 'Deploy only from the release branch this week.' })
    expect(preFilter(rule, NOW).verdict).toBe('discard')
    expect(preFilter({ ...decision, importance: 0.95 }, NOW)).toEqual({ verdict: 'keep', reasons: ['importance ≥ 0.9'] })
  })

  test('phase 2 adds the five sub-scores into its bands', () => {
    const anchored = memory('a', { anchors: [{ type: 'file', path: 'a.ts' }, { type: 'symbol', symbol: 'f', path: 'a.ts' }], tags: ['x', 'y', 'z'], useCount: 2, lastVerifiedAt: '2026-09-20T00:00:00Z' })
    expect(valueScore(anchored, NOW)).toEqual({ total: 21 + 22 + 20 + 12 + 10, band: 'keep' })
    expect(valueScore(memory('b', { persistence: 'short_lived', kind: 'memory_review', text: 'short' }), NOW)).toEqual({ total: 0 + 10 + 5 + 2 + 3, band: 'discard' })
    // No counted use is no evidence against a memory: six reminders without one score as none.
    expect(valueScore(memory('c', { reminderCount: 6 }), NOW).total).toBe(valueScore(memory('c'), NOW).total)
  })

  test('a reply without a 1-5 score is no rating; a low rating deletes, and importance 0.9 is left to a person', () => {
    expect(ratingOf('I think it is fine')).toBe(undefined)
    expect(ratingOf('4 | useful')).toEqual({ score: 4, reason: 'useful' })
    // A number in a sentence or a list is no score: a rating of 1 or 2 deletes the memory.
    for (const reply of ['The memory names 2 files and is still valid.', 'It is 1 day old, so I cannot rate it.', '1. The path exists.\n2. The rule holds.', '3.5 | unsure', '10 | great']) expect(ratingOf(reply)).toBe(undefined)
    expect(ratingOf('It was used 1 time and names a live path.\n\n4 | useful')).toEqual({ score: 4, reason: 'useful' })
    expect(ratingOf('**2** | a progress note')).toEqual({ score: 2, reason: 'a progress note' })
    expect(ratingOf('5/5: a rule')).toEqual({ score: 5, reason: 'a rule' })
    expect(ratingOf('3')).toEqual({ score: 3, reason: '3' })
    const gray = { total: 45, band: 'gray' as const }
    expect(actionOf(memory('a'), gray, { score: 2, reason: '' })).toBe('delete')
    expect(patchOf(memory('a'), 'delete', { score: 2, reason: '' })).toEqual({})
    expect(actionOf(memory('a', { importance: 0.95 }), gray, { score: 1, reason: '' })).toBe('investigate')
    // A guarded memory rated 2 is marked stale as a review's, so no automatic pass revives it (task 04).
    const guarded = memory('a', { importance: 0.95, confidence: 0.8 })
    expect(actionOf(guarded, gray, { score: 2, reason: '' })).toBe('stale')
    expect(patchOf(guarded, 'stale', { score: 2, reason: '' })).toEqual({ status: 'stale', staleReason: 'review', confidence: 0.4 })
  })

  // Stale is for a memory whose anchored source changed, and a stale global memory reaches no session
  // (GLOBAL_RULES selects active only): a weak rating of 3 keeps the memory active and only lowers its confidence.
  test('a rating of 3 never marks a memory stale, it only lowers its confidence', () => {
    const gray = { total: 45, band: 'gray' as const }
    for (const scope of ['project', 'global'] as const) {
      const rated = memory('a', { scope, confidence: 0.8 })
      const patch = patchOf(rated, actionOf(rated, gray, { score: 3, reason: '' }), { score: 3, reason: '' })
      expect(patch).toEqual({ confidence: 0.4 })
    }
    const low = memory('b', { confidence: 0.3 })
    expect(patchOf(low, actionOf(low, gray, { score: 3, reason: '' }), { score: 3, reason: '' })).toEqual({})
  })

  test('pairs come from shared anchors or three shared tags, each once', () => {
    const a = memory('a', { anchors: [{ type: 'file', path: 'x.ts' }], tags: ['p', 'q', 'r'] })
    const b = memory('b', { anchors: [{ type: 'file', path: 'x.ts' }], tags: ['p', 'q', 'r'] })
    const c = memory('c', { tags: ['p', 'q'] })
    expect(pairsOf([a, b, c]).map(pair => `${pair.a.id}${pair.b.id}`)).toEqual(['ab'])
  })

  test('a cluster over five members is not skipped: its pairs whose texts overlap are compared', () => {
    const anchors = [{ type: 'file' as const, path: 'release.yml' }]
    const twins = ['a', 'b'].map(id => memory(id, { anchors, text: 'The release job signs the archive before it uploads it to the bucket.' }))
    const others = ['c', 'd', 'e', 'f'].map(id => memory(id, { anchors, text: `Unrelated note ${id} about cache warming and sidebar colours.` }))
    expect(pairsOf([...twins, ...others]).map(pair => `${pair.a.id}${pair.b.id}`)).toContain('ab')
    expect(pairsOf([...twins, ...others]).map(pair => `${pair.a.id}${pair.b.id}`)).not.toContain('ac')
  })

  test('a bounded run takes what was never judged, then what was judged longest ago, and the record keeps only live keys', () => {
    expect(oldestFirst(['a', 'b', 'c', 'd'], id => id, { a: 30, b: 10, d: 10 })).toEqual(['c', 'b', 'd', 'a'])
    expect(judgedTimes({ a: 30, b: 10, gone: 5 }, ['a', 'b', 'c'], ['b', 'c'], 99)).toEqual({ a: 30, b: 99, c: 99 })
    expect(judgedOf({ notes: { a: 1, bad: 'x' } })).toEqual({ notes: { a: 1 }, pairs: {} })
    expect(judgedOf(undefined)).toEqual({ notes: {}, pairs: {} })
  })

  test('an empty reply is no verdict, and a protected or older memory keeps its place', () => {
    expect(mergeVerdictOf('  ')).toBe(undefined)
    expect(mergeVerdictOf('overlap, related')).toBe('OVERLAP')
    expect(mergeVerdictOf('**YES**')).toBe('YES')
    expect(mergeVerdictOf('**')).toBe(undefined)
    expect(mergeVerdictOf('Both name the same port, but B adds the host.\n\nOVERLAP')).toBe('OVERLAP')
    expect(mergeVerdictOf('Not sure: the texts are cut.')).toBe(undefined)
    expect(mergeVerdictOf('I cannot tell.')).toBe(undefined)
    expect(containsVerdictOf('A names the port and B does not.\n**NO**')).toBe(false)
    expect(containsVerdictOf('YES\nNo fact of A is missing.')).toBe(true)
    expect(containsVerdictOf('NO, B gives another number.')).toBe(false)
    expect(containsVerdictOf('Both texts name the port.')).toBe(undefined)
    const older = memory('old', { createdAt: '2026-01-01T00:00:00Z' })
    const newer = memory('new', { createdAt: '2026-06-01T00:00:00Z', text: older.text })
    expect(mergeOf({ a: newer, b: older })).toMatchObject({ keeper: { id: 'old' }, loser: { id: 'new' } })
    const pinned = memory('pin', { persistence: 'permanent', text: 'x' })
    expect(mergeOf({ a: memory('long', { text: older.text.repeat(3) }), b: pinned })).toMatchObject({ keeper: { id: 'pin' } })
    expect(mergeOf({ a: pinned, b: memory('vip', { importance: 0.9 }) })).toBe(undefined)
  })

  test('a memory loses at most once, so no merge cycle forms', () => {
    const [a, b, c] = [memory('a', { createdAt: '2026-01-01T00:00:00Z' }), memory('b', { createdAt: '2026-02-01T00:00:00Z' }), memory('c', { createdAt: '2026-03-01T00:00:00Z' })]
    expect(mergesOf([{ a, b }, { a: b, b: c }, { a: c, b: a }]).map(m => `${m.loser.id}>${m.keeper.id}`)).toEqual(['b>a', 'c>a'])
  })

  test('the close pairs come first and once, and a pair of a memory not in the list is dropped', () => {
    const [a, b, c] = [memory('a'), memory('b'), memory('c')]
    const pairs = pairsOf([a, b, c], [{ a: 'b', b: 'c', cosine: 0.8 }, { a: 'a', b: 'gone', cosine: 0.9 }])
    expect(pairs.map(pair => [pairKey(pair), pair.close])).toEqual([['b|c', true]])
  })

  test('the memory the other states whole loses to it, never a protected one, and two that state each other merge by keeper score', () => {
    const fact = memory('fact', { createdAt: '2026-03-01T00:00:00Z' })
    const long = memory('long', { createdAt: '2026-01-01T00:00:00Z' })
    expect(containedMerge({ a: fact, b: long, close: true }, true, false)).toEqual({ keeper: long, loser: fact })
    expect(containedMerge({ a: fact, b: long, close: true }, false, true)).toEqual({ keeper: fact, loser: long })
    expect(containedMerge({ a: memory('pin', { persistence: 'permanent' }), b: long, close: true }, true, false)).toBe(undefined)
    expect(containedMerge({ a: fact, b: long, close: true }, false, false)).toBe(undefined)
    expect(containedMerge({ a: fact, b: long, close: true }, true, true)).toMatchObject({ keeper: { id: 'long' } })
  })

  test('a proposal is not filed twice, nor for an unchanged memory a person reviewed within 90 days', () => {
    const a = memory('a')
    const b = memory('b')
    const candidates = [
      { id: 'c1', status: 'pending', targetMemoryId: 'a', kind: 'memory_review', text: 'x', updatedAt: '2026-09-01T00:00:00Z' },
      { id: 'c2', status: 'rejected', targetMemoryId: 'b', kind: 'memory_review', text: b.text.slice(0, 80), updatedAt: '2026-09-01T00:00:00Z' },
    ] as unknown as Candidate[]
    const proposals = [a, b, memory('c'), memory('c')].map(m => ({ memory: m, suggestedAction: 'archive' as const, reason: 'r' }))
    expect(proposalsToFile(proposals, candidates, NOW).map(p => p.memory.id)).toEqual(['c'])
  })
})
