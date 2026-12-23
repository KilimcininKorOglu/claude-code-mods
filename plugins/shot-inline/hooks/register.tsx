import type { EngineInterface, ImageSource, Register, RenderPropsOf, ToolCallResult } from 'claude-code'
import { absolute, allBytes, blockCells, cells, commandDir, commandImagePaths, copyName, GLYPHS, isCut, isGlyphs, isImagePath, isPictureCall, pixelsOf, pngSize, readBmp, screenshotPath, type Bitmap, type Glyphs, type Pixels, type Size } from './shot'

const ENABLED_KEY = 'enabled'
const GLYPHS_KEY = 'glyphs'

/** Quadrants hold twice the pixels of a half block across, in two colours a cell. */
const DEFAULT_GLYPHS: Glyphs = 'quadrant'

const USAGE = 'expects nothing (the status), on, off, or glyphs half | quadrant'

/** The Playwright screenshot tool, as a plugin install and as a plain MCP server name it. */
const SCREENSHOT_TOOL = /^mcp__(plugin_playwright_)?playwright__browser_take_screenshot$/

/** The PNG signature and the IHDR fields up to the height. */
const PNG_HEAD_BYTES = 24

/** The time limit of one `sips` run. */
const SIPS_MS = 20_000

/** When a BMP is removed: after the `sips` run that writes it is over in any case. */
const BMP_KEPT_MS = SIPS_MS + 10_000

/** How far a file's time may lie before the command that wrote it: some file systems keep whole seconds. */
const MTIME_SLACK_MS = 1000

/** `Image` takes at most this many bytes of a PNG; a larger copy is made smaller for a terminal that needs the bytes. */
const MAX_IMAGE_BYTES = 2 * 1024 * 1024

/** The longer side of such a smaller copy: twice the pixels of 80 columns. */
const SMALL_SIDE = 1280

/** The newest pictures kept; an older row draws without its picture. */
const MAX_SHOTS = 200

/** A picture ready to draw: the row's own PNG copy, its size in pixels and in bytes, and the path the model named. */
type Shot = { png: string; size: Size; source: string; bytes: number }

/** The box of cells a picture is drawn in. */
type Box = { columns: number; rows: number }

/** The pictures of one conversation, by tool row. */
type Shown = {
  shots: Map<string, Shot>
  /**
   * The block cells of each picture at the newest box it was drawn in, keyed by the tool row: one
   * grid per picture, dropped with its picture, so a resize replaces a grid instead of adding one.
   * Without a grid the drawing failed at that box, and a redraw does not try it again.
   */
  grids: Map<string, { box: string; grid: string | undefined }>
  /** The rows whose copy was looked for, so a row without one is not looked up at each redraw. */
  looked: Set<string>
}

type State = {
  /** Replaced whole with the conversation, so a call that ends later writes into the one it belongs to. */
  shown: Shown
  enabled: boolean
  /** The directory the session started in, read before a Bash `cd` can move it. */
  root: string
  /** How the terminal gets the picture itself. */
  pixels: Pixels
  /** The block characters where it gets none. */
  glyphs: Glyphs
  /** Counts the BMPs, so two drawings of one picture at a time never share a file. */
  bmps: number
  lastError?: string
}

const noneShown = (): Shown => ({ shots: new Map(), grids: new Map(), looked: new Set() })

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Logs an error once until a different one comes; the mod may have been turned off while the work ran. */
function report($: EngineInterface, state: State, err: unknown): void {
  if (!state.enabled) return
  const text = errorText(err)
  if (text !== state.lastError) $.ui.log(`a picture was not drawn: ${text}`)
  state.lastError = text
}

/** How this terminal gets the picture itself, from its environment. */
async function readPixels($: EngineInterface): Promise<Pixels> {
  return pixelsOf({
    term: (await $.env.get('TERM')) ?? '',
    program: (await $.env.get('TERM_PROGRAM')) ?? '',
    version: (await $.env.get('TERM_PROGRAM_VERSION')) ?? '',
    ssh: (await $.env.get('SSH_CONNECTION')) ?? '',
  })
}

async function sips($: EngineInterface, argv: string[]): Promise<void> {
  const r = await $.process.run(['sips', ...argv], { timeoutMs: SIPS_MS })
  if (r.exitCode !== 0) throw new Error(`sips failed: ${(r.stderr || r.stdout).trim().slice(0, 200)}`)
}

/** The size in a file's PNG header, or undefined when the file is no PNG. */
async function headSize($: EngineInterface, path: string): Promise<Size | undefined> {
  return pngSize((await $.fs.read(path, { as: 'bytes', offset: 0, length: PNG_HEAD_BYTES })).base64)
}

/**
 * The tool row's own PNG copy of a picture under the temp directory. The row shows what the model looked
 * at then: the next screenshot is often saved over the same file, and a picture is deleted after use.
 */
async function keepCopy($: EngineInterface, state: State, id: string, path: string): Promise<Omit<Shot, 'source'>> {
  const png = await copyPath($, id)
  await makeDir($, png.slice(0, png.lastIndexOf('/')))
  // By its content: a tool saves a JPG under a `.png` name and the other way round, and the model reads both.
  if ((await headSize($, path)) !== undefined) await $.fs.copy(path, png)
  else await sips($, ['-s', 'format', 'png', path, '--out', png])
  // sips ends well on an empty file and writes nothing.
  const size = (await $.fs.exists(png)) ? await headSize($, png) : undefined
  if (size === undefined) throw new Error(`${path} has no readable picture size`)
  const needsBytes = state.pixels === 'bytes' || state.pixels === 'fullscreen'
  if (needsBytes && ((await $.fs.stat(png)).size ?? 0) > MAX_IMAGE_BYTES) await sips($, ['-Z', String(SMALL_SIDE), png])
  return { png, size, bytes: (await $.fs.stat(png)).size ?? 0 }
}

/** The picture for an image file, or undefined when the path is not a file or was last written before `since`. */
async function prepare($: EngineInterface, state: State, id: string, path: string, since: number): Promise<Shot | undefined> {
  if (!(await $.fs.exists(path))) return undefined
  const st = await $.fs.stat(path)
  if (st.kind !== 'file' || st.mtimeMs < since) return undefined
  return { ...(await keepCopy($, state, id, path)), source: path }
}

/** The PNG copy of a tool row under the temp directory. */
async function copyPath($: EngineInterface, id: string): Promise<string> {
  return `${((await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/+$/, '')}/shot-inline/${copyName(id)}`
}

/** Makes the directory of the copies, readable by the person alone. */
async function makeDir($: EngineInterface, dir: string): Promise<void> {
  const made = await $.process.run(['mkdir', '-p', '-m', '700', '--', dir], { timeoutMs: 5_000 })
  if (made.exitCode !== 0) throw new Error(`mkdir ${dir} failed: ${made.stderr.trim()}`)
}

/** Removes a BMP that was only a step on the way to the cells; a drawing cut before `sips` ran left none. */
async function dropBmp($: EngineInterface, state: State, path: string): Promise<void> {
  try {
    if (await $.fs.exists(path)) await $.fs.remove(path)
  } catch (err) {
    report($, state, err)
  }
}

/** The picture with exactly the pixels the box's cells hold, read from a BMP. */
async function pixelsFor($: EngineInterface, state: State, shot: Shot, box: Box): Promise<Bitmap> {
  const { across, down } = GLYPHS[state.glyphs]
  const out = `${shot.png}.${++state.bmps}.bmp`
  // A redraw cuts this dispatch at any step, and the first drawing of a row is often cut; a timer outlives it.
  $.clock.after(BMP_KEPT_MS, () => { void dropBmp($, state, out) })
  await sips($, ['-z', String(box.rows * down), String(box.columns * across), '-s', 'format', 'bmp', shot.png, '--out', out])
  const bmp = readBmp(allBytes((await $.fs.read(out, { as: 'bytes' })).base64))
  await dropBmp($, state, out)
  if (bmp === undefined) throw new Error(`${shot.source}: sips wrote a BMP this reader does not take`)
  return bmp
}

/** Whether this terminal draws the picture itself now. */
const isDrawn = (pixels: Pixels, isFullscreen: boolean): boolean => pixels === 'file' || pixels === 'bytes' || (pixels === 'fullscreen' && isFullscreen)

/** What `Image` draws the picture from, or undefined where block cells are drawn. */
async function imageOf($: EngineInterface, state: State, shot: Shot, isFullscreen: boolean): Promise<ImageSource | undefined> {
  if (!isDrawn(state.pixels, isFullscreen)) return undefined
  if (state.pixels === 'file') return { file: shot.png, format: 'png' }
  if (shot.bytes > MAX_IMAGE_BYTES) return undefined
  try {
    return { png: (await $.fs.read(shot.png, { as: 'bytes' })).base64 }
  } catch (err) {
    if (!isCut(errorText(err))) report($, state, err)
    return undefined
  }
}

/** The block cells for one picture at one box, kept while the picture is and until the box or the glyphs change. */
async function gridFor($: EngineInterface, state: State, id: string, shot: Shot, box: Box, key: string): Promise<string | undefined> {
  const { grids } = state.shown
  const kept = grids.get(id)
  if (kept?.box === key) return kept.grid
  try {
    const grid = blockCells(await pixelsFor($, state, shot, box), box.columns, box.rows, state.glyphs)
    grids.set(id, { box: key, grid })
    return grid
  } catch (err) {
    if (isCut(errorText(err))) return undefined
    grids.set(id, { box: key, grid: undefined })
    report($, state, err)
    return undefined
  }
}

/** Adds a picture and drops the oldest one past MAX_SHOTS. */
function addShot(shown: Shown, id: string, shot: Shot): void {
  shown.shots.set(id, shot)
  if (shown.shots.size <= MAX_SHOTS) return
  const oldest = shown.shots.keys().next().value ?? ''
  shown.shots.delete(oldest)
  shown.grids.delete(oldest)
}

/**
 * Keeps the picture for a tool row and redraws the rows. A relative path is read against `base`: the
 * directory the tool itself ran in. A file last written before `since` is passed over.
 */
async function remember($: EngineInterface, state: State, shown: Shown, id: string, paths: readonly string[], base: string, since = 0): Promise<void> {
  try {
    for (const path of paths) {
      const shot = await prepare($, state, id, absolute(path, base), since)
      if (shot === undefined) continue
      if (!state.enabled) return
      addShot(shown, id, shot)
      $.ui.invalidate('ui.render')
      return
    }
  } catch (err) {
    report($, state, err)
  }
}

/** The box of a picture: at most 80 columns, and inside the view. */
const boxFor = (size: Size, viewColumns = 84): Box => cells(size, Math.min(80, Math.max(10, viewColumns - 4)))

/**
 * The picture of a row this module did not see run: a resumed or branched conversation's, or one from
 * before the module was loaded again. Its copy still lies under the row's own name until the system
 * clears the temp directory.
 */
async function recall($: EngineInterface, shown: Shown, state: State, id: string): Promise<Shot | undefined> {
  shown.looked.add(id)
  try {
    const png = await copyPath($, id)
    if (!(await $.fs.exists(png))) return undefined
    const size = await headSize($, png)
    if (size === undefined) return undefined
    const shot = { png, size, source: png, bytes: (await $.fs.stat(png)).size ?? 0 }
    addShot(shown, id, shot)
    return shot
  } catch (err) {
    if (isCut(errorText(err))) shown.looked.delete(id)
    else report($, state, err)
    return undefined
  }
}

/** The picture of a tool row, or undefined for a row without one. */
async function shotOf($: EngineInterface, state: State, id: string, props: RenderPropsOf['ToolUse']): Promise<Shot | undefined> {
  const { shown } = state
  const shot = shown.shots.get(id)
  if (shot !== undefined || props.isRunning || shown.looked.has(id)) return shot
  return SCREENSHOT_TOOL.test(props.tool) || isPictureCall(props.tool, props.input) ? recall($, shown, state, id) : undefined
}

const answered = (r: ToolCallResult): boolean => r.deny === undefined && r.isError !== true

/** Stores the block characters and redraws; every grid is made again for the new family. */
async function setGlyphs($: EngineInterface, state: State, word: string): Promise<string> {
  if (!isGlyphs(word)) return `glyphs expects half or quadrant; now ${state.glyphs}`
  await $.store.set(GLYPHS_KEY, word)
  state.glyphs = word
  $.ui.invalidate('ui.render')
  const { across, down } = GLYPHS[word]
  return `glyphs ${word}: ${across}x${down} pixels a cell where the terminal draws no picture itself`
}

/**
 * Reads the on/off setting and the block characters from the store, which every window shares, so a
 * change made in another window applies here at the next hook that acts on it. A row is drawn with what
 * its own tool call read, because `ui.render` runs on every redraw and never reads the store; a changed
 * setting redraws the rows, as `on`, `off` and `glyphs` do. Answers whether the mod is on.
 */
async function readSettings($: EngineInterface, state: State): Promise<boolean> {
  const was = `${state.enabled}:${state.glyphs}`
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  const glyphs = await $.store.get(GLYPHS_KEY)
  state.glyphs = isGlyphs(glyphs) ? glyphs : DEFAULT_GLYPHS
  if (`${state.enabled}:${state.glyphs}` !== was) $.ui.invalidate('ui.render')
  return state.enabled
}

/** How a picture is drawn in this terminal, for the status. */
function drawingText(state: State, isFullscreen: boolean): string {
  if (isDrawn(state.pixels, isFullscreen)) return 'this terminal draws the picture itself'
  const why = state.pixels === 'fullscreen' ? 'this terminal draws the picture itself under /tui fullscreen only' : 'this terminal draws no picture itself'
  return `${why}, so a picture is drawn as ${state.glyphs} block cells`
}

async function runCommand($: EngineInterface, state: State, args: string, isFullscreen: boolean): Promise<string> {
  const word = args.trim()
  await readSettings($, state)
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    $.ui.invalidate('ui.render')
    return word === 'on' ? 'on: saved and read pictures draw under their tool row' : 'off: no picture is drawn'
  }
  if (word.startsWith('glyphs')) return setGlyphs($, state, word.slice('glyphs'.length).trim())
  return word === '' ? `${state.enabled ? 'on' : 'off'}; ${state.shown.shots.size} picture(s) in this conversation; ${drawingText(state, isFullscreen)}` : USAGE
}

export const register: Register = on => {
  const state: State = { shown: noneShown(), enabled: true, root: '', pixels: 'none', glyphs: DEFAULT_GLYPHS, bmps: 0 }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'shot-inline', description: 'Pictures under their tool row: status, on, off, glyphs (shot-inline)', argumentHint: '[on | off | glyphs half|quadrant]' })
    await readSettings($, state)
    // The start directory: a reload after a Bash cd starts the session in the shell's directory.
    state.root = await $.session.root()
    state.pixels = await readPixels($)
    return r
  })

  // A compaction leaves the rows on the screen; every other source brings another conversation's.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.source !== 'compact') state.shown = noneShown()
    return next(e)
  })

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'shot-inline' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? ''), e.presentation.isFullscreen) }))

  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const { shown } = state
    const r = await next(e)
    if (!answered(r) || !isImagePath(e.file_path) || !(await readSettings($, state))) return r
    await remember($, state, shown, e.tool_use_id, [e.file_path], await $.session.cwd())
    return r
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const paths = commandImagePaths(e.command)
    if (paths.length === 0) return next(e)
    // The model sees no picture a command only names (`ls`, `rm`, `git add`), so one the command wrote is drawn.
    const { shown } = state
    const startedAt = await $.clock.now()
    // Read before the command runs: its own `cd` may move the shell.
    const dir = commandDir(e.command, await $.session.cwd())
    const r = await next(e)
    if (!answered(r) || !(await readSettings($, state))) return r
    await remember($, state, shown, e.tool_use_id, paths, dir, startedAt - MTIME_SLACK_MS)
    return r
  })

  on('tool.call', { tool: SCREENSHOT_TOOL }, async ($, e, next) => {
    const { shown } = state
    const r = await next(e)
    const path = answered(r) ? screenshotPath(r.text ?? '') : undefined
    if (path === undefined || !(await readSettings($, state))) return r
    // The Playwright server writes a relative path under the directory it started in, the session's own,
    // which a Bash `cd` does not move.
    await remember($, state, shown, e.tool_use_id, [path], state.root)
    return r
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (!state.enabled || e.surface !== 'terminal') return next(e)
    const shot = await shotOf($, state, e.requestId, e.props)
    if (shot === undefined) return next(e)
    const drawn = await next(e)
    const { Box, Image, Raster } = $.ui.resolve(e)
    const box = boxFor(shot.size, e.viewport?.columns)
    const key = `${e.requestId}:${box.columns}x${box.rows}:${state.glyphs}`
    const image = await imageOf($, state, shot, e.viewport?.isFullscreen === true)
    const grid = image === undefined ? await gridFor($, state, e.requestId, shot, box, key) : undefined
    return (
      <Box flexDirection="column">
        {drawn}
        {grid === undefined
          ? <Image source={image ?? { file: shot.png, format: 'png' }} columns={box.columns} rows={box.rows} alt={`picture: ${shot.source}`} />
          : <Raster key={key} columns={box.columns} rows={box.rows} cells={grid} />}
      </Box>
    )
  })
}
