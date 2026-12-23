import type { EngineInterface, Register } from 'claude-code'
import { addedText, contextText, droppedText, listText, noSuchText, NOT_YOURS_TEXT, OFF_TEXT, parseArgs, pinsKey, sentText, type Action } from './pins'

const ENABLED_KEY = 'enabled'

/** The session on the screen, whose notes the hooks read from the store each time they act. */
type State = { sessionId?: string }

/** Every window shares the store, so the setting and the notes are read where they act, never kept in memory. */
async function isOn($: EngineInterface): Promise<boolean> {
  return (await $.store.get(ENABLED_KEY)) === true
}

async function loadPins($: EngineInterface, sessionId: string): Promise<string[]> {
  const stored = await $.store.get(pinsKey(sessionId))
  return Array.isArray(stored) ? stored.filter((p): p is string => typeof p === 'string') : []
}

async function dropPin($: EngineInterface, sessionId: string, index: number): Promise<string> {
  const pins = await loadPins($, sessionId)
  const text = pins[index - 1]
  if (text === undefined) return noSuchText(index, pins.length)
  pins.splice(index - 1, 1)
  await $.store.set(pinsKey(sessionId), pins)
  return droppedText(index, text)
}

async function addPin($: EngineInterface, sessionId: string, text: string): Promise<string> {
  const pins = [...await loadPins($, sessionId), text]
  await $.store.set(pinsKey(sessionId), pins)
  return addedText(pins.length, text)
}

async function runCommand($: EngineInterface, state: State, action: Action, originKind: string): Promise<string> {
  // The notes reach the model framed as the person's own, so only the person's own hand works the
  // command: a plugin or an automated caller may neither read nor toggle nor change the notes.
  if (originKind !== 'composer' && originKind !== 'bridge') return NOT_YOURS_TEXT
  const sessionId = state.sessionId ??= await $.session.id()
  if (action.kind === 'enable') await $.store.set(ENABLED_KEY, action.on)
  const enabled = await isOn($)
  if (action.kind === 'enable' || action.kind === 'list') return listText(enabled, await loadPins($, sessionId))
  if (!enabled) return OFF_TEXT
  return action.kind === 'drop' ? dropPin($, sessionId, action.index) : addPin($, sessionId, action.text)
}

/**
 * The notes of the conversation that starts. /clear and /branch start a new session and the notes of the one
 * left go with it; any other start takes the notes stored under its own id. A process started with
 * --fork-session names no parent, so it has nothing to take.
 */
async function pinsAt($: EngineInterface, left: string | undefined, sessionId: string, source: string): Promise<string[]> {
  if (left === undefined || left === sessionId || (source !== 'clear' && source !== 'fork')) return loadPins($, sessionId)
  const pins = await loadPins($, left)
  if (pins.length > 0) await $.store.set(pinsKey(sessionId), pins)
  return pins
}

export const register: Register = on => {
  const state: State = {}

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'pin-note', description: 'Pin notes the model gets again after each compaction and /clear: a note, drop <n>, on, off, or nothing for the list (pin-note)', argumentHint: '[<note> | drop <n> | on | off]' })
    state.sessionId = await $.session.id()
    return r
  })

  // The engine prints the plugin name in front of command text, so the texts do not repeat it.
  on('command.run', { command: 'pin-note' }, async ($, e) => ({ text: await runCommand($, state, parseArgs(String(e.args ?? '')), e.origin.kind) }))

  // A compaction or /clear starts the main loop's context again, so the notes go into it word for word.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined) return r
    const left = state.sessionId
    state.sessionId = e.session_id
    // An off mod (here or in another window) carries nothing: the notes stay under the id they were pinned in.
    if (!await isOn($)) return r
    const pins = await pinsAt($, left, e.session_id, e.source)
    if (pins.length === 0 || (e.source !== 'compact' && e.source !== 'clear')) return r
    $.ui.log(sentText(pins.length, e.source))
    return { ...r, additionalContext: [...(r.additionalContext ?? []), contextText(pins, e.source)] }
  })
}
