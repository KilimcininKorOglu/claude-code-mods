import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { RememberInput, RememberResult } from '../../hooks/shared/model.ts'
import { recordJudged, recordReminder, recordUse } from '../counters.ts'
import { remember } from '../remember.ts'
import { writeMemory } from '../rows.ts'
import { updateMemory } from '../update.ts'
import { cleanUp, tempDir } from './support.ts'
import { world, type World } from './world.ts'

after(cleanUp)

const MIGRATIONS = 'Run the database migrations with pnpm before starting the dev server'

describe('remember', () => {
  test('a new memory gets the defaults, and defaulted scores are capped by its quality', async () => {
    const w = world()
    const { memory, outcome } = await w.remember({ text: `  ${MIGRATIONS}  ` })
    assert.equal(outcome, 'added')
    assert.equal(memory.text, MIGRATIONS)
    assert.deepEqual([memory.scope, memory.kind, memory.status, memory.persistence, memory.contextPolicy], ['project', 'fact', 'active', 'long_lived', 'auto'])
    assert.deepEqual([memory.importance, memory.confidence, memory.freshness], [0.6, 0.75, 1], 'an unanchored memory keeps at most 0.75 confidence')
    assert.deepEqual(memory.sources, [{ type: 'user' }])
    assert.equal(memory.revision, 1)
    assert.deepEqual(w.read(memory.id), JSON.parse(JSON.stringify(memory)), 'the stored record is the one answered')
    w.close()
  })

  // A key copied from a web page can carry characters nobody sees, which hid it from the check.
  test('a credential with an invisible character inside is refused, and nothing is stored', async () => {
    const w = world()
    for (const hidden of ['\u200B', '\u00AD', '\u2060', '\uFEFF', '\u202E', '\uFE0F']) {
      await assert.rejects(w.remember({ text: `deploy with ghp_abcdefgh${hidden}ijklmnopqrstuvwxyz0123` }), /looks like it holds a secret/, `U+${hidden.charCodeAt(0).toString(16)}`)
    }
    assert.equal((w.project.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n, 0)
    const family = 'The family icon 👨\u200D👩\u200D👧 marks a shared account'
    assert.equal((await w.remember({ text: family })).memory.text, family, 'a text with no credential keeps its joiners')
    w.close()
  })

  test('a score the caller gives is not capped', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS, importance: 0.95, confidence: 0.9 })
    assert.deepEqual([memory.importance, memory.confidence], [0.95, 0.9])
    w.close()
  })

  test('the same text in another case, spacing or end punctuation merges into the memory', async () => {
    const w = world()
    const first = await w.remember({ text: MIGRATIONS, tags: ['db'], importance: 0.5 })
    const second = await w.remember({ text: `${MIGRATIONS.toUpperCase()}.`, tags: ['#Dev'], importance: 0.8, confidence: 0.6 })
    assert.equal(second.outcome, 'merged')
    assert.equal(second.memory.id, first.memory.id)
    assert.equal(second.memory.text, MIGRATIONS, 'an exact match keeps the stored wording')
    assert.deepEqual(second.memory.tags, ['db', 'dev'])
    assert.deepEqual([second.memory.importance, second.memory.confidence], [0.8, 0.75], 'each score keeps the larger value')
    assert.equal(second.memory.revision, 2)
    w.close()
  })

  /** A write that may be held back, answered as the daemon answers it. */
  const attempt = (w: World, input: RememberInput): Promise<RememberResult> => w.run(op => remember(op, input))

  /** Writes `first`, then tries `second`: it must be held back, naming the first, with the store unchanged. */
  async function heldBack(first: RememberInput, second: RememberInput): Promise<void> {
    const w = world()
    const stored = (await w.remember(first)).memory
    const result = await attempt(w, second)
    assert.deepEqual(result, { outcome: 'similar', similar: [{ id: stored.id, kind: stored.kind, text: stored.text }] })
    assert.equal(w.read(stored.id).revision, stored.revision, 'the stored memory was not touched')
    assert.equal((await attempt(w, { ...second, distinct: true })).outcome, 'added', 'a distinct write is written')
    w.close()
  }

  test('the opposite preference in the same words is held back, never merged into the first', () =>
    heldBack(
      { text: 'Prefer tabs over spaces for indentation in every file of this repository', kind: 'preference' },
      { text: 'Prefer spaces over tabs for indentation in every file of this repository', kind: 'preference' },
    ))

  test('a paraphrase is held back for the writer, not merged', () =>
    heldBack({ text: 'Run database migrations with pnpm before starting the dev server' }, { text: 'Before starting the dev server, run database migrations with pnpm from the repository root' }))

  test('a claim and its negation: the second is held back, so the writer sees the conflict', () =>
    heldBack({ text: 'The payment webhook handler is stable under concurrent retries' }, { text: 'The payment webhook handler is not stable under concurrent retries' }))

  test('a claim with another number is held back, and the first keeps its own', () =>
    heldBack({ text: 'Retry the upload 3 times before failing the job' }, { text: 'Retry the upload 5 times before failing the job' }))

  test('writing a memory a failed anchor check staled again makes it active', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS })
    await w.run(op => writeMemory(op.store.db, { ...w.read(memory.id), status: 'stale', staleReason: 'verification' }))
    const again = await w.remember({ text: MIGRATIONS })
    assert.equal(again.reactivated, true)
    assert.equal(again.memory.status, 'active')
    assert.equal(again.memory.staleReason, undefined)
    w.close()
  })

  for (const reason of ['manual', 'review'] as const)
    test(`writing a memory a ${reason} decision staled again keeps it stale and folds the new anchors and tags in`, async () => {
      const w = world()
      const { memory } = await w.remember({ text: MIGRATIONS, tags: ['database'] })
      await w.run(op => updateMemory(op, { id: memory.id, patch: { status: 'stale', staleReason: reason } }))
      const again = await w.remember({ text: MIGRATIONS, tags: ['pnpm'], anchors: [{ type: 'command', command: 'pnpm migrate' }] })
      assert.deepEqual([again.outcome, again.memory.id, again.reactivated], ['merged', memory.id, false])
      assert.deepEqual([again.memory.status, again.memory.staleReason], ['stale', reason])
      assert.deepEqual([w.read(memory.id).status, w.read(memory.id).staleReason], ['stale', reason], 'the stored record keeps the decision')
      assert.deepEqual([...again.memory.tags].sort(), ['database', 'pnpm'])
      assert.ok(again.memory.anchors.some(anchor => anchor.type === 'command' && anchor.command === 'pnpm migrate'), 'the new anchor joined it')
      w.close()
    })

  test('session memories merge only within their own session', async () => {
    const w = world()
    const a = await w.remember({ text: MIGRATIONS, scope: 'session', ownerSessionId: 's1' })
    const b = await w.remember({ text: MIGRATIONS, scope: 'session', ownerSessionId: 's2' })
    const c = await w.remember({ text: MIGRATIONS, scope: 'session', ownerSessionId: 's1' })
    assert.notEqual(a.memory.id, b.memory.id)
    assert.equal(c.memory.id, a.memory.id)
    assert.equal(b.memory.ownerSessionId, 's2')
    w.close()
  })

  test('another audience is another memory', async () => {
    const w = world()
    const plain = await w.remember({ text: MIGRATIONS })
    const scoped = await w.remember({ text: MIGRATIONS, audience: { roles: ['Explore'] } })
    assert.notEqual(plain.memory.id, scoped.memory.id)
    assert.deepEqual(scoped.memory.audience, { roles: ['explore'] })
    w.close()
  })

  test('a merge never lowers permanence, and changes the context policy only when told', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS, persistence: 'permanent', contextPolicy: 'never' })
    const again = await w.remember({ text: MIGRATIONS, persistence: 'short_lived', expiresAt: '2026-12-01T00:00:00Z' })
    assert.equal(again.memory.id, memory.id)
    assert.equal(again.memory.persistence, 'permanent')
    assert.equal(again.memory.expiresAt, undefined, 'a permanent memory takes no end date from a state written over it')
    assert.equal(again.memory.contextPolicy, 'never')
    const auto = await w.remember({ text: MIGRATIONS, contextPolicy: 'auto' })
    assert.equal(auto.memory.contextPolicy, 'auto')
    w.close()
  })

  test('a state written over a lasting fact leaves it lasting, and a lasting write over a state makes it last', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS })
    const state = await w.remember({ text: MIGRATIONS, persistence: 'short_lived', expiresAt: '2026-12-01T00:00:00Z' })
    assert.equal(state.memory.id, memory.id)
    assert.deepEqual([state.memory.persistence, state.memory.expiresAt], ['long_lived', undefined], 'the lasting fact takes no end date and is never deleted with a state')
    const other = await w.remember({ text: 'The staging database is down for maintenance', persistence: 'short_lived', expiresAt: '2026-12-01T00:00:00Z' })
    const lasting = await w.remember({ text: other.memory.text, persistence: 'long_lived' })
    assert.equal(lasting.memory.id, other.memory.id)
    assert.deepEqual([lasting.memory.persistence, lasting.memory.expiresAt], ['long_lived', undefined])
    w.close()
  })

  test('the memories a new one supersedes become superseded by it', async () => {
    const w = world()
    const old = await w.remember({ text: 'Deploys go through the staging branch before production' })
    const next = await w.remember({ text: 'Deploys go straight to production behind a feature flag', supersedes: [old.memory.id] })
    assert.deepEqual(next.superseded, [old.memory.id])
    const stored = w.read(old.memory.id)
    assert.equal(stored.status, 'superseded')
    assert.equal(stored.supersededBy, next.memory.id)
    assert.ok(w.edges().includes(`mem:${next.memory.id} supersedes mem:${old.memory.id}`))
    w.close()
  })

  test('a relationship must name a live memory of the same store', async () => {
    const w = world()
    await assert.rejects(w.remember({ text: MIGRATIONS, supersedes: ['NOPE'] }), /supersedes names NOPE, which is not a live memory in the project store/)
    const user = await w.remember({ text: 'Prefer pnpm over npm in every project', scope: 'global' }, w.global)
    await assert.rejects(w.remember({ text: MIGRATIONS, contradicts: [user.memory.id] }), /is not a live memory in the project store/)
    w.close()
  })
})

describe('anchors', () => {
  test('a path anchor is stored relative to the project root, and one outside it is refused', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS, anchors: [{ type: 'file', path: join(w.root, 'src', 'app.ts') }, { type: 'agent', role: ' Explore ' }] })
    assert.deepEqual(memory.anchors, [
      { type: 'file', path: 'src/app.ts' },
      { type: 'agent', role: 'explore' },
    ])
    await assert.rejects(w.remember({ text: MIGRATIONS, anchors: [{ type: 'file', path: '../outside.ts' }] }), /is outside the project root/)
    w.close()
  })

  test('a symlink that leads out of the project is refused', async () => {
    const w = world()
    const outside = tempDir()
    symlinkSync(outside, join(w.root, 'escape'))
    await assert.rejects(w.remember({ text: MIGRATIONS, anchors: [{ type: 'directory', path: 'escape' }] }), /is outside the project root/)
    w.close()
  })

  test('a file link keeps its own name, and a link from outside is stored as the project path it leads to', async () => {
    const w = world()
    const outside = tempDir()
    symlinkSync('src/app.ts', join(w.root, 'link.ts'))
    symlinkSync(join(w.root, 'src', 'app.ts'), join(outside, 'app-link.ts'))
    const { memory } = await w.remember({ text: MIGRATIONS, anchors: [{ type: 'file', path: 'link.ts' }, { type: 'file', path: join(outside, 'app-link.ts') }] })
    assert.deepEqual(memory.anchors, [
      { type: 'file', path: 'link.ts' },
      { type: 'file', path: 'src/app.ts' },
    ])
    w.close()
  })

  test('a user memory takes command and agent anchors, and no path', async () => {
    const w = world()
    const { memory } = await w.remember({ text: 'Prefer pnpm over npm in every project', scope: 'global', anchors: [{ type: 'command', command: 'pnpm  install' }] }, w.global)
    assert.deepEqual(memory.anchors, [{ type: 'command', command: 'pnpm install' }])
    await assert.rejects(w.remember({ text: 'Prefer pnpm over npm in every project', scope: 'global', anchors: [{ type: 'file', path: 'package.json' }] }, w.global), /takes no file anchor/)
    w.close()
  })
})

describe('the graph', () => {
  test('an anchored memory joins its symbol, the symbol its file, and the file its directories', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS, anchors: [{ type: 'symbol', path: 'src/lib/db.ts', symbol: 'connect' }] })
    assert.deepEqual(w.edges(), [
      'dir:src/lib related_to dir:src',
      'file:src/lib/db.ts related_to dir:src/lib',
      `mem:${memory.id} about_symbol symbol:src/lib/db.ts#connect`,
      'symbol:src/lib/db.ts#connect related_to file:src/lib/db.ts',
    ])
    w.close()
  })

  test('an about edge weighs as much as the memory is trusted', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS, confidence: 0.9, anchors: [{ type: 'file', path: 'src/app.ts' }] })
    const row = w.project.db.prepare("SELECT weight FROM edges WHERE from_node = ? AND relation = 'about_file'").get(`mem:${memory.id}`) as { weight: number }
    assert.equal(row.weight, 0.9)
    w.close()
  })

  test('an id taken out of supersedes loses its edge', async () => {
    const w = world()
    const a = await w.remember({ text: 'Deploys go through the staging branch before production' })
    const b = await w.remember({ text: 'Integration tests run against a disposable Postgres container' })
    const c = await w.remember({ text: 'Releases are cut from the main branch every Tuesday morning', contradicts: [a.memory.id, b.memory.id] })
    await w.run(op => updateMemory(op, { id: c.memory.id, patch: { contradicts: [b.memory.id] } }))
    const edges = w.edges().filter(edge => edge.includes('contradicts'))
    assert.deepEqual(edges, [`mem:${c.memory.id} contradicts mem:${b.memory.id}`])
    w.close()
  })

  test('a related link is one edge, needs a live memory of the same store, and goes when either side is deleted', async () => {
    const w = world()
    const a = await w.remember({ text: 'Deploys go through the staging branch before production' })
    const b = await w.remember({ text: 'Staging deploys need the VPN profile named ops-eu', related: [a.memory.id] })
    assert.deepEqual(w.edges().filter(edge => edge.includes(' related ')), [`mem:${b.memory.id} related mem:${a.memory.id}`])
    const user = await w.remember({ text: 'Answers are written in Turkish for this person', scope: 'global' }, w.global)
    await assert.rejects(w.remember({ text: 'Releases are cut from the main branch every Tuesday', related: [user.memory.id] }), /related names .* not a live memory in the project store/)
    await assert.rejects(w.run(op => updateMemory(op, { id: a.memory.id, patch: { related: [a.memory.id] } })), /relate to itself/)
    await w.run(op => updateMemory(op, { id: a.memory.id, patch: { status: 'deleted', force: true } }))
    assert.deepEqual(w.edges().filter(edge => edge.includes(' related ')), [])
    assert.equal(w.read(b.memory.id).related, undefined, 'the deleted id is taken out of the list')
    w.close()
  })

  test('a memory that is no longer live loses its anchor edges', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS, anchors: [{ type: 'file', path: 'src/app.ts' }] })
    await w.run(op => updateMemory(op, { id: memory.id, patch: { status: 'archived' } }))
    assert.equal(w.edges().filter(edge => edge.startsWith(`mem:${memory.id}`)).length, 0)
    w.close()
  })
})

describe('usage counters', () => {
  test('a reminder and a use count in the record without moving its revision or clock', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS })
    await w.run(op => recordReminder(op, [memory.id, memory.id], 'tool_batch', 's1'))
    await w.run(op => recordUse(op, [memory.id], 'answer', 's1'))
    const stored = w.read(memory.id)
    assert.equal(stored.reminderCount, 1, 'one id counts once per call')
    assert.equal(stored.useCount, 1)
    assert.ok(stored.lastAccessedAt !== undefined && stored.lastUsedAt !== undefined)
    assert.equal(stored.revision, memory.revision)
    assert.equal(stored.updatedAt, memory.updatedAt)
    w.close()
  })

  test('the global rules sent to every context count toward no reminder, and are still audited', async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS })
    await w.run(op => recordReminder(op, [memory.id], 'global', 's1'))
    const stored = w.read(memory.id)
    assert.equal(stored.reminderCount, undefined)
    assert.equal(stored.lastAccessedAt, undefined)
    const audited = w.run(op => op.store.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'memory.reminded'").get() as { n: number })
    assert.equal((await audited).n, 1)
    w.close()
  })

  test("the consolidator's verdict is audited and moves no counter", async () => {
    const w = world()
    const { memory } = await w.remember({ text: MIGRATIONS })
    // The evidence is kept so the verdict can be measured against real turns: only for a followed id,
    // only a string, cut to 300 characters.
    const long = 'x'.repeat(400)
    await w.run(op => recordJudged(op, [memory.id, 'other', memory.id], [memory.id], 's1', { [memory.id]: long, other: 'not followed', zz: 7 }))
    const stored = w.read(memory.id)
    assert.deepEqual([stored.useCount, stored.reminderCount], [undefined, undefined])
    const row = await w.run(op => op.store.db.prepare("SELECT detail FROM audit_log WHERE action = 'memory.judged'").get() as { detail: string })
    assert.deepEqual(JSON.parse(row.detail), { memoryIds: [memory.id, 'other'], followed: [memory.id], evidence: { [memory.id]: 'x'.repeat(300) } })
    w.close()
  })
})
