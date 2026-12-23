import { describe, expect, test, tier } from 'claude-code/testing'

import * as gitargs from '../hooks/gitargs'

const { addArgs, checkoutKind, commitArgs, indexChange, isBranchChange, isConfigWrite, isDryCommit, isInteractiveRebase, pushArgs } = gitargs

tier('user')

describe('commitArgs', () => {
  test('reads short clusters the way git does', async () => {
    const c = commitArgs(['-am', 'fix: x'])
    expect([...c.flags].sort()).toEqual(['all', 'message'])
    expect(c.values.get('message')).toEqual(['fix: x'])
    expect(commitArgs(['-mfix: y']).values.get('message')).toEqual(['fix: y'])
    expect(commitArgs(['-nm', 'x']).flags.has('no-verify')).toBe(true)
  })

  test('reads long options with = or with the next word, and a unique abbreviation', async () => {
    expect(commitArgs(['--message=a', '--message', 'b']).values.get('message')).toEqual(['a', 'b'])
    expect(commitArgs(['--amen']).flags.has('amend')).toBe(true)
    expect(commitArgs(['--no-verif']).flags.has('no-verify')).toBe(true)
    expect(commitArgs(['--trailer', 'Signed-off-by: A']).values.get('trailer')).toEqual(['Signed-off-by: A'])
  })

  test('keeps every one of 25,000 -m values, in order and in seconds', async () => {
    const start = performance.now()
    const values = gitargs.commitArgs(Array.from({ length: 25_000 }, (_, i) => ['-m', `a${i}`]).flat()).values.get('message')
    expect([values?.length, values?.[0], values?.at(-1)]).toEqual([25_000, 'a0', 'a24999'])
    expect(performance.now() - start).toBeLessThan(5000)
  })

  test('keeps the pathspec and knows a commit that records nothing', async () => {
    expect(commitArgs(['-m', 'x', 'a.ts', '--', 'b.ts']).operands).toEqual(['a.ts', 'b.ts'])
    expect(isDryCommit(commitArgs(['--dry-run']))).toBe(true)
    expect(isDryCommit(commitArgs(['--porcelain']))).toBe(true)
    expect(isDryCommit(commitArgs(['-m', 'x']))).toBe(false)
  })

  test('reads -c as reusing a message, not as a config setting', async () => {
    expect(commitArgs(['-c', 'HEAD']).flags.has('reuse')).toBe(true)
    expect(commitArgs(['-S']).flags.has('gpg-sign')).toBe(true)
  })
})

describe('addArgs', () => {
  test('names blanket and interactive options by their long names', async () => {
    expect(addArgs(['-A']).flags.has('all')).toBe(true)
    expect(addArgs(['--no-ignore-removal']).flags.has('all')).toBe(true)
    expect(addArgs(['-fp', 'x']).flags.has('patch')).toBe(true)
    expect(addArgs(['-f', 'x']).operands).toEqual(['x'])
  })
})

describe('isConfigWrite', () => {
  test('tells a read from a write', async () => {
    expect(isConfigWrite(['user.name'])).toBe(false)
    expect(isConfigWrite(['--get', 'user.name'])).toBe(false)
    expect(isConfigWrite(['--global', '--list'])).toBe(false)
    expect(isConfigWrite(['get', 'user.name'])).toBe(false)
    expect(isConfigWrite(['user.name', 'x'])).toBe(true)
    expect(isConfigWrite(['--global', 'core.hooksPath', '/dev/null'])).toBe(true)
    expect(isConfigWrite(['--unset', 'user.name'])).toBe(true)
    expect(isConfigWrite(['set', 'user.name', 'x'])).toBe(true)
    expect(isConfigWrite(['--file', 'f', 'a.b'])).toBe(false)
  })
})

describe('isBranchChange', () => {
  test('tells a listing from a change', async () => {
    expect(isBranchChange([])).toBe(false)
    expect(isBranchChange(['-a'])).toBe(false)
    expect(isBranchChange(['--show-current'])).toBe(false)
    expect(isBranchChange(['--merged', 'main'])).toBe(false)
    expect(isBranchChange(['feature'])).toBe(true)
    expect(isBranchChange(['-D', 'old'])).toBe(true)
    expect(isBranchChange(['-m', 'new'])).toBe(true)
  })
})

describe('checkoutKind', () => {
  test('tells a branch switch from a file restore', async () => {
    expect(checkoutKind(['-b', 'feature'])).toBe('branch')
    expect(checkoutKind(['--orphan', 'x'])).toBe('branch')
    expect(checkoutKind(['--', 'a.ts'])).toBe('paths')
    expect(checkoutKind(['main', 'a.ts'])).toBe('paths')
    expect(checkoutKind([])).toBe('none')
    expect(checkoutKind(['main'])).toEqual({ operand: 'main' })
  })
})

describe('indexChange', () => {
  const change = (line: string) => {
    const [sub = '', ...args] = line.split(' ')
    const c = indexChange(sub, args, file => file === 'written.patch')
    return typeof c === 'object' ? c.join(' ') : c
  }

  test('repeats what touches only the index, and never what touches the files or HEAD', async () => {
    expect(change('rm a.ts')).toBe('rm --cached a.ts')
    expect(change('rm -r --cached lib')).toBe('rm -r --cached lib')
    expect(change('restore --staged -- a.ts')).toBe('restore --source=HEAD --staged -- a.ts')
    expect(change('apply --cached fix.patch')).toBe('apply --cached fix.patch')
    expect(change('update-index --chmod=+x run.sh')).toBe('update-index --chmod=+x run.sh')
    expect(change('reset -q')).toBe('read-tree HEAD')
    expect(change('reset HEAD')).toBe('read-tree HEAD')
    expect(change('reset -q HEAD -- a.ts')).toBe('reset -q HEAD -- a.ts')
    expect(change('reset -- a.ts')).toBe('reset -q HEAD -- a.ts')
    for (const line of ['reset --soft HEAD~1', 'reset --hard', 'reset HEAD~1', 'restore -SW a.ts', 'apply --index fix.patch', 'mv a.ts b.ts', 'stash', 'stash pop', 'merge --no-commit x', 'checkout HEAD -- a.ts']) expect(change(line), line).toBe('unread')
  })

  test('says it cannot repeat a patch the command writes or pipes in', async () => {
    for (const line of ['apply --cached written.patch', 'apply --cached', 'apply --cached -', 'update-index --index-info']) expect(change(line), line).toBe('unread')
  })

  test('leaves the calls alone that keep the index', async () => {
    for (const line of ['restore a.ts', 'apply fix.patch', 'stash list', 'checkout -- a.ts', 'merge x', 'status', 'update-index --refresh']) expect(change(line), line).toBe(undefined)
  })
})

describe('pushArgs and isInteractiveRebase', () => {
  test('reads the options the gate rules on', async () => {
    expect(pushArgs(['-n']).flags.has('dry-run')).toBe(true)
    expect(pushArgs(['--no-verify', 'origin']).flags.has('no-verify')).toBe(true)
    expect(isInteractiveRebase(['-i', 'HEAD~3'])).toBe(true)
    expect(isInteractiveRebase(['--interactive'])).toBe(true)
    expect(isInteractiveRebase(['main'])).toBe(false)
  })
})
