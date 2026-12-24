import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { layoutOf } from '../../hooks/shared/layout.ts'
import type { Memory, MemoryHistory, OpenReview, RememberInput, RememberWritten, Unreachable } from '../../hooks/shared/model.ts'
import type { ProjectRef } from '../../hooks/shared/protocol.ts'
import { propose } from '../candidates.ts'
import { call } from '../http.ts'
import { rankForPrompt, rankForTools } from '../remind.ts'
import { reviewAndCollect } from '../reviews.ts'
import { readCandidate, writeMemory } from '../rows.ts'
import { startServer } from '../server.ts'
import type { Store } from '../stores.ts'
import { updateMemory } from '../update.ts'
import { cleanUp, tempDir } from './support.ts'
import { world, type World } from './world.ts'

after(cleanUp)

async function written(w: World, input: RememberInput, store?: Store): Promise<Memory> {
  return (await w.remember({ distinct: true, ...input }, store)).memory
}

/** The ids `unreachableIn` lists for a store; the module is loaded here, so a missing one fails its own tests alone. */
async function unreachableIds(w: World, store?: Store): Promise<string[]> {
  const { unreachableIn } = await import('../unreachable.ts')
  return unreachableIn(w.op(store)).map(item => item.memory.id)
}

type Ask = <T>(path: string, body: object) => Promise<T>

/** A daemon with one project; `ask` answers the value of a 200 and fails on anything else. */
async function withDaemon(work: (ask: Ask) => Promise<void>): Promise<void> {
  const base = tempDir()
  const dir = join(base, 'data')
  const root = join(base, 'alpha')
  mkdirSync(root, { recursive: true })
  const project: ProjectRef = { key: 'alpha-0000aaaa', name: 'alpha', root, commonDir: join(root, '.git') }
  const started = await startServer({ dir, version: '9.9.9', idleMs: 60_000 })
  if (!started.owned) throw new Error(`the daemon of pid ${started.hello.pid} kept the socket`)
  try {
    await work(async <T>(path: string, body: object): Promise<T> => {
      const answer = await call(layoutOf(dir).socket, path, { method: 'POST', token: started.token, body: JSON.stringify({ project, ...body }), timeoutMs: 5000 })
      const reply = answer.reply as { value?: unknown; error?: string }
      assert.equal(answer.status, 200, `${path}: ${reply.error ?? ''}`)
      return reply.value as T
    })
  } finally {
    await started.close('test')
  }
}

const remember = async (ask: Ask, input: RememberInput): Promise<Memory> => (await ask<RememberWritten>('/memory/remember', { input: { distinct: true, ...input } })).memory

// The user's request: the chain of a memory's versions, back and forward, with their dates.
describe('the history of a memory', () => {
  const version = async (ask: Ask, text: string, supersedes: string[] = []): Promise<string> => (await remember(ask, { text, supersedes })).id
  const idsOf = (memories: readonly Memory[] | undefined): string[] => (memories ?? []).map(memory => memory.id)

  test('three chained memories are listed in order from any of them, and an unknown id has none', () =>
    withDaemon(async ask => {
      const first = await version(ask, 'The build runs on Node 20')
      const second = await version(ask, 'The build runs on Node 22', [first])
      const third = await version(ask, 'The build runs on Node 24', [second])
      await version(ask, 'The docs site has its own build')
      for (const [id, older, newer] of [[first, [], [second, third]], [second, [first], [third]], [third, [first, second], []]] as const) {
        const history = await ask<MemoryHistory | null>('/memory/history', { id })
        assert.deepEqual([idsOf(history?.older), history?.memory.id, idsOf(history?.newer)], [older, id, newer])
      }
      assert.equal(await ask<MemoryHistory | null>('/memory/history', { id: '01AAAAAAAAAAAAAAAAAAAAAAAA' }), null)
    }))

  test('every source of a merge and every part of a split is found', () =>
    withDaemon(async ask => {
      const sources = [await version(ask, 'Lint runs first'), await version(ask, 'Tests run second')]
      const merged = await version(ask, 'Lint runs first, tests second', sources)
      const parts = [await version(ask, 'Lint is the first step', [merged]), await version(ask, 'Tests are the second step', [merged])]
      const history = await ask<MemoryHistory>('/memory/history', { id: merged })
      assert.deepEqual([idsOf(history.older), idsOf(history.newer)], [sources, parts])
    }))
})

// The user's decision: only the memories no channel can bring are listed, each with its reason.
describe('the memories nothing brings', () => {
  test('a listed memory comes with no prompt, read or edit that names it, and a reachable one is not listed', async () => {
    const w = world()
    const anchors = [{ type: 'file' as const, path: 'src/app.ts' }]
    const light = await written(w, { text: 'The zebra importer skips blank rows', importance: 0.4 })
    const lightAnchored = await written(w, { text: 'The zebra parser keeps its order', importance: 0.4, anchors })
    const never = await written(w, { text: 'The zebra exporter writes one file', contextPolicy: 'never', anchors })
    const lost = await written(w, { text: 'The zebra cache lives in memory' })
    await w.run(op => updateMemory(op, { id: lost.id, patch: { status: 'stale' } }))
    const plain = await written(w, { text: 'The zebra router reads the table' })
    const anchored = await written(w, { text: 'The zebra server owns the socket', anchors })
    const staleAnchored = await written(w, { text: 'The zebra worker drains the queue', anchors })
    await w.run(op => updateMemory(op, { id: staleAnchored.id, patch: { status: 'stale' } }))
    const globbed = await written(w, { text: 'The zebra tests name their source', importance: 0.3, anchors: [{ type: 'glob', pattern: 'src/**' }] })
    const triggered = await written(w, { text: 'The zebra rule holds at every prompt', importance: 0.3, anchors: [{ type: 'trigger', on: 'prompt' }] })

    const listed = await unreachableIds(w)
    assert.deepEqual([...listed].sort(), [light.id, lightAnchored.id, never.id, lost.id].sort())

    const tools = (mutation: boolean) => rankForTools(w.readers(), { paths: ['src/app.ts'], query: 'src/app.ts zebra', mutation, limit: 24, glob: true })
    const prompt = rankForPrompt(w.readers(), { query: 'zebra importer parser exporter cache src/app.ts', limit: 24, blockCount: 24 })
    const came = new Set([...[tools(false), tools(true)].flatMap(r => [...r.candidates, ...(r.glob ?? [])]), ...prompt.candidates].map(item => item.memory.id))
    for (const id of listed) assert.equal(came.has(id), false, id)
    for (const { id } of [anchored, staleAnchored, globbed]) assert.equal(came.has(id), true, id)
    assert.equal(listed.includes(plain.id) || listed.includes(triggered.id), false)
    w.close()
  })

  test('an active global rule is never listed, and a stale one that nothing links to is', async () => {
    const w = world()
    await written(w, { text: 'Answers are short', scope: 'global', importance: 0.1 }, w.global)
    const stale = await written(w, { text: 'Reports open with the result', scope: 'global' }, w.global)
    await w.run(op => updateMemory(op, { id: stale.id, patch: { status: 'stale' } }), w.global)
    assert.deepEqual(await unreachableIds(w, w.global), [stale.id])
    w.close()
  })

  test('the route answers the reason beside each memory', () =>
    withDaemon(async ask => {
      const memory = await remember(ask, { text: 'A light fact about the importer', importance: 0.2 })
      const [item, ...rest] = await ask<Unreachable[]>('/memory/unreachable', {})
      assert.deepEqual([item?.memory.id, rest.length], [memory.id, 0])
      assert.match(item?.reason ?? '', /importance 0\.2/)
    }))
})

describe('the reviews that wait for a person', () => {
  test('a contradiction names both memories, the count follows it, and a decided review leaves the list', () =>
    withDaemon(async ask => {
      const older = await remember(ask, { text: 'The port is 8080' })
      const newer = await remember(ask, { text: 'The port is 9090' })
      const input = { text: newer.text, targetMemoryId: newer.id, reviewReason: `Possible contradiction with memory ${older.id}`, suggestedAction: 'investigate' }
      const { id } = await ask<{ id: string }>('/candidates/propose', { input })
      const [review] = await ask<OpenReview[]>('/candidates/reviews', {})
      assert.deepEqual([review?.candidate.id, review?.memory.id, review?.other?.id], [id, newer.id, older.id])
      assert.equal((await ask<{ reviews: number }>('/memory/stats', {})).reviews, 1)
      await ask('/candidates/resolve', { id, decision: 'keep' })
      assert.deepEqual(await ask<OpenReview[]>('/candidates/reviews', {}), [])
      assert.equal((await ask<{ reviews: number }>('/memory/stats', {})).reviews, 0)
    }))

  // The user was told so with the question: a review of a replaced memory closes by itself.
  test('hygiene closes the review of a replaced memory and keeps the review of an active one', async () => {
    const w = world()
    const replaced = await written(w, { text: 'The queue holds ten jobs' })
    const kept = await written(w, { text: 'The queue drops no job' })
    const review = (memory: Memory) => w.run(op => propose(op, { text: memory.text, targetMemoryId: memory.id, reviewReason: 'confidence_low', suggestedAction: 'investigate' }))
    const [closing, staying] = [await review(replaced), await review(kept)]
    await w.run(op => writeMemory(op.store.db, { ...w.read(replaced.id), status: 'superseded', supersededBy: kept.id }))
    const week = 7 * 86_400_000
    await w.run(op => reviewAndCollect(op, { staleMs: week, lowConfidenceMs: week, sessionRetentionMs: week }))
    assert.deepEqual([readCandidate(w.project.db, closing.id)?.status, readCandidate(w.project.db, staying.id)?.status], ['rejected', 'pending'])
    w.close()
  })
})
