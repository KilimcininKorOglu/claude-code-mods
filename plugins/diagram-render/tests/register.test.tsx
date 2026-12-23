import { describe, expect, mock, test, tier, type Engine, type MockClock } from 'claude-code/testing'
import type { CommandRunInput, On, RenderPropsOf, TurnCompleteInput } from 'claude-code'

tier('user')

const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]

/** The head of a PNG, as far as the engine reads one: signature and the whole IHDR chunk. */
const pngHead = (width: number, height: number): string =>
  btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), ...[...'IHDR'].map(c => c.charCodeAt(0)), ...u32(width), ...u32(height), 8, 6, 0, 0, 0, ...u32(0)))

const run = (args: string): CommandRunInput => ({
  command: 'diagram-render', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const GOOD = '```mermaid\ngraph TD\n  A-->B\n```'
const OTHER = '```mermaid\ngraph TD\n  C-->D\n```'
const BAD = '```mermaid\ngraph TD\n  A-->\n```'

const turn = (answer: string): TurnCompleteInput => ({ answer, durationMs: 10, isAborted: false, turnId: 't1', reason: 'answer' })

/**
 * The commands run and the directory each ran in, the files written, the lines logged; `mmdc` is what a run
 * meets: `slow` is one the engine cut at its time limit; `store` is the store every window shares, which a
 * test writes as another window.
 */
type World = { argv: string[]; cwds: (string | undefined)[]; written: Map<string, string>; logs: string[]; mmdc: 'found' | keyof typeof NOT_RUN; browser?: 'none'; isHuge?: boolean; onRun?: (argv: readonly string[]) => Promise<void>; clock: MockClock; store: Map<string, unknown> }

/** The engine's words for a run that did not happen. */
const NOT_RUN = {
  missing: 'failed to start: ENOENT: Executable not found in $PATH: "mmdc"',
  slow: 'aborted: still running after 20000ms',
  'no directory': "failed to start: ENOENT: no such file or directory, posix_spawn 'mmdc'",
}

/** What mmdc prints for a render that fails, or nothing: no browser, or a block that ends in an open arrow. */
function renderError(w: World, input: string): string {
  if (w.browser === 'none') return '\nError: Could not find chrome-headless-shell (ver. 158.0.8127.88). This can occur if either\n 1. you did not perform an installation'
  return (w.written.get(input) ?? '').trimEnd().endsWith('-->') ? 'Error: Parse error on line 2:' : ''
}

function world(on: On): World {
  const w: World = { argv: [], cwds: [], written: new Map(), logs: [], mmdc: 'found', clock: mock.clock(on, { now: 0 }), store: new Map() }
  on('store.get', (_, e) => ({ value: w.store.get(e.key) }))
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('env.get', () => ({ value: '/tmp/t' }))
  on('fs.write', (_, e) => { w.written.set(e.path, e.text); return { value: undefined } })
  // The engine reads at most 4 MiB at once and refuses a larger file that is read without a length.
  on('fs.read', (_, e) => (w.isHuge === true && e.length === undefined ? { deny: 'the file is over 4 MiB' } : { value: { base64: pngHead(800, 400) } }) as never)
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('process.run', async (_, e) => {
    w.argv.push(e.argv.join(' '))
    w.cwds.push(e.init?.cwd)
    await w.onRun?.(e.argv)
    if (w.mmdc !== 'found') return { deny: NOT_RUN[w.mmdc] }
    const stderr = e.argv.includes('-i') ? renderError(w, e.argv[2] ?? '') : ''
    return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: stderr === '' ? 0 : 1, stdout: '', stderr } }
  })
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u/app' })
}

const reply = ($: Engine, id: string, text: string) =>
  $.ui.mount({ plugin: 'diagram-render', surface: 'terminal', component: 'AssistantMessage', requestId: id, props: { text, isFirstOfReply: true } as RenderPropsOf['AssistantMessage'] })

describe('diagram-render', () => {
  test('a mermaid block renders after the turn and draws under its reply', async ($, on) => {
    const w = world(on)
    await started($)
    await $.turn.complete(turn(`Here:\n\n${GOOD}`))
    await w.clock.settle()
    expect(w.argv[0]).toBe('mmdc --version')
    expect(w.argv[1]).toMatch(/^mmdc -i \/tmp\/t\/diagram-render\/[0-9a-f]{8}\.mmd -o \/tmp\/t\/diagram-render\/[0-9a-f]{8}\.png -b transparent -t dark -q -p \/.+\/hooks\/puppeteer\.json$/)
    const image = await (await reply($, 'm1', `Here:\n\n${GOOD}`)).find({ type: 'Image' })
    expect(image?.props.columns).toBe(80)
    expect(image?.props.rows).toBe(20)
    expect(image?.props.alt).toBe('mermaid diagram 1')
    // The bytes, not the file's name: across ssh, in tmux and in iTerm2 the terminal cannot open the file.
    expect(image?.props.source).toEqual({ png: pngHead(800, 400) })
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect(w.argv).toHaveLength(2)
  })

  test('mmdc never runs in the project directory, where a repository file could steer puppeteer', async ($, on) => {
    const w = world(on)
    await started($)
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect(w.cwds).toHaveLength(2)
    // An absent cwd means the session's directory, the project.
    for (const cwd of w.cwds) expect(cwd ?? '/Users/u/app').not.toMatch(/^\/Users\/u\/app/)
  })

  test('a block mmdc refuses is logged once and stays text',async ($, on) => {
    const w = world(on)
    await started($)
    await $.turn.complete(turn(BAD))
    await w.clock.settle()
    await $.turn.complete(turn(BAD))
    await w.clock.settle()
    expect(w.logs).toEqual(['a diagram was not rendered: Error: Parse error on line 2:'])
    expect(await (await reply($, 'm2', BAD)).find({ type: 'Image' })).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('on; mmdc found; 0 rendered, 1 failed this session')
  })

  test('a picture is numbered by its block, also after a block that did not render', async ($, on) => {
    const w = world(on)
    await started($)
    await $.turn.complete(turn(`${BAD}\n\n${GOOD}`))
    await w.clock.settle()
    const image = await (await reply($, 'm6', `${BAD}\n\n${GOOD}`)).find({ type: 'Image' })
    expect(image?.props.alt).toBe('mermaid diagram 2')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect(w.argv).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off; mmdc not checked yet; 0 rendered, 0 failed this session')
    w.store.set('enabled', true)
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect(w.argv).toHaveLength(2)
    const shown = await reply($, 'm3', GOOD)
    expect(await shown.find({ type: 'Image' })).not.toBe(undefined)
    // A render reads the setting the last turn's end read: the off applies there, and the reply drawn
    // before it is drawn again without its picture.
    w.store.set('enabled', false)
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect(w.argv).toHaveLength(2)
    expect(await shown.find({ type: 'Image' })).toBe(undefined)
    expect(await (await reply($, 'm4', GOOD)).find({ type: 'Image' })).toBe(undefined)
  })

  test('without mmdc it says once how to install it, and off renders nothing', async ($, on) => {
    const w = world(on)
    w.mmdc = 'missing'
    await started($)
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect(w.logs).toEqual(['mmdc is not installed, so mermaid blocks stay text: npm i -g @mermaid-js/mermaid-cli'])
    expect(w.argv).toEqual(['mmdc --version'])
    // The person installs it and says so with `on`, without a restart.
    w.mmdc = 'found'
    await $.command.run(run('on'))
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect((await $.command.run(run(''))).text).toBe('on; mmdc found; 1 rendered, 0 failed this session')
    expect((await $.command.run(run('off'))).text).toBe('off: mermaid blocks stay text')
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on or off')
  })

  test('an mmdc without a browser is told once with the fix, not once per diagram', async ($, on) => {
    const w = world(on)
    w.browser = 'none'
    await started($)
    await $.turn.complete(turn(`${GOOD}\n\n${OTHER}`))
    await w.clock.settle()
    await $.turn.complete(turn(OTHER))
    await w.clock.settle()
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toContain('PUPPETEER_EXECUTABLE_PATH')
    expect(w.argv.filter(a => a.includes(' -i '))).toHaveLength(1)
    // The blocks themselves are not at fault.
    expect((await $.command.run(run(''))).text).toBe('on; mmdc without a browser; 0 rendered, 0 failed this session')
  })

  test('off while a diagram renders stops the rest, and nothing is written', async ($, on) => {
    const w = world(on)
    await started($)
    w.onRun = async argv => {
      if (argv.includes('-i')) await $.command.run(run('off'))
    }
    await $.turn.complete(turn(`${BAD}\n\n${GOOD}\n\n${OTHER}`))
    await w.clock.settle()
    expect(w.argv.filter(a => a.includes(' -i '))).toHaveLength(1)
    expect(w.logs).toEqual([])
    // What was waiting did not survive the off.
    w.onRun = undefined
    await $.command.run(run('on'))
    await $.turn.complete(turn('no diagram here'))
    await w.clock.settle()
    expect((await $.command.run(run(''))).text).toBe('on; mmdc found; 0 rendered, 0 failed this session')
  })

  test('a picture file over the size the engine reads at once is still drawn', async ($, on) => {
    const w = world(on)
    w.isHuge = true
    await started($)
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect(w.logs).toEqual([])
    expect(await (await reply($, 'm7', GOOD)).find({ type: 'Image' })).not.toBe(undefined)
  })

  test('a mod directory that is gone is not called a missing mmdc', async ($, on) => {
    const w = world(on)
    w.mmdc = 'no directory'
    await started($)
    await $.turn.complete(turn(GOOD))
    await w.clock.settle()
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toContain('no such file or directory')
    expect(w.logs[0]).not.toContain('not installed')
  })

  test('an mmdc cut at its time limit is not called missing, and the diagram comes at the next turn end', async ($, on) => {
    const w = world(on)
    w.mmdc = 'slow'
    await started($)
    for (let i = 0; i < 2; i++) {
      await $.turn.complete(turn(GOOD))
      await w.clock.settle()
    }
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toContain('still running after 20000ms')
    expect(w.logs[0]).not.toContain('not installed')
    w.mmdc = 'found'
    await $.turn.complete(turn('no diagram here'))
    await w.clock.settle()
    expect(await (await reply($, 'm5', GOOD)).find({ type: 'Image' })).not.toBe(undefined)
  })
})
