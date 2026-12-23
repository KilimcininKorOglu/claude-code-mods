import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { HygieneOptions, Memory, RememberInput } from '../../hooks/shared/model.ts'
import { reject } from '../candidates.ts'
import { markReminded, nextEpoch, recordedSessions } from '../contexts.ts'
import { createEmbeddings } from '../embeddings.ts'
import { checkedOptions, runHygiene, type HygieneJob } from '../hygiene.ts'
import type { Op } from '../op.ts'
import { backfill, recoverMemory } from '../recover.ts'
import { deleteMemory } from '../remove.ts'
import { readAudit, readMemory, selectCandidates, sql, writeMemory } from '../rows.ts'
import { transaction, type Store } from '../stores.ts'
import { updateMemory } from '../update.ts'
import { textHash, writeVector } from '../vectors.ts'
import { fakeRuntime } from './fake-runtime.ts'
import { cleanUp, tempDir } from './support.ts'
import { world, type World } from './world.ts'

after(cleanUp)

const DAY_MS = 86_400_000

/** An operation `days` after the world's clock. */
function later(w: World, days: number, store?: Store): Op {
  const op = w.op(store)
  return { ...op, now: new Date(Date.parse(op.now) + days * DAY_MS).toISOString() }
}

function job(w: World, fields: Partial<HygieneJob> = {}): HygieneJob {
  return {
    op: w.op(),
    scope: { root: w.root, agentDirs: [] },
    embeddings: createEmbeddings(fakeRuntime(false)),
    options: {},
    automatic: false,
    stopping: () => false,
    ...fields,
  }
}

/** Hygiene of the project store `days` after the world's clock, with the options given. */
function hygieneAt(w: World, days: number, options: HygieneOptions = {}, fields: Partial<HygieneJob> = {}): ReturnType<typeof runHygiene> {
  return runHygiene(job(w, { op: later(w, days), options, ...fields }))
}

async function remembered(w: World, input: RememberInput): Promise<Memory> {
  return (await w.remember(input)).memory
}

/** Writes fields a test needs past the rules that set them, such as counters. */
async function patched(w: World, id: string, fields: Partial<Memory>): Promise<void> {
  await w.run(op => writeMemory(op.store.db, { ...w.read(id), ...fields }))
}

/** A memory first written with its own placeholder text, then given `text`, so no write-time merge joins it to another. */
async function rewritten(w: World, placeholder: string, text: string, importance: number): Promise<Memory> {
  const { id } = await remembered(w, { text: placeholder })
  await w.run(op => updateMemory(op, { id, patch: { text, importance } }))
  return w.read(id)
}

/**
 * The pending reviews as [target, reason, action], ordered by target id. Ids written in one
 * millisecond do not sort by creation, so the order is the ids', compared on both sides.
 */
function pendingReviews(w: World): string[][] {
  const candidates = selectCandidates(w.project.db, "SELECT id, data FROM candidates WHERE status = 'pending'")
  return byTarget(candidates.map(candidate => [candidate.targetMemoryId ?? '', candidate.reviewReason ?? '', candidate.suggestedAction ?? '']))
}

function byTarget(rows: string[][]): string[][] {
  return [...rows].sort((left, right) => ((left[0] ?? '') < (right[0] ?? '') ? -1 : 1))
}

describe('hygiene verification', () => {
  test('the existence depth stales a memory whose file is gone and brings back one verification made stale', async () => {
    const w = world()
    await remembered(w, { text: 'The app entry registers the router before the first request', anchors: [{ type: 'file', path: 'src/app.ts' }] })
    await remembered(w, { text: 'The old worker drains the job queue on shutdown', anchors: [{ type: 'file', path: 'src/gone.ts' }] })
    const back = join(w.root, 'src', 'back.ts')
    writeFileSync(back, 'export {}\n')
    const restored = await remembered(w, { text: 'The back module re-exports the public types', anchors: [{ type: 'file', path: 'src/back.ts' }] })
    rmSync(back)
    const first = await hygieneAt(w, 0)
    assert.deepEqual([first.depth, first.checked, first.verified, first.staled, first.reactivated], ['existence', 3, 1, 2, 0])
    writeFileSync(back, 'export {}\n')
    const second = await hygieneAt(w, 0)
    assert.deepEqual([second.checked, second.verified, second.staled, second.reactivated], [3, 1, 0, 1], 'a memory whose file is still gone stays stale')
    assert.equal(w.read(restored.id).status, 'active')
    w.close()
  })

  test('a memory stays active while one of its files is there, and one staled for a part of them comes back', async () => {
    const w = world()
    const app = { type: 'file', path: 'src/app.ts' } as const
    const gone = { type: 'file', path: 'src/gone.ts' } as const
    const held = await remembered(w, { text: 'The app entry and the old worker share one queue', anchors: [gone, app] })
    const partly = await remembered(w, { text: 'The queue name is read by both entry files', anchors: [app, gone] })
    const symbol = await remembered(w, { text: 'The main function starts the worker pool', anchors: [{ ...gone, path: 'src/lost.ts' }, { type: 'symbol', path: 'src/app.ts', symbol: 'main' }] })
    const none = await remembered(w, { text: 'The export job writes one file a day', anchors: [gone, { type: 'symbol', path: 'src/app.ts', symbol: 'exportJob' }] })
    for (const memory of [partly, symbol, none]) await patched(w, memory.id, { status: 'stale', staleReason: 'verification' })
    const report = await hygieneAt(w, 0)
    assert.deepEqual([report.staled, report.reactivated], [0, 2])
    assert.deepEqual([held, partly, symbol, none].map(memory => w.read(memory.id).status), ['active', 'active', 'active', 'stale'])
    w.close()
  })

  test('glob and trigger anchors leave the verdict to the anchors hygiene can check', async () => {
    const w = world()
    const bash = { type: 'trigger', on: 'tool', tools: 'Bash' } as const
    const app = { type: 'file', path: 'src/app.ts' } as const
    const rule = await remembered(w, { text: 'Run the app migrations before any git push', anchors: [app, bash] })
    const globbed = await remembered(w, { text: 'Every TypeScript module exports its public names', anchors: [app, { type: 'glob', pattern: '**/*.ts' }] })
    const held = await remembered(w, { text: 'The router setup waits for the release owner', anchors: [app, bash] })
    await patched(w, rule.id, { status: 'stale', staleReason: 'verification' })
    await patched(w, globbed.id, { status: 'stale', staleReason: 'verification' })
    await patched(w, held.id, { status: 'stale', staleReason: 'manual' })
    const gone = await remembered(w, { text: 'The old worker drains its queue before each git push', anchors: [{ type: 'file', path: 'src/gone.ts' }, bash] })
    const symbol = await remembered(w, { text: 'The bootRouter function runs before git hooks', anchors: [{ ...app, symbol: 'bootRouter' }, bash] })
    const only = await remembered(w, { text: 'Read the diff before every git commit', anchors: [bash] })
    const untouched = [w.read(symbol.id), w.read(only.id), w.read(held.id)]
    await hygieneAt(w, 0)
    assert.deepEqual([w.read(rule.id).status, w.read(globbed.id).status], ['active', 'active'], 'a file that is still there brings the rule back')
    assert.deepEqual([w.read(gone.id).status, w.read(gone.id).staleReason], ['stale', 'verification'], 'a file that is gone still stales it')
    for (const before of untouched) {
      const after = w.read(before.id)
      assert.deepEqual([after.status, after.staleReason, after.revision], [before.status, before.staleReason, before.revision], `${before.text} keeps its status`)
    }
    w.close()
  })

  test('the existence depth leaves a symbol alone, the content depth reads it, and verify off checks nothing', async () => {
    const w = world()
    const memory = await remembered(w, { text: 'The start function boots the app', anchors: [{ type: 'symbol', path: 'src/app.ts', symbol: 'start' }] })
    assert.equal((await hygieneAt(w, 0, { verify: false })).depth, 'off')
    assert.equal((await hygieneAt(w, 0)).staled, 0)
    assert.equal((await hygieneAt(w, 0, { verifyDepth: 'content' })).staled, 1)
    assert.equal(w.read(memory.id).staleReason, 'verification')
    w.close()
  })
})

describe('hygiene merges', () => {
  const SAME = 'Release notes are written in the pull request description'

  test('the same text in one scope and audience becomes one memory, the permanent one surviving with every list', async () => {
    const w = world()
    const kept = await remembered(w, { text: 'A placeholder about the release checklist', tags: ['release'] })
    const dup = await remembered(w, { text: 'Another placeholder about the deploy steps', tags: ['deploy'], importance: 0.9 })
    await w.run(op => updateMemory(op, { id: kept.id, patch: { text: SAME, persistence: 'permanent' } }))
    await w.run(op => updateMemory(op, { id: dup.id, patch: { text: `${SAME.toUpperCase()}.` } }))
    const own = await remembered(w, { text: SAME, scope: 'session', ownerSessionId: 's1' })
    const other = await remembered(w, { text: SAME, scope: 'session', ownerSessionId: 's2' })
    const report = await hygieneAt(w, 0)
    assert.equal(report.merged, 1)
    const survivor = w.read(kept.id)
    assert.deepEqual([survivor.status, survivor.tags, survivor.supersedes], ['active', ['release', 'deploy'], [dup.id]])
    assert.deepEqual([w.read(dup.id).status, w.read(dup.id).supersededBy], ['superseded', kept.id])
    assert.ok(w.edges().includes(`mem:${kept.id} supersedes mem:${dup.id}`))
    assert.deepEqual([w.read(own.id).status, w.read(other.id).status], ['active', 'active'], "one session's memory never merges with another's")
    w.close()
  })

  test('memories close only by words are never merged, so the opposite preference in the same words survives', async () => {
    const w = world()
    const tabs = await rewritten(w, 'A placeholder about the office plants', 'Prefer tabs over spaces for indentation in every file of this repository', 0.9)
    const spaces = await rewritten(w, 'Another placeholder about the lunch menu', 'Prefer spaces over tabs for indentation in every file of this repository', 0.5)
    const report = await hygieneAt(w, 0, { verify: false })
    assert.equal(report.merged, 0)
    assert.deepEqual([w.read(tabs.id).status, w.read(spaces.id).status], ['active', 'active'])
    assert.deepEqual([w.read(tabs.id).text, w.read(spaces.id).text], [tabs.text, spaces.text])
    w.close()
  })

  test('a lasting memory survives a heavier state with its text, so the fact never expires with the state', async () => {
    const w = world()
    const lasting = await rewritten(w, 'A placeholder about the backup rotation', SAME, 0.5)
    const expiresAt = new Date(Date.parse(w.op().now) + 30 * DAY_MS).toISOString()
    const state = await remembered(w, { text: 'Another placeholder about the staging freeze', persistence: 'short_lived', expiresAt, importance: 0.8 })
    await w.run(op => updateMemory(op, { id: state.id, patch: { text: `${SAME.toUpperCase()}.` } }))
    const report = await hygieneAt(w, 0, { verify: false })
    assert.equal(report.merged, 1)
    const survivor = w.read(lasting.id)
    assert.deepEqual([survivor.status, survivor.persistence, survivor.expiresAt], ['active', 'long_lived', undefined])
    assert.deepEqual([w.read(state.id).status, w.read(state.id).supersededBy], ['superseded', lasting.id])
    w.close()
  })

  test('the survivor takes the larger scores of its copies, as a same-text write does, so a merge never drops a protection', async () => {
    const w = world()
    const lasting = await rewritten(w, 'A placeholder about the backup rotation', SAME, 0.5)
    const expiresAt = new Date(Date.parse(w.op().now) + 30 * DAY_MS).toISOString()
    const state = await remembered(w, { text: 'Another placeholder about the staging freeze', persistence: 'short_lived', expiresAt, importance: 0.95, confidence: 1 })
    await w.run(op => updateMemory(op, { id: state.id, patch: { text: `${SAME.toUpperCase()}.` } }))
    await w.run(op => updateMemory(op, { id: lasting.id, patch: { freshness: 0.4 } }))
    assert.equal(w.read(state.id).freshness, 1, 'the copy the merge supersedes is the fresher one')
    const report = await hygieneAt(w, 0, { verify: false })
    assert.equal(report.merged, 1)
    const survivor = w.read(lasting.id)
    assert.deepEqual([survivor.persistence, survivor.importance, survivor.confidence, survivor.freshness], ['long_lived', 0.95, 1, 1])
    w.close()
  })

  test('two states of one text keep the end date of the copy written last, as a same-text write does', async () => {
    const w = world()
    const day = (days: number): string => new Date(Date.parse(w.op().now) + days * DAY_MS).toISOString()
    const heavy = await remembered(w, { text: 'A placeholder about the staging freeze', persistence: 'short_lived', expiresAt: day(30), importance: 0.9 })
    const light = await remembered(w, { text: 'Another placeholder about the deploy window', persistence: 'short_lived', expiresAt: day(10), importance: 0.5 })
    await w.run(op => updateMemory(op, { id: heavy.id, patch: { text: SAME } }))
    await w.run(op => updateMemory(op, { id: light.id, patch: { text: `${SAME.toUpperCase()}.` } }))
    const report = await hygieneAt(w, 0, { verify: false })
    assert.equal(report.merged, 1)
    const survivor = w.read(heavy.id)
    assert.deepEqual([survivor.status, survivor.persistence, survivor.expiresAt], ['active', 'short_lived', light.expiresAt])
    assert.deepEqual([w.read(light.id).status, w.read(light.id).supersededBy], ['superseded', heavy.id])
    w.close()
  })

  test('the survivor keeps every relation its copies named, and names no copy of its own text', async () => {
    const w = world()
    const keeper = await rewritten(w, 'A placeholder about the office plants', SAME, 0.9)
    const copy = await rewritten(w, 'Another placeholder about the lunch menu', `${SAME.toUpperCase()}.`, 0.5)
    const near = await remembered(w, { text: 'Release tags are pushed after the changelog is merged' })
    const against = await remembered(w, { text: 'Release notes live in a CHANGELOG file at the repository root' })
    await w.run(op => updateMemory(op, { id: copy.id, patch: { related: [near.id, keeper.id], contradicts: [against.id] } }))
    const report = await hygieneAt(w, 0, { verify: false })
    assert.equal(report.merged, 1)
    const survivor = w.read(keeper.id)
    assert.deepEqual([survivor.related, survivor.contradicts], [[near.id], [against.id]])
    w.close()
  })
})

describe('hygiene reviews', () => {
  test('a pair that cannot both hold is flagged on the newer memory with one review, and a second run flags nothing', async () => {
    const w = world()
    const older = await remembered(w, { text: 'The deploy job runs the migrations before the web servers start' })
    // A write close to a stored memory is held back, so the writer states it is another fact.
    const newer = await remembered(w, { text: 'The deploy job does not run the migrations before the web servers start', distinct: true })
    const first = await hygieneAt(w, 0)
    assert.deepEqual([first.contradictions, first.reviewsOpened], [1, 1])
    assert.deepEqual(w.read(newer.id).contradicts, [older.id])
    assert.deepEqual([w.read(newer.id).status, w.read(older.id).status], ['active', 'active'], 'a person decides which one holds')
    assert.deepEqual(pendingReviews(w), [[newer.id, `Possible contradiction with memory ${older.id}`, 'investigate']])
    assert.ok(w.edges().includes(`mem:${newer.id} contradicts mem:${older.id}`))
    const second = await hygieneAt(w, 0)
    assert.deepEqual([second.contradictions, second.reviewsOpened], [0, 0])
    w.close()
  })

  test('with embeddings ready the word rule flags nothing, because triage asks the job model about close pairs', async () => {
    const w = world()
    await remembered(w, { text: 'The deploy job runs the migrations before the web servers start' })
    await remembered(w, { text: 'The deploy job does not run the migrations before the web servers start', distinct: true })
    const embeddings = createEmbeddings(fakeRuntime())
    await embeddings.load(false, () => undefined)
    const report = await hygieneAt(w, 0, {}, { embeddings })
    assert.deepEqual([report.embedded, report.contradictions, report.reviewsOpened], [2, 0, 0])
    w.close()
  })

  test('a stale memory and a doubtful one get a review each; reminders without a counted use open none', async () => {
    const w = world()
    const reminded = await remembered(w, { text: 'The cache layer keeps sessions for an hour' })
    await patched(w, reminded.id, { reminderCount: 10 })
    const stale = await remembered(w, { text: 'The legacy importer reads CSV files from the inbox folder' })
    await w.run(op => updateMemory(op, { id: stale.id, patch: { status: 'stale' } }))
    const doubtful = await remembered(w, { text: 'The search index may rebuild itself every night', confidence: 0.4 })
    const report = await hygieneAt(w, 91)
    assert.equal(report.reviewsOpened, 2)
    assert.deepEqual(
      pendingReviews(w),
      byTarget([
        [stale.id, 'freshness_low', 'investigate'],
        [doubtful.id, 'confidence_low', 'investigate'],
      ]),
    )
    w.close()
  })

  test('a memory a person reviewed is not asked about again while it says the same thing', async () => {
    const w = world()
    const memory = await remembered(w, { text: 'The cache layer may keep sessions for an hour', confidence: 0.4 })
    assert.equal((await hygieneAt(w, 31)).reviewsOpened, 1)
    const [review] = selectCandidates(w.project.db, "SELECT id, data FROM candidates WHERE status = 'pending'")
    await w.run(op => reject(op, { id: review?.id ?? '', reason: 'still true' }))
    assert.equal((await hygieneAt(w, 32)).reviewsOpened, 0)
    await w.run(op => updateMemory(op, { id: memory.id, patch: { text: 'The cache layer keeps sessions for two hours' } }))
    assert.equal((await hygieneAt(w, 70)).reviewsOpened, 1, 'the memory says something else now')
    w.close()
  })
})

describe('hygiene deletions', () => {
  test('session GC deletes an expired session memory and one a week untouched, and keeps a younger one', async () => {
    const w = world()
    const expired = await remembered(w, { text: 'The flaky login test failed twice today', scope: 'session', ownerSessionId: 's1', expiresAt: '2026-09-02T00:00:00.000Z' })
    const untouched = await remembered(w, { text: 'The websocket test waits for the mock server', scope: 'session', ownerSessionId: 's2' })
    const younger = await remembered(w, { text: 'The retry helper is under review in this session', scope: 'session', ownerSessionId: 's3' })
    await transaction(w.project, () => updateMemory(later(w, 5), { id: younger.id, patch: { importance: 0.7 } }))
    const report = await hygieneAt(w, 8)
    assert.equal(report.sessionDeleted, 2)
    assert.deepEqual(
      [expired, untouched, younger].map(memory => [w.read(memory.id).status, w.read(memory.id).contextPolicy]),
      [
        ['deleted', 'never'],
        ['deleted', 'never'],
        ['active', 'auto'],
      ],
    )
    const reasons = readAudit(w.project.db, 50).filter(entry => entry.action === 'memory.session_gc').map(entry => (entry.detail as { reason: string }).reason)
    assert.deepEqual(reasons.sort(), ['expires_at_passed', 'session_retention'])
    w.close()
  })

  test('a state past its end date is deleted recoverably, a trigger rule too; importance 0.9 gets a review and a live state stays', async () => {
    const w = world()
    const state = { persistence: 'short_lived' as const, expiresAt: '2026-09-05T00:00:00.000Z' }
    const active = await remembered(w, { ...state, text: 'Staging runs release 3.4.1 until the migration lands' })
    const stale = await remembered(w, { ...state, text: 'The nightly export job is paused for the audit' })
    await w.run(op => updateMemory(op, { id: stale.id, patch: { status: 'stale' } }))
    const rule = await remembered(w, { ...state, text: 'Run every git command with the freeze flag during the code freeze', anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash' }] })
    const vital = await remembered(w, { ...state, text: 'The production database is read-only for the failover drill', importance: 0.9 })
    const live = await remembered(w, { persistence: 'short_lived', expiresAt: '2026-12-01T00:00:00.000Z', text: 'The payment provider sandbox is down for maintenance' })
    const report = await hygieneAt(w, 10)
    assert.equal(report.expiredDeleted, 3)
    assert.deepEqual([active, stale, rule, vital, live].map(m => w.read(m.id).status), ['deleted', 'deleted', 'deleted', 'active', 'active'])
    assert.deepEqual(pendingReviews(w), [[vital.id, 'expires_at_passed', 'delete']])
    const expired = readAudit(w.project.db, 50).filter(entry => entry.action === 'memory.expired').map(entry => entry.memoryId)
    assert.deepEqual(expired.sort(), [active.id, stale.id, rule.id].sort())
    assert.equal(w.read(active.id).contextPolicy, 'auto', 'an expired state may be recovered and reminded again')
    w.close()
  })

  test('a recovered expired state gets 30 days from the recovery, so the next run keeps it', async () => {
    const w = world()
    const state = await remembered(w, { persistence: 'short_lived', expiresAt: '2026-09-05T00:00:00.000Z', text: 'Staging runs release 3.4.1 until the migration lands' })
    await hygieneAt(w, 10)
    const recoveredAt = later(w, 11)
    await transaction(w.project, () => recoverMemory(recoveredAt, { id: state.id }))
    assert.equal(w.read(state.id).expiresAt, new Date(Date.parse(recoveredAt.now) + 30 * DAY_MS).toISOString())
    assert.equal((await hygieneAt(w, 12)).expiredDeleted, 0)
    assert.equal(w.read(state.id).status, 'active')
    w.close()
  })

  test('backfill brings an expired state back as a new memory with 30 days from the backfill', async () => {
    const w = world()
    await remembered(w, { persistence: 'short_lived', expiresAt: '2026-09-05T00:00:00.000Z', text: 'Staging runs release 3.4.1 until the migration lands', anchors: [{ type: 'file', path: 'deploy.yml' }] })
    await hygieneAt(w, 10)
    const backfilledAt = later(w, 11)
    const report = await transaction(w.project, () => backfill(backfilledAt, { apply: true }))
    assert.equal(report.recovered, 1)
    const live = w.project.db.prepare("SELECT json_extract(data, '$.expiresAt') AS end FROM memories WHERE status = 'active'").all() as { end: string }[]
    assert.deepEqual(live.map(row => row.end), [new Date(Date.parse(backfilledAt.now) + 30 * DAY_MS).toISOString()])
    w.close()
  })

  test('a pending review of a memory deleted since is closed, and one of a live memory stays open', async () => {
    const w = world()
    const gone = await remembered(w, { text: 'The cache layer may keep sessions for an hour', confidence: 0.4 })
    const kept = await remembered(w, { text: 'The search index may rebuild itself every night', confidence: 0.4 })
    assert.equal((await hygieneAt(w, 31)).reviewsOpened, 2)
    await w.run(op => deleteMemory(op, { id: gone.id, reason: 'obsolete', force: true }))
    const report = await hygieneAt(w, 32)
    assert.equal(report.reviewsClosed, 1)
    assert.deepEqual(pendingReviews(w), [[kept.id, 'confidence_low', 'investigate']])
    w.close()
  })

  test('the reminder records of a session whose transcript is gone are dropped, and an unreadable directory keeps them all', async () => {
    const w = world()
    const transcripts = join(tempDir(), 'projects')
    mkdirSync(join(transcripts, '-repo'), { recursive: true })
    writeFileSync(join(transcripts, '-repo', 'kept-session.jsonl'), '{}\n')
    const memory = await remembered(w, { text: 'The app entry registers the router before the first request' })
    await w.run(op => markReminded(op, { sessionId: 'kept-session', loop: 'main', ids: [memory.id], trigger: 'tool_batch' }))
    await w.run(op => markReminded(op, { sessionId: 'gone-session', loop: 'agent-1', ids: [memory.id], trigger: 'tool_batch' }))
    await w.run(op => nextEpoch(op, 'gone-session', 'main'))
    const unreadable = await hygieneAt(w, 0, {}, { transcripts: join(tempDir(), 'nowhere') })
    assert.equal(unreadable.sessionsForgotten, 0)
    assert.match(unreadable.notes[0] ?? '', /^the reminder records stay: the transcripts could not be read: ENOENT/)
    const report = await hygieneAt(w, 0, {}, { transcripts })
    assert.equal(report.sessionsForgotten, 1)
    assert.deepEqual(recordedSessions(w.project.db), ['kept-session'])
    w.close()
  })

  test('the purge removes tombstones deleted the given days ago with their vectors, and keeps a permanent one', async () => {
    const w = world()
    const plain = await remembered(w, { text: 'The old worker drains the job queue on shutdown' })
    const kept = await remembered(w, { text: 'The billing service owns the invoice tables', persistence: 'permanent' })
    await w.run(op => writeVector(op.store.db, plain.id, 'fake/model', new Float32Array(16), textHash(plain.text)))
    for (const memory of [plain, kept]) await w.run(op => deleteMemory(op, { id: memory.id, reason: 'test', force: true }))
    assert.equal((await hygieneAt(w, 3, { purgeDeletedAfterDays: 5 })).purged, 0, 'deleted three days ago')
    assert.equal((await hygieneAt(w, 10, { purgeDeletedAfterDays: 5 })).purged, 1)
    assert.equal(readMemory(w.project.db, plain.id), undefined)
    assert.equal(sql(w.project.db, 'SELECT COUNT(*) AS n FROM vectors').get()?.n, 0)
    assert.equal(w.read(kept.id).status, 'deleted')
    w.close()
  })

  test('an automatic run removes for good the tombstones deleted more than 90 days ago, and a run asked for without the option removes none', async () => {
    const w = world()
    const plain = await remembered(w, { text: 'The old worker drains the job queue on shutdown' })
    await w.run(op => deleteMemory(op, { id: plain.id, reason: 'test', force: true }))
    assert.equal((await hygieneAt(w, 89, {}, { automatic: true })).purged, 0, 'deleted 89 days ago')
    assert.equal((await hygieneAt(w, 91, {})).purged, 0, 'a run asked for keeps the tombstones unless it names the days')
    assert.equal(w.read(plain.id).status, 'deleted')
    assert.equal((await hygieneAt(w, 91, { purgeDeletedAfterDays: 120 }, { automatic: true })).purged, 0, 'days given to the run win')
    assert.equal((await hygieneAt(w, 91, {}, { automatic: true })).purged, 1)
    assert.equal(readMemory(w.project.db, plain.id), undefined)
    w.close()
  })
})

describe('hygiene runs', () => {
  test('a run stops between its steps once the daemon closes, and records itself as stopped', async () => {
    const w = world()
    const report = await runHygiene(job(w, { stopping: () => true }))
    assert.equal(report.stopped, true)
    assert.deepEqual(
      readAudit(w.project.db, 1).map(entry => entry.action),
      ['memory.hygiene_stopped'],
    )
    w.close()
  })

  test('each option is checked, and one it does not know is refused', () => {
    assert.deepEqual(checkedOptions({ verifyDepth: 'git', staleReviewDays: 30 }), { verifyDepth: 'git', staleReviewDays: 30 })
    assert.throws(() => checkedOptions({ retentionDays: 90 }), /^Error: options take no retentionDays$/)
    assert.throws(() => checkedOptions({ unusedMinReminders: 3 }), /^Error: options take no unusedMinReminders$/)
    assert.throws(() => checkedOptions({ verifyDepth: 'deep' }), /options\.verifyDepth must be one of: existence, content, git/)
    assert.throws(() => checkedOptions({ purgeDeletedAfterDays: 0 }), /options\.purgeDeletedAfterDays must be a number of days above 0/)
    assert.throws(() => checkedOptions({ verify: 'no' }), /options\.verify must be true or false/)
    assert.throws(() => checkedOptions({ nearDedup: false }), /^Error: options take no nearDedup$/, 'hygiene merges no near pair, so the option is gone')
  })
})
