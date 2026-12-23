import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { ProjectRef } from '../../hooks/shared/protocol.ts'
import { propose, resolve } from '../candidates.ts'
import { ownerOf } from '../merge.ts'
import { canonical, projectRefs } from '../nested.ts'
import { readCandidate, readMemory, selectMemories } from '../rows.ts'
import { serial, type Store } from '../stores.ts'
import { cleanUp } from './support.ts'
import { world, type World } from './world.ts'

after(cleanUp)

/** A folder of `count` git repositories, each with a store; the first holds one note. */
type Folder = { w: World; data: string; parent: ProjectRef; children: ProjectRef[]; noteId: string; formerNoteId?: string }

/** The store the folder had while it was a git repository itself, written before any project below it had one. */
const formerRef = (root: string): ProjectRef => ({ key: 'projects-22222222', name: 'projects', root, commonDir: join(root, '.git') })

async function folderOf(count: number, isRepository: boolean, wasRepository = false): Promise<Folder> {
  const w = world()
  const data = dirname(dirname(w.project.file))
  const root = join(dirname(w.root), 'projects')
  mkdirSync(root)
  const formerNoteId = wasRepository ? (await w.remember({ text: 'The folder kept its notes while it was a git repository.', tags: ['history'] }, w.stores.project(formerRef(root)))).memory.id : undefined
  const children: ProjectRef[] = []
  for (let i = 0; i < count; i++) {
    const childRoot = join(root, `p${i}`)
    mkdirSync(childRoot, { recursive: true })
    children.push({ key: `p${i}-0000000${i % 10}`, name: `p${i}`, root: childRoot, commonDir: join(childRoot, '.git') })
  }
  const stores = children.map(child => w.stores.project(child))
  const noteId = (await w.remember({ text: 'The first project deploys on Fridays only.', tags: ['deploy'] }, stores[0])).memory.id
  w.stores.closeAll()
  const parent: ProjectRef = { key: 'projects-11111111', name: 'projects', root, commonDir: isRepository ? join(root, '.git') : root }
  return { w, data, parent, children, noteId, formerNoteId }
}

/** Every file of a directory with its bytes, to compare a directory before and after. */
function filesOf(dir: string): Array<[string, string]> {
  return readdirSync(dir).sort().map(name => [name, readFileSync(join(dir, name)).toString('base64')])
}

function mergedRows(store: Store): unknown[] {
  return (store.db.prepare("SELECT detail FROM audit_log WHERE action = 'store.merged'").all() as Array<{ detail: string }>).map(row => JSON.parse(row.detail) as unknown)
}

const storeDir = (folder: Folder, ref: ProjectRef): string => join(folder.data, ref.key)

// The user's rule: a folder that is no git repository takes in the stores below it only while it holds at most 10 (tosbisim-clone holds 4, GIT-KilimcininKorOglu 105).
describe('a folder that is no git repository', () => {
  test('holding more than 10 stores below it, it takes none in and owns none, and leaves each store as it was', async () => {
    const folder = await folderOf(11, false)
    const before = filesOf(storeDir(folder, folder.children[0]!))
    const store = folder.w.stores.project(folder.parent)
    assert.deepEqual(folder.children.filter(child => !existsSync(storeDir(folder, child))), [])
    assert.deepEqual(filesOf(storeDir(folder, folder.children[0]!)), before)
    assert.deepEqual(mergedRows(store), [])
    assert.equal(readMemory(store.db, folder.noteId), undefined)
    assert.deepEqual(folder.w.stores.owner(folder.children[0]!), folder.children[0], 'a session in a project below keeps its own store')
    assert.equal(existsSync(join(folder.data, '.merged')), false, 'nothing merged, nothing kept')
    folder.w.close()
  })

  test('holding 10 stores below it, it takes them in and owns them, as tosbisim-clone does', async () => {
    const folder = await folderOf(10, false)
    const store = folder.w.stores.project(folder.parent)
    assert.deepEqual(folder.children.filter(child => existsSync(storeDir(folder, child))), [])
    assert.equal(readMemory(store.db, folder.noteId)?.text, 'The first project deploys on Fridays only.')
    assert.equal(mergedRows(store).length, 10)
    assert.deepEqual(folder.w.stores.owner(folder.children[0]!), folder.parent)
    folder.w.close()
  })

  test('holding more than 10 stores below it, it still takes in the store it had while it was a git repository', async () => {
    const folder = await folderOf(11, false, true)
    const store = folder.w.stores.project(folder.parent)
    assert.equal(existsSync(storeDir(folder, formerRef(folder.parent.root))), false)
    assert.equal(readMemory(store.db, folder.formerNoteId!)?.text, 'The folder kept its notes while it was a git repository.')
    assert.deepEqual(folder.children.filter(child => !existsSync(storeDir(folder, child))), [])
    assert.equal(readMemory(store.db, folder.noteId), undefined)
    folder.w.close()
  })

  test('the store it had while it was a git repository does not count toward the 10 below it', async () => {
    const folder = await folderOf(10, false, true)
    const store = folder.w.stores.project(folder.parent)
    assert.deepEqual(folder.children.filter(child => existsSync(storeDir(folder, child))), [])
    assert.equal(readMemory(store.db, folder.noteId)?.text, 'The first project deploys on Fridays only.')
    assert.equal(mergedRows(store).length, 11)
    folder.w.close()
  })
})

describe('a git repository', () => {
  test('takes in and owns every store below it, however many', async () => {
    const folder = await folderOf(11, true)
    const store = folder.w.stores.project(folder.parent)
    assert.deepEqual(folder.children.filter(child => existsSync(storeDir(folder, child))), [])
    assert.equal(mergedRows(store).length, 11)
    assert.deepEqual(folder.w.stores.owner(folder.children[0]!), folder.parent)
    folder.w.close()
  })
})

describe('the copy a merge keeps', () => {
  test('each store a merge removes is copied whole under .merged first, and no store list reads the copy', async () => {
    const folder = await folderOf(1, false)
    const before = filesOf(storeDir(folder, folder.children[0]!))
    folder.w.stores.project(folder.parent)
    assert.equal(statSync(join(folder.data, '.merged')).mode & 0o777, 0o700, 'only the owner reads the kept notes')
    const kept = readdirSync(join(folder.data, '.merged'))
    assert.equal(kept.length, 1)
    assert.match(kept[0]!, /^p0-00000000-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z$/)
    assert.deepEqual(filesOf(join(folder.data, '.merged', kept[0]!)), before)
    assert.deepEqual(projectRefs(folder.data).map(ref => ref.key).sort(), [folder.parent.key, 'repo-0000aaaa'])
    folder.w.close()
  })

  test('a merge whose copy cannot be kept removes nothing and takes nothing in', async () => {
    const folder = await folderOf(1, false)
    const before = filesOf(storeDir(folder, folder.children[0]!))
    writeFileSync(join(folder.data, '.merged'), 'not a directory\n')
    assert.throws(() => folder.w.stores.project(folder.parent), /EEXIST/)
    assert.deepEqual(filesOf(storeDir(folder, folder.children[0]!)), before)
    const store = folder.w.stores.project(folder.parent)
    assert.equal(readMemory(store.db, folder.noteId), undefined)
    assert.deepEqual(mergedRows(store), [])
    folder.w.close()
  })
})

describe('one project folder in two stores', () => {
  // The user's report: a folder that became a git repository kept its notes in a store no session opened again.
  test('the store a session opens takes in the notes of the other store of its root, with their ids and dates, and the other directory is removed', async () => {
    const w = world()
    const before = (await w.remember({ text: 'Deploys go through staging before production.', tags: ['deploy'] })).memory
    const oldDir = dirname(w.project.file)
    const gitRef: ProjectRef = { key: 'repo-1111bbbb', name: 'repo', root: w.root, commonDir: `${w.root}/.git` }
    const store = w.stores.project(gitRef)
    const taken = readMemory(store.db, before.id)
    assert.deepEqual([taken?.text, taken?.createdAt], [before.text, before.createdAt])
    assert.equal(existsSync(oldDir), false)
    const merged = store.db.prepare("SELECT detail FROM audit_log WHERE action = 'store.merged'").all() as Array<{ detail: string }>
    assert.deepEqual(merged.map(row => JSON.parse(row.detail) as unknown), [{ from: 'repo-0000aaaa', root: w.root, copied: 1 }])
    w.close()
  })

  test('the open and the decided reviews of the store come along, with the memory they are about', async () => {
    const w = world()
    mkdirSync(`${w.root}/client-ios`)
    const childRef: ProjectRef = { key: 'client-ios-3333dddd', name: 'client-ios', root: `${w.root}/client-ios`, commonDir: `${w.root}/client-ios/.git` }
    const child = w.stores.project(childRef)
    const note = (await w.remember({ text: 'The watch screen lives in its own target.' }, child)).memory
    const open = await w.run(op => propose({ ...op, root: childRef.root }, { text: 'The watch target needs its own scheme', anchors: [{ type: 'file', path: 'src/app.ts' }] }), child)
    const decided = await w.run(op => propose(op, { text: 'Reminded often and never used', targetMemoryId: note.id, suggestedAction: 'archive' }), child)
    await w.run(op => resolve(op, { id: decided.id, decision: 'keep' }), child)
    w.stores.closeAll()
    const store = w.stores.project({ key: 'repo-0000aaaa', name: 'repo', root: `${w.root}/`, commonDir: `${w.root}/.git` })
    assert.deepEqual(readCandidate(store.db, open.id)?.anchors.map(anchor => anchor.path), ['client-ios/src/app.ts'])
    assert.deepEqual([readCandidate(store.db, open.id)?.status, readCandidate(store.db, decided.id)?.targetMemoryId], ['pending', note.id])
    assert.notEqual(readCandidate(store.db, decided.id)?.status, 'pending')
    w.close()
  })

  test('a store with a write under way is taken in at a later request, once the write is done', async () => {
    const w = world()
    const note = (await w.remember({ text: 'Deploys go through staging before production.', tags: ['deploy'] })).memory
    const oldDir = dirname(w.project.file)
    let release = (): void => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const write = serial(w.project, async () => {
      await gate
      return readMemory(w.project.db, note.id)?.id
    })
    const gitRef: ProjectRef = { key: 'repo-1111bbbb', name: 'repo', root: w.root, commonDir: `${w.root}/.git` }
    assert.equal(readMemory(w.stores.project(gitRef).db, note.id), undefined)
    assert.equal(existsSync(oldDir), true)
    release()
    assert.equal(await write, note.id, 'the write found its store open')
    assert.equal(readMemory(w.stores.project(gitRef).db, note.id)?.text, note.text)
    assert.equal(existsSync(oldDir), false)
    w.close()
  })

  // The user's rule: a git repository inside a project folder (tosbisim-clone/client-ios) keeps one store with that project.
  test('a store above a session folder owns it, and takes in the folder store with its file anchors rebased onto its own root', async () => {
    const w = world()
    mkdirSync(`${w.root}/client-ios`)
    const childRef: ProjectRef = { key: 'client-ios-3333dddd', name: 'client-ios', root: `${w.root}/client-ios`, commonDir: `${w.root}/client-ios/.git` }
    const child = w.stores.project(childRef)
    const note = (await w.remember({ text: 'The watch screen lives in Watch/WatchStore.swift.', anchors: [{ type: 'file', path: 'src/app.ts' }] }, child)).memory
    const parentRef: ProjectRef = { key: 'repo-0000aaaa', name: 'repo', root: w.root, commonDir: `${w.root}/.git` }
    assert.deepEqual(ownerOf(childRef, [parentRef, childRef]), parentRef)
    assert.equal(ownerOf(parentRef, [parentRef, childRef]), undefined)
    assert.equal(ownerOf(childRef, [{ ...parentRef, root: dirname(dirname(w.root)) }, childRef], canonical(dirname(w.root))), undefined, 'the home directory owns no project')
    w.stores.closeAll()
    const store = w.stores.project({ ...parentRef, root: `${w.root}/` })
    assert.deepEqual(readMemory(store.db, note.id)?.anchors.map(anchor => anchor.path), ['client-ios/src/app.ts'])
    assert.equal(existsSync(dirname(child.file)), false)
    w.stores.closeAll()
  })

  test('a memory the opened store already holds is not copied over, and a store of another root is left alone', async () => {
    const w = world()
    const shared = (await w.remember({ text: 'Staging resets every night.', tags: ['staging'] })).memory
    const gitRef: ProjectRef = { key: 'repo-1111bbbb', name: 'repo', root: w.root, commonDir: `${w.root}/.git` }
    const otherRef: ProjectRef = { key: 'other-2222cccc', name: 'other', root: `${w.root}-other`, commonDir: `${w.root}-other/.git` }
    const other = w.stores.project(otherRef)
    w.stores.closeAll()
    const store = w.stores.project(gitRef)
    assert.equal(selectMemories(store.db, 'SELECT id, data FROM memories').filter(memory => memory.id === shared.id).length, 1)
    assert.equal(existsSync(other.file), true)
    w.stores.closeAll()
  })
})
