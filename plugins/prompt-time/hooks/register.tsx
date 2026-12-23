import type { EngineInterface, Register, RenderElement, RenderInput } from 'claude-code'
import { emptyIndex, formatSent, indexPiece, isSameDay, type TranscriptIndex } from './time'

interface State {
  /** Time in epoch milliseconds, by the transcript row's uuid, which is also the drawn row's id. */
  times: Map<string, number>
  /** When each row was stored since the module loaded, by its uuid. */
  stored: Map<string, number>
  /**
   * When each prompt was submitted, by its text. The engine draws a prompt
   * under other ids before it stores it (the row while it enters, the queue's
   * preview), and stores a queued one only when it delivers it.
   */
  prompts: Map<string, number>
  /** The transcript file read last; empty until there is one, and a reply then looks for it again. */
  path: string
  /** The clock at the last look; 0 before the first one. */
  day: number
}

/** The most bytes one `$.fs.read` answers. */
const PIECE_BYTES = 4 * 1024 * 1024

/** How far back from its end a transcript is read. */
const MAX_BYTES = 64 * 1024 * 1024

/** A line logged while a resume or a branch replaces the transcript on the screen is lost. */
const NEW_TRANSCRIPT_MS = 1000

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Reads a transcript from its end back to the oldest row a resume shows. */
async function readTranscript($: EngineInterface, path: string): Promise<TranscriptIndex> {
  const index = emptyIndex()
  let { size: end } = await $.fs.stat(path)
  const stop = Math.max(0, end - MAX_BYTES)
  let rest = ''
  while (end > stop && !index.isComplete) {
    const offset = Math.max(stop, end - PIECE_BYTES)
    rest = indexPiece(index, (await $.fs.read(path, { offset, length: end - offset })) + rest, offset === 0)
    end = offset
  }
  return index
}

/** Takes over the times of the messages the session already shows, once per transcript; without a path, of the running session's. */
async function loadTranscript($: EngineInterface, state: State, given?: string): Promise<void> {
  try {
    const path = given ?? (await $.session.info()).transcriptPath
    // A session that keeps no transcript has the empty path.
    if (path === state.path) return
    state.path = path
    // The file of a new session, and of a `--fork-session` start with its earlier messages, is written at the first prompt.
    if (!(await $.fs.exists(path))) {
      state.path = ''
      return
    }
    const index = await readTranscript($, path)
    for (const [id, at] of index.times) state.times.set(id, at)
    // The messages can be drawn before the read ended.
    if (index.times.size > 0) $.ui.invalidate('ui.render')
    if (index.broken > 0) $.ui.log(`${index.broken} transcript lines are not JSON: ${path}`, { to: 'debug' })
  } catch (err) {
    $.clock.after(NEW_TRANSCRIPT_MS, () => $.ui.log(`earlier messages have no time, the transcript was not read: ${errorText(err)}`))
  }
}

/** The time of a drawn row. Only a stored row keeps its id, so only its time is kept. */
function timeOf(state: State, id: string, text?: string): number | undefined {
  const known = state.times.get(id)
  if (known !== undefined) return known
  const stored = state.stored.get(id)
  const at = (text === undefined ? undefined : state.prompts.get(text.trim())) ?? stored
  if (at !== undefined && stored !== undefined) state.times.set(id, at)
  return at
}

/** The clock; on a new day every row is drawn again, because yesterday's rows show their date from now on. */
async function look($: EngineInterface, state: State): Promise<number> {
  const now = await $.clock.now()
  if (state.day !== 0 && !isSameDay(new Date(state.day), new Date(now))) $.ui.invalidate('ui.render')
  state.day = now
  return now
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
  const state: State = { times: new Map(), stored: new Map(), prompts: new Map(), path: '', day: 0 }

  // A hooks reload empties the module's memory and raises this event alone.
  on('session.start', async ($, e, next) => {
    await look($, state)
    $.clock.after(0, () => loadTranscript($, state))
    return next(e)
  })

  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined || e.source === 'compact') return r
    state.prompts.clear()
    if (e.source === 'clear') {
      state.times.clear()
      state.stored.clear()
      state.path = ''
    } else $.clock.after(0, () => loadTranscript($, state, e.transcript_path))
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    const text = e.text.trim()
    const at = await look($, state)
    state.prompts.set(text, at)
    const r = await next(e)
    // A prompt a hook dropped is never drawn, so its time must not reach a later row.
    if (r.drop !== undefined && state.prompts.get(text) === at) state.prompts.delete(text)
    return r
  })

  // Raised before the row is drawn, with the id it is drawn under.
  on('session.append', { door: ['prompt', 'delivery', 'response'] }, async ($, e, next) => {
    state.stored.set(e.uuid, await look($, state))
    if (state.path === '' && e.door === 'response') $.clock.after(0, () => loadTranscript($, state))
    return next(e)
  })

  on('ui.render', { component: 'UserMessage' }, async ($, e, next) =>
    stamped($, e, await next(e), timeOf(state, e.requestId, e.props.text)))

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) =>
    stamped($, e, await next(e), timeOf(state, e.requestId)))
}
