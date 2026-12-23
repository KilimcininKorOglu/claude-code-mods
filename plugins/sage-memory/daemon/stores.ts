import { existsSync, mkdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import { isProjectKey, layoutOf, projectDirOf } from '../hooks/shared/layout.ts'
import type { ProjectRef } from '../hooks/shared/protocol.ts'
import { writeAtomic } from './files.ts'
import { log, messageOf } from './log.ts'
import { mergeInto, ownerOf } from './merge.ts'
import { nestedRefs, projectRefs, skippedStores } from './nested.ts'
import { applyPragmas, migrate } from './schema.ts'

const REFS_MS = 30_000

/**
 * One open database: its file, the connection, when a request last used it, its write queue, how
 * many queued writes have not finished (a store with one is never closed as idle), and the audit
 * rows written since the audit log was last cut.
 */
export type Store = { name: string; file: string; db: DatabaseSync; lastUsed: number; queue: Promise<void>; pending: number; root?: string }

export type Stores = {
  /** The cross-project store (`global` scope). */
  global: () => Store
  /** One project's store, opened on first use; the project's `project.json` is written then. */
  project: (ref: ProjectRef) => Store
  /** The stores of the projects above and below `ref`'s root (`nested.ts`), opened as they are, without writing their `project.json`. */
  nested: (ref: ProjectRef) => Store[]
  /** The project whose store a session in `ref`'s folder uses: the outermost store above it (`merge.ts`), else `ref` itself. */
  owner: (ref: ProjectRef) => ProjectRef
  /** Why the store list left each broken store out (`nested.ts`); empty when it left none out. */
  skipped: () => string[]
  /** Closes every store unused for `maxIdleMs`; answers how many closed. */
  closeIdle: (now: number, maxIdleMs: number) => number
  closeAll: () => void
  /** The names of the open stores: `global`, or a project key. */
  names: () => string[]
}

/** SQLite's own `lower()` folds ASCII alone; a listing filter compares text the way JavaScript folds it. */
function unicodeLower(value: SQLOutputValue): SQLInputValue {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase() : value
}

/** Opens a database file, sets the pragmas, adds `unicode_lower`, and brings its schema up to date. */
export function openDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file)
  try {
    applyPragmas(db)
    db.function('unicode_lower', { deterministic: true }, unicodeLower)
    migrate(db)
  } catch (err) {
    db.close()
    throw err
  }
  return db
}

/**
 * Runs `work` after every write queued on the store before it, so writes that await (an
 * embedding between two statements) never interleave. The queue keeps going after a failure.
 */
export function serial<T>(store: Store, work: () => Promise<T> | T): Promise<T> {
  store.pending++
  const run = store.queue.then(() => work())
  const settle = (): void => {
    store.pending--
  }
  store.queue = run.then(settle, settle)
  return run
}

/**
 * Runs `work` in its own queued `BEGIN IMMEDIATE` transaction, committed when it returns and
 * rolled back when it throws. The work is synchronous, so nothing interleaves with it.
 */
export function transaction<T>(store: Store, work: () => T): Promise<T> {
  return serial(store, () => {
    store.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      store.db.exec('COMMIT')
      return result
    } catch (err) {
      rollBack(store)
      throw err
    }
  })
}

/** A failed statement can end the transaction itself; a rollback that then fails is logged, and the first error stays the one thrown. */
function rollBack(store: Store): void {
  try {
    store.db.exec('ROLLBACK')
  } catch (err) {
    log(`${store.name}: the rollback failed after an error: ${messageOf(err)}`)
  }
}

function recordProject(dir: string, ref: ProjectRef): void {
  const text = JSON.stringify({ key: ref.key, name: ref.name, root: ref.root, commonDir: ref.commonDir, updatedAt: new Date().toISOString() }, null, 2)
  writeAtomic(`${projectDirOf(dir, ref.key)}/project.json`, `${text}\n`)
}

export function createStores(dir: string): Stores {
  const open = new Map<string, Store>()
  const roots = new Map<string, string>()

  const use = (name: string, file: string, root?: string): Store => {
    const known = open.get(name)
    const store = known ?? { name, file, db: openDatabase(file), lastUsed: 0, queue: Promise.resolve(), pending: 0, root }
    store.lastUsed = Date.now()
    open.set(name, store)
    return store
  }

  // The store list is read again at most every 30 s, so a request does not read every project.json.
  let listed: { at: number; refs: ProjectRef[] } = { at: 0, refs: [] }
  const refsOnDisk = (): ProjectRef[] => {
    const now = Date.now()
    if (now - listed.at >= REFS_MS) listed = { at: now, refs: projectRefs(dir) }
    return listed.refs
  }
  const nested = (ref: ProjectRef): Store[] =>
    nestedRefs(ref, refsOnDisk())
      .filter(other => existsSync(`${projectDirOf(dir, other.key)}/sage.db`))
      .map(other => use(other.key, `${projectDirOf(dir, other.key)}/sage.db`, other.root))

  const project = (ref: ProjectRef): Store => {
    if (!isProjectKey(ref.key)) throw new Error(`not a project key: ${JSON.stringify(ref.key)}`)
    const projectDir = projectDirOf(dir, ref.key)
    mkdirSync(projectDir, { recursive: true, mode: 0o700 })
    const store = use(ref.key, `${projectDir}/sage.db`, ref.root)
    if (roots.get(ref.key) !== ref.root) {
      recordProject(dir, ref)
      roots.set(ref.key, ref.root)
      const isBusy = (key: string): boolean => (open.get(key)?.pending ?? 0) > 0
      // A store left for later is tried again at the project's next request.
      if (mergeInto(dir, ref, projectRefs(dir), store, { isBusy, close })) roots.delete(ref.key)
      listed = { at: 0, refs: [] }
    }
    return store
  }

  function close(name: string): void {
    open.get(name)?.db.close()
    open.delete(name)
  }

  const closeIdle = (now: number, maxIdleMs: number): number => {
    const idle = [...open.values()].filter(store => store.pending === 0 && now - store.lastUsed >= maxIdleMs)
    idle.forEach(store => close(store.name))
    return idle.length
  }

  return {
    global: () => use('global', layoutOf(dir).globalDb),
    project,
    owner: ref => ownerOf(ref, projectRefs(dir)) ?? ref,
    nested,
    skipped: () => {
      refsOnDisk()
      return skippedStores(dir)
    },
    closeIdle,
    closeAll: () => [...open.keys()].forEach(close),
    names: () => [...open.keys()],
  }
}
