import type { EngineInterface, Register, Timer } from 'claude-code'
import { BAND_ROWS, CLIP_COLUMNS, clipNames, configOf, editNames, helpText, isPastedImage, isStyle, parseArgs, pickStyle, sceneOf, statusText, STYLES, unknownText, type Action, type Config } from './config'
import { clipFromGif, isClip, type Clip, type Converted } from './clip'
import { bytesOf } from './gif'
import type { NextMessage, SceneProps } from './scene'

interface State {
  cfg: Config
  /** The saved clips by name, as the store held them at the last read. */
  clips: Map<string, Clip>
  /** The stored clip names and stamp the clips were loaded at (`clipsMark`), so a read loads them again only after a change. */
  clipsMark: string
  /** When the band first saw the model working in this turn; null while it is idle. */
  since: number | null
  /** The scene and seed of the running turn, and the scene of the one before. */
  style: string | null
  seed: number
  last: string | null
  /** The region the scene was last drawn in, which the next scene of the same turn takes. */
  size?: Size
  /** The timer that reads the settings again while a turn runs. */
  reread?: Timer
}

type Size = { width: number; height: number }

/** Rows below which a band has no room for a picture. */
const MIN_ROWS = 3
/** `$.fs.read` refuses a file over 4 MiB; a larger GIF is read through `base64`, up to 32 MiB. */
const MAX_READ_BYTES = 4 * 1024 * 1024
const MAX_BIG_GIF_BYTES = 32 * 1024 * 1024
/** The store key of the saved clip names, and the prefix of each clip's own key. */
const CLIPS_KEY = 'clips'
const CLIP_PREFIX = 'clip:'
/** The store key of the stamp each import and remove writes, which a replaced clip changes too. */
const CLIPS_REV_KEY = 'clipsRev'
/** How often a running turn reads the settings again, so a change made in another window shows within seconds. */
const REREAD_MS = 2000

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * The saved clips; a name whose entry is gone or broken is left out, and so is one a built-in scene took
 * after it was saved (`cat`), so the clip never hides the scene.
 */
async function loadClips($: EngineInterface): Promise<Map<string, Clip>> {
  const clips = new Map<string, Clip>()
  for (const name of clipNames(await $.store.get(CLIPS_KEY))) {
    const clip = await $.store.get(`${CLIP_PREFIX}${name}`)
    if (isClip(clip)) clips.set(name, clip)
  }
  return clips
}

async function loadConfig($: EngineInterface, clips: readonly string[]): Promise<Config> {
  const [enabled, style, delay] = await Promise.all([$.store.get('enabled'), $.store.get('style'), $.store.get('delay')])
  return configOf(enabled, style, delay, clips)
}

/** The stored clip names with the stamp beside them; it differs after any window added, replaced or removed a clip. */
async function clipsMark($: EngineInterface): Promise<string> {
  const [names, rev] = await Promise.all([$.store.get(CLIPS_KEY), $.store.get(CLIPS_REV_KEY)])
  return JSON.stringify([names ?? null, rev ?? null])
}

/**
 * Loads the clips again once their mark moved, and only then, because each clip costs one store read, which
 * grows with the whole store. A clip that a running turn shows and that was replaced or removed gives way to
 * the next scene, because its old frames are gone.
 */
async function refreshClips($: EngineInterface, state: State): Promise<void> {
  const mark = await clipsMark($)
  if (mark === state.clipsMark) return
  const shown = shownClip(state)
  state.clips = await loadClips($)
  state.clipsMark = mark
  if (shown !== undefined && JSON.stringify(shown) !== JSON.stringify(shownClip(state))) pickScene(state)
}

/** The saved clip a running turn shows, if it shows one. */
function shownClip(state: State): Clip | undefined {
  return state.since === null || state.style === null ? undefined : state.clips.get(state.style)
}

/**
 * Reads the settings and the saved clips again, because every window shares the store, and answers whether
 * the band changes: the mod was turned on or off, the delay changed, or another scene was picked. A new style
 * takes the place of the scene a running turn shows, as `/idle-art <scene>` does in the window that ran it.
 */
async function readSettings($: EngineInterface, state: State): Promise<boolean> {
  const seed = state.seed
  await refreshClips($, state)
  const was = state.cfg
  state.cfg = await loadConfig($, [...state.clips.keys()])
  if (state.cfg.style !== was.style && state.since !== null) pickScene(state)
  return state.cfg.enabled !== was.enabled || state.cfg.delaySec !== was.delaySec || state.seed !== seed
}

/** Reads the settings again, and redraws the band when another window changed what it shows. */
async function sync($: EngineInterface, state: State): Promise<void> {
  if (await readSettings($, state)) $.ui.invalidate('ui.render')
}

/**
 * The read of a turn's start, its timer and the session's start: one that fails stops the timer and is named
 * while the mod is on, and the next turn reads again.
 */
async function rereadOrStop($: EngineInterface, state: State): Promise<void> {
  try {
    await sync($, state)
  } catch (err) {
    stopRereading(state)
    if (state.cfg.enabled) $.ui.log(`the settings could not be read: ${errorText(err)}`)
  }
}

function stopRereading(state: State): void {
  state.reread?.cancel()
  state.reread = undefined
}

/** The turn ended: the next one picks its scene again, and nothing reads the settings until it begins. */
function endTurn(state: State): void {
  state.since = null
  stopRereading(state)
}

/** Picks the next scene and its seed, never the one shown last. */
function pickScene(state: State): void {
  state.style = pickStyle(state.cfg.style, state.last, Math.random, [...state.clips.keys()])
  state.last = state.style
  state.seed = Math.floor(Math.random() * 2 ** 31)
}

/**
 * A turn began: pick its scene and seed, redraw once the delay has passed, and read the settings again
 * every 2 seconds while the turn runs.
 */
function beginTurn($: EngineInterface, state: State, now: number): void {
  state.since = now
  pickScene(state)
  if (state.cfg.delaySec > 0) $.clock.after(state.cfg.delaySec * 1000, () => $.ui.invalidate('ui.render'))
  stopRereading(state)
  state.reread = $.clock.every(REREAD_MS, () => void rereadOrStop($, state))
}

/** The props of the current scene in a region; under `random` the scene gives way to another once it has run. */
function propsOf(state: State, style: string, size: Size): SceneProps {
  const props: SceneProps = { style, seed: state.seed, ...size, rotate: state.cfg.style === 'random' }
  const clip = state.clips.get(style)
  return clip === undefined ? props : { ...props, clip }
}

/** The scene of a working band, or null while the delay runs or the band has no room. */
async function sceneFor($: EngineInterface, state: State, band: { maxRows: number; bodyColumns: number }): Promise<SceneProps | null> {
  const now = await $.clock.now()
  if (state.since === null) beginTurn($, state, now)
  const height = Math.min(BAND_ROWS, band.maxRows)
  const waited = now - (state.since ?? now) >= state.cfg.delaySec * 1000
  if (state.style === null || !waited || height < MIN_ROWS) return null
  state.size = { width: band.bodyColumns, height }
  return propsOf(state, state.style, state.size)
}

/**
 * The next scene's props when the running one asks to leave: only under `random`, only for the scene
 * showing now (a late or repeated message changes nothing), and only while a band is drawn.
 */
function nextScene(state: State, data: unknown): SceneProps | undefined {
  const asked = (data as Partial<NextMessage> | null)?.next
  if (state.cfg.style !== 'random' || state.style === null || state.size === undefined) return undefined
  if (asked !== sceneOf({ style: state.style, seed: state.seed })) return undefined
  pickScene(state)
  return propsOf(state, state.style as string, state.size)
}

/** A path as typed: `~` is the home directory, and a relative path is under the session's directory. */
async function resolvePath($: EngineInterface, path: string): Promise<string> {
  if (path === '~' || path.startsWith('~/')) return `${(await $.env.get('HOME')) ?? ''}${path.slice(1)}`
  if (path.startsWith('/')) return path
  return `${(await $.session.cwd()).replace(/\/+$/, '')}/${path}`
}

/**
 * A GIF's bytes: `$.fs.read` up to its 4 MiB limit, and `base64 <path>` above it,
 * whose text the mod decodes itself, up to 32 MiB.
 */
async function readGifBytes($: EngineInterface, path: string): Promise<Uint8Array> {
  if (!(await $.fs.exists(path))) throw new Error(`${path} does not exist`)
  const st = await $.fs.stat(path)
  if (st.kind !== 'file') throw new Error(`${path} is not a file`)
  const size = st.size ?? 0
  if (size > MAX_BIG_GIF_BYTES) throw new Error(`${path} is ${Math.round(size / 1024 / 1024)} MiB, over the 32 MiB limit`)
  if (size <= MAX_READ_BYTES) return bytesOf((await $.fs.read(path, { as: 'bytes' })).base64)
  // macOS base64 takes its input file only after `-i`; GNU base64 reads `-i` as --ignore-garbage, which only
  // decoding uses, and the path as its input file.
  const bytes = bytesOf(await streamedStdout($, ['base64', '-i', path]))
  if (bytes.length !== size) throw new Error(`base64 gave ${bytes.length} bytes of ${size}`)
  return bytes
}

/**
 * A command's whole stdout, read piece by piece: `$.process.run` cuts stdout at
 * 4 MiB (measured), and a large GIF's base64 is longer.
 */
async function streamedStdout($: EngineInterface, argv: string[]): Promise<string> {
  const parts: string[] = []
  const errors: string[] = []
  const child = $.process.spawn({ argv })
  for (;;) {
    const step = await child.next()
    if (step.done) {
      if (step.value.code !== 0) throw new Error(`${argv[0]} failed: ${errors.join('').trim().slice(0, 200)}`)
      return parts.join('')
    }
    ;(step.value.stream === 'stdout' ? parts : errors).push(step.value.text)
  }
}

/**
 * Adds one name to the stored clip names or takes it out, over what the store holds now, so a clip another
 * window saved meanwhile stays listed.
 */
async function writeClipNames($: EngineInterface, name: string, keep: boolean): Promise<void> {
  await $.store.set(CLIPS_KEY, editNames(clipNames(await $.store.get(CLIPS_KEY)), name, keep))
}

/** Writes a new stamp, which makes every window load the clips again, this one too, and redraws the band. */
async function stampClips($: EngineInterface, state: State): Promise<void> {
  await $.store.set(CLIPS_REV_KEY, Math.random().toString(36).slice(2))
  await refreshClips($, state)
  $.ui.invalidate('ui.render')
}

/**
 * A GIF's bytes as a clip. One stretch of code that holds the hooks worker for about 20 seconds ends the worker
 * and unloads the mod, so a `$` call between two frames gives the worker back.
 */
async function convert($: EngineInterface, bytes: Uint8Array): Promise<Converted> {
  const steps = clipFromGif(bytes, CLIP_COLUMNS, BAND_ROWS)
  for (;;) {
    const step = steps.next()
    if (step.done === true) return step.value
    await $.clock.now()
  }
}

/** Turns a GIF into a clip, keeps it in the store under its name, and says what was kept. */
async function importGif($: EngineInterface, state: State, typed: string, name: string): Promise<string> {
  if (isPastedImage(typed)) return `cannot import ${typed}: Claude Code put the picture in place of the path you pasted. Type the path by hand, or paste the whole command at once.`
  const path = await resolvePath($, typed)
  let clip: Clip
  let dropped: number
  let frames: number
  try {
    ;({ clip, dropped, frames } = await convert($, await readGifBytes($, path)))
  } catch (err) {
    return `cannot import ${typed}: ${errorText(err)}`
  }
  const replaced = state.clips.has(name)
  try {
    await $.store.set(`${CLIP_PREFIX}${name}`, clip)
    await writeClipNames($, name, true)
    await stampClips($, state)
  } catch (err) {
    // A clip without its name would take room in the store, and no command could remove it.
    if (!replaced) await $.store.delete(`${CLIP_PREFIX}${name}`)
    return `cannot save ${name}: ${errorText(err)}. The store holds 4 MiB in all; /idle-art remove <name> frees room.`
  }
  const kept = dropped > 0 ? `${clip.frames.length} of ${frames} frames (the rest dropped to fit)` : `${frames} frames`
  return `${replaced ? 'replaced' : 'saved'} ${name}: ${kept}, ${clip.width}×${clip.height} cells. Use it with /idle-art ${name}; random draws it too.`
}

/** Deletes a clip the store lists, also one that is broken and so never loaded, because it takes room too. */
async function removeClip($: EngineInterface, state: State, name: string): Promise<string> {
  if (!clipNames(await $.store.get(CLIPS_KEY)).includes(name)) return `no saved clip is named ${name}`
  const wasChosen = state.cfg.style === name
  if (wasChosen) {
    state.cfg.style = 'random'
    await $.store.set('style', 'random')
  }
  await $.store.delete(`${CLIP_PREFIX}${name}`)
  await writeClipNames($, name, false)
  await stampClips($, state)
  return `removed ${name}${wasChosen ? '; the style is random again' : ''}`
}

function listText(state: State): string {
  const clips = [...state.clips].map(([name, c]) => `${name} (${c.frames.length} frames, ${c.width}×${c.height})`)
  return [`built in: ${STYLES.join(', ')}`, `saved clips: ${clips.length > 0 ? clips.join(', ') : 'none; add one with /idle-art import <gif path> <name>'}`].join('\n')
}

/** Stores a setting, redraws, and answers with the state. */
async function setting($: EngineInterface, state: State, key: 'enabled' | 'style' | 'delay', value: boolean | string | number): Promise<string> {
  if (key === 'enabled') state.cfg.enabled = value as boolean
  if (key === 'style') state.cfg.style = value as string
  if (key === 'delay') state.cfg.delaySec = value as number
  await $.store.set(key, value)
  $.ui.invalidate('ui.render')
  return statusText(state.cfg)
}

/** Stores the chosen style, and a turn already drawing takes it at once instead of at its end. */
async function chooseStyle($: EngineInterface, state: State, style: string): Promise<string> {
  if (style !== 'random' && !isStyle(style) && !state.clips.has(style)) return unknownText(style, [...state.clips.keys()])
  state.cfg.style = style
  if (state.since !== null) pickScene(state)
  return setting($, state, 'style', style)
}

async function apply($: EngineInterface, state: State, action: Action): Promise<string> {
  switch (action.kind) {
    case 'status':
      return statusText(state.cfg)
    case 'help':
      return helpText(state.cfg)
    case 'list':
      return listText(state)
    case 'error':
      return action.text
    case 'enable':
      return setting($, state, 'enabled', action.enabled)
    case 'delay':
      return setting($, state, 'delay', action.seconds)
    case 'style':
      return chooseStyle($, state, action.style)
    case 'import':
      return importGif($, state, action.path, action.name)
    case 'remove':
      return removeClip($, state, action.name)
  }
}

export const register: Register = on => {
  const state: State = { cfg: configOf(undefined, undefined, undefined, []), clips: new Map(), clipsMark: '', since: null, style: null, seed: 0, last: null }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await rereadOrStop($, state)
    await $.command.register({ name: 'idle-art', description: 'ASCII animation above the prompt while the model works: on, off, a scene, random, delay, import a GIF (idle-art)', argumentHint: '[on | off | <scene> | random | delay <n> | import <gif> <name> | list | remove <name> | help]', immediate: true })
    return r
  })

  // The band's draw reads no store: it draws from the settings the last read left.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const drawn = await next(e)
    if (!e.props.isWorking) endTurn(state)
    if (!state.cfg.enabled || e.surface !== 'terminal' || e.props.hasSurvey || !e.props.isWorking) return drawn
    const props = await sceneFor($, state, e.props)
    if (props === null) return drawn
    const { Box, Client } = $.ui.resolve(e)
    // What another plugin drew in the band stays above the picture.
    return (
      <Box flexDirection="column">
        {drawn}
        <Client key="idle-art" module="./scene.tsx" width={props.width} height={props.height} props={props} />
      </Box>
    )
  })

  // A scene under `random` that has run its time asks for the next; the answer's props start it in place.
  on('ui.message', async (_, e, next) => {
    if (e.element !== 'idle-art') return next(e)
    const props = nextScene(state, e.data)
    return props === undefined ? next(e) : { props }
  })

  // Each turn reads the settings at its start, so an on, an off or a style another window stored applies here
  // too, also while this window has the mod off and draws nothing.
  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    await rereadOrStop($, state)
    return r
  })

  // The band is not drawn idle between two turns, so the main loop's turn end is what starts the next
  // turn with a new style and its own delay.
  on('turn.complete', async (_, e, next) => {
    if (e.agentId === undefined) endTurn(state)
    return next(e)
  })

  on('command.run', { command: 'idle-art' }, async ($, e) => {
    await sync($, state)
    return { text: await apply($, state, parseArgs(e.args)) }
  })
}
