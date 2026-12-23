import { describe, expect, mock, test, tier, type MockClock } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { parseArgs, pluginDir, probeOf, scriptArgv, TOOL_DESCRIPTION, USAGE } from '../hooks/probe'

tier('user')

const run = (args: string): CommandRunInput => ({
  command: 'probe-runner', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/**
 * `argv` holds each probe the mod ran; `exists` the manifests on disk; `tools` the declared tools;
 * `prompts` each prompt that entered, `person <text>` when sent as the person's own words, `plugin <text>`
 * with the plugin frame; `drop` makes the engine drop every prompt with that reason; `cut` fails the probe
 * the way the engine does at its time limit, and `gitFails` git; `during` runs while a probe runs.
 */
type World = { clock: MockClock; argv: string[][]; exists: Set<string>; tools: string[]; prompts: string[]; logs: string[]; drop?: string; cut?: string; gitFails?: string; during?: () => Promise<unknown> }

/** The session starts in a linked worktree at /tree/sub, and its shell has moved to /elsewhere. */
function answerRun(argv: readonly string[], cwd: string | undefined): { exitCode: number; stdout: string } {
  if (argv[0] === 'git') return cwd === '/tree/sub' ? { exitCode: 0, stdout: '/tree\n' } : { exitCode: 128, stdout: '' }
  return { exitCode: 0, stdout: '# probe report' }
}

function world(on: On): World {
  const w: World = { clock: mock.clock(on), argv: [], exists: new Set(['/tree/plugins/pin-note/.claude-plugin/plugin.json']), tools: [], prompts: [], logs: [] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('session.root', () => ({ value: '/tree/sub' }))
  on('session.cwd', () => ({ value: '/elsewhere' }))
  on('session.repo', () => ({ value: { root: '/repo', remote: null, internal: false, name: 'repo' } }))
  on('env.get', () => ({ value: '/Users/u' }))
  on('fs.exists', (_, e) => ({ value: w.exists.has(e.path) }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => { w.tools.push(e.name); return { value: { tool: `mcp__probe-runner__${e.name}` } } })
  on('process.run', async (_, e) => {
    if (e.argv[0] !== 'git') {
      w.argv.push([...e.argv])
      await w.during?.()
      if (w.cut !== undefined) return { deny: w.cut }
    } else if (w.gitFails !== undefined) return { deny: w.gitFails }
    return { value: { ...answerRun(e.argv, e.init?.cwd), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.submit', (_, e) => {
    if (w.drop !== undefined) return { drop: w.drop }
    const origin = e.origin as { kind?: string; name?: string; asUser?: boolean } | undefined
    const asUser = origin?.kind === 'plugin' && origin.name === 'probe-runner' && origin.asUser === true
    w.prompts.push(`${asUser ? 'person' : 'plugin'} ${e.text}`)
    return { text: e.text }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  return w
}

const start = { surface: null, isInteractive: true, cwd: '/tree/sub' } as const

describe('arguments', () => {
  test('the command reads the model, the plugin list and the steps joined by ;;', () => {
    expect(parseArgs('pin-note,sidebar /pin-note on ;; /pin-note X ;; not ne?')).toEqual({ plugins: ['pin-note', 'sidebar'], steps: ['/pin-note on', '/pin-note X', 'not ne?'], model: 'sonnet' })
    expect(parseArgs('--model opus pin-note merhaba')).toEqual({ plugins: ['pin-note'], steps: ['merhaba'], model: 'opus' })
    expect(parseArgs('pin-note')).toBe(USAGE)
    expect(parseArgs('--model')).toBe(USAGE)
  })

  test('a plugin is a name under plugins/ or a path', () => {
    expect(pluginDir('pin-note', '/repo', '/repo/sub', '/Users/u')).toBe('/repo/plugins/pin-note')
    expect(pluginDir('./x', '/repo', '/repo/sub', '/Users/u')).toBe('/repo/sub/./x')
    expect(pluginDir('~/m', '/repo', '/repo/sub', '/Users/u')).toBe('/Users/u/m')
    expect(pluginDir('/abs/m', '/repo', '/repo/sub', '/Users/u')).toBe('/abs/m')
  })

  test('the tool input needs plugins and steps', () => {
    expect(probeOf({ plugins: ['a'] })).toBe('steps is required: at least one prompt or slash command')
    expect(probeOf({ steps: ['a'] })).toBe('plugins is required: at least one plugin name or path')
    expect(probeOf({ plugins: ['a'], steps: ['b'], model: 'opus' })).toEqual({ plugins: ['a'], steps: ['b'], model: 'opus' })
  })

  test('the tool description says what the tool does and when the model calls it', () => {
    expect(TOOL_DESCRIPTION).toContain('Live-check plugins in a fresh Claude Code session')
    expect(TOOL_DESCRIPTION).toContain('Call it after you change a mod, before you report the work done')
  })

  test('the script gets each plugin directory and each step as its own argument', () => {
    expect(scriptArgv('/p/probe.py', { plugins: ['a'], steps: ['s 1', '--help'], model: 'sonnet' }, ['/r/a'])).toEqual(['python3', '/p/probe.py', '--model=sonnet', '--plugin-dir=/r/a', '--step=s 1', '--step=--help'])
  })
})

describe('probe-runner', () => {
  test('the tool is declared at the start and answers the script\'s report', async ($, on) => {
    const w = world(on)
    await $.session.start({ surface: null, isInteractive: true, cwd: '/tree/sub' })
    expect(w.tools).toEqual(['probe'])
    const r = await $.tool.call({ tool: 'mcp__probe-runner__probe', plugins: ['pin-note'], steps: ['/pin-note on'] })
    expect(r.result).toBe('# probe report')
    expect(w.argv[0]?.slice(2)).toEqual(['--model=sonnet', '--plugin-dir=/tree/plugins/pin-note', '--step=/pin-note on'])
  })

  test('a plugin with no manifest is refused before anything runs', async ($, on) => {
    const w = world(on)
    await $.session.start({ surface: null, isInteractive: true, cwd: '/tree/sub' })
    const r = await $.tool.call({ tool: 'mcp__probe-runner__probe', plugins: ['nope'], steps: ['x'] })
    expect(r.result).toBe('no plugin at /tree/plugins/nope: it has no .claude-plugin/plugin.json')
    expect(w.argv).toEqual([])
    expect((await $.command.run(run('nope'))).text).toBe(USAGE)
  })

  test('the command runs the probe in the background, and its report reaches the model as the plugin\'s message', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    await $.command.run(run('pin-note /pin-note on'))
    await w.clock.settle()
    expect(w.argv[0]?.slice(2)).toEqual(['--model=sonnet', '--plugin-dir=/tree/plugins/pin-note', '--step=/pin-note on'])
    expect(w.prompts).toEqual(['plugin # probe report'])
  })

  test('a report the engine drops is logged', async ($, on) => {
    const w = world(on)
    w.drop = 'a stop is pending'
    await $.session.start(start)
    await $.command.run(run('pin-note /pin-note on'))
    await w.clock.settle()
    expect(w.prompts).toEqual([])
    expect(w.logs).toEqual(['the report was dropped: a stop is pending'])
  })

  test('a probe the engine cuts off answers why, and does not fail the tool call', async ($, on) => {
    const w = world(on)
    w.cut = 'still running after 600000ms'
    await $.session.start(start)
    const r = await $.tool.call({ tool: 'mcp__probe-runner__probe', plugins: ['pin-note'], steps: ['/pin-note on'] })
    expect(r.result).toContain('the probe did not run: ')
    expect(r.result).toContain('still running after 600000ms')
  })

  test('a git that does not run is reported and does not stop a probe by path', async ($, on) => {
    const w = world(on)
    w.gitFails = 'still running after 10000ms'
    w.exists.add('/other/mod/.claude-plugin/plugin.json')
    await $.session.start(start)
    const r = await $.tool.call({ tool: 'mcp__probe-runner__probe', plugins: ['/other/mod'], steps: ['x'] })
    expect(r.result).toBe('# probe report')
    expect(w.logs.length).toBe(1)
    expect(w.logs[0]).toContain('git did not run, so a plugin name is looked up under /tree/sub: ')
    expect((await $.tool.call({ tool: 'mcp__probe-runner__probe', plugins: ['nope'], steps: ['x'] })).result).toBe('no plugin at /tree/sub/plugins/nope: it has no .claude-plugin/plugin.json')
  })

  test('a report whose conversation was left is not sent into the next one', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    w.during = () => $.classic.SessionStart({ hook_event_name: 'SessionStart', source: 'compact', session_id: 's1' } as never)
    await $.command.run(run('pin-note /pin-note on'))
    await w.clock.settle()
    expect(w.prompts).toEqual(['plugin # probe report'])
    w.during = () => $.classic.SessionStart({ hook_event_name: 'SessionStart', source: 'clear', session_id: 's2' } as never)
    await $.command.run(run('pin-note /pin-note on'))
    await w.clock.settle()
    expect(w.prompts).toEqual(['plugin # probe report'])
    expect(w.logs).toEqual(['the probe of pin-note ended after its conversation; the report was not sent'])
  })
})
