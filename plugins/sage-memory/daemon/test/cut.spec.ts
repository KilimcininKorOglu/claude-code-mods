import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { cutAt } from '../../hooks/shared/text.ts'
import { recordHeld, recordJudged } from '../counters.ts'
import { backfill } from '../recover.ts'
import { redateFailed } from '../redate.ts'
import { deleteMemory } from '../remove.ts'
import { shortenFailed } from '../replace.ts'
import { cleanUp } from './support.ts'
import { world, type World } from './world.ts'

after(cleanUp)

const FLAG = '🇹🇷'

/** A text whose first `at` code units end between the two letters of a flag. */
const split = (at: number, tail = 10): string => `${'a'.repeat(at - 2)}${FLAG}${'b'.repeat(tail)}`
const head = (at: number): string => 'a'.repeat(at - 2)

async function auditDetail(w: World, action: string): Promise<Record<string, unknown>> {
  const row = await w.run(op => op.store.db.prepare('SELECT detail FROM audit_log WHERE action = ?').get(action) as { detail: string })
  return JSON.parse(row.detail) as Record<string, unknown>
}

describe('cutAt', () => {
  test('a text within the limit comes back whole', () => {
    assert.equal(cutAt(`ab${FLAG}`, 6), `ab${FLAG}`)
  })

  test('a limit between the two letters of a flag ends the text before the flag', () => {
    assert.equal(cutAt(`ab${FLAG}cd`, 4), 'ab')
  })

  test('a limit between the two halves of one letter ends the text before it', () => {
    assert.equal(cutAt('ab😀cd', 3), 'ab')
  })

  test('a limit after a whole character keeps it', () => {
    assert.equal(cutAt(`ab${FLAG}cd`, 6), `ab${FLAG}`)
  })

  test('a limit inside the first character leaves nothing', () => {
    assert.equal(cutAt(`${FLAG}cd`, 2), '')
  })
})

describe('the audit log cuts a kept text between characters', () => {
  test("the consolidator's evidence keeps 300 units", async () => {
    const w = world()
    const { memory } = await w.remember({ text: 'Run the database migrations with pnpm before starting the dev server' })
    await w.run(op => recordJudged(op, [memory.id], [memory.id], 's1', { [memory.id]: split(300) }))
    assert.deepEqual((await auditDetail(w, 'memory.judged')).evidence, { [memory.id]: head(300) })
    w.close()
  })

  test('a held-back reason keeps 300 units', async () => {
    const w = world()
    await w.run(op => recordHeld(op, [{ id: 'm1', gate: 'stale', reason: split(300) }], 'tools', ['a.ts'], 's1'))
    assert.equal((await auditDetail(w, 'memory.held')).reason, head(300))
    w.close()
  })

  test('a failed redate keeps 500 units of its reason', async () => {
    const w = world()
    const { memory } = await w.remember({ text: 'Migrations use Flyway, decided 2026-11-16.' })
    await w.run(op => redateFailed(op, { id: memory.id, reason: split(500), version: '1.0.0' }))
    assert.equal((await auditDetail(w, 'memory.redate_failed')).reason, head(500))
    w.close()
  })

  test('a failed shortening keeps 500 units of its reason', async () => {
    const w = world()
    const { memory } = await w.remember({ text: 'Run the database migrations with pnpm before starting the dev server' })
    await w.run(op => shortenFailed(op, { id: memory.id, reason: split(500), version: '1.0.0' }))
    assert.equal((await auditDetail(w, 'memory.shorten_failed')).reason, head(500))
    w.close()
  })
})

describe('a backfill report', () => {
  test('previews 200 units of a deleted memory, ended before a split character', async () => {
    const w = world()
    const { memory } = await w.remember({ text: split(200) })
    await w.run(op => deleteMemory(op, { id: memory.id, reason: 'oops', force: true }))
    const report = await w.run(op => backfill(op, {}))
    assert.deepEqual(report.recoverableRecords.map(record => record.textPreview), [head(200)])
    w.close()
  })
})
