import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { Anchor } from '../../hooks/shared/model.ts'
import { markReminded } from '../contexts.ts'
import { rankForCommand } from '../remind.ts'
import { cleanUp } from './support.ts'
import { world, type World } from './world.ts'

after(cleanUp)

/** Writes one memory on the anchor and answers its id. */
async function anchored(w: World, name: string, anchor: Anchor): Promise<string> {
  return (await w.remember({ text: `The ${name} memory states its own fact.`, anchors: [anchor], distinct: true })).memory.id
}

/** The memory ids a command run in `cwd` (the project root by default) brings. */
function broughtBy(w: World, command: string, cwd = w.root): string[] {
  return rankForCommand(w.readers('s1', 'main'), { command, cwd }).candidates.map(item => item.memory.id).sort()
}

// The user's decision: only the memories bound directly to what the command names come with its result.
describe('the memories a Bash command brings', () => {
  test('a named file brings its own and its symbols, never a directory, a neighbour or a matching text', async () => {
    const w = world()
    const wanted = [await anchored(w, 'file', { type: 'file', path: 'src/app.ts' }), await anchored(w, 'symbol', { type: 'symbol', path: 'src/app.ts', symbol: 'main' })].sort()
    await anchored(w, 'directory', { type: 'directory', path: 'src' })
    await anchored(w, 'neighbour', { type: 'file', path: 'src/other.ts' })
    await w.remember({ text: 'sed prints src/app.ts without a pager.' })
    const runs: [string, string][] = [
      ['sed -n 1,20p src/app.ts', w.root],
      ['cat "src/app.ts" | head', w.root],
      ['cat app.ts', join(w.root, 'src')],
      ['cd src && rg -n main app.ts; ls', w.root],
      [`cat ${join(w.root, 'src/app.ts')}`, '/'],
    ]
    for (const [command, cwd] of runs) assert.deepEqual(broughtBy(w, command, cwd), wanted, command)
    for (const command of ['ls src', 'cat app.ts', 'cat src/app.tsx', 'cat src/*.ts', 'cd "$DIR" && cat src/app.ts', "echo 'see src/app.ts'", 'cat ../../src/app.ts']) {
      assert.deepEqual(broughtBy(w, command), [], command)
    }
    w.close()
  })

  test('a shell that reached the project through a link names its files, a link written in the command names none', async () => {
    const w = world()
    const file = await anchored(w, 'file', { type: 'file', path: 'src/app.ts' })
    const outside = `${w.root}-link`
    symlinkSync(w.root, outside)
    symlinkSync(join(w.root, 'src'), join(w.root, 'link'))
    assert.deepEqual(broughtBy(w, 'cat src/app.ts', outside), [file])
    assert.deepEqual(broughtBy(w, 'cat app.ts', join(outside, 'src')), [file])
    assert.deepEqual(broughtBy(w, 'cat link/app.ts'), [])
    w.close()
  })

  test('a command anchor comes when the line runs that command, not when a word or a path holds its name', async () => {
    const w = world()
    const tool = await anchored(w, 'tool', { type: 'command', command: 'harbor test' })
    const single = await anchored(w, 'single', { type: 'command', command: 'sage-memory' })
    for (const command of ['harbor test plugins/a', 'cd x; CI=1 harbor test', 'timeout 400 harbor test .', '(harbor test) > out.txt']) assert.deepEqual(broughtBy(w, command), [tool], command)
    for (const command of ['harbor build test', 'harbor testing', 'echo harbor test', 'rg sage-memory .', 'ls plugins/sage-memory/hooks']) assert.deepEqual(broughtBy(w, command), [], command)
    assert.deepEqual(broughtBy(w, 'sage-memory status'), [single])
    w.close()
  })

  test('a rule its trigger brings with every Bash result does not come a second time, one with another trigger does', async () => {
    const w = world()
    const command: Anchor = { type: 'command', command: 'harbor test' }
    await w.remember({ text: 'The harbor suite runs once.', anchors: [command, { type: 'trigger', on: 'tool', tools: 'Bash' }], distinct: true })
    const other = (await w.remember({ text: 'The harbor registry must be up.', anchors: [command, { type: 'trigger', on: 'tool', tools: 'Write' }], distinct: true })).memory.id
    assert.deepEqual(broughtBy(w, 'harbor test'), [other])
    w.close()
  })

  test('a memory the context was reminded of does not come again', async () => {
    const w = world()
    const file = await anchored(w, 'file', { type: 'file', path: 'src/app.ts' })
    assert.deepEqual(broughtBy(w, 'cat src/app.ts'), [file])
    await w.run(op => markReminded(op, { sessionId: 's1', loop: 'main', ids: [file], trigger: 'command' }))
    assert.deepEqual(broughtBy(w, 'cat src/app.ts'), [])
    w.close()
  })

  test('a broken or oversized command line answers without an error', async () => {
    const w = world()
    const file = await anchored(w, 'file', { type: 'file', path: 'src/app.ts' })
    for (const command of ['cat "src/app', 'x'.repeat(200_000), '$('.repeat(50_000), '\u0000\u0007', ')))', '..']) assert.deepEqual(broughtBy(w, command), [], command.slice(0, 20))
    assert.deepEqual(broughtBy(w, `cat src/app.ts ${'a/b '.repeat(40_000)}`), [file])
    w.close()
  })
})
