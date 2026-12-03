import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type { Anchor } from '../../hooks/shared/model.ts'
import { readMemory, writeMemory } from '../rows.ts'
import { dropMemory, insertMoved, movedMemory, removeMoved } from '../move.ts'
import { updateMemory } from '../update.ts'
import { cleanUp } from './support.ts'
import { world, type World } from './world.ts'

after(cleanUp)

const TEXT = 'Prefer pnpm over npm in every project'

const STATE = 'Staging still runs release 3.4.1 until the database migration lands'

test('a move applies the end date the patch gives, and a state made durable drops its end date', async () => {
  const w = world()
  try {
    const { memory } = await w.remember({ text: STATE, persistence: 'short_lived', expiresAt: '2099-01-01T00:00:00.000Z' })
    const later = await w.run(op => movedMemory(op, w.op(w.global), { id: memory.id, patch: { scope: 'global', expiresAt: '2099-06-01T00:00:00.000Z' } }))
    assert.equal(later.expiresAt, '2099-06-01T00:00:00.000Z')
    const durable = await w.run(op => movedMemory(op, w.op(w.global), { id: memory.id, patch: { scope: 'global', persistence: 'long_lived' } }))
    assert.deepEqual([durable.persistence, durable.expiresAt], ['long_lived', undefined])
  } finally {
    w.close()
  }
})

/** A project memory anchored at `anchors`, marked stale with `staleReason` as hygiene or a person would. */
async function staleMemory(w: World, anchors: Anchor[], staleReason: 'verification' | 'manual'): Promise<string> {
  const { memory } = await w.remember({ text: TEXT, kind: 'preference', anchors })
  await w.run(op => writeMemory(op.store.db, { ...w.read(memory.id), status: 'stale', staleReason }))
  return memory.id
}

test('a memory verification made stale comes back active once a move or an update leaves it no anchor', async () => {
  const w = world()
  try {
    const moved = await staleMemory(w, [{ type: 'file', path: 'src/app.ts' }], 'verification')
    const global = await w.run(op => movedMemory(op, w.op(w.global), { id: moved, patch: { scope: 'global' } }))
    assert.deepEqual([global.anchors, global.status, global.staleReason], [[], 'active', undefined])
    const updated = await staleMemory(w, [{ type: 'file', path: 'src/app.ts' }], 'verification')
    const { memory } = await w.run(op => updateMemory(op, { id: updated, patch: { anchors: [] } }))
    assert.deepEqual([memory.status, memory.staleReason], ['active', undefined])
  } finally {
    w.close()
  }
})

test('a memory verification made stale comes back active once only glob or trigger anchors are left', async () => {
  const w = world()
  try {
    const bash: Anchor = { type: 'trigger', on: 'tool', tools: 'Bash' }
    const moved = await staleMemory(w, [{ type: 'file', path: 'src/app.ts' }, bash], 'verification')
    const global = await w.run(op => movedMemory(op, w.op(w.global), { id: moved, patch: { scope: 'global' } }))
    assert.deepEqual([global.anchors, global.status, global.staleReason], [[bash], 'active', undefined])
    const updated = await staleMemory(w, [{ type: 'file', path: 'src/app.ts' }], 'verification')
    const { memory } = await w.run(op => updateMemory(op, { id: updated, patch: { anchors: [{ type: 'glob', pattern: '**/*.ts' }] } }))
    assert.deepEqual([memory.status, memory.staleReason], ['active', undefined])
    const held = await staleMemory(w, [{ type: 'file', path: 'src/app.ts' }, bash], 'manual')
    const kept = await w.run(op => movedMemory(op, w.op(w.global), { id: held, patch: { scope: 'global' } }))
    assert.deepEqual([kept.status, kept.staleReason], ['stale', 'manual'])
  } finally {
    w.close()
  }
})

test("a person's stale mark, and a verification mark on a memory that keeps an anchor, stay on a move", async () => {
  const w = world()
  try {
    const manual = await staleMemory(w, [{ type: 'file', path: 'src/app.ts' }], 'manual')
    const kept = await w.run(op => movedMemory(op, w.op(w.global), { id: manual, patch: { scope: 'global' } }))
    assert.deepEqual([kept.status, kept.staleReason], ['stale', 'manual'])
    const anchored = await staleMemory(w, [{ type: 'file', path: 'src/app.ts' }, { type: 'command', command: 'make serve' }], 'verification')
    const still = await w.run(op => movedMemory(op, w.op(w.global), { id: anchored, patch: { scope: 'global' } }))
    assert.deepEqual([still.anchors, still.status, still.staleReason], [[{ type: 'command', command: 'make serve' }], 'stale', 'verification'])
  } finally {
    w.close()
  }
})

test('a move that leaves the memory without what its kind or persistence needs is refused, and changes nothing', async () => {
  const w = world()
  try {
    const { memory } = await w.remember({ text: TEXT, kind: 'preference' })
    const refusals: [Record<string, unknown>, RegExp][] = [
      [{ persistence: 'short_lived' }, /a short_lived memory needs expiresAt/],
      [{ expiresAt: '2099-01-01T00:00:00.000Z' }, /expiresAt goes with a short_lived or session memory/],
      [{ kind: 'role_operational' }, /a role_operational memory needs audience.roles/],
    ]
    for (const [extra, message] of refusals) {
      await assert.rejects(w.run(op => movedMemory(op, w.op(w.global), { id: memory.id, patch: { scope: 'global', ...extra } })), message)
    }
    const stored = w.read(memory.id)
    assert.deepEqual([stored.scope, stored.revision, stored.persistence, stored.kind], ['project', memory.revision, 'long_lived', 'preference'])
    assert.equal(readMemory(w.global.db, memory.id), undefined)
  } finally {
    w.close()
  }
})

test('a source changed after the move read it is not removed, and the copy can be taken out of the target again', async () => {
  const w = world()
  try {
    const { memory } = await w.remember({ text: TEXT, kind: 'preference' })
    const moved = await w.run(op => movedMemory(op, w.op(w.global), { id: memory.id, patch: { scope: 'global' } }))
    await w.run(op => insertMoved(op, moved, 'project', undefined), w.global)
    await w.run(op => updateMemory(op, { id: memory.id, patch: { importance: 0.9 } }))
    await assert.rejects(
      w.run(op => removeMoved(op, moved, 'global', undefined)),
      { message: `${memory.id} changed while it moved; try the scope change again` },
    )
    assert.equal(w.read(memory.id).importance, 0.9, 'the change made during the move is kept')
    await w.run(op => dropMemory(op, memory.id), w.global)
    assert.equal(readMemory(w.global.db, memory.id), undefined)
  } finally {
    w.close()
  }
})

test('an id the target holds already is refused', async () => {
  const w = world()
  try {
    const { memory } = await w.remember({ text: TEXT, kind: 'preference' })
    const moved = await w.run(op => movedMemory(op, w.op(w.global), { id: memory.id, patch: { scope: 'global' } }))
    await w.run(op => insertMoved(op, moved, 'project', undefined), w.global)
    await assert.rejects(w.run(op => insertMoved(op, moved, 'project', undefined), w.global), { message: `the global store holds ${memory.id} already` })
  } finally {
    w.close()
  }
})
