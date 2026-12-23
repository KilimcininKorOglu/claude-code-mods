import { describe, expect, mock, test, tier, type MockClock } from 'claude-code/testing'
import type { On } from 'claude-code'

import { isOwnSwitch, requestOf } from '../hooks/commands'

tier('user')

const KNOWN = ['reload-plugins', 'sage-memory', 'clear', 'model', 'branch', 'teleport', 'restart', 'background', 'desktop']

/**
 * `ran` holds, in order, each command the engine ran with its arguments and each prompt that entered:
 * `prompt <text>` for one sent as the person's own words, `plain <text>` for one with the plugin frame.
 * `failing` names a command the engine refuses; `drop` makes the engine drop every prompt with that reason;
 * `held` keeps every command from ending until it settles.
 */
type World = { clock: MockClock; ran: string[]; tools: string[]; logs: string[]; notes: string[]; failing?: string; drop?: string; held?: Promise<void> }

function world(on: On): World {
  const w: World = { clock: mock.clock(on), ran: [], tools: [], logs: [], notes: [] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => {
    w.tools.push(e.name)
    return { value: { tool: `mcp__self-command__${e.name}` } }
  })
  on('command.list', () => ({ value: KNOWN.map(name => ({ name, description: name, source: 'builtin' as const })) }))
  on('command.run', async (_, e) => {
    if (e.command === w.failing) throw new Error('the command failed')
    w.ran.push(`${e.command} ${e.args}`.trim())
    await w.held
    return e.command === 'reload-plugins' ? { text: 'Reloaded: 12 plugins' } : {}
  })
  on('prompt.submit', (_, e) => {
    if (w.drop !== undefined) return { drop: w.drop }
    w.notes.push(...(e.context ?? []))
    const origin = e.origin as { kind?: string; name?: string; asUser?: boolean } | undefined
    const asUser = origin?.kind === 'plugin' && origin.name === 'self-command' && origin.asUser === true
    w.ran.push(`${asUser ? 'prompt' : 'plain'} ${e.text}`)
    return { text: e.text }
  })
  on('ui.log', (_, e) => {
    w.logs.push(e.text)
    return { value: undefined }
  })
  on('classic.SessionStart', () => ({}))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
  return w
}

const start = { surface: null, isInteractive: true, cwd: '/repo' } as const
const mainEnd = { answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as const

/** Lets the work a timer started come to its end. */
async function settled(w: World): Promise<void> {
  for (let i = 0; i < 20; i++) await w.clock.advance(1)
}

describe('requests', () => {
  test('a name loses its slash, and one written with its arguments is split when args is left out', () => {
    expect(requestOf({ command: '/reload-plugins' }, KNOWN)).toEqual({ command: 'reload-plugins', args: '' })
    expect(requestOf({ command: 'sage-memory triage apply' }, KNOWN)).toEqual({ command: 'sage-memory', args: 'triage apply' })
    expect(requestOf({ command: 'sage-memory', args: ' triage ' }, KNOWN)).toEqual({ command: 'sage-memory', args: 'triage' })
  })

  test('arguments written with the name are kept, as they were typed, when args holds something or is empty', () => {
    expect(requestOf({ command: 'sage-memory forget old note', args: '' }, KNOWN)).toEqual({ command: 'sage-memory', args: 'forget old note' })
    expect(requestOf({ command: '/sage-memory triage', args: 'apply' }, KNOWN)).toEqual({ command: 'sage-memory', args: 'triage apply' })
    expect(requestOf({ command: 'sage-memory import "a  b.md"' }, KNOWN)).toEqual({ command: 'sage-memory', args: 'import "a  b.md"' })
  })

  test('a command that clears, ends, moves or swaps the session, an unknown one and none at all are refused', () => {
    for (const command of ['clear', 'branch', 'teleport', 'restart', 'background', 'desktop']) {
      expect(requestOf({ command }, KNOWN)).toBe(`/${command} clears, ends, moves or swaps the session, so it is not run for the model`)
    }
    expect(requestOf({ command: 'reset' }, KNOWN)).toBe('/reset is not a command of this session')
    expect(requestOf({}, KNOWN)).toBe('command is required: the command name without its slash')
  })

  test('/model without a model name is refused, because it opens a picker nobody answers', () => {
    const refusal = '/model needs a model name in args: without one it opens a picker that waits for a person'
    expect(requestOf({ command: 'model' }, KNOWN)).toBe(refusal)
    expect(requestOf({ command: 'model', args: '  ' }, KNOWN)).toBe(refusal)
    expect(requestOf({ command: 'model opusplan' }, KNOWN)).toEqual({ command: 'model', args: 'opusplan' })
  })
})

describe('model switch', () => {
  const own = { command: 'model', args: 'opusplan' }
  const switchTo = (requested_model: string | null, source = 'command') => ({ source, requested_model })

  test('the switch the mod own /model run asked for is its own', () => {
    expect(isOwnSwitch(own, switchTo('opusplan'))).toBe(true)
  })

  test('a switch the person starts, from the picker, to another model or with nothing running is not', () => {
    expect(isOwnSwitch(undefined, switchTo('opusplan'))).toBe(false)
    expect(isOwnSwitch({ command: 'sage-memory', args: 'opusplan' }, switchTo('opusplan'))).toBe(false)
    expect(isOwnSwitch(own, switchTo('opusplan', 'picker'))).toBe(false)
    expect(isOwnSwitch(own, switchTo('opusplan', 'sdk'))).toBe(false)
    expect(isOwnSwitch(own, switchTo('sonnet'))).toBe(false)
    expect(isOwnSwitch(own, switchTo(null))).toBe(false)
  })
})

describe('self-command', () => {
  test('the command runs once the turn lets it, and its output reaches the model as the next prompt', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    expect(w.tools).toEqual(['run'])
    const r = await $.tool.call({ tool: 'mcp__self-command__run', command: 'reload-plugins' })
    expect(r.result).toBe('queued: /reload-plugins runs once this turn ends, and its output comes back as the next prompt. It has not run yet, so do not report its outcome before that output arrives.')
    expect(w.ran).toEqual([])
    await w.clock.settle()
    expect(w.ran).toEqual([])
    await $.turn.complete(mainEnd)
    await w.clock.settle()
    // The report goes out as the person's own words, so the model reads it without the plugin frame.
    expect(w.ran).toEqual(['reload-plugins', 'prompt The command /reload-plugins, which you ran with the self-command tool, ran. Its output:\nReloaded: 12 plugins'])
  })

  test('a refused name runs nothing, and a command that fails is reported as not run', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    const refused = await $.tool.call({ tool: 'mcp__self-command__run', command: 'clear' })
    expect(refused.result).toBeUndefined()
    await $.turn.complete(mainEnd)
    await w.clock.settle()
    expect(w.ran).toEqual([])
    w.failing = 'sage-memory'
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'sage-memory', args: 'triage' })
    await $.turn.complete(mainEnd)
    await w.clock.settle()
    // The test engine reports a world hook that throws as a command no hook implements.
    expect(w.ran).toEqual(['prompt The command /sage-memory triage, which you ran with the self-command tool, did not run: no implementation for command.run'])
  })

  test('a report the engine drops is logged, and the next queued command still runs', async ($, on) => {
    const w = world(on)
    w.drop = 'a stop is pending'
    await $.session.start(start)
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'sage-memory', args: 'stats' })
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'reload-plugins' })
    await $.turn.complete(mainEnd)
    await w.clock.settle()
    expect(w.ran).toEqual(['sage-memory stats', 'reload-plugins'])
    expect(w.logs).toEqual(['the report was dropped: a stop is pending', 'the report was dropped: a stop is pending'])
  })

  // The engine refuses a command from a timer a tool.call hook set ("run it from a later event
  // (turn.complete)"), so queued commands run only after the main loop's turn ends, never a subagent's.
  test('a queued command runs at the main loop turn.complete, not at a subagent one', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    await $.turn.start({ text: 'devam et', turnId: 't1' })
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'reload-plugins' })
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'sage-memory', args: 'stats' })
    await w.clock.settle()
    expect(w.ran).toEqual([])
    const subagent: Record<string, unknown> = { ...mainEnd, turnId: 's1', agentId: 'a1' }
    await $.turn.complete(subagent as never)
    await w.clock.settle()
    expect(w.ran).toEqual([])
    await $.turn.complete(mainEnd)
    await w.clock.settle()
    expect(w.ran).toEqual([
      'reload-plugins',
      'prompt The command /reload-plugins, which you ran with the self-command tool, ran. Its output:\nReloaded: 12 plugins',
      'sage-memory stats',
      'prompt The command /sage-memory stats, which you ran with the self-command tool, ran. It handed back no text; anything it printed stands above this message.',
    ])
    await $.turn.complete(mainEnd)
    await w.clock.settle()
    expect(w.ran).toHaveLength(4)
  })

  test('a subagent is refused, because the command and its output belong to the main loop', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    const r = await $.tool.call({ tool: 'mcp__self-command__run', command: 'reload-plugins', agentId: 'a1' } as never)
    expect(r.deny).toContain('only the main conversation can run a command')
    await $.turn.complete(mainEnd)
    await settled(w)
    expect(w.ran).toEqual([])
  })

  test('a new conversation gets neither the commands nor the output the one before it asked for, and a compaction keeps both', async ($, on) => {
    const w = world(on)
    const begin = (source: 'clear' | 'resume' | 'fork' | 'compact') =>
      $.classic.SessionStart({ hook_event_name: 'SessionStart', source, session_id: 's2', transcript_path: '/t', cwd: '/repo' } as never)
    await $.session.start(start)
    for (const source of ['clear', 'resume', 'fork'] as const) {
      await $.tool.call({ tool: 'mcp__self-command__run', command: 'reload-plugins' })
      await begin(source)
      await $.turn.complete(mainEnd)
      await settled(w)
      expect(w.ran).toEqual([])
    }
    let release = (): void => undefined
    w.held = new Promise(resolve => (release = resolve))
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'sage-memory', args: 'triage' })
    await $.turn.complete(mainEnd)
    await w.clock.advance(0)
    await begin('clear')
    release()
    await settled(w)
    expect(w.ran).toEqual(['sage-memory triage'])
    expect(w.logs).toEqual(['/sage-memory triage ended after its conversation, so its output was not handed to the model'])
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'reload-plugins' })
    await begin('compact')
    await $.turn.complete(mainEnd)
    await settled(w)
    expect(w.ran.slice(1)).toEqual(['reload-plugins', 'prompt The command /reload-plugins, which you ran with the self-command tool, ran. Its output:\nReloaded: 12 plugins'])
  })

  test('a turn the person stops runs none of the commands it queued, and one line names them', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'reload-plugins' })
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'sage-memory', args: 'stats' })
    await $.turn.complete({ ...mainEnd, isAborted: true, reason: 'aborted' })
    await settled(w)
    expect(w.logs).toEqual(['not run, because the turn was stopped: /reload-plugins, /sage-memory stats'])
    // The model reads it once, with the first prompt that reaches it.
    const type = () => $.prompt.submit({ text: 'devam et', origin: { kind: 'composer' }, wait: false } as never)
    w.drop = 'refused'
    await type()
    w.drop = undefined
    await type()
    await type()
    expect(w.notes).toEqual(['[self-command] The person stopped the turn, so the commands it queued did not run and no output of them comes: /reload-plugins, /sage-memory stats'])
    await $.turn.complete({ ...mainEnd, turnId: 't2' })
    await settled(w)
    expect(w.ran).toEqual(['plain devam et', 'plain devam et'])
  })

  test('a command queued while another still runs waits for it, so their runs never overlap', async ($, on) => {
    const w = world(on)
    let release = (): void => undefined
    w.held = new Promise(resolve => (release = resolve))
    await $.session.start(start)
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'sage-memory', args: 'triage' })
    await $.turn.complete(mainEnd)
    await w.clock.advance(0)
    await $.tool.call({ tool: 'mcp__self-command__run', command: 'reload-plugins' })
    await $.turn.complete({ ...mainEnd, turnId: 't2' })
    await w.clock.advance(0)
    expect(w.ran).toEqual(['sage-memory triage'])
    release()
    await settled(w)
    expect(w.ran.filter(line => !line.startsWith('prompt'))).toEqual(['sage-memory triage', 'reload-plugins'])
  })
})
