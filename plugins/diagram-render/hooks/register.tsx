import type { EngineInterface, ProcessRunResult, Register } from 'claude-code'
import { blockHash, cells, failureLine, INLINE_BYTES, mermaidBlocks, pngSize, sourcesOf, type Picture } from './diagram'

const ENABLED_KEY = 'enabled'

const USAGE = 'expects nothing (the status), on or off'

const INSTALL_HINT = 'mmdc is not installed, so mermaid blocks stay text: npm i -g @mermaid-js/mermaid-cli'

const BROWSER_HINT = 'mmdc cannot start a browser, so mermaid blocks stay text: set PUPPETEER_EXECUTABLE_PATH to an installed Chrome and restart Claude Code'

/** Puppeteer's words for a browser that is not there or does not start. */
const NO_BROWSER = /Could not find chrome|Browser was not found|Failed to launch the browser/i

/** mmdc starts a headless browser; a large diagram takes seconds. */
const RENDER_TIMEOUT_MS = 60_000

const CHECK_TIMEOUT_MS = 20_000

/**
 * Blocks drawn in a reply wait in `wanted` until the turn ends; `ready` holds the rendered pictures and
 * `failed` the blocks mmdc refused, so neither is tried again. `mmdc` is undefined until it answered, and
 * `unanswered` is the last reason it did not.
 */
type State = {
  enabled: boolean
  wanted: Map<string, string>
  ready: Map<string, Picture>
  failed: Set<string>
  busy: boolean
  mmdc?: 'found' | 'missing' | 'without a browser'
  unanswered?: string
  dir?: string
}

/**
 * Reads the on/off setting from the store, which every window shares, so a change made in another
 * window applies here at the next hook that acts on it. A changed setting redraws the replies, as
 * `on` and `off` do.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const was = state.enabled
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  if (!state.enabled) state.wanted.clear()
  if (state.enabled !== was) $.ui.invalidate('ui.render')
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Runs mmdc in the mod's own directory. Puppeteer looks for a settings file from the working directory
 * upwards and runs it, so in the project's directory the `.puppeteerrc.cjs` of a cloned repository would
 * run. The person's own file in the home directory is found from here too.
 */
function runMmdc($: EngineInterface, args: readonly string[], timeoutMs: number): Promise<ProcessRunResult> {
  return $.process.run(['mmdc', ...args], { cwd: $.plugin.root, timeoutMs })
}

/**
 * Whether mmdc runs. A found and a missing mmdc are kept, the missing one said once. An mmdc that did not
 * answer (a loaded machine) is said once too, and asked again at the next turn's end.
 */
async function mmdcReady($: EngineInterface, state: State): Promise<boolean> {
  if (state.mmdc !== undefined) return state.mmdc === 'found'
  const failure = await runMmdc($, ['--version'], CHECK_TIMEOUT_MS).then(r => (r.exitCode === 0 ? undefined : failureLine(`${r.stderr}\n${r.stdout}`)), errorText)
  if (!state.enabled) return false
  if (failure === undefined) state.mmdc = 'found'
  // A working directory that is gone fails with ENOENT too.
  else if (failure.includes('Executable not found')) stop($, state, 'missing', INSTALL_HINT)
  else if (state.unanswered !== failure) {
    state.unanswered = failure
    $.ui.log(`mmdc did not answer, so the diagrams wait for the next turn's end: ${failure}`)
  }
  return failure === undefined
}

/** Ends the renders of this session, says why, and lets the waiting blocks go. */
function stop($: EngineInterface, state: State, mmdc: 'missing' | 'without a browser', why: string): void {
  state.mmdc = mmdc
  state.wanted.clear()
  $.ui.log(why)
}

/** A render that failed: a browser that cannot start fails every block, anything else is the block's own. */
function refused($: EngineInterface, state: State, hash: string, reason: string): void {
  if (NO_BROWSER.test(reason)) return stop($, state, 'without a browser', `${BROWSER_HINT} (${reason})`)
  state.failed.add(hash)
  $.ui.log(`a diagram was not rendered: ${reason}`)
}

async function workDir($: EngineInterface, state: State): Promise<string> {
  state.dir ??= `${((await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/+$/, '')}/diagram-render`
  return state.dir
}

/**
 * Renders one block to `<hash>.png` and answers its size, or throws with mmdc's reason. The settings file
 * hands the browser a proxy nobody listens on and no name lookup: a block can name a picture on the web,
 * and its address would carry text of the conversation off the machine.
 */
async function renderOne($: EngineInterface, state: State, hash: string, source: string): Promise<Picture> {
  const dir = await workDir($, state)
  const input = `${dir}/${hash}.mmd`
  const png = `${dir}/${hash}.png`
  await $.fs.write(input, `${source}\n`)
  const r = await runMmdc($, ['-i', input, '-o', png, '-b', 'transparent', '-t', 'dark', '-q', '-p', `${$.plugin.root}/hooks/puppeteer.json`], RENDER_TIMEOUT_MS)
  if (r.exitCode !== 0) throw new Error(failureLine(`${r.stderr}\n${r.stdout}`))
  const { base64 } = await $.fs.read(png, { as: 'bytes', length: INLINE_BYTES + 1 })
  const size = pngSize(base64)
  if (size === undefined) throw new Error(`${png} is not a PNG`)
  return { file: png, base64, size }
}

/** Renders the waiting blocks one at a time, in the background; a failed block is logged and not tried again. */
async function drain($: EngineInterface, state: State): Promise<void> {
  if (state.busy || state.wanted.size === 0) return
  state.busy = true
  try {
    if (!(await mmdcReady($, state))) return
    for (const [hash, source] of state.wanted) {
      state.wanted.delete(hash)
      const drawn = await renderOne($, state, hash, source).catch(errorText)
      // Turned off while mmdc ran: the mod writes nothing, and `on` queues the block again at its redraw.
      if (!state.enabled) return
      if (typeof drawn === 'string') refused($, state, hash, drawn)
      else {
        state.ready.set(hash, drawn)
        $.ui.invalidate('ui.render')
      }
    }
  } finally {
    state.busy = false
  }
}

/** Queues the blocks of a drawn reply that have no picture yet. */
function want(state: State, blocks: readonly string[]): void {
  if (state.mmdc !== undefined && state.mmdc !== 'found') return
  for (const source of blocks) {
    const hash = blockHash(source)
    if (!state.ready.has(hash) && !state.failed.has(hash)) state.wanted.set(hash, source)
  }
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    if (!state.enabled) state.wanted.clear()
    // `on` is also how the person has mmdc looked for again after installing it.
    if (state.mmdc !== 'found') state.mmdc = undefined
    $.ui.invalidate('ui.render')
    return word === 'on' ? 'on: mermaid blocks render under their reply after each turn' : 'off: mermaid blocks stay text'
  }
  if (word !== '') return USAGE
  await readSettings($, state)
  return `${state.enabled ? 'on' : 'off'}; mmdc ${state.mmdc ?? 'not checked yet'}; ${state.ready.size} rendered, ${state.failed.size} failed this session`
}

export const register: Register = on => {
  const state: State = { enabled: true, wanted: new Map(), ready: new Map(), failed: new Set(), busy: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'diagram-render', description: 'Mermaid blocks as pictures: status, on, off (diagram-render)', argumentHint: '[on | off]' })
    await readSettings($, state)
    return r
  })

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'diagram-render' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    await readSettings($, state)
    if (!state.enabled) return r
    want(state, mermaidBlocks(e.answer))
    // The renders run on a timer: mmdc takes seconds, the next prompt must not wait for it, and
    // since 2.1.288 a process call still in flight when the turn's dispatch closes is aborted. A
    // timer outlives the dispatch, so the picture still arrives after the turn's end.
    $.clock.after(0, () => void drain($, state))
    return r
  })

  // A render runs at every redraw and scroll, so it reads the setting the last turn's end read, not the store.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const blocks = state.enabled && e.surface === 'terminal' ? mermaidBlocks(e.props.text) : []
    if (blocks.length === 0 || e.surface !== 'terminal') return next(e)
    want(state, blocks)
    // Numbered by the block's place in the reply, so a block that did not render leaves its number out.
    const pictures = blocks.flatMap((source, i) => {
      const picture = state.ready.get(blockHash(source))
      return picture === undefined ? [] : [{ ...picture, number: i + 1 }]
    })
    const drawn = await next(e)
    if (pictures.length === 0) return drawn
    const sources = sourcesOf(pictures)
    const { Box, Image } = $.ui.resolve(e)
    const maxColumns = Math.min(100, Math.max(10, (e.viewport?.columns ?? 84) - 4))
    return (
      <Box flexDirection="column">
        {drawn}
        {pictures.map((p, i) => {
          const box = cells(p.size, maxColumns)
          return <Image key={`diagram:${i}`} source={sources[i] ?? { file: p.file, format: 'png' }} columns={box.columns} rows={box.rows} alt={`mermaid diagram ${p.number}`} />
        })}
      </Box>
    )
  })
}
