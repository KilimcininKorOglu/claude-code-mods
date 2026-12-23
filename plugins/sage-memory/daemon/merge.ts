import { homedir } from 'node:os'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { projectDirOf } from '../hooks/shared/layout.ts'
import type { Candidate, Memory } from '../hooks/shared/model.ts'
import type { ProjectRef } from '../hooks/shared/protocol.ts'
import { syncEdges } from './graph.ts'
import { log } from './log.ts'
import { canonical, isAboveProjects, rebase } from './nested.ts'
import { audit, readCandidate, readMemory, selectCandidates, selectMemories, writeCandidate, writeMemory } from './rows.ts'
import { openDatabase, type Store } from './stores.ts'

/**
 * One project folder written to several stores. The store key hashes the git common dir, so a
 * folder that became a git repository (`<root>` before, `<root>/.git` after) got a second store,
 * and a git repository inside a project folder (`app/client-ios`) got a store of its own. The
 * user's rule: one project folder keeps one store. A session inside a folder that a store above it
 * owns uses that store (`ownerOf`), and the owning store takes in every store of its root or below
 * it: each memory and candidate it does not hold yet is copied with its id, dates and links, its
 * path anchors rebased onto the owner's root, and the emptied store's directory is removed. Byte-identical
 * copies are left to hygiene, which merges them. The home directory and every folder above it own
 * nothing, because a store there would take in every project. A folder that is no git repository
 * owns the stores below it only while it holds at most `MAX_PLAIN_BELOW` of them (the user's rule:
 * a project folder such as tosbisim-clone holds 4 repositories, a folder of every project 105).
 * Each store a merge removes is copied whole under `<dir>/.merged` first, and nothing prunes it.
 */

/** The most stores a folder that is no git repository takes in from below it. */
export const MAX_PLAIN_BELOW = 10

/** Where a merge keeps the stores it removes; a name no project key can take, so no store list reads it. */
export const MERGED_DIR = '.merged'

/** Whether `inner` is `outer` or a folder below it, compared by whole path segments. */
function within(inner: string, outer: string): boolean {
  return inner === outer || inner.startsWith(outer === '/' ? '/' : `${outer}/`)
}

/** Whether `ref` is a git repository: outside one, the hooks send the folder itself as the common dir. */
function isRepository(ref: ProjectRef): boolean {
  return canonical(ref.commonDir) !== canonical(ref.root)
}

/** Whether `ref`'s store may take in and own the stores below its root, not only those of its root. */
function ownsBelow(ref: ProjectRef, refs: readonly ProjectRef[]): boolean {
  if (isRepository(ref)) return true
  const root = canonical(ref.root)
  return refs.filter(other => canonical(other.root) !== root && within(canonical(other.root), root)).length <= MAX_PLAIN_BELOW
}

/** The outermost store on disk whose root holds `ref`'s root, or undefined when none does but `ref`'s own. */
export function ownerOf(ref: ProjectRef, refs: readonly ProjectRef[], home: string = canonical(homedir())): ProjectRef | undefined {
  const root = canonical(ref.root)
  const owners = refs.filter(other => {
    if (other.key === ref.key) return false
    const outer = canonical(other.root)
    return outer !== root && !isAboveProjects(outer, home) && within(root, outer) && ownsBelow(other, refs)
  })
  return owners.sort((a, b) => canonical(a.root).length - canonical(b.root).length)[0]
}

/** The stores on disk `ref`'s store takes in: those of its root, and of a folder below it while it owns those, except its own. */
export function takenIn(ref: ProjectRef, refs: readonly ProjectRef[], home: string = canonical(homedir())): ProjectRef[] {
  const root = canonical(ref.root)
  if (isAboveProjects(root, home)) return []
  const taken = refs.filter(other => other.key !== ref.key && within(canonical(other.root), root))
  return ownsBelow(ref, refs) ? taken : taken.filter(other => canonical(other.root) === root)
}

/** Copies the store directory `key`, whole, to `<dir>/.merged/<key>-<time>` and answers where; throws when it cannot, so nothing is removed. */
function keepCopy(dir: string, key: string, now: string): string {
  mkdirSync(`${dir}/${MERGED_DIR}`, { recursive: true, mode: 0o700 })
  const kept = `${dir}/${MERGED_DIR}/${key}-${now.replace(/:/g, '-')}`
  cpSync(projectDirOf(dir, key), kept, { recursive: true })
  return kept
}

/** A memory or a candidate as the owner's store keeps it: its path anchors rebased from the store it came from. */
function rebased<T extends Memory | Candidate>(item: T, from: string, to: string): T {
  if (from === to) return item
  return { ...item, anchors: item.anchors.map(anchor => (anchor.path === undefined ? anchor : { ...anchor, path: rebase(anchor.path, from, to) })) }
}

/** Copies every memory and candidate of the store file into `target` that `target` does not hold, rebased from `from` to `to`; answers how many memories. Runs inside the caller's transaction. */
export function takeIn(target: Store, file: string, from: string, to: string, now: string): number {
  const source = openDatabase(file)
  try {
    const memories = selectMemories(source, 'SELECT id, data FROM memories ORDER BY created_at, id')
    const missing = memories.filter(memory => readMemory(target.db, memory.id) === undefined).map(memory => rebased(memory, from, to))
    for (const memory of missing) {
      writeMemory(target.db, memory)
      syncEdges(target.db, memory, now)
    }
    for (const candidate of selectCandidates(source, 'SELECT id, data FROM candidates ORDER BY created_at, id')) {
      if (readCandidate(target.db, candidate.id) === undefined) writeCandidate(target.db, rebased(candidate, from, to))
    }
    return missing.length
  } finally {
    source.close()
  }
}

/** What a merge asks of the open stores: whether one still has a write or a job under way, and to close one. */
export type OpenStores = { isBusy: (key: string) => boolean; close: (key: string) => void }

/**
 * Takes every store `takenIn` names into `target` and removes their directories, each kept as a copy
 * first. A store with work under way is left for a later try, because closing it would fail that work;
 * answers whether one was left.
 */
export function mergeInto(dir: string, ref: ProjectRef, refs: readonly ProjectRef[], target: Store, stores: OpenStores): boolean {
  let left = false
  for (const other of takenIn(ref, refs)) {
    if (stores.isBusy(other.key)) {
      left = true
      continue
    }
    const otherDir = projectDirOf(dir, other.key)
    stores.close(other.key)
    const now = new Date().toISOString()
    // The copy comes before the source is opened again, which would migrate it.
    const kept = keepCopy(dir, other.key, now)
    target.db.exec('BEGIN IMMEDIATE')
    try {
      const copied = takeIn(target, `${otherDir}/sage.db`, other.root, ref.root, now)
      audit(target, now, 'store.merged', { detail: { from: other.key, root: other.root, copied } })
      target.db.exec('COMMIT')
    } catch (err) {
      target.db.exec('ROLLBACK')
      throw err
    }
    rmSync(otherDir, { recursive: true, force: true })
    log(`${ref.key}: took in the store ${other.key} (${other.root}) and removed it; its copy is ${kept}`)
  }
  return left
}
