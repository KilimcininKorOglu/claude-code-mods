import { describe, expect, mock, test, tier, type Engine } from 'claude-code/testing'
import type { CommandRunInput, On, RenderPropsOf } from 'claude-code'

tier('user')

const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]

/** The head of a PNG: signature and the whole IHDR chunk, its checksum left empty. */
const pngHead = (width: number, height: number): string =>
  btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), ...[...'IHDR'].map(c => c.charCodeAt(0)), ...u32(width), ...u32(height), 8, 6, 0, 0, 0, ...u32(0)))

const ROOT = '/Users/u/app'

const run = (args: string): CommandRunInput => ({
  command: 'shot-inline', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const u32le = (b: Uint8Array, at: number, n: number): void => { b[at] = n & 0xff; b[at + 1] = (n >> 8) & 0xff; b[at + 2] = (n >> 16) & 0xff; b[at + 3] = (n >> 24) & 0xff }

/** A 24-bit bottom-up BMP of one colour per column, as sips writes the resized picture. */
function bmp24(width: number, height: number): string {
  const stride = Math.ceil((width * 3) / 4) * 4
  const b = new Uint8Array(54 + stride * height)
  b[0] = 0x42
  b[1] = 0x4d
  u32le(b, 2, b.length)
  u32le(b, 10, 54)
  u32le(b, 14, 40)
  u32le(b, 18, width)
  u32le(b, 22, height)
  b[26] = 1
  b[28] = 24
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) b[54 + (height - 1 - y) * stride + x * 3 + 2] = (x + 1) * 10
  return btoa(String.fromCharCode(...b))
}

/**
 * Files on a fake disk, the commands run, the lines logged, and the store every window shares, which a
 * test writes as another window.
 */
type World = { files: Map<string, { base64: string; size: number; mtimeMs?: number }>; argv: string[]; clock: ReturnType<typeof mock.clock>; logs: string[]; failNext: boolean; deny?: string; bmpFails?: boolean; reads: string[]; looks: string[]; cwd: string; beforeRead?: () => Promise<void>; duringCopy?: () => Promise<void>; copyFails?: boolean; store: Map<string, unknown> }

/** The time in every test world. */
const NOW = 1_800_000_000_000

/** The picture is drawn as pixels when the terminal takes the kitty graphics protocol. */
function world(on: On, graphics = true, terminal: Record<string, string> = {}): World {
  const w: World = {
    files: new Map([[`${ROOT}/.playwright-mcp/shot.png`, { base64: pngHead(1200, 1047), size: 19541 }], [`${ROOT}/photo.jpg`, { base64: '', size: 5000 }]]),
    argv: [],
    clock: mock.clock(on, { now: NOW }),
    logs: [],
    failNext: false,
    reads: [],
    looks: [],
    cwd: ROOT,
    store: new Map(),
  }
  on('store.get', (_, e) => ({ value: w.store.get(e.key) }))
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: w.cwd }))
  // The directory the session started in, which a Bash cd does not move.
  on('session.root', () => ({ value: ROOT }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  // KITTY_WINDOW_ID is set in both: it leaks into tmux and into an editor started from kitty.
  const env: Record<string, string> = { TMPDIR: '/tmp/t/', KITTY_WINDOW_ID: '3', TERM: graphics ? 'xterm-kitty' : 'xterm-256color', ...terminal }
  on('env.get', (_, e) => ({ value: env[e.name] }))
  on('fs.exists', (_, e) => {
    w.looks.push(e.path)
    return { value: w.files.has(e.path) }
  })
  on('fs.stat', (_, e) => ({ value: { kind: 'file' as const, size: w.files.get(e.path)?.size ?? 0, mtimeMs: w.files.get(e.path)?.mtimeMs ?? NOW - 60_000, isLink: false } }))
  on('fs.copy', async (_, e) => {
    await w.duringCopy?.()
    if (w.copyFails === true) return { deny: 'no space left' }
    w.files.set(e.to, { ...(w.files.get(e.from) ?? { base64: '', size: 0 }) })
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    w.files.delete(e.path)
    return { value: undefined }
  })
  on('fs.read', (_, e) => {
    w.reads.push(e.path)
    if (w.bmpFails === true && e.path.endsWith('.bmp')) return { deny: 'cut' }
    return { value: { base64: w.files.get(e.path)?.base64 ?? '' } } as never
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('process.run', (_, e) => {
    w.argv.push(e.argv.join(' '))
    if (w.deny !== undefined) return { deny: w.deny }
    if (w.failNext && e.argv[0] === 'sips') return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 1, stdout: '', stderr: 'sips: not found' } }
    if (e.argv[0] === 'sips') sipsWrites(w, e.argv)
    return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: '', stderr: '' } }
  })
  on('classic.SessionStart', () => ({}) as never)
  on('tool.call', { tool: 'Read' }, async () => {
    await w.beforeRead?.()
    return { result: 'image' } as never
  })
  on('tool.call', { tool: 'Bash' }, () => ({ result: 'ok' }) as never)
  // A RegExp, because a literal MCP tool name typechecks only while that server is connected to the session /plugin-types ran in.
  on('tool.call', { tool: /^mcp__plugin_playwright_playwright__browser_take_screenshot$/ }, () => ({ result: 'r', text: '### Result\n- [Screenshot of viewport](.playwright-mcp/shot.png)' }) as never)
  on('ui.render', { component: 'ToolUse' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.tool}</Text>
  })
  return w
}

/** Writes what a sips command writes: `-Z` changes its file in place, the others name one with `--out`. */
function sipsWrites(w: World, argv: readonly string[]): void {
  const out = argv.at(-1) ?? ''
  if (argv[1] === '-Z') w.files.set(out, { base64: pngHead(1280, 1280), size: 900_000 })
  else if (out.endsWith('.bmp')) w.files.set(out, { base64: bmp24(Number(argv[3]), Number(argv[2])), size: 1 })
  else w.files.set(out, { base64: pngHead(640, 480), size: 1 })
}

/** A Raster's packed cells as words: glyph, foreground, background per cell. */
const cellWords = (cells: unknown): number[] => [...new Uint32Array(Uint8Array.from(atob(String(cells ?? '')), c => c.charCodeAt(0)).buffer)]

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
}

const row = ($: Engine, id: string, surface: 'terminal' | 'desktop' = 'terminal', columns?: number, isFullscreen = false, file_path = `${ROOT}/notes.md`) =>
  $.ui.mount({ plugin: 'shot-inline', surface, component: 'ToolUse', requestId: id, ...(columns === undefined ? {} : { viewport: { columns, rows: 40, isFullscreen } }), props: { tool_use_id: id, tool: 'Read', input: { file_path }, isRunning: false, isErrored: false, isInterrupted: false } as RenderPropsOf['ToolUse'] })

describe('shot-inline', () => {
  test('a screenshot draws under its row at its own shape, read from the PNG header', async ($, on) => {
    const w = world(on)
    await started($)
    await $.tool.call({ tool: 'mcp__plugin_playwright_playwright__browser_take_screenshot', tool_use_id: 't1' } as never)
    const image = await (await row($, 't1')).find({ type: 'Image' })
    expect(image?.props).toEqual({ source: { file: '/tmp/t/shot-inline/t1.png', format: 'png' }, columns: 55, rows: 24, alt: `picture: ${ROOT}/.playwright-mcp/shot.png` })
    expect(w.argv).toEqual(['mkdir -p -m 700 -- /tmp/t/shot-inline'])
  })

  test('a row keeps the picture of its own call when the file is written again or deleted', async ($, on) => {
    const w = world(on)
    const path = `${ROOT}/page.png`
    await started($)
    for (const [id, width] of [['r1', 800], ['r2', 160]] as const) {
      w.files.set(path, { base64: pngHead(width, 160), size: 90 })
      await $.tool.call({ tool: 'Read', file_path: path, tool_use_id: id } as never)
    }
    w.files.delete(path)
    const drawn = async (id: string) => {
      const image = await (await row($, id)).find({ type: 'Image' })
      const { file } = image?.props.source as { file: string }
      return [image?.props.columns, w.files.get(file)?.base64]
    }
    expect(await drawn('r1')).toEqual([80, pngHead(800, 160)])
    expect(await drawn('r2')).toEqual([20, pngHead(160, 160)])
  })

  test('a JPG the model reads is drawn from a PNG copy, in the terminal only', async ($, on) => {
    const w = world(on)
    await started($)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/photo.jpg`, tool_use_id: 't2' } as never)
    expect((await (await row($, 't2')).find({ type: 'Image' }))?.props.source).toEqual({ file: '/tmp/t/shot-inline/t2.png', format: 'png' })
    expect(w.argv.at(-1)).toBe(`sips -s format png ${ROOT}/photo.jpg --out /tmp/t/shot-inline/t2.png`)
    expect(await (await row($, 't2', 'desktop')).find({ type: 'Image' })).toBe(undefined)
  })

  test('a picture is taken by its content, whatever its name says', async ($, on) => {
    const w = world(on)
    w.files.set(`${ROOT}/jpg-inside.png`, { base64: btoa('\xff\xd8\xff\xe0 a JPG, longer than a PNG head'), size: 90 })
    w.files.set(`${ROOT}/png-inside.jpg`, { base64: pngHead(16, 16), size: 90 })
    await started($)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/jpg-inside.png`, tool_use_id: 'n1' } as never)
    expect((await (await row($, 'n1')).find({ type: 'Image' }))?.props.columns).toBe(64)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/png-inside.jpg`, tool_use_id: 'n2' } as never)
    expect((await (await row($, 'n2')).find({ type: 'Image' }))?.props.columns).toBe(2)
    expect(w.argv.filter(a => a.startsWith('sips'))).toEqual([`sips -s format png ${ROOT}/jpg-inside.png --out /tmp/t/shot-inline/n1.png`])
    expect(w.logs).toEqual([])
  })

  test('a command names a missing file, a sips failure is logged once, and off draws nothing', async ($, on) => {
    const w = world(on)
    await started($)
    await $.tool.call({ tool: 'Bash', command: 'rm gone.png', tool_use_id: 't4' } as never)
    expect(await (await row($, 't4')).find({ type: 'Image' })).toBe(undefined)
    w.failNext = true
    w.files.set(`${ROOT}/b.jpg`, { base64: '', size: 9, mtimeMs: NOW + 5 })
    await $.tool.call({ tool: 'Bash', command: 'cp a b.jpg', tool_use_id: 't5' } as never)
    await $.tool.call({ tool: 'Bash', command: 'cp a b.jpg', tool_use_id: 't6' } as never)
    expect(w.logs).toEqual(['a picture was not drawn: sips failed: sips: not found'])
    expect((await $.command.run(run('off'))).text).toBe('off: no picture is drawn')
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/.playwright-mcp/shot.png`, tool_use_id: 't7' } as never)
    expect(await (await row($, 't7')).find({ type: 'Image' })).toBe(undefined)
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on, off, or glyphs half | quadrant')
  })

  test('a Bash command draws the picture it wrote, not one it only names', async ($, on) => {
    const w = world(on)
    w.files.set(`${ROOT}/new.png`, { base64: pngHead(16, 16), size: 90, mtimeMs: NOW + 40 })
    await started($)
    await $.tool.call({ tool: 'Bash', command: 'ls -l .playwright-mcp/shot.png', tool_use_id: 'b1' } as never)
    expect(await (await row($, 'b1')).find({ type: 'Image' })).toBe(undefined)
    await $.tool.call({ tool: 'Bash', command: 'screencapture new.png; ls .playwright-mcp/shot.png', tool_use_id: 'b2' } as never)
    expect((await (await row($, 'b2')).find({ type: 'Image' }))?.props.alt).toBe(`picture: ${ROOT}/new.png`)
  })

  test('a picture a command wrote after its own cd is read there', async ($, on) => {
    const w = world(on)
    w.files.set(`${ROOT}/docs/new.png`, { base64: pngHead(16, 16), size: 90, mtimeMs: NOW })
    await started($)
    await $.tool.call({ tool: 'Bash', command: 'cd docs && screencapture new.png', tool_use_id: 'b3' } as never)
    expect((await (await row($, 'b3')).find({ type: 'Image' }))?.props.alt).toBe(`picture: ${ROOT}/docs/new.png`)
  })

  test('a terminal without the kitty protocol draws the picture as quadrant cells, made once per box', async ($, on) => {
    const w = world(on, false)
    w.files.set(`${ROOT}/tiny.png`, { base64: pngHead(16, 16), size: 90 })
    await started($)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/tiny.png`, tool_use_id: 't8' } as never)
    const ui = await row($, 't8')
    const raster = await ui.find({ type: 'Raster' })
    expect(await ui.find({ type: 'Image' })).toBe(undefined)
    expect(raster?.props.columns).toBe(2)
    expect(raster?.props.rows).toBe(1)
    // Two pixels across a cell: the brighter right column is lit, the left one is the background.
    expect(w.argv.some(a => a.startsWith('sips -z 2 4 -s format bmp /tmp/t/shot-inline/t8.png --out '))).toBe(true)
    expect(cellWords(raster?.props.cells)).toEqual([0x2590, 0x140000, 0x0a0000, 0x2590, 0x280000, 0x1e0000])
    const sipsRuns = w.argv.filter(a => a.includes('format bmp')).length
    await ui.unmount()
    await row($, 't8')
    expect(w.argv.filter(a => a.includes('format bmp'))).toHaveLength(sipsRuns)
    expect((await $.command.run(run(''))).text).toBe('on; 1 picture(s) in this conversation; this terminal draws no picture itself, so a picture is drawn as quadrant block cells')
  })

  test('the BMP of a drawing is removed, also when the drawing was cut before it was read', async ($, on) => {
    const w = world(on, false)
    const bmps = () => [...w.files.keys()].filter(p => p.endsWith('.bmp')).length
    await started($)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/.playwright-mcp/shot.png`, tool_use_id: 'm1' } as never)
    await (await row($, 'm1')).unmount()
    w.bmpFails = true
    await (await row($, 'm1', 'terminal', 40)).unmount()
    expect(bmps()).toBe(1)
    await w.clock.advance(30_000)
    expect(bmps()).toBe(0)
  })

  test('a sips past its time limit is said once and not started again at each redraw', async ($, on) => {
    const w = world(on, false)
    await started($)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/.playwright-mcp/shot.png`, tool_use_id: 's1' } as never)
    w.deny = 'aborted: still running after 20000ms'
    const before = w.argv.length
    for (let i = 0; i < 3; i++) await (await row($, 's1')).unmount()
    expect(w.argv.length - before).toBe(1)
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toContain('still running after 20000ms')
  })

  test('glyphs half keeps each pixel\'s own colour, and a bad family is refused', async ($, on) => {
    const w = world(on, false)
    w.files.set(`${ROOT}/tiny.png`, { base64: pngHead(16, 16), size: 90 })
    await started($)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/tiny.png`, tool_use_id: 't8' } as never)
    expect((await $.command.run(run('glyphs half'))).text).toBe('glyphs half: 1x2 pixels a cell where the terminal draws no picture itself')
    expect((await $.command.run(run('glyphs octant'))).text).toBe('glyphs expects half or quadrant; now half')
    expect((await $.command.run(run('glyphsquadrant'))).text).toBe('expects nothing (the status), on, off, or glyphs half | quadrant')
    expect(w.store.get('glyphs')).toBe('half')
    expect(cellWords((await (await row($, 't8')).find({ type: 'Raster' }))?.props.cells)).toEqual([0x2580, 0x0a0000, 0x0a0000, 0x2580, 0x140000, 0x140000])
    expect(w.argv.at(-1)).toMatch(/^sips -z 2 2 -s format bmp /)
  })

  test('iTerm2 gets the bytes in fullscreen rendering, and block cells outside it', async ($, on) => {
    const w = world(on, false, { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.7.10' })
    w.files.set(`${ROOT}/tiny.png`, { base64: pngHead(16, 16), size: 90 })
    w.files.set(`${ROOT}/large.png`, { base64: pngHead(4000, 4000), size: 9_000_000 })
    await started($)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/tiny.png`, tool_use_id: 'i1' } as never)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/large.png`, tool_use_id: 'i2' } as never)
    const full = await row($, 'i1', 'terminal', 84, true)
    expect((await full.find({ type: 'Image' }))?.props.source).toEqual({ png: pngHead(16, 16) })
    await full.unmount()
    expect((await (await row($, 'i1', 'terminal', 84)).find({ type: 'Raster' }))?.props.columns).toBe(2)
    // `Image` takes at most 2 MiB, so a larger picture is made smaller, in its own shape.
    const large = await (await row($, 'i2', 'terminal', 84, true)).find({ type: 'Image' })
    expect([large?.props.source, large?.props.columns, large?.props.rows]).toEqual([{ png: pngHead(1280, 1280) }, 48, 24])
    expect((await $.command.run(run(''))).text).toBe('on; 2 picture(s) in this conversation; this terminal draws the picture itself under /tui fullscreen only, so a picture is drawn as quadrant block cells')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on, false)
    w.files.set(`${ROOT}/tiny.png`, { base64: pngHead(16, 16), size: 90 })
    await started($)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/tiny.png`, tool_use_id: 't11' } as never)
    expect(await (await row($, 't11')).find({ type: 'Raster' })).toBe(undefined)
    // Turned on again there with half blocks, the next picture is drawn with them.
    w.store.set('enabled', true)
    w.store.set('glyphs', 'half')
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/tiny.png`, tool_use_id: 't12' } as never)
    const shown = await row($, 't12')
    expect(cellWords((await shown.find({ type: 'Raster' }))?.props.cells)).toEqual([0x2580, 0x0a0000, 0x0a0000, 0x2580, 0x140000, 0x140000])
    // Off there again: the next picture's tool call reads it, and the row drawn before loses its picture, as off does here.
    w.store.set('enabled', false)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/tiny.png`, tool_use_id: 't13' } as never)
    expect(await shown.find({ type: 'Raster' })).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off; 1 picture(s) in this conversation; this terminal draws no picture itself, so a picture is drawn as half block cells')
  })

  test('a new conversation starts with no pictures, also from a call of the one before', async ($, on) => {
    const w = world(on)
    const read = (id: string) => $.tool.call({ tool: 'Read', file_path: `${ROOT}/.playwright-mcp/shot.png`, tool_use_id: id } as never)
    const begins = (source: string) => $.classic.SessionStart({ source, session_id: 's2' } as never)
    await started($)
    await read('c1')
    await begins('compact')
    expect((await $.command.run(run(''))).text).toMatch(/^on; 1 picture/)
    // The call is still running when the person clears the conversation.
    w.beforeRead = async () => { await begins('clear') }
    await read('c2')
    expect((await $.command.run(run(''))).text).toMatch(/^on; 0 picture/)
  })

  test('a resumed conversation\'s row finds its picture again, and a row without one is looked up once', async ($, on) => {
    const w = world(on)
    await started($)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/.playwright-mcp/shot.png`, tool_use_id: 'q1' } as never)
    await $.classic.SessionStart({ source: 'resume', session_id: 's1' } as never)
    const old = (id: string) => row($, id, 'terminal', 84, false, `${ROOT}/.playwright-mcp/shot.png`)
    expect((await (await old('q1')).find({ type: 'Image' }))?.props).toEqual({ source: { file: '/tmp/t/shot-inline/q1.png', format: 'png' }, columns: 55, rows: 24, alt: 'picture: /tmp/t/shot-inline/q1.png' })
    for (let i = 0; i < 3; i++) await (await old('q2')).unmount()
    expect(w.looks.filter(p => p.endsWith('/q2.png'))).toHaveLength(1)
  })

  test('a call that ends after the mod was turned off keeps and says nothing', async ($, on) => {
    const w = world(on)
    await started($)
    // The person turns the mod off while the copy is made; the second copy fails as well.
    w.duringCopy = async () => { await $.command.run(run('off')) }
    const read = (id: string) => $.tool.call({ tool: 'Read', file_path: `${ROOT}/.playwright-mcp/shot.png`, tool_use_id: id } as never)
    await read('o1')
    expect((await $.command.run(run(''))).text).toMatch(/^off; 0 picture/)
    await $.command.run(run('on'))
    w.copyFails = true
    await read('o2')
    expect((await $.command.run(run(''))).text).toMatch(/^off; 0 picture/)
    expect(w.logs).toEqual([])
  })

  test('a resize replaces a picture\'s cells instead of keeping one grid per size', async ($, on) => {
    const w = world(on, false)
    await started($)
    await $.tool.call({ tool: 'mcp__plugin_playwright_playwright__browser_take_screenshot', tool_use_id: 't9' } as never)
    const bmpReads = () => w.reads.filter(p => p.endsWith('.bmp')).length
    const wide = await row($, 't9', 'terminal', 84)
    expect((await wide.find({ type: 'Raster' }))?.props.columns).toBe(55)
    await wide.unmount()
    const narrow = await row($, 't9', 'terminal', 40)
    expect((await narrow.find({ type: 'Raster' }))?.props.columns).toBe(36)
    await narrow.unmount()
    expect(bmpReads()).toBe(2)
    // Back at the first width the kept grid is the narrow one, so the wide one is built again.
    await row($, 't9', 'terminal', 84)
    expect(bmpReads()).toBe(3)
  })

  test('a screenshot path is read against the directory the session started in, not where a cd moved it', async ($, on) => {
    const w = world(on)
    await started($)
    w.cwd = `${ROOT}/sub`
    await $.tool.call({ tool: 'mcp__plugin_playwright_playwright__browser_take_screenshot', tool_use_id: 't10' } as never)
    expect((await (await row($, 't10')).find({ type: 'Image' }))?.props.alt).toBe(`picture: ${ROOT}/.playwright-mcp/shot.png`)
  })

  test('a screenshot after a reload that followed a cd is still read against the directory the session started in', async ($, on) => {
    const w = world(on)
    w.cwd = `${ROOT}/sub`
    // A Bash cd moved the shell, then the module loaded again: the engine starts the session in the shell's directory.
    await $.session.start({ surface: null, isInteractive: true, cwd: `${ROOT}/sub` })
    await $.tool.call({ tool: 'mcp__plugin_playwright_playwright__browser_take_screenshot', tool_use_id: 't11' } as never)
    expect((await (await row($, 't11')).find({ type: 'Image' }))?.props.alt).toBe(`picture: ${ROOT}/.playwright-mcp/shot.png`)
  })
})
