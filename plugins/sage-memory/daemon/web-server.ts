import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { type AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_BODY_BYTES, type ProjectRef } from '../hooks/shared/protocol.ts'
import { RequestError } from './errors.ts'
import { parseBody, readBody, send } from './http.ts'
import { log, messageOf } from './log.ts'
import { projectRefs } from './nested.ts'
import type { Body } from './request.ts'
import type { Route, Routes } from './routes.ts'

/**
 * A second HTTP listener for the browser UI, on 127.0.0.1 and a port the OS picks, opened on demand
 * and closed with the daemon. It never mounts the daemon's own routes: only a curated allowlist of
 * read and single-memory CRUD routes reaches it (`WEB_ALLOW`). The socket keeps everything else to
 * itself: `/shutdown`, `/memory/clear`, `/memory/forget`, the embedding, remind, upkeep, replace and
 * lease routes.
 *
 * It carries no token or session. The listener binds to 127.0.0.1, so nothing off the machine
 * reaches it, and every data request must be a POST whose `Host` and `Origin` are this listener's
 * own. A web page on another site or another local port is a different origin, so the browser's
 * Origin header does not match and the request is refused: that closes the one real threat, a page
 * the person has open driving the local port (CSRF, DNS rebinding). A token would add nothing a
 * local process cannot already get, since the note stores are plain files that process can read
 * directly.
 *
 * The project a request names is looked up by key in the daemon's own store list (`projectRefs`),
 * never taken from the browser, so a page cannot name a path or a store the daemon does not already
 * serve. Opening a project's store through a web route runs the very same store-open path a session
 * in that project runs (`stores.project`), so the web UI opening a project does no more than a
 * session there would.
 */

/** The daemon routes the browser may reach: the reads and single-memory CRUD the plan allows. */
const WEB_ALLOW: ReadonlySet<string> = new Set([
  '/memory/search',
  '/memory/for-file',
  '/memory/graph',
  '/memory/related',
  '/memory/list',
  '/memory/gather',
  '/memory/stats',
  '/memory/remember',
  '/memory/update',
  '/memory/delete',
  '/memory/recover',
])

/** The sessionId every web write carries, so the audit log marks it. */
const WEB_SESSION = 'webui'
/** How long close waits for open browser connections before it cuts them. */
const DRAIN_MS = 2000

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), 'webui')
const STATIC: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
}
/** No inline script, no remote origin: every source is this listener's own. */
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'"

/** What the daemon lends the web listener: its routes, its store directory, and the idle/close accounting a web request shares so an open tab keeps the daemon alive and a shutdown drains it. */
export type WebHost = {
  dir: string
  routes: Routes
  onActive: () => void
  onDone: () => void
  isClosing: () => boolean
}

export type WebUi = {
  /** Opens the listener if it is not open yet; answers the port the page is served on. */
  start: () => Promise<{ port: number }>
  /** Closes the listener if it is open, cutting connections still open after a short drain. */
  close: () => Promise<void>
}

/** The project the daemon serves under `key`, or undefined when it serves none; the browser never supplies the root. */
function projectFor(dir: string, key: unknown): ProjectRef | undefined {
  if (typeof key !== 'string') return undefined
  return projectRefs(dir).find(ref => ref.key === key)
}

/**
 * The body a web request runs under: the key the browser names, resolved to the daemon's own project,
 * with the browser's other fields kept but `sessionId` forced to the web marker. A remember is always
 * written with `distinct: true` (the browser cannot be the guard), so the job model's dedupe, not the
 * web add, decides a near-duplicate.
 */
function webBody(dir: string, path: string, browser: Body): Body {
  const project = projectFor(dir, browser.key)
  if (project === undefined) throw new RequestError(404, 'no project with that key is on this machine')
  const body: Body = { ...browser, project, sessionId: WEB_SESSION }
  if (path === '/memory/remember') {
    const input = typeof browser.input === 'object' && browser.input !== null ? (browser.input as Record<string, unknown>) : {}
    body.input = { ...input, distinct: true }
  }
  return body
}

function serveStatic(res: ServerResponse, path: string): void {
  const item = STATIC[path]
  if (item === undefined) return void send(res, 404, { ok: false, error: 'not found' })
  let file: Buffer
  try {
    file = readFileSync(join(WEB_DIR, item.file))
  } catch (err) {
    log(`web ui: ${item.file} could not be read: ${messageOf(err)}`)
    return void send(res, 404, { ok: false, error: 'not built' })
  }
  res.writeHead(200, { 'content-type': item.type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'content-length': file.length })
  res.end(file)
}

/** Whether the request's Host is this listener and, for a POST (which a page can drive cross-origin), its Origin is too. */
function sameOrigin(req: IncomingMessage, port: number): boolean {
  if (req.headers.host !== `127.0.0.1:${port}`) return false
  if (req.method === 'GET') return true
  return req.headers.origin === `http://127.0.0.1:${port}`
}

async function serveApi(host: WebHost, path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (path === '/api/projects') return void send(res, 200, { ok: true, value: projectRefs(host.dir) })
  if (path === '/api/heartbeat') return void send(res, 200, { ok: true, value: {} })
  const route: Route | undefined = WEB_ALLOW.has(path) && Object.hasOwn(host.routes, path) ? host.routes[path] : undefined
  if (route === undefined) throw new RequestError(404, `no route ${path}`)
  const browser = parseBody(await readBody(req, MAX_BODY_BYTES))
  send(res, 200, { ok: true, value: await route.handle({ body: webBody(host.dir, path, browser), res }) })
}

function fail(req: IncomingMessage, res: ServerResponse, err: unknown): void {
  const status = err instanceof RequestError ? err.status : 500
  if (status === 500) log(`web ${req.method} ${req.url}: ${messageOf(err)}`)
  if (!res.headersSent) send(res, status, { ok: false, error: messageOf(err) })
  else res.destroy()
}

async function dispatch(host: WebHost, port: number, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    if (host.isClosing()) throw new RequestError(503, 'the daemon is closing')
    if (!sameOrigin(req, port)) throw new RequestError(403, 'the request is not same-origin')
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    if (req.method === 'GET') return serveStatic(res, url.pathname)
    if (req.method !== 'POST') throw new RequestError(405, 'the route takes POST')
    if ((req.headers['content-type'] ?? '').split(';')[0]?.trim() !== 'application/json') throw new RequestError(415, 'the body must be application/json')
    await serveApi(host, url.pathname, req, res)
  } catch (err) {
    fail(req, res, err)
  }
}

type Listener = { server: Server; port: number }

async function listen(host: WebHost): Promise<Listener> {
  let port = 0
  const server = createServer((req, res) => {
    host.onActive()
    res.once('close', host.onDone)
    void dispatch(host, port, req, res)
  })
  server.on('error', err => log(`web ui server error: ${messageOf(err)}`))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  port = (server.address() as AddressInfo).port
  log(`web ui listening on 127.0.0.1:${port}`)
  return { server, port }
}

export function createWebUi(host: WebHost): WebUi {
  // Two windows can ask at once: both wait for the one listener, so no second one is left open.
  let listener: Promise<Listener> | undefined

  return {
    start: async () => {
      listener ??= listen(host).catch((err: unknown) => {
        listener = undefined
        throw err
      })
      return { port: (await listener).port }
    },
    close: async () => {
      // A start that failed reached its own caller and left nothing to close.
      const open = await listener?.catch(() => undefined)
      if (open === undefined) return
      listener = undefined
      const drained = new Promise<void>(resolve => open.server.close(() => resolve()))
      const cut = setTimeout(() => open.server.closeAllConnections(), DRAIN_MS)
      await drained
      clearTimeout(cut)
    },
  }
}
