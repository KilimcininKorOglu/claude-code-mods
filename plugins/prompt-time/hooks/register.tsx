import type { EngineInterface, Register, RenderElement, RenderInput } from 'claude-code'
import { formatSent, indexTranscript } from './time'

interface State {
  /** Time in epoch milliseconds, by the transcript row's uuid, which is also the drawn row's id. */
  times: Map<string, number>
  /** When each row was stored since the module loaded, by its uuid. */
  stored: Map<string, number>
  /**
   * The last submitted prompt. The engine can draw one prompt under two ids
   * (a row while it enters, then the stored message), so every new row with
   * its text takes its time, until the next prompt.
   */
  pending: { at: number; text: string } | null
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** `$.fs.read` rejects a file over 4 MiB, and it has no ranged read. */
const MAX_READ_BYTES = 4 * 1024 * 1024

/**
 * Reads the send times of a transcript's messages, for a resumed session. A
 * transcript over the read limit is skipped: its rows stay without a time,
 * and messages sent from now on still get one.
 */
async function loadTranscript($: EngineInterface, state: State, path: string): Promise<void> {
  let text: string
  try {
    if (!(await $.fs.exists(path))) return
    const { size } = await $.fs.stat(path)
    if (size > MAX_READ_BYTES) {
      $.ui.log(`earlier messages have no time: the transcript is ${Math.round(size / 1024 / 1024)} MiB, over the 4 MiB read limit: ${path}`, { to: 'debug' })
      return
    }
    text = await $.fs.read(path)
  } catch (err) {
    $.ui.log(`cannot read the transcript ${path}: ${errorText(err)}`)
    return
  }
  const index = indexTranscript(text)
  for (const [id, at] of index.times) state.times.set(id, at)
  // The resumed messages can be drawn before this hook ran.
  if (index.times.size > 0) $.ui.invalidate('ui.render')
  if (index.broken > 0) $.ui.log(`${index.broken} transcript lines are not JSON: ${path}`, { to: 'debug' })
}

/** The time of a drawn row. Only a stored row keeps its id, so only its time is kept. */
function timeOf(state: State, id: string, text?: string): number | undefined {
  const known = state.times.get(id)
  if (known !== undefined) return known
  const stored = state.stored.get(id)
  const at = text !== undefined && state.pending?.text === text.trim() ? state.pending.at : stored
  if (at !== undefined && stored !== undefined) state.times.set(id, at)
  return at
}

/** The engine's drawing with the time in a dim line beneath it; a row without a known time stays as it was drawn. */
async function stamped($: EngineInterface, e: RenderInput, drawn: RenderElement, at: number | undefined): Promise<RenderElement> {
  if (at === undefined) return drawn
  const { Box, Text } = $.ui.resolve(e)
  return (
    <Box flexDirection="column">
      {drawn}
      <Text dimColor>{formatSent(new Date(at), new Date(await $.clock.now()))}</Text>
    </Box>
  )
}

export const register: Register = on => {
  const state: State = { times: new Map(), stored: new Map(), pending: null }

  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined || e.source === 'compact') return r
    if (e.source === 'clear') {
      state.times.clear()
      state.stored.clear()
    } else await loadTranscript($, state, e.transcript_path)
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    const pending = { at: await $.clock.now(), text: e.text.trim() }
    state.pending = pending
    const r = await next(e)
    // A prompt a hook dropped is never drawn, so its time must not reach a later row.
    if (r.drop !== undefined && state.pending === pending) state.pending = null
    return r
  })

  // Raised before the row is drawn, with the id it is drawn under.
  on('session.append', { door: ['prompt', 'delivery', 'response'] }, async ($, e, next) => {
    state.stored.set(e.uuid, await $.clock.now())
    return next(e)
  })

  on('ui.render', { component: 'UserMessage' }, async ($, e, next) =>
    stamped($, e, await next(e), timeOf(state, e.requestId, e.props.text)))

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) =>
    stamped($, e, await next(e), timeOf(state, e.requestId)))
}
