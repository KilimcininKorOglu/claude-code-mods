import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { layoutOf } from '../../hooks/shared/layout.ts'
import type { Memory, Ranking, RememberWritten, SearchHit } from '../../hooks/shared/model.ts'
import type { ProjectRef } from '../../hooks/shared/protocol.ts'
import { call } from '../http.ts'
import { canonical, nestedRefs, projectRefs, rebase, skippedStores } from '../nested.ts'
import { startServer } from '../server.ts'
import { createStores } from '../stores.ts'
import { cleanUp, tempDir } from './support.ts'

after(cleanUp)

type Reply = { status: number; value: unknown; error: string | undefined }

/** A project at `base/<path>`, with a source file each store's anchors can name. */
function projectAt(base: string, path: string, key: string): ProjectRef {
  const root = join(base, path)
  mkdirSync(join(root, 'Sources'), { recursive: true })
  writeFileSync(join(root, 'Sources', 'App.swift'), 'struct App {}\n')
  return { key, name: path.split('/').at(-1)!, root, commonDir: root }
}

/**
 * A daemon and three projects: `app`, `app/client-ios` below it with a repository of its own, and
 * `web`, a sibling folder of `app`.
 */
async function withNested(work: (d: { app: ProjectRef; ios: ProjectRef; web: ProjectRef; dir: string; value: <T>(path: string, body: object) => Promise<T>; ask: (path: string, body: object) => Promise<Reply> }) => Promise<void>, before?: (dir: string) => void): Promise<void> {
  const base = tempDir()
  const dir = join(base, 'data')
  before?.(dir)
  const started = await startServer({ dir, version: '9.9.9', idleMs: 60_000 })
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
  try {
    await work({ app: projectAt(base, 'app', 'app-0000aaaa'), ios: projectAt(base, 'app/client-ios', 'client-ios-0000bbbb'), web: projectAt(base, 'web', 'web-0000cccc'), dir, value, ask })
  } finally {
    await started.close('test')
  }
}

const remember = (value: <T>(path: string, body: object) => Promise<T>, project: ProjectRef, input: object): Promise<Memory> =>
  value<RememberWritten>('/memory/remember', { project, input: { distinct: true, ...input } }).then(written => written.memory)

const ids = (ranking: Ranking): string[] => ranking.candidates.map(item => item.memory.id)

describe('the project stores above and below a session', () => {
  test('a session below a project is reminded of that project memory by a name; a sibling folder memory stays out', () =>
    withNested(async ({ app, ios, web, value }) => {
      const parent = await remember(value, app, { text: 'RETRY_LIMIT is 5 for every client of the app' })
      const sibling = await remember(value, web, { text: 'RETRY_LIMIT is 9 on the web site' })
      const ranking = await value<Ranking>('/remind/prompt', { project: ios, query: 'what is RETRY_LIMIT here', limit: 10, blockCount: 10 })
      assert.ok(ids(ranking).includes(parent.id), 'the memory of the project above the session comes')
      assert.ok(!ids(ranking).includes(sibling.id), 'the memory of a sibling folder does not')
    }))

  test('a file tool in the project above finds a memory of the project below, its anchor named from the session root', () =>
    withNested(async ({ app, ios, value }) => {
      const child = await remember(value, ios, { text: 'The App struct holds the root scene of the iOS client', anchors: [{ type: 'file', path: 'Sources/App.swift' }] })
      const ranking = await value<Ranking>('/remind/tools', { project: app, paths: [join(ios.root, 'Sources', 'App.swift')], query: 'client ios Sources App swift', limit: 8 })
      const found = ranking.candidates.find(item => item.memory.id === child.id)
      assert.ok(found, 'the child store memory anchored at the file comes')
      assert.deepEqual(found.memory.anchors, [{ type: 'file', path: 'client-ios/Sources/App.swift' }])
    }))

  test('a session reaches a memory of the project above it by id: get, update and the search tool', () =>
    withNested(async ({ app, ios, value }) => {
      const parent = await remember(value, app, { text: 'The app ships a weekly build every Friday morning' })
      assert.equal((await value<Memory>('/memory/get', { project: ios, id: parent.id })).id, parent.id)
      await value('/memory/update', { project: ios, id: parent.id, patch: { text: 'The app ships a weekly build every Thursday morning' } })
      assert.equal((await value<Memory>('/memory/get', { project: app, id: parent.id })).text, 'The app ships a weekly build every Thursday morning', 'the update lands in the store that holds it')
      const hits = await value<Memory[]>('/memory/search', { project: ios, query: 'weekly build Thursday' })
      assert.deepEqual(hits.map(hit => hit.id), [parent.id])
      assert.equal((await value<{ counted: number }>('/memory/reminded', { project: ios, ids: [parent.id], trigger: 'prompt', sessionId: 's' })).counted, 1)
    }))

  test('the same text in the store above and in the session store is reminded once', () =>
    withNested(async ({ app, ios, value }) => {
      const text = 'RETRY_LIMIT must not change without the release owner'
      await remember(value, app, { text })
      await remember(value, ios, { text })
      const ranking = await value<Ranking>('/remind/prompt', { project: ios, query: 'can I change RETRY_LIMIT', limit: 10, blockCount: 10 })
      assert.equal(ranking.candidates.filter(item => item.memory.text === text).length, 1)
    }))

  test('a patch naming the project scope of a memory above the session updates it in its own store', () =>
    withNested(async ({ app, ios, value, ask }) => {
      const parent = await remember(value, app, { text: 'The App struct is the entry point of the app', anchors: [{ type: 'file', path: 'Sources/App.swift' }] })
      await value('/memory/update', { project: ios, id: parent.id, patch: { scope: 'project', importance: 0.9 } })
      const ranking = await value<Ranking>('/remind/tools', { project: app, paths: [join(app.root, 'Sources', 'App.swift')], query: 'App struct entry point', limit: 8 })
      const kept = ranking.candidates.find(item => item.memory.id === parent.id)
      assert.ok(kept, 'the memory still comes for the file of the store above that it names')
      assert.deepEqual([kept.memory.importance, kept.memory.anchors], [0.9, [{ type: 'file', path: 'Sources/App.swift' }]])
      const own = await remember(value, app, { text: 'Release notes are drafted during the review meeting', scope: 'session', ownerSessionId: 's1' })
      const refused = await ask('/memory/update', { project: ios, id: own.id, sessionId: 's1', patch: { scope: 'project' } })
      assert.match(refused.error ?? '', /a scope change moves only a project memory to global or back/)
      const unchanged = await value<Memory>('/memory/get', { project: app, id: own.id })
      assert.deepEqual([unchanged.scope, unchanged.revision], ['session', own.revision])
    }))

  test('a sibling folder memory is not reached by id', () =>
    withNested(async ({ ios, web, value, ask }) => {
      const sibling = await remember(value, web, { text: 'The web site deploys from the main branch' })
      assert.equal((await ask('/memory/get', { project: ios, id: sibling.id })).status, 404)
      const hits = await value<SearchHit[] | Memory[]>('/memory/search', { project: ios, query: 'web site deploys main branch' })
      assert.deepEqual(hits, [])
    }))
})

/** Writes `text` as the project.json of the store directory `key` under `dir`. */
function storeFile(dir: string, key: string, text: string): string {
  mkdirSync(join(dir, key), { recursive: true })
  const file = join(dir, key, 'project.json')
  writeFileSync(file, text)
  return file
}

/** The daemon log lines `work` wrote. */
function logged(work: () => void): string[] {
  const lines: string[] = []
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    work()
  } finally {
    process.stderr.write = write
  }
  return lines
}

describe('the project stores on disk', () => {
  test('a store whose project.json cannot be read or names another store is skipped, said once in the log, and the others are listed', () => {
    const dir = tempDir()
    const good: ProjectRef = { key: 'good-0000aaaa', name: 'good', root: '/tmp/good', commonDir: '/tmp/good/.git' }
    storeFile(dir, good.key, JSON.stringify(good))
    const notJson = storeFile(dir, 'notjson-0000bbbb', '{ "key": ')
    const other = storeFile(dir, 'other-0000cccc', JSON.stringify(good))
    const partial = storeFile(dir, 'partial-0000dddd', JSON.stringify({ key: 'partial-0000dddd', name: 'partial' }))
    const nothing = storeFile(dir, 'null-0000eeee', 'null')
    const folder = join(dir, 'folder-0000ffff', 'project.json')
    mkdirSync(folder, { recursive: true })
    let refs: ProjectRef[] = []
    const lines = logged(() => {
      refs = projectRefs(dir)
      projectRefs(dir)
    })
    assert.deepEqual(refs, [good])
    const skipped = skippedStores(dir)
    assert.equal(skipped.length, 5)
    assert.match(skipped.find(line => line.startsWith(notJson)) ?? '', /could not be read: .*JSON/)
    assert.match(skipped.find(line => line.startsWith(folder)) ?? '', /could not be read: .*EISDIR/)
    for (const file of [other, partial, nothing]) assert.equal(skipped.find(line => line.startsWith(file)), `${file} does not describe the project store it sits in`)
    for (const line of skipped) assert.equal(lines.filter(entry => entry.includes(`skipped the project store: ${line}`)).length, 1, line)
    assert.equal(lines.length, 5, 'two listings write one line per broken store')
  })

  test('a store whose project.json is broken leaves every other project working, says which file in the counts, and is neither merged nor removed', () => {
    let brokenDir = ''
    let brokenFile = ''
    const bytes = 'null'
    return withNested(async ({ app, ios, web, value }) => {
      const written = await remember(value, web, { text: 'The web site deploys from the main branch' })
      assert.equal((await value<Memory>('/memory/get', { project: web, id: written.id })).id, written.id)
      assert.deepEqual(await value<ProjectRef>('/project/owner', { project: ios }), ios)
      await remember(value, app, { text: 'RETRY_LIMIT is 5 for every client of the app' })
      const stats = await value<{ skipped: string[] }>('/memory/stats', { project: web })
      assert.deepEqual(stats.skipped, [`${brokenFile} does not describe the project store it sits in`])
      assert.equal(readFileSync(brokenFile, 'utf8'), bytes, 'the broken file stays as it was')
      assert.equal(readFileSync(join(brokenDir, 'sage.db'), 'utf8'), 'db', 'the broken store was not merged into the store above it')
    }, dir => {
      // A store directory beside the others whose project.json reads as no project at all.
      brokenDir = join(dir, 'client-ios-0000dddd')
      mkdirSync(brokenDir, { recursive: true, mode: 0o700 })
      brokenFile = join(brokenDir, 'project.json')
      writeFileSync(brokenFile, bytes)
      writeFileSync(join(brokenDir, 'sage.db'), 'db')
    })
  })

  test('a store fixed drops out of the skipped list, and one broken again is said again', () => {
    const dir = tempDir()
    const ref: ProjectRef = { key: 'fix-0000aaaa', name: 'fix', root: '/tmp/fix', commonDir: '/tmp/fix/.git' }
    const file = storeFile(dir, ref.key, 'not json')
    const first = logged(() => projectRefs(dir))
    assert.equal(first.length, 1)
    storeFile(dir, ref.key, JSON.stringify(ref))
    assert.deepEqual(logged(() => assert.deepEqual(projectRefs(dir), [ref])), [])
    assert.deepEqual(skippedStores(dir), [])
    storeFile(dir, ref.key, 'not json again')
    const again = logged(() => assert.deepEqual(projectRefs(dir), []))
    assert.equal(again.length, 1)
    assert.ok(again[0]?.includes(file))
  })

  test('a store broken after this project opened its own store is in the next skipped list', () => {
    const dir = tempDir()
    const root = tempDir()
    const ref: ProjectRef = { key: 'open-0000aaaa', name: 'open', root, commonDir: root }
    const stores = createStores(dir)
    try {
      stores.project(ref)
      const file = storeFile(dir, 'later-0000bbbb', 'null')
      stores.project(ref)
      const lines = logged(() => assert.deepEqual(stores.skipped(), [`${file} does not describe the project store it sits in`]))
      assert.equal(lines.length, 1)
    } finally {
      stores.closeAll()
    }
  })
})

describe('which stores are above or below', () => {
  const ref = (key: string, root: string): ProjectRef => ({ key, name: key, root, commonDir: root })
  const home = '/home/kim'
  const session = ref('app-1', '/home/kim/work/app')

  test('a store above or below the root is read, one beside it or with a root that only starts alike is not', () => {
    const refs = [ref('work-1', '/home/kim/work'), ref('ios-1', '/home/kim/work/app/client-ios'), ref('web-1', '/home/kim/work/web'), ref('apple-1', '/home/kim/work/apple'), ref('app-2', '/home/kim/work/app-old'), session]
    assert.deepEqual(nestedRefs(session, refs, home).map(r => r.key), ['work-1', 'ios-1'])
  })

  test('the home directory and the folders above it are no project, in either direction', () => {
    const refs = [ref('home-1', '/home/kim'), ref('root-1', '/'), ref('ios-1', '/home/kim/work/app/client-ios')]
    assert.deepEqual(nestedRefs(session, refs, home).map(r => r.key), ['ios-1'], 'a store at the home directory reaches no project')
    assert.deepEqual(nestedRefs(ref('home-1', '/home/kim'), refs, home), [], 'a session at the home directory reads no other store')
  })

  test('a path is named from the session root inside it and stays absolute outside it', () => {
    assert.equal(rebase('Sources/App.swift', '/w/app/client-ios', '/w/app'), 'client-ios/Sources/App.swift')
    assert.equal(rebase('client-ios/Sources/App.swift', '/w/app', '/w/app/client-ios'), 'Sources/App.swift')
    assert.equal(rebase('web/index.ts', '/w/app', '/w/app/client-ios'), '/w/app/web/index.ts')
  })

  test('/tmp and its real path are one folder', () => {
    assert.equal(canonical('/tmp/'), canonical('/private/tmp'))
  })
})
