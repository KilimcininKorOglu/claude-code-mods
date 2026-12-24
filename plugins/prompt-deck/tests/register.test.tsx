import { describe, expect, mock, test, tier, type Engine, type MockClock } from 'claude-code/testing'
import type { CommandRunInput, On, PromptOrigin, PromptSubmitInput, RenderPropsOf } from 'claude-code'

tier('user')

const run = (args: string): CommandRunInput => ({
  command: 'prompt-deck', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const withImage = (text: string): PromptSubmitInput => ({ ...typed(text), attachments: [{ type: 'image', id: 'i1' }] as unknown as PromptSubmitInput['attachments'] })

const typed = (text: string, origin: PromptOrigin = { kind: 'composer' }): PromptSubmitInput => ({ text, wait: false, origin })

const BAND = { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0 }, view: {} } as unknown as RenderPropsOf['AbovePrompt']

/**
 * The prompts that reached the engine beneath the plugin, with their origin, the lines it logged, and
 * what it kept in the store. `drop` makes the engine drop a submitted prompt with that reason. `root` is
 * the directory the session started in, `cwd` the shell's directory, which a Bash `cd` moves; `top` makes
 * git answer by the directory it is asked from, as git does.
 */
type World = {
  entered: { text: string; origin?: PromptOrigin }[]
  logs: string[]
  store: Record<string, unknown>
  gitFails?: true
  drop?: string
  root: string
  cwd?: string
  top?: string
  clock: MockClock
}

/** `git rev-parse --show-toplevel` as git answers it in `dir`: `top` when `dir` lies in it, else exit 128. */
function topAnswer(top: string, dir: string) {
  return `${dir}/`.startsWith(`${top}/`)
    ? { exitCode: 0, stdout: `${top}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
    : { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository', isStdoutTruncated: false, isStderrTruncated: false }
}

function world(on: On, store: Record<string, unknown> = {}): World {
  const clock = mock.clock(on, { now: Date.parse('2026-09-19T10:00:00Z') })
  const w: World = { entered: [], logs: [], store, root: '/Users/u/app', clock }
  on('store.get', (_, e) => ({ value: w.store[e.key] }))
  on('store.set', (_, e) => { w.store[e.key] = e.value; return { value: undefined } })
  on('store.delete', (_, e) => { delete w.store[e.key]; return { value: undefined } })
  on('session.root', () => ({ value: w.root }))
  // The shell's directory, which a Bash `cd` moves; the mod must not take its project from it.
  on('session.cwd', () => ({ value: w.cwd ?? w.root }))
  on('process.run', (_, e) => {
    // A throwing world hook reaches the mod as a rejected call, as a missing git does.
    if (w.gitFails === true) throw new Error('git: command not found')
    const dir = (e as unknown as { init?: { cwd?: string } }).init?.cwd ?? w.cwd ?? w.root
    // Without `top`, git answers with the repository root, so the project is its last path part.
    if (w.top !== undefined) return { value: topAnswer(w.top, dir) }
    return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: `${w.root}\n`, stderr: '' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  // The engine draws nothing of its own in the band.
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{''}</Text>
  })
  on('prompt.submit', (_, e) => {
    w.entered.push({ text: e.text, origin: e.origin })
    return w.drop === undefined ? { text: e.text, origin: e.origin } : { drop: w.drop }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u/app' })
}

const band = ($: Engine, props = BAND) => $.ui.mount({ plugin: 'prompt-deck', surface: 'terminal', component: 'AbovePrompt', requestId: 'above-prompt', props })

describe('prompt-deck', () => {
  test('a prompt typed three times reaches the band, and its key sends it at once and counts the press', async ($, on) => {
    const w = world(on)
    await started($)
    for (let i = 0; i < 3; i++) await $.prompt.submit(typed(' commitle '))
    await $.prompt.submit(typed('commitle', { kind: 'task-notification' }))
    await $.prompt.submit(typed('/prompt-deck'))
    // A press sends no image, so a prompt that carried one is not learned.
    for (let i = 0; i < 4; i++) await $.prompt.submit(withImage('[Image #1] buna bak'))
    const ui = await band($)
    const button = await ui.find({ type: 'Button', key: 'deck:1' })
    expect(button?.props.label).toBe('commitle')
    expect(button?.props.hotkey).toBe('1')
    expect((await $.command.run(run('list'))).text).toBe('on · project app\n1. commitle (3)')
    await ui.press({ key: 'deck:1' })
    await w.clock.settle()
    // The press goes out as the person's own words, so the model reads it without the plugin frame.
    expect(w.entered.at(-1)).toEqual({ text: 'commitle', origin: { kind: 'plugin', name: 'prompt-deck', asUser: true } })
    expect((await $.command.run(run('list'))).text).toBe('on · project app\n1. commitle (4)')
  })

  test('a press sends inside its own dispatch, where the engine takes the person\'s consent', async ($, on) => {
    const w = world(on, { 'pins:/Users/u/app': ['commitle'] })
    await started($)
    // No timer runs here: the engine honours the consent only of a call made before the press returns.
    await (await band($)).press({ key: 'deck:1' })
    expect(w.entered.map(p => p.text)).toEqual(['commitle'])
    await w.clock.settle()
    expect(w.entered).toHaveLength(1)
  })

  test('the band yields to a survey, a running turn and an agent view', async ($, on) => {
    world(on)
    await started($)
    for (let i = 0; i < 3; i++) await $.prompt.submit(typed('devam et'))
    for (const [i, props] of [{ ...BAND, hasSurvey: true }, { ...BAND, isWorking: true }, { ...BAND, view: { agentId: 'a1' } }].entries()) {
      const ui = await $.ui.mount({ plugin: 'prompt-deck', surface: 'terminal', component: 'AbovePrompt', requestId: `band-${i}`, props })
      expect(await ui.find({ type: 'Button', key: 'deck:1' })).toBe(undefined)
    }
    expect(await (await band($)).find({ type: 'Button', key: 'deck:1' })).not.toBe(undefined)
  })

  test('the band wraps, so no button leaves the screen while its key still sends', async ($, on) => {
    world(on, { 'pins:/Users/u/app': ['a', 'b', 'c', 'd', 'e'] })
    await started($)
    const boxes = await (await band($, { ...BAND, bodyColumns: 35 })).findAll({ type: 'Box' })
    expect(boxes.map(b => b.props.flexWrap)).toContain('wrap')
  })

  test('remove, clear and off change what is counted and drawn', async ($, on) => {
    const w = world(on)
    await started($)
    for (let i = 0; i < 3; i++) await $.prompt.submit(typed('a'))
    for (let i = 0; i < 4; i++) await $.prompt.submit(typed('b'))
    expect((await $.command.run(run('remove 1'))).text).toBe('removed "b"; 1 prompt(s) left')
    const kept = structuredClone(w.store)
    for (const args of ['clear 1', 'off 1', 'on x', 'list a']) expect((await $.command.run(run(args))).text, args).toContain('expects nothing')
    expect((await $.command.run(run('remove 1 2'))).text).toBe('no prompt at 1 2; /prompt-deck list names the numbers')
    expect(w.store).toEqual(kept)
    expect((await $.command.run(run('remove 9'))).text).toBe('no prompt at 9; /prompt-deck list names the numbers')
    expect((await $.command.run(run('off'))).text).toBe('off: nothing is counted or drawn; the counts stay')
    await $.prompt.submit(typed('c'))
    expect(await (await band($)).find({ type: 'Button', key: 'deck:1' })).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · project app\n1. a (3)')
    expect((await $.command.run(run('clear'))).text).toBe('cleared: no prompt is pinned or counted')
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the band), list, add <text>, remove <n>, clear, on or off')
  })

  test('a prompt added by hand is pinned first on the band, whatever the counts say', async ($, on) => {
    const w = world(on)
    await started($)
    for (let i = 0; i < 4; i++) await $.prompt.submit(typed('devam et'))
    const long = 'raporu hazırla ve her bölümünü ayrı ayrı gözden geçir, sonra bana tek bir özet olarak ver'
    expect((await $.command.run(run(`add ${long}`))).text).toBe('pinned at 1 of 5')
    expect((await $.command.run(run(`add ${long}`))).text).toBe('that prompt is already pinned')
    expect((await $.command.run(run('add /clear'))).text).toBe('add expects one line of text without control characters that does not start with /')
    const ui = await band($)
    expect((await ui.find({ type: 'Button', key: 'deck:1' }))?.props.label).toBe('raporu hazırla ve her bölümünü ayrı ayrı göz…')
    expect((await ui.find({ type: 'Button', key: 'deck:2' }))?.props.label).toBe('devam et')
    expect((await $.command.run(run('list'))).text).toBe(`on · project app\n1. ${long} (pinned)\n2. devam et (4)`)
    await ui.press({ key: 'deck:1' })
    await w.clock.settle()
    expect(w.entered.at(-1)?.text).toBe(long)
    expect((await $.command.run(run('remove 1'))).text).toBe(`removed "${long}"; 1 prompt(s) left`)
    expect(w.store['pins:/Users/u/app']).toEqual([])
  })

  test('a git that does not run names the project after the session directory', async ($, on) => {
    const w = world(on)
    w.gitFails = true
    await started($)
    for (let i = 0; i < 3; i++) await $.prompt.submit(typed('devam et'))
    expect((await $.command.run(run('list'))).text).toBe('on · project app\n1. devam et (3)')
    expect(w.store['counts:/Users/u/app']).not.toBe(undefined)
  })

  test('a reload after a cd keeps the deck of the project the session started in', async ($, on) => {
    const w = world(on, { 'counts:/Users/u/app': { 'devam et': { n: 4, last: 5 } } })
    const nested = '/Users/u/app/vendor/lib'
    w.cwd = nested
    // A reload runs the session start again at the shell's directory: once a nested repository, once a
    // folder outside any.
    for (const top of [nested, '/Users/other']) {
      w.top = top
      await $.session.start({ surface: null, isInteractive: true, cwd: nested })
      expect((await $.command.run(run('list'))).text, top).toBe('on · project app\n1. devam et (4)')
    }
    // Once more where git does not run at all.
    w.gitFails = true
    await $.session.start({ surface: null, isInteractive: true, cwd: nested })
    expect((await $.command.run(run('list'))).text, 'no git').toBe('on · project app\n1. devam et (4)')
    await $.prompt.submit(typed('başka'))
    expect(Object.keys(w.store).filter(k => k.startsWith('counts:'))).toEqual(['counts:/Users/u/app'])
  })

  test('each checkout keeps its own deck by its full path, also two checkouts of the same name', async ($, on) => {
    const w = world(on, { 'counts:/Users/u/app': { 'devam et': { n: 4, last: 5 } }, 'pins:/Users/u/app': ['commitle'] })
    await started($)
    expect((await $.command.run(run('list'))).text).toBe('on · project app\n1. commitle (pinned)\n2. devam et (4)')
    // Another checkout of the same name starts its own deck, and the first keeps its own.
    w.root = '/Users/u/other/app'
    await $.session.start({ surface: null, isInteractive: true, cwd: w.root })
    expect((await $.command.run(run('list'))).text).toContain('no prompt counted yet')
    for (let i = 0; i < 3; i++) await $.prompt.submit(typed('başka'))
    expect(w.store['counts:/Users/u/app']).toEqual({ 'devam et': { n: 4, last: 5 } })
    expect(w.store['counts:/Users/u/other/app']).toEqual({ başka: { n: 3, last: expect.any(Number) } })
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    for (let i = 0; i < 3; i++) await $.prompt.submit(typed('devam et'))
    const ui = await band($)
    expect(await ui.find({ type: 'Button', key: 'deck:1' })).not.toBe(undefined)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.enabled = false
    // A press on the band drawn before sends the prompt, counts nothing, and the band goes.
    await ui.press({ key: 'deck:1' })
    await w.clock.settle()
    expect(w.entered.at(-1)?.text).toBe('devam et')
    expect(await ui.find({ type: 'Button', key: 'deck:1' })).toBe(undefined)
    expect((w.store['counts:/Users/u/app'] as Record<string, { n: number }>)['devam et']?.n).toBe(3)
    // Another window turns the mod on and pins a prompt: this window's next prompt reads both.
    w.store.enabled = true
    w.store['pins:/Users/u/app'] = ['commitle']
    await $.prompt.submit(typed('başka bir şey'))
    expect((await ui.find({ type: 'Button', key: 'deck:1' }))?.props.label).toBe('commitle')
    expect((await $.command.run(run('list'))).text).toBe('on · project app\n1. commitle (pinned)\n2. devam et (3)\n3. başka bir şey (1)')
  })

  test('a prompt that reads as a command chain goes out as written, and a dropped prompt is logged', async ($, on) => {
    const w = world(on)
    await started($)
    const chain = 'testleri çalıştır && /commit'
    expect((await $.command.run(run(`add ${chain}`))).text).toBe('pinned at 1 of 5')
    expect((await $.command.run(run('add devam et'))).text).toBe('pinned at 2 of 5')
    const ui = await band($)
    await ui.press({ key: 'deck:1' })
    await w.clock.settle()
    // A submitted prompt is never a command's arguments, so slash-chain reads no chain in it.
    expect(w.entered.at(-1)).toEqual({ text: chain, origin: { kind: 'plugin', name: 'prompt-deck', asUser: true } })
    w.drop = 'a stop is pending'
    await ui.press({ key: 'deck:2' })
    await w.clock.settle()
    expect(w.entered.at(-1)?.text).toBe('devam et')
    expect(w.logs.at(-1)).toBe('the prompt was dropped: a stop is pending')
  })

  test('a command from a plugin or an automation changes nothing; the person owns it', async ($, on) => {
    const w = world(on, { 'pins:/Users/u/app': ['keep'] })
    await started($)
    const from = (origin: PromptOrigin) => (args: string): CommandRunInput => ({ command: 'prompt-deck', args, origin, presentation: { isFullscreen: false, columns: 80 } })
    const others = [{ kind: 'plugin', name: 'self-command' }, { kind: 'plugin', name: 'x', asUser: true }, { kind: 'sdk' }, { kind: 'scheduled-trigger' }] as PromptOrigin[]
    // Nobody else can read, pin, toggle or clear the deck: the store stays as it was.
    for (const origin of others) {
      for (const args of ['', 'list', 'add injected', 'remove 1', 'off', 'clear']) {
        expect((await $.command.run(from(origin)(args))).text, `${origin.kind} ${args}`).toBe('this runs only from your own prompt, not from a plugin or an automation')
      }
    }
    expect(w.store['pins:/Users/u/app']).toEqual(['keep'])
    expect(w.store.enabled).toBe(undefined)
    // The person's own hand, at the terminal or from Remote Control, still works.
    expect((await $.command.run(run('add mine'))).text).toBe('pinned at 2 of 5')
    expect((await $.command.run(from({ kind: 'bridge' })('add phone'))).text).toBe('pinned at 3 of 5')
    expect(w.store['pins:/Users/u/app']).toEqual(['keep', 'mine', 'phone'])
  })

  test('a failing count drops neither a pressed nor a typed prompt', async ($, on) => {
    const store: Record<string, unknown> = { 'pins:/Users/u/app': ['devam et'] }
    const failSet = ((ev: string, ...rest: unknown[]) => ev === 'store.set'
      ? (on as unknown as (e: string, h: unknown) => unknown)('store.set', (_: unknown, e: { key: string; value: unknown }) => {
        if (e.key.startsWith('counts:')) throw new Error('disk full')
        store[e.key] = e.value
        return { value: undefined }
      })
      : (on as unknown as (...a: unknown[]) => unknown)(ev, ...rest)) as unknown as On
    const w = world(failSet, store)
    await started($)
    const ui = await band($)
    await ui.press({ key: 'deck:1' })
    await w.clock.settle()
    // The press still reaches the engine; the count failure is reported, never swallowed.
    expect(w.entered.at(-1)?.text).toBe('devam et')
    expect(w.logs.some(l => l.includes('not counted'))).toBe(true)
    // A typed prompt goes out too: the engine passes over the hook that failed and reports it itself.
    await $.prompt.submit(typed('commitle'))
    expect(w.entered.at(-1)).toEqual({ text: 'commitle', origin: { kind: 'composer' } })
  })

  test('a cross-window off clears the open band at the next read command', async ($, on) => {
    const w = world(on)
    await started($)
    for (let i = 0; i < 3; i++) await $.prompt.submit(typed('devam et'))
    const ui = await band($)
    expect(await ui.find({ type: 'Button', key: 'deck:1' })).not.toBe(undefined)
    // Another window turned the mod off; this window only runs a read command, which counts nothing.
    w.store.enabled = false
    await $.command.run(run('list'))
    expect(await ui.find({ type: 'Button', key: 'deck:1' })).toBe(undefined)
  })

  test('a malformed stored deck does not crash the band', async ($, on) => {
    // A corrupt store (hand-edited or from a bad version): pins is not an array, counts is not an object.
    const w = world(on, { 'pins:/Users/u/app': 7, 'counts:/Users/u/app': [] })
    await started($)
    const ui = await band($)
    expect(await ui.find({ type: 'Button', key: 'deck:1' })).toBe(undefined)
    // The person can still pin, which writes a well-formed value over the corrupt one.
    expect((await $.command.run(run('add fresh'))).text).toBe('pinned at 1 of 5')
    expect(w.store['pins:/Users/u/app']).toEqual(['fresh'])
  })

  test('a git that cannot run is reported, while a clean no-repo and off stay silent', async ($, on) => {
    const w = world(on)
    // Off plus a git that cannot run: the mod writes nothing (rule 1).
    w.store.enabled = false
    w.gitFails = true
    await started($)
    expect(w.logs).toEqual([])
    // Turned on, the guessed root is reported once; a reload with git still broken does not repeat it.
    w.store.enabled = true
    await $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u/app' })
    await $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u/app' })
    const reported = w.logs.filter(l => l.includes('project root'))
    expect(reported).toHaveLength(1)
    // Rule 11: the engine prints the mod name in front, so the line itself must not repeat it.
    expect(reported[0]).not.toContain('prompt-deck')
    // A clean "not a git repository" (git exits non-zero) is the fallback, not a failure: no line.
    w.logs.length = 0
    w.gitFails = undefined
    w.top = '/Users/elsewhere'
    await $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u/app' })
    expect(w.logs).toEqual([])
  })
})
