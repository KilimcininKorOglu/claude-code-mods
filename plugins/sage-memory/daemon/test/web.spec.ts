import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { after, describe, test } from 'node:test'
import { layoutOf } from '../../hooks/shared/layout.ts'
import { call } from '../http.ts'
import { startServer, type Started } from '../server.ts'
import { createWebUi } from '../web-server.ts'
import { cleanUp, tempDir } from './support.ts'

after(cleanUp)

type Owned = Extract<Started, { owned: true }>
const VERSION = '9.9.9'
const KEY = 'repo-0000aaaa'

async function own(dir: string): Promise<Owned> {
  const started = await startServer({ dir, version: VERSION, idleMs: 60_000 })
  if (!started.owned) throw new Error(`the daemon of pid ${started.hello.pid} kept the socket`)
  return started
}

function socket(dir: string, path: string, token: string, body?: unknown): ReturnType<typeof call> {
  return call(layoutOf(dir).socket, path, { method: 'POST', token, body: body === undefined ? undefined : JSON.stringify(body), timeoutMs: 5000 })
}

type WebReply = { status: number; reply: unknown }

/** One request to the web listener, every header under the test's control so a wrong Host or Origin can be sent. */
function web(port: number, path: string, headers: Record<string, string>, body?: string): Promise<WebReply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: body === undefined ? 'GET' : 'POST', headers }, res => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let reply: unknown = text
        try {
          reply = JSON.parse(text)
        } catch {
          reply = text
        }
        resolve({ status: res.statusCode ?? 0, reply })
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}

function headers(port: number, extra: Record<string, string> = {}): Record<string, string> {
  return { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...extra }
}

const project = (dir: string) => ({ key: KEY, name: 'repo', root: tempDir(), commonDir: `${dir}/.git` })

/** Starts a daemon, opens the web listener, and seeds one note in a project store over the socket. */
async function withWeb(run: (ctx: { dir: string; port: number; token: string }) => Promise<void>): Promise<void> {
  const dir = tempDir()
  const daemon = await own(dir)
  try {
    const seeded = await socket(dir, '/memory/remember', daemon.token, { project: project(dir), input: { text: 'The build runs with make check.', kind: 'convention', distinct: true } })
    assert.equal(seeded.status, 200, JSON.stringify(seeded.reply))
    const started = await socket(dir, '/webui/start', daemon.token, {})
    assert.equal(started.status, 200, JSON.stringify(started.reply))
    const port = (started.reply as { value: { port: number } }).value.port
    await run({ dir, port, token: daemon.token })
  } finally {
    await daemon.close('test')
  }
}

/** How many memories the project store holds, read over the socket so the web listener's own state is not the measure. */
async function listCount(dir: string, token: string): Promise<number> {
  const answer = await socket(dir, '/memory/list', token, { project: project(dir) })
  assert.equal(answer.status, 200, JSON.stringify(answer.reply))
  return (answer.reply as { value: { memories: unknown[] } }).value.memories.length
}

describe('web ui listener', () => {
  test('a socket-only route is not on the web listener and does not run', async () => {
    await withWeb(async ({ dir, port, token }) => {
      const before = await listCount(dir, token)
      for (const path of ['/shutdown', '/memory/forget', '/memory/clear', '/embed/setup']) {
        const answer = await web(port, path, headers(port), JSON.stringify({ key: KEY, scope: 'project', force: true }))
        assert.equal(answer.status, 404, `${path} must not be reachable on the web listener`)
      }
      assert.equal((await call(layoutOf(dir).socket, '/hello', { method: 'GET', timeoutMs: 5000 })).status, 200, 'the daemon did not shut down')
      assert.equal(await listCount(dir, token), before, 'the store is unchanged')
    })
  })

  test('a POST is refused unless its Host and Origin are the listener itself, and changes nothing', async () => {
    await withWeb(async ({ dir, port, token }) => {
      const before = await listCount(dir, token)
      const body = JSON.stringify({ key: KEY })
      const otherOrigin = headers(port, { origin: `http://127.0.0.1:${port + 1}` })
      const noOrigin = { host: `127.0.0.1:${port}`, 'content-type': 'application/json' }
      const otherHost = headers(port, { host: 'evil.example:80' })
      assert.equal((await web(port, '/memory/list', otherOrigin, body)).status, 403, 'another origin is refused')
      assert.equal((await web(port, '/memory/list', noOrigin, body)).status, 403, 'a missing origin is refused')
      assert.equal((await web(port, '/memory/list', otherHost, body)).status, 403, 'another host is refused')
      assert.equal(await listCount(dir, token), before, 'the store is unchanged')
    })
  })

  test('two windows that open the page at once get the one listener', async () => {
    const ui = createWebUi({ dir: tempDir(), routes: {}, onActive: () => undefined, onDone: () => undefined, isClosing: () => false })
    const [first, second] = await Promise.all([ui.start(), ui.start()])
    assert.equal(first.port, second.port)
    assert.equal((await web(first.port, '/', { host: `127.0.0.1:${first.port}` })).status, 200)
    await ui.close()
    await assert.rejects(web(first.port, '/', { host: `127.0.0.1:${first.port}` }), 'the listener is closed')
  })

  test('a non-JSON body is refused', async () => {
    await withWeb(async ({ port }) => {
      const answer = await web(port, '/memory/list', headers(port, { 'content-type': 'text/plain' }), JSON.stringify({ key: KEY }))
      assert.equal(answer.status, 415)
    })
  })

  test('a GET to an API path serves no data, only the static miss', async () => {
    await withWeb(async ({ port }) => {
      const answer = await web(port, '/memory/list', { host: `127.0.0.1:${port}` })
      assert.equal(answer.status, 404)
      assert.notDeepEqual(answer.reply, { ok: true }, 'the GET did not run the list route')
    })
  })

  test('an unknown project key is refused', async () => {
    await withWeb(async ({ port }) => {
      const answer = await web(port, '/memory/list', headers(port), JSON.stringify({ key: 'repo-9999ffff' }))
      assert.equal(answer.status, 404)
    })
  })

  test('a listed project is read and added to, and a web mutation is marked webui in the audit', async () => {
    await withWeb(async ({ dir, port, token }) => {
      const listed = await web(port, '/memory/list', headers(port), JSON.stringify({ key: KEY }))
      assert.equal(listed.status, 200)
      const memories = (listed.reply as { value: { memories: Array<{ id: string }> } }).value.memories
      assert.equal(memories.length, 1)
      const id = memories[0]?.id
      assert.ok(id, 'the seeded note has an id')
      const added = await web(port, '/memory/remember', headers(port), JSON.stringify({ key: KEY, input: { text: 'Added from the web ui.', kind: 'fact' } }))
      assert.equal(added.status, 200, JSON.stringify(added.reply))
      assert.equal(await listCount(dir, token), 2, 'the web add reached the project store')
      const removed = await web(port, '/memory/delete', headers(port), JSON.stringify({ key: KEY, id, force: true, reason: 'deleted from the web ui' }))
      assert.equal(removed.status, 200, JSON.stringify(removed.reply))
      const audit = await socket(dir, '/audit', token, { project: project(dir) })
      const entries = (audit.reply as { value: Array<{ action: string; sessionId?: string }> }).value
      assert.ok(entries.some(entry => entry.action === 'memory.deleted' && entry.sessionId === 'webui'), 'the web delete is marked webui in the audit')
    })
  })
})
