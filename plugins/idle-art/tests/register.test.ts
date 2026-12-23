import { describe, expect, mock, test, tier, type Engine, type MockClock } from 'claude-code/testing'
import type { CommandRunInput, On, TurnCompleteInput } from 'claude-code'
import { BIG_GIF, TWO_FRAMES } from './fixtures'

tier('user')

const T0 = Date.parse('2026-09-26T12:00:00Z')

/**
 * The world: the store, the clock, the files by path (base64), whether the store refuses a write as full (every
 * one, or those of the named keys), whether it refuses a read, how many store reads the mod made, the lines the
 * mod wrote and the commands it registered, and what another window does while a GIF is read.
 */
type World = {
  store: Record<string, unknown>
  clock: MockClock
  files: Map<string, string>
  sizes: Map<string, number>
  full: boolean | string[]
  broken: boolean
  reads: number
  lines: string[]
  commands: string[]
  duringRead?: () => void
}

/** The bytes of a small base64 text, and back, to change single bytes of a fixture. */
const bytesIn = (b64: string): number[] => [...atob(b64)].map(c => c.charCodeAt(0))
const base64Of = (bytes: number[]): string => btoa(bytes.map(b => String.fromCharCode(b)).join(''))

/** Full blocks of image data in which every three-bit code is 4, the clear code of the smallest code size: 680 a block. */
const clearCodes = (blocks: number): number[] => Array.from({ length: blocks }, () => [255, ...Array.from({ length: 85 }, () => [0x24, 0x49, 0x92]).flat()]).flat()

/** A clip of one frame, two cells wide, as another window's import leaves it in the store. */
const WINK = { width: 2, height: 1, delays: [100], frames: [[[['ab', '#ffffff']]]] }

function world(on: On, store: Record<string, unknown> = {}): World {
  const w: World = { store: { ...store }, clock: mock.clock(on, { now: T0 }), files: new Map(), sizes: new Map(), full: false, broken: false, reads: 0, lines: [], commands: [] }
  mock.env(on, { HOME: '/Users/u' })
  on('ui.log', (_, e) => { w.lines.push(e.text); return { value: undefined } })
  on('store.get', (_, e) => {
    w.reads += 1
    if (w.broken) throw new Error('the store cannot be read')
    return { value: w.store[e.key] }
  })
  on('store.set', (_, e) => {
    if (w.full === true || (Array.isArray(w.full) && w.full.includes(e.key))) throw new Error('the store is over 4 MiB')
    w.store[e.key] = e.value
    return { value: undefined }
  })
  on('store.delete', (_, e) => { delete w.store[e.key]; return { value: undefined } })
  on('session.cwd', () => ({ value: '/work' }))
  on('fs.exists', (_, e) => ({ value: w.files.has(e.path) }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: w.sizes.get(e.path) ?? Math.floor(((w.files.get(e.path) ?? '').replace(/=+$/, '').length * 3) / 4), mtimeMs: 1, isLink: false } }))
  // `base64 -i <path>`: the file's base64 in lines of 76, streamed in pieces of 64 KiB.
  on('process.spawn', async function* (_, e) {
    if (e.argv[0] !== 'base64' || e.argv[1] !== '-i') throw new Error(`unexpected ${e.argv.join(' ')}`)
    const text = w.files.get(e.argv[2] ?? '')
    if (text === undefined) {
      yield { stream: 'stderr' as const, text: `base64: ${e.argv[2]}: No such file or directory\n` }
      return { value: { code: 1, signal: null } }
    }
    const out = `${text.match(/.{1,76}/g)?.join('\n') ?? ''}\n`
    for (let i = 0; i < out.length; i += 65_536) yield { stream: 'stdout' as const, text: out.slice(i, i + 65_536) }
    return { value: { code: 0, signal: null } }
  })
  on('fs.read', (_, e) => {
    w.duringRead?.()
    return { value: { base64: w.files.get(e.path) ?? '' } } as never
  })
  on('command.register', (_, e) => { w.commands.push(e.name); return { value: { command: e.name } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // The engine's own band: an empty box.
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => $.ui.resolve(e).Box({}))
  return w
}

const run = (args: string): CommandRunInput => ({ command: 'idle-art', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

const BAND_PROPS = { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 20, bodyColumns: 120, scroll: { offset: 0, bodyRows: 20 }, view: {} }

type Band = { isWorking?: boolean; hasSurvey?: boolean; maxRows?: number; surface?: 'terminal' | 'desktop' }

async function band($: Engine, b: Band = {}): Promise<string> {
  const tree = await $.ui.render({
    surface: b.surface ?? 'terminal',
    component: 'AbovePrompt',
    requestId: 'band',
    props: { hasSurvey: b.hasSurvey ?? false, isCollapsed: false, isWorking: b.isWorking ?? true, maxRows: b.maxRows ?? 20, bodyColumns: 120, scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  return JSON.stringify(tree ?? null)
}

const start = { surface: 'terminal' as const, isInteractive: true, cwd: '/work' }

describe('register', () => {
  test('draws the scene only once the delay has passed in a working turn, over the band\'s whole width', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    expect(await band($)).not.toContain('scene.tsx')
    await w.clock.advance(3000)
    const drawn = await band($)
    expect(drawn).toContain('"module":"hooks/scene.tsx"')
    // The band is 120 columns wide, and the scene takes all of them.
    expect(drawn).toContain('"width":120')
    expect(drawn).toContain('"height":8')
  })

  test('an idle band ends the turn, so the next turn waits for its own delay', async ($, on) => {
    const w = world(on, { delay: 0 })
    await $.session.start(start)
    expect(await band($)).toContain('"module":"hooks/scene.tsx"')
    expect(await band($, { isWorking: false })).not.toContain('scene.tsx')
    await $.command.run(run('delay 5'))
    expect(await band($)).not.toContain('scene.tsx')
    await w.clock.advance(5000)
    expect(await band($)).toContain('"module":"hooks/scene.tsx"')
  })

  test('draws nothing while off, under a survey, on another surface or in a band too short for a picture', async ($, on) => {
    world(on, { delay: 0 })
    await $.session.start(start)
    expect(await band($, { hasSurvey: true })).not.toContain('scene.tsx')
    expect(await band($, { surface: 'desktop' })).not.toContain('scene.tsx')
    expect(await band($, { maxRows: 2 })).not.toContain('scene.tsx')
    await $.command.run(run('off'))
    expect(await band($)).not.toContain('scene.tsx')
  })

  test('a chosen style is the one drawn at every turn', async ($, on) => {
    world(on, { delay: 0, style: 'fire' })
    await $.session.start(start)
    for (let i = 0; i < 3; i++) {
      expect(await band($)).toContain('"style":"fire"')
      await band($, { isWorking: false })
    }
  })

  test('random never draws the same style two turns in a row', async ($, on) => {
    world(on, { delay: 0 })
    await $.session.start(start)
    let last = ''
    for (let i = 0; i < 12; i++) {
      const style = /"style":"(\w+)"/.exec(await band($))?.[1] ?? ''
      expect(style).not.toBe(last)
      last = style
      await band($, { isWorking: false })
    }
  })

  test('a new main-loop turn takes a new style though the band was never drawn idle in between, and a subagent turn does not', async ($, on) => {
    world(on, { delay: 0 })
    on('turn.complete', (_, e) => ({ text: e.answer }))
    await $.session.start(start)
    const styleNow = async (): Promise<string> => /"style":"(\w+)"/.exec(await band($))?.[1] ?? ''
    const done = (agentId?: string): TurnCompleteInput => ({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', agentId })
    let last = await styleNow()
    await $.turn.complete(done('agent-1'))
    expect(await styleNow()).toBe(last)
    for (let i = 0; i < 8; i++) {
      await $.turn.complete(done())
      const style = await styleNow()
      expect(style).not.toBe(last)
      last = style
    }
  })

  test('under random a scene gives way to another after 20 seconds in the same turn; a chosen one stays', async ($, on) => {
    const w = world(on, { delay: 0 })
    await $.session.start(start)
    const ui = await $.ui.mount({ plugin: 'idle-art', surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS })
    const styleNow = async (): Promise<string> => /"style":"([\w-]+)"/.exec(await band($))?.[1] ?? ''
    const first = await styleNow()
    await ui.advance(19_900)
    expect(await styleNow()).toBe(first)
    await ui.advance(200)
    // The cat gives way only once it has walked out, at the end of its round.
    for (let ms = 0; first === 'cat' && ms < 60_000 && (await styleNow()) === first; ms += 500) await ui.advance(500)
    const second = await styleNow()
    expect(second).not.toBe(first)
    // A message naming a scene no longer showing, as a late or repeated post, changes nothing.
    await ui.post({ next: `${first}:0` }, { in: 'idle-art' })
    expect(await styleNow()).toBe(second)
    await ui.unmount()
    await $.command.run(run('fire'))
    const fixed = await $.ui.mount({ plugin: 'idle-art', surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS })
    await fixed.advance(60_000)
    expect(await styleNow()).toBe('fire')
    expect(w.store.style).toBe('fire')
  })

  test('a GIF imported under a name is kept in the store, drawn by name and by random, listed, and removed', async ($, on) => {
    const w = world(on, { delay: 0 })
    w.files.set('/work/gifs/Two Frames.gif', TWO_FRAMES)
    await $.session.start(start)
    expect((await $.command.run(run('import gifs/Two Frames.gif Blink'))).text).toBe('saved blink: 2 frames, 32×8 cells. Use it with /idle-art blink; random draws it too.')
    expect(w.store.clips).toEqual(['blink'])
    expect(w.store['clip:blink']).toMatchObject({ width: 32, height: 8, delays: [200, 300] })
    expect((await $.command.run(run('blink'))).text).toBe('on · style blink · shows 0s into a turn')
    const drawn = await band($)
    expect(drawn).toContain('"style":"blink"')
    expect(drawn).toContain('"clip":{')
    expect((await $.command.run(run('list'))).text).toBe('built in: matrix, fire, aquarium, cat\nsaved clips: blink (2 frames, 32×8)')
    expect((await $.command.run(run('remove blink'))).text).toBe('removed blink; the style is random again')
    expect(w.store.clips).toEqual([])
    expect(w.store['clip:blink']).toBeUndefined()
    expect(w.store.style).toBe('random')
    expect((await $.command.run(run('blink'))).text).toContain('unknown scene: blink')
  })

  test('a saved clip survives a new session, and random draws it among the scenes', async ($, on) => {
    const w = world(on, { delay: 0 })
    on('turn.complete', (_, e) => ({ text: e.answer }))
    w.files.set('/Users/u/blink.gif', TWO_FRAMES)
    await $.session.start(start)
    await $.command.run(run('import ~/blink.gif blink'))
    await $.session.start(start)
    const seen = new Set<string>()
    for (let i = 0; i < 40; i++) {
      seen.add(/"style":"([\w-]+)"/.exec(await band($))?.[1] ?? '')
      await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
    }
    expect(seen.has('blink')).toBe(true)
  })

  test('a GIF over the 4 MiB read limit is read through base64, and one over 32 MiB is refused', async ($, on) => {
    const w = world(on)
    // The two frames with 4.5 MiB of comment blocks before the trailer: a real GIF over the read limit.
    w.files.set('/work/big.gif', BIG_GIF)
    await $.session.start(start)
    expect((await $.command.run(run('import big.gif big'))).text).toBe('saved big: 2 frames, 32×8 cells. Use it with /idle-art big; random draws it too.')
    // A stat that disagrees with what base64 decodes to is caught, not drawn from.
    w.files.set('/work/cut.gif', BIG_GIF)
    w.sizes.set('/work/cut.gif', 5 * 1024 * 1024)
    expect((await $.command.run(run('import cut.gif cut'))).text).toMatch(/^cannot import cut\.gif: base64 gave \d+ bytes of 5242880$/)
    w.files.set('/work/huge.gif', TWO_FRAMES)
    w.sizes.set('/work/huge.gif', 33 * 1024 * 1024)
    expect((await $.command.run(run('import huge.gif huge'))).text).toBe('cannot import huge.gif: /work/huge.gif is 33 MiB, over the 32 MiB limit')
  })

  test('an import that cannot read the GIF or cannot store it names the reason and keeps nothing', async ($, on) => {
    const w = world(on)
    w.files.set('/work/not.gif', 'UE5HLi4uLg==')
    w.files.set('/work/ok.gif', TWO_FRAMES)
    await $.session.start(start)
    expect((await $.command.run(run('import missing.gif a'))).text).toBe('cannot import missing.gif: /work/missing.gif does not exist')
    expect((await $.command.run(run('import not.gif a'))).text).toBe('cannot import not.gif: the file is not a GIF')
    w.full = true
    // The test engine reports a world hook's throw as `no implementation`; the engine's own words differ.
    expect((await $.command.run(run('import ok.gif a'))).text).toMatch(/^cannot save a: .+ The store holds 4 MiB in all; \/idle-art remove <name> frees room\.$/)
    expect(w.store.clips).toBeUndefined()
    expect((await $.command.run(run('list'))).text).toContain('saved clips: none')
  })

  test('a GIF without its trailer imports, a huge screen costs nothing, and a huge image is refused', async ($, on) => {
    const w = world(on)
    const gif = bytesIn(TWO_FRAMES)
    // ImageMagick and ffmpeg read both frames of a GIF whose last byte, the trailer, is missing.
    w.files.set('/work/no-trailer.gif', base64Of(gif.slice(0, -1)))
    // The logical screen's width and height stand in bytes 6 to 9: 65,535 by 65,535, which is 17 GB of pixels.
    w.files.set('/work/screen.gif', base64Of(gif.map((b, i) => (i >= 6 && i < 10 ? 255 : b))))
    // An image's place and size follow its 0x2c: the first image claims 65,535 by 65,535.
    const image = gif.indexOf(0x2c)
    w.files.set('/work/image.gif', base64Of(gif.map((b, i) => (i >= image + 5 && i < image + 9 ? 255 : b))))
    await $.session.start(start)
    expect((await $.command.run(run('import no-trailer.gif a'))).text).toContain('saved a: 2 frames, 32×8 cells')
    expect((await $.command.run(run('import screen.gif b'))).text).toContain('saved b: 2 frames, 16×8 cells')
    expect((await $.command.run(run('import image.gif c'))).text).toBe('cannot import image.gif: a GIF image of 65535x65535 pixels is too large')
    expect(w.store.clips).toEqual(['a', 'b'])
  })

  // The engine unloads a mod whose code holds the hooks worker for about 20 seconds (measured with a 7.6 MB GIF).
  test('an import gives the worker back between two frames, and within a frame that takes long', async ($, on) => {
    let clockReads = 0
    const counted = ((event: string, hook: unknown, ...rest: unknown[]) => {
      if (event !== 'clock.now') return (on as unknown as (...a: unknown[]) => void)(event, hook, ...rest)
      return (on as unknown as (...a: unknown[]) => void)(event, (...a: unknown[]) => {
        clockReads += 1
        return (hook as (...b: unknown[]) => unknown)(...a)
      })
    }) as unknown as On
    const w = world(counted)
    w.files.set('/work/two.gif', TWO_FRAMES)
    await $.session.start(start)
    clockReads = 0
    await $.command.run(run('import two.gif two'))
    expect(clockReads).toBeGreaterThanOrEqual(2)
    // One image of 4 by 2 pixels whose data is two million clear codes, which draw nothing and never end it.
    w.files.set('/work/clears.gif', base64Of([...bytesIn(TWO_FRAMES).slice(0, 19), 0x2c, 0, 0, 0, 0, 4, 0, 2, 0, 0, 2].concat(clearCodes(3000), 0, 0x3b)))
    clockReads = 0
    expect((await $.command.run(run('import clears.gif clears'))).text).toContain('saved clears: 1 frames')
    expect(clockReads).toBeGreaterThanOrEqual(3)
  })

  test('a word every object answers to is a scene name like any other', async ($, on) => {
    const w = world(on)
    w.files.set('/work/a.gif', TWO_FRAMES)
    await $.session.start(start)
    for (const word of ['constructor', '__proto__']) expect((await $.command.run(run(word))).text).toContain(`unknown scene: ${word}`)
    await $.command.run(run('import a.gif constructor'))
    expect((await $.command.run(run('constructor'))).text).toBe('on · style constructor · shows 3s into a turn')
  })

  test('a path keeps every space, and a pasted picture in place of a path is explained', async ($, on) => {
    const w = world(on)
    w.files.set('/work/My  GIFs/a b.gif', TWO_FRAMES)
    await $.session.start(start)
    expect((await $.command.run(run(' import  My  GIFs/a b.gif  spaces '))).text).toContain('saved spaces: 2 frames')
    // Claude Code puts `[Image #1]` where a picture's path was pasted or dropped on the prompt.
    expect((await $.command.run(run('import [Image #1] drag'))).text).toContain('Type the path by hand')
    expect(w.store.clips).toEqual(['spaces'])
  })

  test('a clip whose name cannot be stored is not kept, and the reason is named', async ($, on) => {
    const w = world(on)
    w.files.set('/work/a.gif', TWO_FRAMES)
    await $.session.start(start)
    for (const key of ['clips', 'clip:a']) {
      w.full = [key]
      expect((await $.command.run(run('import a.gif a'))).text).toMatch(/^cannot save a: /)
      expect(w.store).toEqual({})
    }
    // Where only the last write fails, the name is stored already, and the command takes it out.
    w.full = ['clipsRev']
    expect((await $.command.run(run('import a.gif a'))).text).toMatch(/^cannot save a: /)
    expect(w.store).toEqual({ clips: ['a'] })
    w.full = false
    expect((await $.command.run(run('remove a'))).text).toBe('removed a')
    expect(w.store.clips).toEqual([])
    // A clip it could not replace stays as it was.
    await $.command.run(run('import a.gif a'))
    const before = { ...w.store }
    w.full = ['clip:a']
    expect((await $.command.run(run('import a.gif a'))).text).toMatch(/^cannot save a: /)
    expect(w.store).toEqual(before)
  })

  test('a clip replaced or removed while it plays gives way at once', async ($, on) => {
    const w = world(on, { delay: 0, style: 'wink', clips: ['wink'], 'clip:wink': WINK })
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    await $.session.start(start)
    const ui = await $.ui.mount({ plugin: 'idle-art', surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS })
    const drawn = async (): Promise<string> => JSON.stringify(await ui.drawn())
    const seed = (text: string): string => /"seed":(\d+)/.exec(text)?.[1] ?? ''
    const first = await drawn()
    expect(first).toContain('"style":"wink"')
    // Another window imports it again: the running turn takes the new frames, under a new seed, which starts them.
    w.store['clip:wink'] = { ...WINK, delays: [700] }
    w.store.clipsRev = 'wink imported again'
    await w.clock.advance(2000)
    const second = await drawn()
    expect(second).toContain('"delays":[700]')
    expect(seed(second)).not.toBe(seed(first))
    expect((await $.command.run(run('remove wink'))).text).toBe('removed wink; the style is random again')
    expect(await drawn()).not.toContain('"style":"wink"')
    expect(await drawn()).toContain('scene.tsx')
  })

  test('a stored clip with a broken frame is skipped, and can be removed', async ($, on) => {
    const w = world(on, { clips: ['bad', 'row', 'wink'], 'clip:bad': { ...WINK, frames: [5] }, 'clip:row': { ...WINK, frames: [[[['ab', 7]]]] }, 'clip:wink': WINK })
    await $.session.start(start)
    expect((await $.command.run(run('list'))).text).toContain('saved clips: wink (1 frames, 2×1)')
    expect((await $.command.run(run('remove bad'))).text).toBe('removed bad')
    expect(w.store.clips).toEqual(['row', 'wink'])
    expect(w.store).not.toHaveProperty('clip:bad')
  })

  test('a store that cannot be read at the start costs neither the command nor the next turn', async ($, on) => {
    const w = world(on)
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    w.broken = true
    await $.session.start(start)
    expect(w.commands).toEqual(['idle-art'])
    expect(w.lines).toHaveLength(1)
    w.broken = false
    w.store.style = 'fire'
    await $.turn.start({ text: 'devam et', turnId: 't1' })
    expect((await $.command.run(run(''))).text).toBe('on · style fire · shows 3s into a turn')
  })

  test('while off, a read that fails writes no line', async ($, on) => {
    const w = world(on, { delay: 0 })
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    await $.session.start(start)
    await band($)
    await $.command.run(run('off'))
    w.broken = true
    await w.clock.advance(2000)
    await $.turn.start({ text: 'devam et', turnId: 't1' })
    expect(w.lines).toEqual([])
  })

  test('the command stores each setting and answers with the state', async ($, on) => {
    const w = world(on)
    await $.session.start(start)
    expect((await $.command.run(run(''))).text).toBe('on · style random · shows 3s into a turn')
    expect((await $.command.run(run('fire'))).text).toBe('on · style fire · shows 3s into a turn')
    expect((await $.command.run(run('delay 0'))).text).toBe('on · style fire · shows 0s into a turn')
    expect((await $.command.run(run('off'))).text).toBe('off · style fire · shows 0s into a turn')
    expect(w.store).toEqual({ style: 'fire', delay: 0, enabled: false })
    expect((await $.command.run(run('delay 99'))).text).toContain('delay takes whole seconds from 0 to 60')
    expect((await $.command.run(run('rainbow'))).text).toContain('unknown scene: rainbow')
    expect(w.store.delay).toBe(0)
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on, { delay: 0, style: 'matrix' })
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    await $.session.start(start)
    const ui = await $.ui.mount({ plugin: 'idle-art', surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS })
    const drawn = async (): Promise<string> => JSON.stringify(await ui.drawn())
    expect(await drawn()).toContain('"style":"matrix"')
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    // The running turn reads the settings every 2 seconds, and the picture goes.
    w.store.enabled = false
    await w.clock.advance(1900)
    expect(await drawn()).toContain('"style":"matrix"')
    await w.clock.advance(100)
    expect(await drawn()).not.toContain('scene.tsx')
    // It turns the mod on again and chooses fire: the picture comes back as fire.
    w.store.enabled = true
    w.store.style = 'fire'
    await w.clock.advance(2000)
    expect(await drawn()).toContain('"style":"fire"')
    // It imports a clip and chooses it: this window loads the clip and draws it.
    w.store['clip:wink'] = WINK
    w.store.clips = ['wink']
    w.store.clipsRev = 'an import in another window'
    w.store.style = 'wink'
    await w.clock.advance(2000)
    expect(await drawn()).toContain('"style":"wink"')
    expect(await drawn()).toContain('"clip":{"width":2')
    // This window turns the mod off and the turn ends: nothing reads the store while no turn runs.
    expect((await $.command.run(run('off'))).text).toBe('off · style wink · shows 0s into a turn')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.store.enabled = true
    w.store.delay = 5
    const reads = w.reads
    await w.clock.advance(10_000)
    expect(w.reads).toBe(reads)
    expect(await drawn()).not.toContain('scene.tsx')
    // The next turn reads the on and the delay another window stored, and draws once 5 seconds have passed.
    await $.turn.start({ text: 'devam et', turnId: 't2' })
    expect(await drawn()).not.toContain('scene.tsx')
    await w.clock.advance(5000)
    expect(await drawn()).toContain('"style":"wink"')
    // A command reads the settings first, so its answer is what the store holds now.
    w.store.style = 'aquarium'
    expect((await $.command.run(run(''))).text).toBe('on · style aquarium · shows 5s into a turn')
  })

  test('an import keeps a clip another window saved meanwhile, and a clip replaced or removed there is read here', async ($, on) => {
    const w = world(on, { delay: 0 })
    w.files.set('/work/a.gif', TWO_FRAMES)
    await $.session.start(start)
    // Another window saves wink while this one reads the GIF: the names this one writes keep it.
    w.duringRead = () => {
      w.store['clip:wink'] = WINK
      w.store.clips = ['wink']
    }
    expect((await $.command.run(run('import a.gif blink'))).text).toBe('saved blink: 2 frames, 32×8 cells. Use it with /idle-art blink; random draws it too.')
    w.duringRead = undefined
    expect(w.store.clips).toEqual(['wink', 'blink'])
    expect((await $.command.run(run('list'))).text).toBe('built in: matrix, fire, aquarium, cat\nsaved clips: wink (1 frames, 2×1), blink (2 frames, 32×8)')
    // Another window imports wink again under the same name: the stamp it writes makes this window read it.
    w.store['clip:wink'] = { ...WINK, delays: [100, 100], frames: [...WINK.frames, ...WINK.frames] }
    w.store.clipsRev = 'wink imported again'
    expect((await $.command.run(run('list'))).text).toContain('wink (2 frames, 2×1)')
    // Another window removes blink: this window no longer lists it or takes it as a style.
    delete w.store['clip:blink']
    w.store.clips = ['wink']
    w.store.clipsRev = 'blink removed'
    expect((await $.command.run(run('list'))).text).toBe('built in: matrix, fire, aquarium, cat\nsaved clips: wink (2 frames, 2×1)')
    expect((await $.command.run(run('blink'))).text).toContain('unknown scene: blink')
  })
})
