import { describe, expect, test, tier } from 'claude-code/testing'
import { compactSystem, planOf } from '../hooks/compact'
import { additionsOf, anchorsOf, CONSOLIDATOR_SYSTEM } from '../hooks/consolidate'
import { attributionsOf } from '../hooks/shared/attribution'
import { CURATOR_SYSTEM, stepsOf, tallyLine } from '../hooks/curate'
import type { Memory } from '../hooks/shared/model'
import { TOOLS } from '../hooks/tools'

tier('user')

function memory(id: string, permanent = false): Memory {
  return {
    id, revision: 1, scope: 'project', kind: 'fact', status: 'active', contextPolicy: 'auto', persistence: permanent ? 'permanent' : 'long_lived', text: id,
    importance: 0.6, confidence: 0.8, freshness: 1, tags: [], anchors: [], sources: [], createdAt: '', updatedAt: '',
  }
}

const SHOWN = [memory('a'), memory('b'), memory('p', true)]
const steps = (operations: unknown[]) => stepsOf(JSON.stringify({ operations }), SHOWN, { sessionId: 's1', root: '/repo' })

describe('compact', () => {
  test('the model reads a memory text with dollar signs as it is stored', () => {
    const text = "Quote the regex as '^a$' and keep $& and $` as they are."
    expect(compactSystem([{ ...memory('a'), text }])).toContain(`a\n   ${text}\n`)
  })
})

describe('curate', () => {
  test('a memory the session made wrong is deleted, never one the curator was not shown or a permanent one', () => {
    expect(steps([{ action: 'delete', targetId: 'x' }, { action: 'delete', targetId: 'p' }, { action: 'delete', targetId: 'a', reason: 'the timer moved' }])).toEqual([
      { kind: 'delete', id: 'a', reason: 'curator: the timer moved', count: 'deleted' },
    ])
    // SAGE's supersede still reaches the curator's answers; it deletes too, and an archive does.
    expect(steps([{ action: 'supersede', targetId: 'b' }, { action: 'recalibrate', targetId: 'a', status: 'archived' }]).map(s => (s.kind === 'delete' ? s.id : s.kind))).toEqual(['b', 'a'])
  })

  // A merge of two bug root causes must be able to stay one: the prompt offers every kind a memory is written with.
  test('the curator may name every kind a memory is written with, and a merge keeps the kind it names', () => {
    const merge = CURATOR_SYSTEM.split('\n').find(line => line.startsWith('- merge:')) ?? ''
    const kinds = ['fact', 'decision', 'convention', 'preference', 'warning', 'anti_pattern', 'workflow', 'bug_root_cause', 'file_note', 'symbol_note', 'command_note', 'tool_outcome', 'error_pattern', 'role_operational', 'security_signal', 'fleet_convention']
    expect(kinds.filter(kind => !merge.includes(kind))).toEqual([])
    expect(merge).not.toContain('memory_review')
    expect(steps([{ action: 'merge', targetIds: ['a', 'b'], text: 'One cause.', type: 'bug_root_cause' }])).toMatchObject([{ kind: 'replace', inputs: [{ kind: 'bug_root_cause' }] }])
  })

  // The daemon refuses a role_operational memory without audience.roles (daemon/rules.ts), so a job that
  // names the kind where no role is known writes a fact; with the roles of what it replaces, the kind stays.
  test('a role note is written as a fact unless the roles it is for are known', () => {
    const consolidated = additionsOf(JSON.stringify({ candidates: [{ is: 'keep', memory: { text: 'Explore agents read only.', kind: 'role_operational', anchors: [] } }] }), { sessionId: 's1', root: '/repo', existing: [], now: 0 })
    expect(consolidated.map(input => input.kind)).toEqual(['fact'])
    expect(steps([{ action: 'merge', targetIds: ['a', 'b'], text: 'Explore agents read only.', type: 'role_operational' }])).toMatchObject([{ kind: 'replace', inputs: [{ kind: 'fact' }] }])
    const roled = [{ ...memory('r1'), audience: { roles: ['Explore'] } }, { ...memory('r2'), audience: { roles: ['Explore'] } }]
    const merged = stepsOf(JSON.stringify({ operations: [{ action: 'merge', targetIds: ['r1', 'r2'], text: 'Explore agents read only.', type: 'role_operational' }] }), roled, { sessionId: 's1', root: '/repo' })
    expect(merged).toMatchObject([{ kind: 'replace', inputs: [{ kind: 'role_operational', audience: { roles: ['Explore'] } }] }])
  })

  // Task: a merge or split keeps the scope, persistence, source, audience and end date of what it replaces.
  test('a merge or split keeps the store, lifetime, end date, audience, sources and rule anchors of what it replaces', () => {
    const user = { type: 'user' as const, sessionId: 'old' }
    const glob = { type: 'glob' as const, pattern: '**/*.ts' }
    const g = { ...memory('g'), scope: 'global' as const, persistence: 'short_lived' as const, expiresAt: '2027-01-01T00:00:00.000Z', audience: { roles: ['explore'] }, sources: [user], anchors: [glob] }
    const h = { ...g, id: 'h', expiresAt: '2027-02-01T00:00:00.000Z' }
    const lasting = { ...memory('l'), scope: 'global' as const, audience: { roles: ['explore'] } }
    const run = (operations: unknown[]) => stepsOf(JSON.stringify({ operations }), [g, h, lasting, memory('a'), { ...g, id: 'n', audience: undefined }], { sessionId: 's1', root: '/repo' })
    const kept = { scope: 'global', persistence: 'short_lived', expiresAt: '2027-02-01T00:00:00.000Z', audience: { roles: ['explore'] }, sources: [user], anchors: [glob] }
    // A global memory keeps no path anchor, so the job model's file anchor is dropped.
    expect(run([{ action: 'merge', targetIds: ['g', 'h'], text: 'One fact.', anchors: [{ type: 'file', path: 'src/a.ts' }] }])).toMatchObject([{ kind: 'replace', replaced: ['g', 'h'], inputs: [kept] }])
    expect(run([{ action: 'split', targetId: 'h', items: [{ text: 'Part one.' }, { text: 'Part two.' }] }])).toMatchObject([{ kind: 'replace', inputs: [kept, kept] }])
    // The most durable lifetime wins, and a lasting memory takes no end date.
    const [durable] = run([{ action: 'merge', targetIds: ['g', 'l'], text: 'One fact.' }])
    expect(durable).toMatchObject({ kind: 'replace', inputs: [{ persistence: 'long_lived', sources: [user] }] })
    expect(durable?.kind === 'replace' ? durable.inputs[0]?.expiresAt : 'none').toBeUndefined()
  })

  test('a merged or split text the model gave no anchor keeps the stored ones, and one it anchored takes those', () => {
    const [a, b] = [{ type: 'file' as const, path: 'src/a.ts' }, { type: 'command' as const, command: 'make check' }]
    const shown = [{ ...memory('a'), anchors: [a] }, { ...memory('b'), anchors: [a, b] }]
    const run = (operations: unknown[]) => stepsOf(JSON.stringify({ operations }), shown, { sessionId: 's1', root: '/repo' })
    expect(run([{ action: 'merge', targetIds: ['a', 'b'], text: 'One fact.' }])).toMatchObject([{ inputs: [{ anchors: [a, b] }] }])
    expect(run([{ action: 'split', targetId: 'b', items: [{ text: 'Part one.', anchors: [b] }, { text: 'Part two.' }] }])).toMatchObject([{ inputs: [{ anchors: [b] }, { anchors: [a, b] }] }])
  })

  test('a merge across two stores or two audiences is dropped, and the memories stay as they are', () => {
    const g = { ...memory('g'), scope: 'global' as const, audience: { roles: ['explore'] } }
    // Each pair differs in one field only, so each refusal stands on its own.
    const project = { ...memory('a'), audience: { roles: ['explore'] } }
    const run = (operations: unknown[]) => stepsOf(JSON.stringify({ operations }), [g, project, { ...g, id: 'n', audience: undefined }], { sessionId: 's1', root: '/repo' })
    expect(run([{ action: 'merge', targetIds: ['g', 'a'], text: 'One fact.' }])).toEqual([])
    expect(run([{ action: 'merge', targetIds: ['g', 'n'], text: 'One fact.' }])).toEqual([])
  })

  // The user's rule: only the main model or the person adds a glob or trigger rule, never a job model.
  test('a job model names no agent, glob or trigger anchor, even one that carries a project path', () => {
    const named = [
      { type: 'glob', pattern: '**/*.ts', path: 'src/a.ts' },
      { type: 'trigger', on: 'prompt', path: 'src/a.ts' },
      { type: 'agent', role: 'Explore', path: 'src/a.ts' },
      { type: 'file', path: 'src/a.ts' },
    ]
    expect(anchorsOf(named, 'project', '/repo')).toEqual([{ type: 'file', path: 'src/a.ts' }])
  })

  test('an anchor of a job model that leaves the project by its steps, or whose command holds a credential, is dropped', () => {
    const named = [
      { type: 'file', path: 'src/../../other/a.ts' },
      { type: 'file', path: '/repo/../other/a.ts' },
      { type: 'file', path: '~/.zshrc' },
      { type: 'command', command: `gh auth login --token ${'x7'.repeat(12)}` },
      { type: 'file', path: './src/lib/../a.ts' },
      { type: 'command', command: 'make check' },
    ]
    expect(anchorsOf(named, 'project', '/repo')).toEqual([{ type: 'file', path: 'src/a.ts' }, { type: 'command', command: 'make check' }])
  })

  // The user's rule: a stale mark a person or a review set is undone only by them, never by the curator.
  test('the curator makes a memory a failed check staled active again, never one a person or a review marked stale', () => {
    const shown = [
      { ...memory('m'), status: 'stale' as const, staleReason: 'manual' as const },
      { ...memory('r'), status: 'stale' as const, staleReason: 'review' as const },
      { ...memory('v'), status: 'stale' as const, staleReason: 'verification' as const },
    ]
    const run = (operations: unknown[]) => stepsOf(JSON.stringify({ operations }), shown, { sessionId: 's1', root: '/repo' })
    const active = (id: string) => ({ action: 'recalibrate', targetId: id, status: 'active' })
    expect(run([active('m'), active('r'), active('v')])).toEqual([{ kind: 'update', id: 'v', patch: { status: 'active' }, count: 'recalibrated' }])
    // A score change on a held memory still goes through; only its stale mark stays.
    expect(run([{ ...active('m'), confidence: 0.5 }])).toEqual([{ kind: 'update', id: 'm', patch: { confidence: 0.5 }, count: 'recalibrated' }])
  })

  test('a memory of importance 0.9 or more is protected like a permanent one: never deleted, rewritten, merged away or split', () => {
    const shown = [memory('a'), { ...memory('w'), importance: 0.9 }]
    const run = (operations: unknown[]) => stepsOf(JSON.stringify({ operations }), shown, { sessionId: 's1', root: '/repo' })
    expect(run([
      { action: 'delete', targetId: 'w' },
      { action: 'update', targetId: 'w', text: 'x' },
      { action: 'split', targetId: 'w', items: [{ text: 'Rule.' }] },
      { action: 'recalibrate', targetId: 'w', status: 'archived' },
    ])).toEqual([])
    expect(run([{ action: 'merge', targetIds: ['a', 'w'], text: 'One fact.' }])).toMatchObject([{ kind: 'replace', replaced: ['a'] }])
  })

  test('a recalibration never lowers a protected memory\'s importance, which would let the next turn delete it', () => {
    const shown = [memory('a'), { ...memory('w'), importance: 0.9 }, memory('p', true)]
    const run = (operations: unknown[]) => stepsOf(JSON.stringify({ operations }), shown, { sessionId: 's1', root: '/repo' })
    expect(run([
      { action: 'recalibrate', targetId: 'w', importance: 0.3, confidence: 0.5 },
      { action: 'recalibrate', targetId: 'p', importance: 0.1 },
      { action: 'recalibrate', targetId: 'a', importance: 0.3 },
    ])).toEqual([
      { kind: 'update', id: 'w', patch: { confidence: 0.5 }, count: 'recalibrated' },
      { kind: 'update', id: 'a', patch: { importance: 0.3 }, count: 'recalibrated' },
    ])
    expect(run([{ action: 'recalibrate', targetId: 'w', importance: 1 }])).toMatchObject([{ patch: { importance: 1 } }])
  })

  test('a compact plan never deletes or merges away a memory of importance 0.9 or more', () => {
    const shown = [memory('a'), { ...memory('w'), importance: 0.9 }]
    const plan = planOf(JSON.stringify({ operations: [{ action: 'delete', targets: ['w'] }, { action: 'merge', targets: ['a', 'w'], newText: 'One fact.' }] }), shown)
    expect(plan.changes).toEqual([{ kind: 'merge', id: 'a', revision: 1, text: 'One fact.', others: [], reason: '' }])
    expect(plan.skipped).toEqual(['w is of importance 0.9 and is not deleted', 'w is of importance 0.9 and is not merged away'])
  })

  test('a memory whose value changed is rewritten, and a permanent one is not', () => {
    expect(steps([{ action: 'update', targetId: 'a', text: ' The limit is 20. ' }, { action: 'update', targetId: 'p', text: 'x' }, { action: 'update', targetId: 'b', text: '' }])).toEqual([
      { kind: 'update', id: 'a', patch: { text: 'The limit is 20.' }, count: 'rewritten' },
    ])
  })

  test('a contradiction deletes the wrong side, and needs a shown memory on the other side', () => {
    expect(steps([{ action: 'contradict', targetId: 'a', contradictsWith: 'a fact' }, { action: 'contradict', targetId: 'a', contradictsWith: 'b' }])).toEqual([
      { kind: 'delete', id: 'a', reason: 'curator: contradicted by b', count: 'deleted' },
    ])
  })

  test('a link adds to one side of two shown memories of one scope, a permanent one too, and an unlink takes it out again', () => {
    const user = { ...memory('u'), scope: 'global' as const }
    const shown = [memory('a'), memory('b'), memory('p', true), { ...memory('l'), related: ['a'] }, user]
    const run = (operations: unknown[]) => stepsOf(JSON.stringify({ operations }), shown, { sessionId: 's1', root: '/repo' })
    expect(run([
      { action: 'link', targetId: 'a', relatedTo: 'a' },
      { action: 'link', targetId: 'a', relatedTo: 'x' },
      { action: 'link', targetId: 'a', relatedTo: 'u' },
      { action: 'link', targetId: 'a', relatedTo: 'l' },
      { action: 'link', targetId: 'p', relatedTo: 'a' },
      { action: 'link', targetId: 'p', relatedTo: 'b' },
    ])).toEqual([
      { kind: 'update', id: 'p', patch: { related: ['a'] }, count: 'linked' },
      { kind: 'update', id: 'p', patch: { related: ['a', 'b'] }, count: 'linked' },
    ])
    // The link from l to a is taken out of l's list, whichever side the curator names first.
    expect(run([{ action: 'unlink', targetId: 'a', relatedTo: 'l' }, { action: 'unlink', targetId: 'a', relatedTo: 'b' }])).toEqual([
      { kind: 'update', id: 'l', patch: { related: [] }, count: 'unlinked' },
    ])
  })

  test('a merge replaces only the retirable shown ids, and a split its target with at most four items', () => {
    const [merge, split] = steps([
      { action: 'merge', targetIds: ['a', 'p', 'zz', 'a'], text: 'One fact.' },
      { action: 'split', targetId: 'b', items: [1, 2, 3, 4, 5].map(n => ({ text: `Rule ${n}.` })) },
    ])
    expect(merge).toMatchObject({ kind: 'replace', replaced: ['a'], count: 'merged' })
    expect(split).toMatchObject({ kind: 'replace', replaced: ['b'], count: 'split' })
    expect(split?.kind === 'replace' ? split.inputs.map(i => i.text) : []).toEqual(['Rule 1.', 'Rule 2.', 'Rule 3.', 'Rule 4.'])
  })

  test('a recalibration holds scores to 0..1, marks a stale status as a review, and keeps a permanent memory from being archived', () => {
    expect(steps([{ action: 'recalibrate', targetId: 'a', importance: -2, status: 'stale' }, { action: 'recalibrate', targetId: 'p', status: 'archived' }, { action: 'keep', targetId: 'b' }])).toEqual([
      { kind: 'update', id: 'a', patch: { status: 'stale', staleReason: 'review', importance: 0 }, count: 'recalibrated' },
    ])
  })

  test('an anchor the daemon would refuse is dropped and the memory is still written', () => {
    const anchors = [
      { type: 'file', path: '/repo/src/a.ts' },
      { type: 'file', path: '/tmp/elsewhere/b.ts' },
      { type: 'file', path: '../sibling/c.ts' },
      { type: 'command' },
      { type: 'command', command: 'make test' },
      { type: 'symbol', path: 'src/a.ts' },
      { type: 'symbol', path: 'src/a.ts', symbol: 'run' },
    ]
    const [merge] = steps([{ action: 'merge', targetIds: ['a'], text: 'One fact.', anchors }])
    expect(merge?.kind === 'replace' ? merge.inputs[0]?.anchors : undefined).toEqual([
      { type: 'file', path: 'src/a.ts' },
      { type: 'command', command: 'make test' },
      { type: 'symbol', path: 'src/a.ts', symbol: 'run' },
    ])
  })

  test('a file or symbol note left with no anchor is written as a fact, because the daemon refuses such a note', () => {
    const [merge, split] = steps([
      { action: 'merge', targetIds: ['a'], text: 'One fact.', type: 'file_note', anchors: [{ type: 'file', path: '/elsewhere/x.ts' }] },
      { action: 'split', targetId: 'b', items: [{ text: 'Rule.', type: 'symbol_note' }, { text: 'Kept.', type: 'file_note', anchors: [{ type: 'file', path: 'src/a.ts' }] }] },
    ])
    expect(merge?.kind === 'replace' ? merge.inputs.map(i => i.kind) : []).toEqual(['fact'])
    expect(split?.kind === 'replace' ? split.inputs.map(i => i.kind) : []).toEqual(['fact', 'file_note'])
    expect(additionsOf(JSON.stringify({ candidates: [{ is: 'keep', memory: { text: 'A note.', kind: 'reference', anchors: [] } }] }), { sessionId: 's1', root: '/repo', existing: [], now: 0 }).map(i => i.kind)).toEqual(['fact'])
  })

  // The owner's decision: only the person's own statement makes a global rule, so the job after a turn never writes one.
  test('a kept memory of the global scope, the old user scope or an unknown scope is dropped, and project and no scope are kept', () => {
    // Five candidates, because an answer's first five keeps are all that is read.
    const scopes = ['user', 'global', 7, 'project', undefined]
    const candidates = scopes.map((scope, i) => ({ is: 'keep', memory: { text: `Rule number ${i}.`, scope } }))
    const kept = additionsOf(JSON.stringify({ candidates }), { sessionId: 's1', root: '/repo', existing: [], now: 0 })
    expect(kept.map(input => [input.text, input.scope])).toEqual([['Rule number 3.', 'project'], ['Rule number 4.', 'project']])
  })

  test('the consolidator is told to drop a rule for every project, and the main model to save as global only a rule the person stated', () => {
    expect(CONSOLIDATOR_SYSTEM).not.toContain('"global"')
    expect(CONSOLIDATOR_SYSTEM).toContain('Scope is always "project"')
    expect(CONSOLIDATOR_SYSTEM).toContain('never file such a rule as a project entry')
    const scope = JSON.stringify(TOOLS.find(tool => tool.name === 'remember')?.inputSchema ?? {})
    expect(scope).toContain('global: a rule the person stated for every project, never a fact you learned or concluded')
  })

  test('a kept memory never replaces a permanent entry or one of importance 0.9, and may still name them as related', () => {
    // The daemon retires whatever a memory replaces, with no check of its own.
    const weighty = { ...memory('w'), importance: 0.9 }
    const text = JSON.stringify({ candidates: [{ is: 'keep', memory: { text: 'A new rule.', supersedes: ['p', 'w', 'b'], related: ['p', 'w'] } }] })
    const [kept] = additionsOf(text, { sessionId: 's1', root: '/repo', existing: [...SHOWN, weighty], now: 0 })
    expect([kept?.supersedes, kept?.related]).toEqual([['b'], ['p', 'w']])
  })

  test('a kept memory replaces only shown entries of its scope, a state ends on a later date, and the source is one the model may name', () => {
    const now = Date.parse('2026-11-15T00:00:00Z')
    const user = { ...memory('u'), scope: 'global' as const }
    const kept = (memory: Record<string, unknown>) =>
      additionsOf(JSON.stringify({ candidates: [{ is: 'keep', memory: { text: 'Staging runs 3.4.1 until the migration.', ...memory } }] }), { sessionId: 's1', root: '/repo', existing: [...SHOWN, user], now })[0]
    expect(kept({ supersedes: ['a', 'zz', 'u'] })?.supersedes).toEqual(['a'])
    expect(kept({ persistence: 'short_lived', expiresAt: '2026-12-01' })).toMatchObject({ persistence: 'short_lived', expiresAt: '2026-12-01T00:00:00.000Z' })
    // A past or unreadable end date gives the 30 days the prompt names.
    expect(kept({ persistence: 'short_lived', expiresAt: '2020-01-01' })?.expiresAt).toBe('2026-12-15T00:00:00.000Z')
    const durable = kept({ expiresAt: '2026-12-01' })
    expect([durable?.persistence, durable?.expiresAt]).toEqual(['long_lived', undefined])
    expect(kept({ source: 'user' })?.sources).toEqual([{ type: 'user', sessionId: 's1' }])
    expect(kept({ source: 'legacy_memory' })?.sources).toEqual([{ type: 'session', sessionId: 's1' }])
    expect(kept({ kind: 'security_signal' })?.kind).toBe('security_signal')
    expect(kept({ kind: 'memory_review' })?.kind).toBe('fact')
  })

  // A memory states the fact, never who wanted it (the remember tool's rule), so the examples the consolidator copies must not either.
  test("the consolidator's examples state the fact, not who wanted it", () => {
    const examples = [...CONSOLIDATOR_SYSTEM.matchAll(/^- "([^"]+)"/gm)].map(match => match[1] ?? '')
    expect(examples.length).toBeGreaterThan(5)
    expect(examples.flatMap(attributionsOf)).toEqual([])
    expect(CONSOLIDATOR_SYSTEM).not.toContain('project or user')
    // Fixing the example alone left haiku writing "as the user prefers" in 8 of 20 texts; the stated rule brought it to 0 of 10.
    expect(CONSOLIDATOR_SYSTEM).toContain('Write the fact or the rule itself, never who wanted, preferred or said it')
  })

  // One subject is one note while its facts fit. Both writers were told to split a larger fact and wrote several
  // notes on one install; with haiku the old consolidator text split the install in 1 of 3 runs, the new one in 0 of 3.
  test('the consolidator and the remember tool keep one subject in one entry and split it only when it does not fit', () => {
    expect(CONSOLIDATOR_SYSTEM).not.toContain('Write a larger fact as several entries')
    expect(CONSOLIDATOR_SYSTEM).toContain('Split one subject into several entries only when its facts do not fit one entry')
    const remember = TOOLS.find(tool => tool.name === 'remember')?.description ?? ''
    expect(remember).not.toContain('save a larger fact as several memories')
    expect(remember).toContain('split a subject into several memories only when its facts do not fit one')
  })

  test('the line names only the counts that moved, a deletion red and any other change yellow', () => {
    expect(tallyLine({ rewritten: 0, deleted: 1, merged: 0, split: 2, recalibrated: 0, linked: 0, unlinked: 0 })).toEqual({
      text: 'curated: 1 deleted, 2 split',
      kind: 'error',
      parts: [{ text: 'curated: ', kind: 'dim' }, { text: '1 deleted', kind: 'error' }, { text: ', ', kind: 'dim' }, { text: '2 split', kind: 'warn' }],
    })
    expect(tallyLine({ rewritten: 3, deleted: 0, merged: 0, split: 0, recalibrated: 0, linked: 0, unlinked: 0 })?.kind).toBe('warn')
    expect(tallyLine({ rewritten: 0, deleted: 0, merged: 0, split: 0, recalibrated: 0, linked: 2, unlinked: 1 })?.text).toBe('curated: 2 linked, 1 unlinked')
    expect(tallyLine({ rewritten: 0, deleted: 0, merged: 0, split: 0, recalibrated: 0, linked: 0, unlinked: 0 })).toBe(undefined)
  })
})
