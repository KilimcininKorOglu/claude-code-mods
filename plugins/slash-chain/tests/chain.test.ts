import { describe, expect, test, tier } from 'claude-code/testing'
import { cancelledText, droppedWhy, failedWhy, parseChain, statusText, stepText, stoppedText, thrownWhy, workIds, workText } from '../hooks/chain'

tier('user')

describe('parseChain', () => {
  test('splits at each && /<name> and keeps each command its own arguments', () => {
    expect(parseChain('&& /context')).toEqual({ head: '', rest: [{ command: 'context', args: '' }] })
    expect(parseChain('fix the bug && /review src && /plugin:cmd a b')).toEqual({
      head: 'fix the bug',
      rest: [{ command: 'review', args: 'src' }, { command: 'plugin:cmd', args: 'a b' }],
    })
  })

  test('leaves a && that no /<name> follows in the arguments', () => {
    expect(parseChain('build && test')).toEqual({ head: 'build && test', rest: [] })
    expect(parseChain('a&&/b')).toEqual({ head: 'a&&/b', rest: [] })
    expect(parseChain('')).toEqual({ head: '', rest: [] })
  })
})

describe('workIds', () => {
  test('names the work of every tool that can leave some running, and nothing in another result', () => {
    // The results Claude Code answered with for Bash, Monitor, Agent and SendMessage.
    expect(workIds({ stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b48dljh6l' })).toEqual(['b48dljh6l'])
    expect(workIds({ taskId: 'bvwi0qy12', timeoutMs: 30000, persistent: false })).toEqual(['bvwi0qy12'])
    expect(workIds({ isAsync: true, status: 'async_launched', agentId: 'af9e7172e39d99a43' })).toEqual(['af9e7172e39d99a43'])
    expect(workIds({ success: true, message: 'Resuming agent af9e717', resumedAgentId: 'af9e7172e39d99a43' })).toEqual(['af9e7172e39d99a43'])
    for (const other of [undefined, null, 'b48dljh6l', { stdout: 'x' }, { taskId: 7 }]) expect(workIds(other)).toEqual([])
  })
})

describe('texts', () => {
  test('a text from outside stays one line of bounded length wherever a line quotes it', () => {
    const long = `first\n\u001b[31msecond ${'x'.repeat(100_000)}`
    const step = { command: 'a', args: long }
    for (const line of [stepText(1, 2, step), thrownWhy(long), droppedWhy(long), failedWhy(long), workText(1, 2, step, [long])]) {
      expect(line).toContain('first [31msecond')
      expect(line).not.toMatch(/\p{Cc}/u)
      expect(line.length).toBeLessThan(500)
    }
  })

  test('a stop names what did not run, and the status names what the chain waits for', () => {
    expect(stoppedText({ command: 'a', args: '' }, 'it failed: x', [{ command: 'b', args: '' }, { command: 'c', args: '1' }])).toBe('stopped after /a: it failed: x; not run: /b, /c')
    // The last step names nothing after it, and the engine's plugin prefix on the error is not repeated.
    expect(stoppedText({ command: 'x', args: '' }, thrownWhy(new Error('slash-chain: $.command.run: no command named /x in this session')), [])).toBe('stopped after /x: it failed: $.command.run: no command named /x in this session')
    expect(cancelledText([])).toBe('cancelled')
    expect(statusText(true, undefined)).toBe('on · no chain runs')
    expect(statusText(false, { step: { command: 'tiny', args: 'x' }, index: 1, total: 2, wait: 'turn' })).toBe('off · 1/2 /tiny x, waiting for its turn')
  })
})
