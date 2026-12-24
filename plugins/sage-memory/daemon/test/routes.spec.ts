import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { layoutOf } from '../../hooks/shared/layout.ts'
import type {
  AuditEntry,
  BackfillReport,
  Candidate,
  FileMemories,
  HygieneRun,
  Ranked,
  Memory,
  MemoryPage,
  Ranking,
  RemapReport,
  RememberResult,
  RememberWritten,
  Resolution,
  SearchHit,
  StoreStats,
  UpdateResult,
  VerifyReport,
} from '../../hooks/shared/model.ts'
import type { EmbedStatus, ProjectRef, SetupJob, Status } from '../../hooks/shared/protocol.ts'
import type { Runtime } from '../embedder.ts'
import { call } from '../http.ts'
import { startServer } from '../server.ts'
import { fakeRuntime, toward } from './fake-runtime.ts'
import { cleanUp, tempDir } from './support.ts'

after(cleanUp)

const MIGRATIONS = 'Run the database migrations with pnpm before starting the dev server'
const PREFERENCE = 'Prefer pnpm over npm in every project'

type Reply = { status: number; value: unknown; error: string | undefined }

/** A daemon on a directory of its own, and two projects whose requests it serves. */
type Daemon = {
  dir: string
  alpha: ProjectRef
  beta: ProjectRef
  ask: (path: string, body: object) => Promise<Reply>
  /** The value of an answer that must be 200; any other status fails with the error it carried. */
  value: <T>(path: string, body: object) => Promise<T>
  /** Remembers a text in a project, the global scope when `scope` says so. */
  remember: (project: ProjectRef, input: object) => Promise<Memory>
}

function projectIn(base: string, name: string): ProjectRef {
  const root = join(base, name)
  mkdirSync(root, { recursive: true })
  return { key: `${name}-0000aaaa`, name, root, commonDir: join(root, '.git') }
}

/** A daemon for `work`; without a runtime it reads the real one from its own empty directory, so embeddings are off. */
async function withDaemon(work: (daemon: Daemon) => Promise<void>, runtime?: Runtime): Promise<void> {
  const base = tempDir()
  const dir = join(base, 'data')
  const started = await startServer({ dir, version: '9.9.9', idleMs: 60_000, runtime })
  if (!started.owned) throw new Error(`the daemon of pid ${started.hello.pid} kept the socket`)
  const ask = async (path: string, body: object): Promise<Reply> => {
    const answer = await call(layoutOf(dir).socket, path, { method: 'POST', token: started.token, body: JSON.stringify(body), timeoutMs: 5000 })
    const reply = answer.reply as { value?: unknown; error?: string }
    return { status: answer.status, value: reply.value, error: reply.error }
  }
  const value = async <T>(path: string, body: object): Promise<T> => {
    const reply = await ask(path, body)
    assert.equal(reply.status, 200, `${path}: ${reply.error ?? ''}`)
    return reply.value as T
  }
  const remember = async (project: ProjectRef, input: object): Promise<Memory> => (await value<RememberWritten>('/memory/remember', { project, input })).memory
  try {
    await work({ dir, alpha: projectIn(base, 'alpha'), beta: projectIn(base, 'beta'), ask, value, remember })
  } finally {
    await started.close('test')
  }
}

describe('where a memory is kept', () => {
  test('a user memory is kept in the global store, and a project memory in its own project store', () =>
    withDaemon(async d => {
      const user = await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      const own = await d.remember(d.alpha, { text: MIGRATIONS })
      assert.equal((await d.value<Memory>('/memory/get', { project: d.beta, id: user.id })).scope, 'global', 'every project reads the global store')
      const hidden = await d.ask('/memory/get', { project: d.beta, id: own.id })
      // alpha and beta are sibling folders, so neither reads the other's store.
      assert.deepEqual([hidden.status, hidden.error], [404, `no memory ${own.id} in the project store, the global store or a project store above or below it`])
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: own.id })).text, MIGRATIONS)
      assert.ok(existsSync(layoutOf(d.dir).globalDb))
      const recorded = JSON.parse(readFileSync(join(d.dir, d.alpha.key, 'project.json'), 'utf8')) as ProjectRef
      assert.deepEqual([recorded.name, recorded.root], ['alpha', d.alpha.root])
    }))

  test('forget reaches the store of the scope it names, and clear without a scope the project store alone', () =>
    withDaemon(async d => {
      const project = await d.remember(d.alpha, { text: 'Deploy previews run pnpm build with the staging environment' })
      const user = await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      const forgotten = await d.value<{ removed: string[] }>('/memory/forget', { project: d.alpha, query: 'pnpm', scope: 'global', force: true })
      assert.deepEqual(forgotten.removed, [user.id])
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: project.id })).status, 'active')
      const kept = await d.remember(d.alpha, { text: 'Prefer tabs over spaces in every project', scope: 'global' })
      assert.equal((await d.value<{ cleared: number }>('/memory/clear', { project: d.alpha, force: true })).cleared, 1)
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: project.id })).status, 'deleted')
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: kept.id })).status, 'active', 'the global store is shared by every project')
    }))

  test('reminders and uses count in whichever store holds each id, and an unknown id is skipped', () =>
    withDaemon(async d => {
      const project = await d.remember(d.alpha, { text: MIGRATIONS })
      const user = await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      const ids = [project.id, user.id, 'NOPE']
      assert.deepEqual(await d.value('/memory/reminded', { project: d.alpha, ids, trigger: 'tool_batch', sessionId: 's1' }), { counted: 2 })
      assert.deepEqual(await d.value('/memory/used', { project: d.beta, ids, source: 'answer', sessionId: 's1' }), { counted: 1 }, 'another project reaches the user memory alone')
      const counts = async (id: string): Promise<unknown[]> => {
        const memory = await d.value<Memory>('/memory/get', { project: d.alpha, id })
        return [memory.reminderCount, memory.useCount]
      }
      assert.deepEqual(await counts(project.id), [1, undefined])
      assert.deepEqual(await counts(user.id), [1, 1])
    }))

  test('the audit log merges both stores, newest first', () =>
    withDaemon(async d => {
      const project = await d.remember(d.alpha, { text: MIGRATIONS })
      const user = await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      await d.value('/memory/delete', { project: d.alpha, id: user.id, force: true })
      await d.value('/memory/delete', { project: d.alpha, id: project.id, force: true })
      const entries = await d.value<AuditEntry[]>('/audit', { project: d.alpha, limit: 10 })
      assert.deepEqual(
        entries.map(entry => [entry.action, entry.memoryId]),
        [
          ['memory.deleted', project.id],
          ['memory.deleted', user.id],
        ],
      )
      assert.equal((await d.value<AuditEntry[]>('/audit', { project: d.alpha, limit: 1 })).length, 1)
    }))

  test('the audit log of one memory finds its delete reason behind newer rows, in either store', () =>
    withDaemon(async d => {
      const project = await d.remember(d.alpha, { text: MIGRATIONS })
      const global = await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      await d.value('/memory/delete', { project: d.alpha, id: project.id, force: true, reason: 'pnpm is gone' })
      await d.value('/memory/delete', { project: d.alpha, id: global.id, force: true, reason: 'npm again' })
      for (const [id, reason] of [[project.id, 'pnpm is gone'], [global.id, 'npm again']]) {
        const entries = await d.value<AuditEntry[]>('/audit', { project: d.alpha, limit: 1, memoryId: id })
        assert.deepEqual(entries.map(entry => [entry.memoryId, (entry.detail as { reason: string }).reason]), [[id, reason]])
      }
      assert.deepEqual(await d.value('/audit', { project: d.alpha, memoryId: "x' OR 1=1 --" }), [])
    }))

  test('an update with the other scope moves the memory under its own id, and the store it left keeps no copy', () =>
    withDaemon(async d => {
      const anchors = [{ type: 'command', command: 'pnpm install' }, { type: 'file', path: 'package.json' }]
      const memory = await d.remember(d.alpha, { text: PREFERENCE, kind: 'preference', anchors })
      const moved = await d.value<UpdateResult>('/memory/update', { project: d.alpha, id: memory.id, patch: { scope: 'global', importance: 0.9 } })
      assert.deepEqual([moved.memory.id, moved.memory.scope, moved.memory.importance, moved.memory.revision], [memory.id, 'global', 0.9, memory.revision + 1])
      assert.deepEqual(moved.memory.anchors, [{ type: 'command', command: 'pnpm install' }], 'the global store keeps no path anchor')
      assert.equal((await d.value<Memory>('/memory/get', { project: d.beta, id: memory.id })).scope, 'global', 'every project reads it now')
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: memory.id })).scope, 'global', 'no project copy shadows it')
      const back = await d.value<UpdateResult>('/memory/update', { project: d.beta, id: memory.id, patch: { scope: 'project' } })
      assert.equal(back.memory.scope, 'project')
      assert.equal((await d.ask('/memory/get', { project: d.alpha, id: memory.id })).status, 404, 'it moved into the project that asked')
      const actions = (await d.value<AuditEntry[]>('/audit', { project: d.alpha, limit: 10 })).filter(entry => entry.memoryId === memory.id).map(entry => entry.action)
      assert.deepEqual(actions.filter(action => action.startsWith('memory.moved')).sort(), ['memory.moved_in', 'memory.moved_out', 'memory.moved_out'], "alpha's store and the global store, not beta's")
    }))

  test('a move refuses a session memory, a tombstone, and a file note the global store would leave without an anchor', () =>
    withDaemon(async d => {
      const note = await d.remember(d.alpha, { text: 'The app entry registers the router first', kind: 'file_note', anchors: [{ type: 'file', path: 'src/app.ts' }] })
      const session = await d.remember(d.alpha, { text: 'The websocket reconnect test fails on the CI runner', scope: 'session', ownerSessionId: 's1' })
      const gone = await d.remember(d.alpha, { text: MIGRATIONS })
      await d.value('/memory/delete', { project: d.alpha, id: gone.id, force: true })
      const cases: Array<[id: string, status: number, error: string]> = [
        [note.id, 400, "a file_note needs at least one anchor, and the global store keeps none of this one's; pass another kind with the scope"],
        [session.id, 400, `${session.id} is a session memory; a scope change moves only a project memory to global or back`],
        [gone.id, 409, `${gone.id} is deleted; only a live memory moves to another scope`],
      ]
      for (const [id, status, error] of cases) {
        const reply = await d.ask('/memory/update', { project: d.alpha, id, patch: { scope: 'global' } })
        assert.deepEqual([reply.status, reply.error], [status, error])
      }
      const unknown = await d.ask('/memory/update', { project: d.alpha, id: note.id, patch: { scope: 'session' } })
      assert.deepEqual([unknown.status, unknown.error], [400, 'scope must be one of: project, global'])
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: note.id })).scope, 'project', 'a refused move wrote nothing')
      const fact = await d.value<UpdateResult>('/memory/update', { project: d.alpha, id: note.id, patch: { scope: 'global', kind: 'fact' } })
      assert.deepEqual([fact.memory.scope, fact.memory.kind, fact.memory.anchors], ['global', 'fact', []])
    }))

  test('backfill reports each store on its own', () =>
    withDaemon(async d => {
      const project = await d.remember(d.alpha, { text: MIGRATIONS })
      const user = await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      await d.value('/memory/delete', { project: d.alpha, id: project.id, force: true })
      await d.value('/memory/delete', { project: d.alpha, id: user.id, force: true })
      const dry = await d.value<{ project: BackfillReport; global: BackfillReport }>('/memory/backfill', { project: d.alpha })
      assert.deepEqual([dry.project.recoverable, dry.global.recoverable, dry.project.recovered + dry.global.recovered], [1, 1, 0])
      const applied = await d.value<{ project: BackfillReport; global: BackfillReport }>('/memory/backfill', { project: d.alpha, apply: true, filter: { scopes: ['global'] } })
      assert.deepEqual([applied.project.recovered, applied.global.recovered], [0, 1])
    }))
})

describe('what a request is refused for', () => {
  test('a field of the wrong shape is a 400 that names the field, and nothing is written', () =>
    withDaemon(async d => {
      const memory = await d.remember(d.alpha, { text: MIGRATIONS })
      const cases: Array<[path: string, body: object, error: RegExp]> = [
        ['/memory/get', { id: memory.id }, /^project must be an object$/],
        ['/memory/get', { project: { ...d.alpha, key: '../up' }, id: memory.id }, /^project\.key is not a project key: "\.\.\/up"$/],
        ['/memory/get', { project: { ...d.alpha, root: 'relative' }, id: memory.id }, /^project\.root must be an absolute path$/],
        ['/memory/get', { project: d.alpha }, /^id must be a non-empty string$/],
        ['/memory/remember', { project: d.alpha, input: MIGRATIONS }, /^input must be an object$/],
        ['/memory/forget', { project: d.alpha, query: 'pnpm', scope: 'team', force: true }, /^scope must be one of: project, global, session$/],
        ['/memory/remember', { project: d.alpha, input: { text: 'Answer every question in Turkish', scope: 'user' } }, /^scope must be one of: project, global, session$/],
        ['/memory/remember', { project: d.alpha, input: { text: 'Run the parser tests first', scope: 'file', anchors: [{ type: 'file', path: 'src/parser.ts' }] } }, /^scope must be one of: project, global, session$/],
        ['/memory/remember', { project: d.alpha, input: { text: 'Keep parse pure', scope: 'symbol', anchors: [{ type: 'symbol', path: 'src/parser.ts', symbol: 'parse' }] } }, /^scope must be one of: project, global, session$/],
        ['/memory/update', { project: d.alpha, id: memory.id, patch: { scope: 'user' } }, /^scope must be one of: project, global$/],
        ['/memory/delete', { project: d.alpha, id: memory.id, force: 'yes' }, /^force must be true or false$/],
        ['/memory/reminded', { project: d.alpha, ids: memory.id, trigger: 'tool_batch' }, /^ids must be an array of strings$/],
        ['/audit', { project: d.alpha, limit: 0 }, /^limit must be a whole number from 1 to 1000$/],
      ]
      for (const [path, body, error] of cases) {
        const reply = await d.ask(path, body)
        assert.equal(reply.status, 400, `${path} ${JSON.stringify(body)}`)
        assert.match(reply.error ?? '', error)
      }
      const kept = await d.value<Memory>('/memory/get', { project: d.alpha, id: memory.id })
      assert.deepEqual([kept.status, kept.scope], ['active', 'project'], 'the refused delete and the refused user scope wrote nothing')
      assert.equal((await d.value<{ global: { total: number } }>('/memory/stats', { project: d.alpha })).global.total, 0, 'the old user scope wrote no global memory')
      assert.equal(existsSync(join(d.dir, '..', 'up')), false)
    }))

  test("another session's session memory is a 403, and its own session and the person may change it", () =>
    withDaemon(async d => {
      const memory = await d.remember(d.alpha, { text: 'The websocket reconnect test fails on the CI runner', scope: 'session', ownerSessionId: 's1' })
      const other = await d.ask('/memory/update', { project: d.alpha, id: memory.id, patch: { importance: 0.9 }, sessionId: 's2' })
      assert.deepEqual([other.status, other.error], [403, `${memory.id} is a session memory of another session, so this session cannot change it`])
      assert.equal((await d.value<UpdateResult>('/memory/update', { project: d.alpha, id: memory.id, patch: { importance: 0.9 }, sessionId: 's1' })).memory.importance, 0.9)
      assert.equal((await d.value<UpdateResult>('/memory/update', { project: d.alpha, id: memory.id, patch: { importance: 0.7 } })).memory.importance, 0.7)
      const deleted = await d.ask('/memory/delete', { project: d.alpha, id: memory.id, force: true, sessionId: 's2' })
      assert.deepEqual([deleted.status, deleted.error], [403, `${memory.id} is a session memory of another session, so this session cannot change it`])
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: memory.id })).status, 'active', 'the refused delete left it')
      assert.deepEqual(await d.value('/memory/delete', { project: d.alpha, id: memory.id, force: true }), { deleted: true })
    }))

  test('a delete needs force, and a deleted memory refuses a patch with 409 until it is recovered', () =>
    withDaemon(async d => {
      const memory = await d.remember(d.alpha, { text: MIGRATIONS })
      assert.equal((await d.ask('/memory/delete', { project: d.alpha, id: memory.id })).status, 400)
      assert.deepEqual(await d.value('/memory/delete', { project: d.alpha, id: memory.id, force: true }), { deleted: true })
      const patch = await d.ask('/memory/update', { project: d.alpha, id: memory.id, patch: { importance: 0.9 } })
      assert.deepEqual([patch.status, patch.error], [409, `${memory.id} is deleted; recover it before changing it`])
      const recovered = await d.value<{ memory: Memory; noop: boolean }>('/memory/recover', { project: d.alpha, id: memory.id })
      assert.deepEqual([recovered.memory.status, recovered.noop], ['active', false])
      assert.equal((await d.ask('/memory/update', { project: d.alpha, id: memory.id, patch: { importance: 0.9 } })).status, 200)
    }))
})

describe('read and reminder routes', () => {
  test('a search reads both stores rank by rank, and the explained search scores each hit by its place', () =>
    withDaemon(async d => {
      const project = await d.remember(d.alpha, { text: 'Use pnpm workspaces for the monorepo packages' })
      const user = await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      assert.deepEqual((await d.value<Memory[]>('/memory/search', { project: d.alpha, query: 'pnpm' })).map(m => m.id), [project.id, user.id])
      const explained = await d.value<SearchHit[]>('/memory/explain', { project: d.beta, query: 'pnpm' })
      assert.deepEqual(explained.map(hit => [hit.memory.id, hit.lexicalScore, hit.source]), [[user.id, 1, 'lexical']], 'another project finds the user memory alone')
    }))

  test('the global rules are every active user memory, with no limit, and leave out the rest', () =>
    withDaemon(async d => {
      const texts = Array.from({ length: 60 }, (_, i) => `Global rule number ${i} holds in every project the user opens`)
      const rules = []
      // The 60 texts differ only in their number, so each is written as distinct.
      for (const [i, text] of texts.entries()) rules.push(await d.remember(d.alpha, { text, scope: 'global', importance: i === 59 ? 0.99 : 0.5, distinct: true }))
      await d.remember(d.alpha, { text: MIGRATIONS })
      await d.remember(d.alpha, { text: 'Answer the reviewer agent in short bullet lines', scope: 'global', audience: { roles: ['reviewer'] } })
      await d.remember(d.alpha, { text: 'Never remind this rule without a reason to', scope: 'global' }).then(m => d.value('/memory/update', { project: d.alpha, id: m.id, patch: { contextPolicy: 'never' } }))
      await d.remember(d.alpha, { text: 'An old rule the user no longer holds anywhere', scope: 'global' }).then(m => d.value('/memory/update', { project: d.alpha, id: m.id, patch: { status: 'stale' } }))
      const got = await d.value<Memory[]>('/remind/global', { project: d.beta })
      assert.equal(got.length, 60, 'every active user memory, from any project, with no count limit')
      assert.equal(got[0]?.id, rules[59]?.id, 'most important first')
      assert.ok(got.every(memory => memory.scope === 'global' && memory.status === 'active' && memory.audience === undefined))
    }))

  test('a loop gets each global rule once, a rule added or rewritten later with its next ask, and all again once its context starts over', () =>
    withDaemon(async d => {
      const first = await d.remember(d.alpha, { text: 'All text the user reads must be in Turkish', scope: 'global' })
      const ask = { project: d.alpha, sessionId: 's1', loop: 'main' }
      const ids = async (body: object) => (await d.value<Memory[]>('/remind/global', body)).map(memory => memory.id)
      assert.deepEqual(await ids(ask), [first.id])
      await d.value('/memory/reminded', { ...ask, ids: [first.id], trigger: 'global' })
      assert.deepEqual(await ids(ask), [], 'a rule the context holds is not sent twice')
      const later = await d.remember(d.alpha, { text: 'Never push to a shared remote without running the tests', scope: 'global' })
      assert.deepEqual(await ids(ask), [later.id], 'a rule written while the context was open')
      await d.value('/memory/reminded', { ...ask, ids: [later.id], trigger: 'global' })
      await d.value('/memory/update', { project: d.alpha, id: first.id, patch: { text: 'All text the user reads must be in Turkish, code comments in English' } })
      assert.deepEqual(await ids(ask), [first.id], 'a rule whose text changed after it was sent')
      assert.deepEqual((await ids({ ...ask, loop: 'agent-1' })).sort(), [first.id, later.id].sort(), 'another loop holds none of them')
      assert.equal((await ids({ project: d.beta })).length, 2, 'a request for no loop gets every rule')
      await d.value('/context/new', ask)
      assert.equal((await ids(ask)).length, 2, 'a context that started over gets every rule again')
    }))

  test('a subagent loop gets the memories written for its recorded role once per context, and a loop with no role gets none', () =>
    withDaemon(async d => {
      const role = await d.remember(d.alpha, { text: 'An Explore agent lists every file it read', audience: { roles: ['Explore'] } })
      const plan = await d.remember(d.alpha, { text: 'An agent in plan mode writes no file', audience: { modes: ['plan'] }, scope: 'global' })
      await d.remember(d.alpha, { text: 'A review agent cites the line it questions', audience: { roles: ['review'] } })
      const ask = { project: d.alpha, sessionId: 's1', loop: 'agent-1' }
      const ids = async (body: object) => (await d.value<Memory[]>('/remind/audience', body)).map(memory => memory.id).sort()
      assert.deepEqual(await ids(ask), [], 'a loop spawned before roles were kept has no known audience')
      assert.deepEqual(await d.value('/context/audience', { ...ask, role: 'Explore', mode: 'plan' }), { recorded: true })
      assert.deepEqual(await ids(ask), [role.id, plan.id].sort())
      assert.ok(!(await d.value<Memory[]>('/remind/global', ask)).some(memory => memory.id === plan.id), 'a global memory for an audience is no global rule, so no block holds it twice')
      assert.deepEqual(await ids({ ...ask, sessionId: 's2' }), [], 'the same loop name in another session has no role')
      await d.value('/memory/reminded', { ...ask, ids: [role.id, plan.id], trigger: 'subagent' })
      assert.deepEqual(await ids(ask), [], 'what the context holds is not sent twice')
      await d.value('/context/new', ask)
      assert.deepEqual(await ids(ask), [role.id, plan.id].sort(), 'a compacted context gets them all again')
      await d.value('/memory/reminded', { ...ask, ids: [role.id, plan.id], trigger: 'subagent' })
      await d.value('/context/audience', { ...ask, role: 'Explore', mode: 'plan' })
      assert.deepEqual(await ids(ask), [], 'recording the role again does not start the context over')
      assert.deepEqual(await ids({ ...ask, loop: 'agent-2' }), [], 'another loop has no role')
      const refused = await d.ask('/context/audience', { ...ask, loop: 'agent-3', role: '  ' })
      assert.equal(refused.status, 400)
      assert.equal((await d.ask('/context/audience', { ...ask, loop: 'agent-3', role: 'Explore', mode: 7 })).status, 400)
      assert.deepEqual(await ids({ ...ask, loop: 'agent-3' }), [], 'a refused role records nothing')
      assert.equal((await d.ask('/context/audience', { project: d.alpha, sessionId: 's1', role: 'Explore' })).status, 400, 'no loop')
      assert.equal((await d.ask('/remind/audience', { project: d.alpha, sessionId: 's1' })).status, 400, 'no loop')
      await d.value('/context/new', ask)
      assert.deepEqual(await ids(ask), [role.id, plan.id].sort(), 'the refusals left the recorded role as it was')
    }))

  test('a role memory the spawn block had no room for comes with the loop next ask, within the limit', () =>
    withDaemon(async d => {
      // In the user's store, so the order across the two stores comes from importance alone.
      const first = await d.remember(d.alpha, { text: 'An Explore agent lists every file it read', audience: { roles: ['Explore'] }, importance: 0.9, scope: 'global' })
      const shown = await d.remember(d.alpha, { text: 'An Explore agent names the line of each finding', audience: { roles: ['Explore'] }, importance: 0.8 })
      const second = await d.remember(d.alpha, { text: 'An Explore agent never edits a file', audience: { roles: ['Explore'] }, importance: 0.5 })
      const ask = { project: d.alpha, sessionId: 's1', loop: 'agent-1' }
      await d.value('/context/audience', { ...ask, role: 'Explore' })
      // A more important memory of the same store already in the context does not use up the limit.
      await d.value('/memory/reminded', { ...ask, ids: [first.id, shown.id], trigger: 'subagent' })
      const ids = async (limit: number) => (await d.value<Memory[]>('/remind/audience', { ...ask, limit })).map(memory => memory.id)
      assert.deepEqual(await ids(1), [second.id])
      await d.value('/context/new', ask)
      assert.deepEqual(await ids(1), [first.id], 'the more important one first')
      assert.equal((await d.ask('/remind/audience', { ...ask, limit: 101 })).status, 400, 'a limit past 100 is refused')
    }))

  test('what a context was reminded of is held back until the context starts over', () =>
    withDaemon(async d => {
      mkdirSync(join(d.alpha.root, 'src'), { recursive: true })
      const memory = await d.remember(d.alpha, { text: 'The app entry must register the router first', anchors: [{ type: 'file', path: 'src/app.ts' }] })
      const ask = { project: d.alpha, sessionId: 's1', loop: 'main', paths: [join(d.alpha.root, 'src/app.ts')], query: 'src/app.ts app.ts app', limit: 8 }
      assert.deepEqual((await d.value<Ranking>('/remind/tools', ask)).candidates.map(c => c.memory.id), [memory.id])
      assert.deepEqual(await d.value('/memory/reminded', { project: d.alpha, ids: [memory.id], trigger: 'tool_batch', sessionId: 's1', loop: 'main' }), { counted: 1 })
      assert.deepEqual((await d.value<Ranking>('/remind/tools', ask)).rejected.map(r => r.gate), ['reminded'])
      assert.deepEqual(await d.value('/context/new', { project: d.alpha, sessionId: 's1', loop: 'main' }), { epoch: 1 })
      assert.equal((await d.value<Ranking>('/remind/tools', ask)).candidates.length, 1)
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: memory.id })).reminderCount, 1)
    }))

  test('an anchored memory a gate held back is reported with its reason, logged, and shown by for-file', () =>
    withDaemon(async d => {
      mkdirSync(join(d.alpha.root, 'internal/rop/store'), { recursive: true })
      const deep = await d.remember(d.alpha, { text: 'Every test file under internal applies the six test rules', anchors: [{ type: 'directory', path: 'internal' }] })
      const loose = await d.remember(d.alpha, { text: 'The rop store keeps its cache in memory only' })
      const path = 'internal/rop/store/cache_test.go'
      const ask = { project: d.alpha, sessionId: 's1', loop: 'main', paths: [join(d.alpha.root, path)], query: 'internal rop store cache test go', limit: 8 }
      const ranking = await d.value<Ranking>('/remind/tools', ask)
      assert.deepEqual(ranking.held?.map(h => [h.id, h.gate]), [[deep.id, 'belowScore']], 'the anchored memory is held, the query-found one is not reported')
      assert.ok(!ranking.held?.some(h => h.id === loose.id))
      const held = ranking.held ?? []
      assert.deepEqual(await d.value('/memory/held', { project: d.alpha, sessionId: 's1', trigger: 'tools', paths: [path], held }), undefined)
      const file = await d.value<FileMemories>('/memory/for-file', { project: d.alpha, path: join(d.alpha.root, path) })
      const match = file.primaryMatches.find(m => m.memory.id === deep.id)
      assert.equal(match?.lastHeld?.gate, 'belowScore')
      assert.match(match?.lastHeld?.reason ?? '', /relation 0\.75 is below 0\.85/, 'two levels past the anchor depth: 0.85 - 2 x 0.05')
    }))

  test('an earlier reminder in the same context is not reported as held', () =>
    withDaemon(async d => {
      mkdirSync(join(d.alpha.root, 'src'), { recursive: true })
      const memory = await d.remember(d.alpha, { text: 'The app entry must register the router first', anchors: [{ type: 'file', path: 'src/app.ts' }] })
      const ask = { project: d.alpha, sessionId: 's1', loop: 'main', paths: [join(d.alpha.root, 'src/app.ts')], query: 'src app ts', limit: 8 }
      await d.value('/memory/reminded', { project: d.alpha, ids: [memory.id], trigger: 'tools', sessionId: 's1', loop: 'main' })
      const ranking = await d.value<Ranking>('/remind/tools', ask)
      assert.deepEqual(ranking.rejected.map(r => r.gate), ['reminded'])
      assert.deepEqual(ranking.held, [])
    }))

  test('a Bash command brings the project memory of its file and the global memory of its command, and needs both fields', () =>
    withDaemon(async d => {
      const file = await d.remember(d.alpha, { text: 'The app entry must register the router first', anchors: [{ type: 'file', path: 'src/app.ts' }] })
      const command = await d.remember(d.alpha, { text: 'The harbor suite needs a running registry', scope: 'global', anchors: [{ type: 'command', command: 'harbor test' }] })
      const ask = { project: d.alpha, sessionId: 's1', loop: 'main', command: 'cat src/app.ts && harbor test', cwd: d.alpha.root }
      const got = await d.value<Ranking>('/remind/command', ask)
      assert.deepEqual(got.candidates.map(item => item.memory.id).sort(), [file.id, command.id].sort())
      const elsewhere = await d.value<Ranking>('/remind/command', { ...ask, project: d.beta, cwd: d.beta.root })
      assert.deepEqual(elsewhere.candidates.map(item => item.memory.id), [command.id], 'a project never sees the file memory of another one')
      assert.deepEqual(await d.value('/memory/held', { project: d.alpha, sessionId: 's1', trigger: 'command', paths: [], held: [{ id: file.id, gate: 'overBudget', reason: 'over the budget' }] }), undefined)
      await d.value('/memory/reminded', { project: d.alpha, ids: [file.id, command.id], trigger: 'command', sessionId: 's1', loop: 'main' })
      assert.deepEqual((await d.value<Ranking>('/remind/command', ask)).candidates, [], 'each comes once in a context, the global one too')
      for (const missing of [{ command: undefined }, { cwd: undefined }, { command: 7 }, { cwd: ['/'] }]) assert.equal((await d.ask('/remind/command', { ...ask, ...missing })).status, 400, JSON.stringify(missing))
    }))

  test('a user memory with a glob anchor comes with every touch of a matching file, past the gates', () =>
    withDaemon(async d => {
      const rule = await d.remember(d.alpha, { text: 'Every Go test file applies the six test rules at once', scope: 'global', anchors: [{ type: 'glob', pattern: '**/*_test.go' }] })
      const ask = (path: string, extra: Record<string, unknown> = {}) => d.value<Ranking>('/remind/tools', { project: d.alpha, sessionId: 's1', loop: 'main', paths: [join(d.alpha.root, path)], query: path, limit: 8, glob: true, ...extra })
      const first = await ask('internal/rop/store/cache_test.go')
      assert.deepEqual(first.glob?.map(item => [item.memory.id, item.reasons]), [[rule.id, ['anchor:glob:**/*_test.go']]])
      assert.ok(!first.candidates.some(item => item.memory.id === rule.id), 'a glob match is not a candidate of the budgeted block too')
      await d.value('/memory/reminded', { project: d.alpha, ids: [rule.id], trigger: 'tools', sessionId: 's1', loop: 'main' })
      assert.deepEqual((await ask('internal/rop/store/cache_test.go')).glob?.map(item => item.memory.id), [rule.id], 'an earlier reminder in the context does not hold it back')
      assert.deepEqual((await ask('cache_test.go')).glob?.map(item => item.memory.id), [rule.id], 'a file at the root matches **/ too')
      assert.deepEqual((await ask('internal/rop/store/cache.go')).glob, [])
      assert.deepEqual((await ask('internal/rop/store/cache_test.go', { glob: false })).glob, [], 'a search listing is no touch of the file')
      const other = await d.value<Ranking>('/remind/tools', { project: d.beta, sessionId: 's2', loop: 'main', paths: [join(d.beta.root, 'pkg/a_test.go')], query: 'a', limit: 8, glob: true })
      assert.deepEqual(other.glob?.map(item => item.memory.id), [rule.id], 'a user memory reaches every project')
    }))

  test('a glob pattern without a slash matches a file name in any directory; globOnly answers the glob matches alone', () =>
    withDaemon(async d => {
      const rule = await d.remember(d.alpha, { text: 'Snapshot files are generated, never edited by hand', anchors: [{ type: 'glob', pattern: '*.snap' }] })
      await d.remember(d.alpha, { text: 'The web tests live next to their components', anchors: [{ type: 'directory', path: 'web' }] })
      const only = await d.value<Ranking>('/remind/tools', { project: d.alpha, paths: [join(d.alpha.root, 'web/ui/__snapshots__/a.snap')], query: 'web ui a snap', limit: 8, glob: true, globOnly: true })
      assert.deepEqual(only.glob?.map(item => item.memory.id), [rule.id])
      assert.deepEqual(only.candidates, [])
    }))

  test('a glob anchor needs a relative pattern within the project', () =>
    withDaemon(async d => {
      const refusals: Array<[unknown, RegExp]> = [
        [{ type: 'glob' }, /^a glob anchor needs a pattern$/],
        [{ type: 'glob', pattern: '   ' }, /^a glob anchor needs a pattern$/],
        [{ type: 'glob', pattern: '/etc/**' }, /never absolute$/],
        [{ type: 'glob', pattern: 'C:\\code\\**' }, /never absolute$/],
        [{ type: 'glob', pattern: '~/x/*' }, /never absolute$/],
        [{ type: 'glob', pattern: 'src/../../**' }, /no '\.\.' segment$/],
        [{ type: 'glob', pattern: `${'a/'.repeat(130)}*` }, /at most 256 characters$/],
      ]
      for (const [anchor, error] of refusals) {
        const answer = await d.ask('/memory/remember', { project: d.alpha, input: { text: 'A rule for some files of the project', anchors: [anchor] } })
        assert.equal(answer.status, 400, JSON.stringify(anchor))
        assert.match(String(answer.error), error)
      }
      const kept = await d.remember(d.alpha, { text: 'A rule for every test file of the project', anchors: [{ type: 'glob', pattern: './src\\**\\*.test.ts', path: 'ignored' } as never] })
      assert.deepEqual(kept.anchors, [{ type: 'glob', pattern: 'src/**/*.test.ts' }], 'the pattern is normalized and a path is dropped')
    }))

  test('a trigger anchor needs a known event, and only a tool trigger narrows by tools, pattern or symbol', () =>
    withDaemon(async d => {
      const refusals: Array<[unknown, RegExp]> = [
        [{ type: 'trigger' }, /^a trigger anchor needs on: /],
        [{ type: 'trigger', on: 'turn_end' }, /^a trigger anchor needs on: /],
        [{ type: 'trigger', on: 'prompt', tools: 'Bash' }, /^only a tool or tool_error trigger/],
        [{ type: 'trigger', on: 'session', pattern: '**/*.go' }, /^only a tool or tool_error trigger/],
        [{ type: 'trigger', on: 'tool', tools: '(' }, /valid regular expression: Invalid regular expression/],
        [{ type: 'trigger', on: 'tool', tools: '(a+)+b' }, /repeats a group or holds more than 4 repeats/],
        [{ type: 'trigger', on: 'tool', tools: '.*a.*b.*c.*d.*' }, /repeats a group or holds more than 4 repeats/],
        [{ type: 'trigger', on: 'tool', tools: 'a'.repeat(201) }, /at most 200 characters$/],
        [{ type: 'trigger', on: 'tool', pattern: '../**' }, /no '\.\.' segment$/],
        [{ type: 'trigger', on: 'tool', pattern: '/etc/*' }, /never absolute$/],
        [{ type: 'trigger', on: 'tool', symbol: 'a b; rm' }, /one identifier/],
        [{ type: 'trigger', on: 'tool', path: 'src/a.ts' }, /never a path$/],
      ]
      for (const [anchor, error] of refusals) {
        const answer = await d.ask('/memory/remember', { project: d.alpha, input: { text: 'A rule for some event of the session', anchors: [anchor] } })
        assert.equal(answer.status, 400, JSON.stringify(anchor))
        assert.match(String(answer.error), error)
      }
      const kept = await d.remember(d.alpha, { text: 'A rule for every write under docs', anchors: [{ type: 'trigger', on: 'tool', tools: ' Write|Edit ', pattern: './docs\\**', role: 'ignored' } as never] })
      assert.deepEqual(kept.anchors, [{ type: 'trigger', on: 'tool', tools: 'Write|Edit', pattern: 'docs/**' }], 'the fields are trimmed, the pattern normalized and a foreign field dropped')
    }))

  test('a trigger fires on its event alone, every condition of one anchor must hold, and any one anchor of a memory fires it', () =>
    withDaemon(async d => {
      const ids = async (body: Record<string, unknown>): Promise<string[]> => (await d.value<Ranked[]>('/remind/trigger', { project: d.alpha, paths: [], ...body })).map(item => item.memory.id).sort()
      const prompt = await d.remember(d.alpha, { text: 'Every reply to the user is written in Turkish', scope: 'global', anchors: [{ type: 'trigger', on: 'prompt' }, { type: 'trigger', on: 'tool' }] })
      const docs = await d.remember(d.alpha, { text: 'A file under docs is written in plain English sentences', anchors: [{ type: 'trigger', on: 'tool', tools: 'Write|Edit', pattern: 'docs/**' }] })
      const failure = await d.remember(d.alpha, { text: 'After a failed tool call find the root cause before trying again', anchors: [{ type: 'trigger', on: 'tool_error' }] })
      const symbol = await d.remember(d.alpha, { text: 'The function rankForTools keeps relation before importance in its order', anchors: [{ type: 'trigger', on: 'tool', tools: 'Edit', symbol: 'rankForTools' }] })
      await d.remember(d.alpha, { text: 'The daemon closes five minutes after its last request', anchors: [{ type: 'file', path: 'daemon/server.ts' }] })
      assert.deepEqual(await ids({ event: 'prompt' }), [prompt.id], 'a prompt fires only the prompt trigger')
      assert.deepEqual(await ids({ event: 'subagent' }), [], 'no memory names a subagent trigger')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Read', paths: [join(d.alpha.root, 'docs/a.md')] }), [prompt.id], 'a read under docs is not a Write or an Edit')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Write', paths: [join(d.alpha.root, 'docs/a.md')] }), [docs.id, prompt.id].sort())
      assert.deepEqual(await ids({ event: 'tool', tool: 'Write', paths: [join(d.alpha.root, 'src/a.md')] }), [prompt.id], 'a write outside docs')
      assert.deepEqual(await ids({ event: 'tool', tool: 'WriteAll', paths: [join(d.alpha.root, 'docs/a.md')] }), [prompt.id], 'the tools regex matches the whole name')
      assert.deepEqual(await ids({ event: 'tool_error', tool: 'Bash' }), [failure.id, prompt.id].sort(), 'a failed tool fires the tool and the tool_error triggers')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Bash' }), [prompt.id], 'a tool that did not fail fires no tool_error trigger')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Edit', text: 'export function rankForTools(readers) {' }), [prompt.id, symbol.id].sort())
      assert.deepEqual(await ids({ event: 'tool', tool: 'Edit', text: 'export function rankForToolsSoon() {}' }), [prompt.id], 'the symbol is matched as a whole word')
      const again = await ids({ event: 'prompt', sessionId: 's1', loop: 'main' })
      await d.ask('/memory/reminded', { project: d.alpha, sessionId: 's1', loop: 'main', trigger: 'trigger', ids: [prompt.id] })
      assert.deepEqual(await ids({ event: 'prompt', sessionId: 's1', loop: 'main' }), again, 'a trigger fires again after it was reminded in the context')
      assert.deepEqual(await d.value<Ranked[]>('/remind/trigger', { project: d.beta, event: 'prompt', paths: [] }).then(items => items.map(item => item.memory.id)), [prompt.id], 'a user trigger fires in every project')
    }))

  // The tool schema: a symbol is "a function an Edit or Write must name", and every condition of one anchor must hold.
  test('a symbol trigger fires on an edit that names it, and on a read only of a file its pattern matches', () =>
    withDaemon(async d => {
      const ids = async (body: Record<string, unknown>): Promise<string[]> => (await d.value<Ranked[]>('/remind/trigger', { project: d.alpha, paths: [], text: '', ...body })).map(item => item.memory.id).sort()
      const bare = await d.remember(d.alpha, { text: 'The function mergeScopes keeps the newer scope of two notes', anchors: [{ type: 'trigger', on: 'tool', symbol: 'mergeScopes' }] })
      const filed = await d.remember(d.alpha, { text: 'The function moveScope deletes the source copy only after the target write', anchors: [{ type: 'trigger', on: 'tool', pattern: 'daemon/**', symbol: 'moveScope' }] })
      assert.deepEqual(await ids({ event: 'tool', tool: 'Read', paths: [join(d.alpha.root, 'src/a.ts')] }), [], 'a read names no symbol, and no pattern narrows the bare symbol to a file')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Read', paths: [join(d.alpha.root, 'daemon/move.ts')] }), [filed.id], 'a read of a file the pattern matches')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Edit', paths: [join(d.alpha.root, 'src/a.ts')], text: 'function mergeScopes(a, b) {' }), [bare.id])
      assert.deepEqual(await ids({ event: 'tool', tool: 'Edit', paths: [join(d.alpha.root, 'src/a.ts')], text: 'function mergeScopesLater() {}' }), [], 'the symbol is matched as a whole word')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Edit', paths: [join(d.alpha.root, 'src/a.ts')], text: 'moveScope(memory)' }), [], 'an edit outside the pattern')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Edit', paths: [join(d.alpha.root, 'daemon/move.ts')], text: 'moveScope(memory)' }), [filed.id])
    }))

  // The user's decision: a rule whose break shows in a call's input comes only for a call that matches, before it runs.
  test('a match trigger is kept as written and answers only the check before a matching call', () =>
    withDaemon(async d => {
      const ids = async (body: Record<string, unknown>): Promise<string[]> => (await d.value<Ranked[]>('/remind/trigger', { project: d.alpha, paths: [], text: '', ...body })).map(item => item.memory.id).sort()
      const grep = await d.remember(d.alpha, { text: 'Search with rg, never with grep, in a Bash command', anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash', match: '(^|[|;&(]\\s*)e?grep\\b' }] })
      const space = await d.remember(d.alpha, { text: 'An Edit string never ends in a space', anchors: [{ type: 'trigger', on: 'tool', tools: 'Edit|MultiEdit', match: ' $' }] })
      const plain = await d.remember(d.alpha, { text: 'Every Bash result is read before the next call', anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash' }] })
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: space.id })).anchors[0]?.match, ' $', 'the pattern is stored untrimmed')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Bash', inputs: ['ls | grep foo'], gate: true }), [grep.id])
      assert.deepEqual(await ids({ event: 'tool', tool: 'Bash', inputs: ['rg foo .'], gate: true }), [])
      assert.deepEqual(await ids({ event: 'tool', tool: 'Bash', inputs: ['ls | grep foo'] }), [plain.id], 'a result brings only the rules without a match')
      assert.deepEqual(await ids({ event: 'tool', tool: 'Edit', inputs: ['const a = ', 'const a = 1'], gate: true }), [space.id])
      assert.deepEqual(await ids({ event: 'tool', tool: 'Edit', inputs: ['const a =', 'const a = 1'], gate: true }), [])
      const rule = await d.remember(d.alpha, { text: 'Stage files with literal paths in every project', scope: 'global', anchors: [{ type: 'trigger', on: 'tool', tools: 'Bash', match: 'git add \\.' }] })
      assert.ok((await d.value<Memory[]>('/remind/global', { project: d.alpha })).some(memory => memory.id === rule.id), 'a global rule that comes at no event is still one of the global rules')
    }))

  // Hostile input: the pattern is stored text that later runs in the daemon every window shares.
  test('a match that is not a short pattern on a tool trigger is refused and nothing is stored', () =>
    withDaemon(async d => {
      const total = async (): Promise<number> => (await d.value<{ project: StoreStats }>('/memory/stats', { project: d.alpha })).project.total
      const refusals: Array<[Record<string, unknown>, RegExp]> = [
        [{ type: 'trigger', on: 'prompt', match: 'grep' }, /only a tool trigger takes a match/],
        [{ type: 'trigger', on: 'tool_error', tools: 'Bash', match: 'grep' }, /only a tool trigger takes a match/],
        [{ type: 'trigger', on: 'tool', tools: 'Bash', match: '' }, /a trigger match is a non-empty regular expression/],
        [{ type: 'trigger', on: 'tool', tools: 'Bash', match: 7 }, /a trigger match is a non-empty regular expression/],
        [{ type: 'trigger', on: 'tool', tools: 'Bash', match: 'a'.repeat(201) }, /a trigger match is at most 200 characters/],
        [{ type: 'trigger', on: 'tool', tools: 'Bash', match: '(grep' }, /a trigger match must be a valid regular expression/],
        [{ type: 'trigger', on: 'tool', tools: 'Bash', match: '(a+)+b' }, /a trigger match must be a valid regular expression: it repeats a group/],
      ]
      for (const [anchor, error] of refusals) {
        const answer = await d.ask('/memory/remember', { project: d.alpha, input: { text: 'Search with rg, never with grep, in a Bash command', anchors: [anchor] } })
        assert.equal(answer.status, 400, JSON.stringify(anchor))
        assert.match(answer.error ?? '', error)
      }
      assert.equal(await total(), 0)
    }))

  test('a trigger request with an unknown event is refused', () =>
    withDaemon(async d => {
      const answer = await d.ask('/remind/trigger', { project: d.alpha, event: 'turn_end', paths: [] })
      assert.equal(answer.status, 400)
      assert.match(String(answer.error), /^event is one of prompt, tool, tool_error, subagent, session$/)
    }))

  test('a held list that is not a list of {id, gate, reason}, or is too long, is refused', () =>
    withDaemon(async d => {
      const base = { project: d.alpha, trigger: 'tools', paths: ['a.go'] }
      const cases: Array<[unknown, RegExp]> = [
        ['nope', /^held must be an array/],
        [[{ id: 'x', gate: 'budget' }], /^held must be an array/],
        [[{ id: 1, gate: 'budget', reason: 'r' }], /^held must be an array/],
        [Array.from({ length: 65 }, (_, i) => ({ id: `m${i}`, gate: 'budget', reason: 'r' })), /^held holds at most 64 entries$/],
      ]
      for (const [held, error] of cases) {
        const answer = await d.ask('/memory/held', { ...base, held })
        assert.equal(answer.status, 400)
        assert.match(String(answer.error), error)
      }
    }))

  test('a listing pages with its cursor and refuses one it did not write; a file outside the project is refused', () =>
    withDaemon(async d => {
      for (const text of ['The build pipeline caches pnpm stores', 'Releases are tagged from main on Tuesday', PREFERENCE]) await d.remember(d.alpha, { text })
      const first = await d.value<MemoryPage>('/memory/list', { project: d.alpha, limit: 2 })
      assert.deepEqual([first.memories.length, first.total], [2, 3])
      const second = await d.value<MemoryPage>('/memory/list', { project: d.alpha, limit: 2, cursor: first.nextCursor })
      assert.deepEqual([second.memories.length, second.nextCursor], [1, null])
      const bad = await d.ask('/memory/list', { project: d.alpha, cursor: 'nope' })
      assert.deepEqual([bad.status, bad.error], [400, 'the cursor is not one a listing wrote'])
      const outside = await d.ask('/memory/for-file', { project: d.alpha, path: '/etc/hosts' })
      assert.deepEqual([outside.status, outside.error], [400, 'the path is outside the project root'])
      const stats = await d.value<{ project: StoreStats; global: StoreStats }>('/memory/stats', { project: d.alpha })
      assert.deepEqual([stats.project.total, stats.global.total], [3, 0])
    }))
})

describe('candidate routes', () => {
  test('a review of a user memory is kept in the global store, and every project finds it by its id', () =>
    withDaemon(async d => {
      const user = await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      const input = { text: 'Stale and untouched for 90 days', targetMemoryId: user.id, reviewReason: 'freshness_low', suggestedAction: 'archive' }
      const review = await d.value<Candidate>('/candidates/propose', { project: d.alpha, input })
      assert.deepEqual((await d.value<Candidate[]>('/candidates/list', { project: d.beta })).map(candidate => candidate.id), [review.id])
      const accepted = await d.value<{ resolution: Resolution }>('/candidates/accept', { project: d.beta, id: review.id })
      assert.equal(accepted.resolution.applied, true)
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: user.id })).status, 'archived')
      const missing = await d.ask('/candidates/reject', { project: d.alpha, id: 'candidate_NOPE' })
      assert.deepEqual([missing.status, missing.error], [404, 'no candidate candidate_NOPE in the project store, the global store or a project store above or below it'])
    }))

  test('a proposal of the global scope is kept in the global store and accepted into a global memory', () =>
    withDaemon(async d => {
      const proposal = await d.value<Candidate>('/candidates/propose', { project: d.alpha, input: { text: PREFERENCE, scope: 'global' } })
      const accepted = await d.value<{ memory: Memory }>('/candidates/accept', { project: d.beta, id: proposal.id })
      assert.equal(accepted.memory.scope, 'global')
      assert.equal((await d.value<Memory>('/memory/get', { project: d.beta, id: accepted.memory.id })).text, PREFERENCE)
      assert.deepEqual(await d.value('/candidates/list', { project: d.alpha }), [], 'the accepted proposal is no longer pending')
    }))
})

describe('upkeep routes', () => {
  const ENTRY = 'The app entry registers the router before the first request'

  function sourceFile(project: ProjectRef, name: string): string {
    mkdirSync(join(project.root, 'src'), { recursive: true })
    const path = join(project.root, 'src', name)
    writeFileSync(path, 'export {}\n')
    return path
  }

  test('verify checks one memory by its id, or every anchored memory of both stores, and refuses a deleted one', () =>
    withDaemon(async d => {
      sourceFile(d.alpha, 'app.ts')
      const kept = await d.remember(d.alpha, { text: ENTRY, anchors: [{ type: 'file', path: 'src/app.ts' }] })
      const gone = await d.remember(d.alpha, { text: 'The old worker drains the job queue on shutdown', anchors: [{ type: 'file', path: 'src/worker.ts' }] })
      const user = await d.remember(d.alpha, { text: 'Format shell scripts with the shfmt formatter', scope: 'global', anchors: [{ type: 'command', command: 'missing-tool-xyz -w' }] })
      await d.remember(d.alpha, { text: MIGRATIONS })
      const all = await d.value<VerifyReport>('/memory/verify', { project: d.alpha })
      assert.deepEqual(
        Object.fromEntries(all.results.map(result => [result.memoryId, result.status])),
        { [kept.id]: 'verified', [gone.id]: 'stale', [user.id]: 'stale' },
        'a memory with no anchor has nothing to check',
      )
      assert.deepEqual([[...all.staled].sort(), all.reactivated], [[gone.id, user.id].sort(), []])
      assert.equal((await d.value<Memory>('/memory/get', { project: d.beta, id: user.id })).status, 'stale')
      const one = await d.value<VerifyReport>('/memory/verify', { project: d.alpha, id: kept.id })
      assert.deepEqual(one.results.map(result => result.memoryId), [kept.id])
      await d.value('/memory/delete', { project: d.alpha, id: kept.id, force: true })
      const deleted = await d.ask('/memory/verify', { project: d.alpha, id: kept.id })
      assert.deepEqual([deleted.status, deleted.error], [409, `${kept.id} is deleted; recover it before verifying it`])
    }))

  test('verify-paths checks the memories anchored to the changed files alone', () =>
    withDaemon(async d => {
      const app = sourceFile(d.alpha, 'app.ts')
      sourceFile(d.alpha, 'other.ts')
      const changed = await d.remember(d.alpha, { text: ENTRY, anchors: [{ type: 'symbol', path: 'src/app.ts', symbol: 'main' }] })
      const other = await d.remember(d.alpha, { text: 'The other module exports nothing yet', anchors: [{ type: 'file', path: 'src/other.ts' }] })
      const report = await d.value<VerifyReport>('/memory/verify-paths', { project: d.alpha, paths: [app] })
      assert.deepEqual([report.results.map(result => result.memoryId), report.staled], [[changed.id], [changed.id]], 'main is not in the file')
      assert.equal((await d.value<Memory>('/memory/get', { project: d.alpha, id: other.id })).lastVerifiedAt, undefined)
      rmSync(app)
      writeFileSync(app, 'export function main() {}\n')
      assert.deepEqual((await d.value<VerifyReport>('/memory/verify-paths', { project: d.alpha, paths: ['src/app.ts'] })).reactivated, [changed.id])
    }))

  test('remap carries the anchors of a file a command moved and checks the moved memories again', () =>
    withDaemon(async d => {
      const app = sourceFile(d.alpha, 'app.ts')
      const kept = await d.remember(d.alpha, { text: ENTRY, anchors: [{ type: 'file', path: 'src/app.ts' }] })
      const broken = await d.remember(d.alpha, {
        text: 'The old module moved its helpers into the entry file',
        anchors: [{ type: 'symbol', path: 'src/app.ts', symbol: 'helpers' }, { type: 'file', path: 'src/old.ts' }],
      })
      renameSync(app, join(d.alpha.root, 'src', 'main.ts'))
      const report = await d.value<RemapReport>('/memory/remap', { project: d.alpha, command: 'cd src && mv app.ts main.ts', cwd: d.alpha.root })
      assert.deepEqual(
        report.moves.map(move => [move.from, move.to, [...move.memories].sort()]),
        [['src/app.ts', 'src/main.ts', [kept.id, broken.id].sort()]],
      )
      assert.deepEqual([report.limited, report.staled, report.reactivated], [0, [broken.id], []], 'the moved file holds no helpers, and src/old.ts was missing before the move')
      const checked = await d.value<Memory>('/memory/get', { project: d.alpha, id: kept.id })
      assert.deepEqual([checked.anchors.map(anchor => anchor.path), checked.status, checked.lastVerifiedAt !== undefined], [['src/main.ts'], 'active', true])
      const relative = await d.ask('/memory/remap', { project: d.alpha, command: 'mv a b', cwd: 'src' })
      assert.deepEqual([relative.status, relative.error], [400, 'cwd must be an absolute path'])
    }))
})

type HygieneRuns = { project: HygieneRun; global: HygieneRun }

/** Waits until the audit log of both stores holds `count` completed hygiene reports. */
async function hygieneCompleted(d: Daemon, count: number): Promise<void> {
  const deadline = Date.now() + 5000
  for (;;) {
    const entries = await d.value<AuditEntry[]>('/audit', { project: d.alpha, limit: 100 })
    if (entries.filter(entry => entry.action === 'memory.hygiene_completed').length >= count) return
    if (Date.now() >= deadline) throw new Error(`${count} hygiene runs did not complete in 5000 ms`)
    await sleep(20)
  }
}

describe('hygiene route', () => {
  test('an automatic run starts in the background at most once an hour per store, and one asked for runs at once', () =>
    withDaemon(async d => {
      await d.remember(d.alpha, { text: MIGRATIONS })
      assert.deepEqual(await d.value<HygieneRuns>('/memory/hygiene', { project: d.alpha, automatic: true }), { project: { state: 'started' }, global: { state: 'started' } })
      await hygieneCompleted(d, 2)
      const again = await d.value<HygieneRuns>('/memory/hygiene', { project: d.alpha, automatic: true })
      assert.deepEqual([again.project.state, again.global.state], ['recent', 'recent'])
      const other = await d.value<HygieneRuns>('/memory/hygiene', { project: d.beta, automatic: true })
      assert.deepEqual([other.project.state, other.global.state], ['started', 'recent'], 'beta has a store of its own, and the global store is shared')
      const asked = await d.value<HygieneRuns>('/memory/hygiene', { project: d.alpha, options: { verifyDepth: 'content' } })
      assert.deepEqual([asked.project.state, asked.project.state === 'done' && asked.project.report.depth], ['done', 'content'])
      const refused = await d.ask('/memory/hygiene', { project: d.alpha, options: { retentionDays: 90 } })
      assert.deepEqual([refused.status, refused.error], [400, 'options take no retentionDays'])
    }))
})

/** Polls `/embed/status` as the hooks module does, until the setup job ends. */
async function setupEnded(d: Daemon): Promise<EmbedStatus> {
  const deadline = Date.now() + 5000
  for (;;) {
    const status = await d.value<EmbedStatus>('/embed/status', {})
    if (status.setup.state !== 'running') return status
    if (Date.now() >= deadline) throw new Error('the setup job did not end in 5000 ms')
    await sleep(20)
  }
}

describe('embedding routes', () => {
  test('without the runtime embeddings are off, and a search answers from the text index alone', () =>
    withDaemon(async d => {
      assert.deepEqual(await d.value<EmbedStatus>('/embed/status', {}), { embedding: { state: 'off' }, setup: { state: 'idle' } })
      assert.deepEqual((await d.value<Status>('/status', {})).embedding, { state: 'off' })
      await d.remember(d.alpha, { text: MIGRATIONS })
      assert.deepEqual((await d.value<SearchHit[]>('/memory/explain', { project: d.alpha, query: 'migrations' })).map(hit => hit.source), ['lexical'])
    }))

  test('a remembered memory is embedded at once, and a question with no word in common finds it', () => {
    const fake = fakeRuntime()
    const question = 'veritabanı şemasını ne zaman güncellerim'
    fake.vectors.set(MIGRATIONS, toward(0, 1))
    fake.vectors.set(question, toward(0, 0.62))
    return withDaemon(async d => {
      const memory = await d.remember(d.alpha, { text: MIGRATIONS })
      const hits = await d.value<SearchHit[]>('/memory/explain', { project: d.alpha, query: question })
      assert.deepEqual(hits.map(hit => [hit.memory.id, hit.source, hit.vectorScore?.toFixed(2)]), [[memory.id, 'vector', '0.62']])
      assert.deepEqual((await d.value<EmbedStatus>('/embed/status', {})).embedding, { state: 'ready', modelId: 'fake/model', dims: 16 })
    }, fake)
  })

  test('a write close in meaning to a memory is not written and names it, and a distinct write is written', () => {
    const fake = fakeRuntime()
    const translated = 'Geliştirme sunucusunu başlatmadan önce veritabanı migration komutlarını pnpm ile çalıştırın'
    fake.vectors.set(MIGRATIONS, toward(0, 1))
    fake.vectors.set(translated, toward(0, 0.9))
    return withDaemon(async d => {
      const memory = await d.remember(d.alpha, { text: MIGRATIONS })
      const similar = await d.value<RememberResult>('/memory/remember', { project: d.alpha, input: { text: translated } })
      assert.deepEqual(similar, { outcome: 'similar', similar: [{ id: memory.id, kind: 'fact', text: MIGRATIONS, cosine: 0.9 }] })
      assert.equal((await d.value<MemoryPage>('/memory/list', { project: d.alpha, scope: 'project' })).memories.length, 1, 'nothing was written')
      const written = await d.value<RememberResult>('/memory/remember', { project: d.alpha, input: { text: translated, distinct: true } })
      assert.equal(written.outcome, 'added')
    }, fake)
  })

  test('setup runs as a job the status route reports, and embeds what was written before it', () => {
    const fake = fakeRuntime(false)
    return withDaemon(async d => {
      await d.remember(d.alpha, { text: MIGRATIONS })
      await d.remember(d.alpha, { text: PREFERENCE, scope: 'global' })
      const started = await d.value<SetupJob>('/embed/setup', {})
      assert.equal(started.state, 'running')
      const status = await setupEnded(d)
      assert.deepEqual([status.setup.state, status.setup.state === 'done' && status.setup.indexed], ['done', 2])
      assert.deepEqual(status.embedding, { state: 'ready', modelId: 'fake/model', dims: 16 })
    }, fake)
  })
})
