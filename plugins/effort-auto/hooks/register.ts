import type {} from '../types/sidebar'
import type { EngineInterface, ModelCompleteResult, PromptSubmitInput, Register, TurnStepInput } from 'claude-code'
import { allowedLine, effortLine, keepsCacheAcrossEffort, levelFor, levelsOf, parseLevels, RATE_MAX_TOKENS, RATE_TIMEOUT_MS, RATER_MODEL, RATER_SYSTEM, raterPrompt, ratingOf, type Level, type Line, type Rating, type TurnEffort } from './effort'

const ENABLED_KEY = 'enabled'
const LEVELS_KEY = 'levels'

const USAGE = 'expects nothing (the status), on, off, or levels all | <level ...>'

/** The `classic.SessionStart` sources that put another conversation in this window. */
const NEW_CONVERSATION: readonly string[] = ['clear', 'resume', 'fork']

/** A subagent started in a rated turn: that turn's level, and whether its first request was checked. */
type Pin = { level: Level; checked: boolean }

/**
 * The on/off setting and the allowed levels as the store held them at the last read, the rating of the
 * person's last prompt, the rating of the last rated turn that started in this conversation, the effort of
 * the running and of the last ended main-loop turn, the session's effort as the last main-loop request
 * carried it, whether the sidebar holds the section now, and the level of each subagent a rated turn started.
 */
type State = {
  enabled: boolean
  allowed: Level[]
  rating?: Rating
  kept?: Rating
  current?: TurnEffort
  last?: TurnEffort
  session?: string | number
  inSidebar: boolean
  pins: Map<string, Pin>
}

const SECTION = { consumer: 'effort-auto', key: 'effort' }

/**
 * The person's section: standing in the sidebar while the pane is open, else one transcript line when
 * `log` is given, which only a rated turn's start gives, so a closed pane gets no line per turn.
 */
async function toPerson($: EngineInterface, state: State, lines: Line[], log: string | undefined): Promise<void> {
  try {
    const taken = await $.sidebar.set({ ...SECTION, title: 'effort', lines, until: 'session', order: 6 })
    state.inSidebar = taken
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  if (log !== undefined) $.ui.log(log)
}

/** One line about a step that failed: an entry in the sidebar's stream while it is open, else one transcript line. */
async function sayFailed($: EngineInterface, text: string): Promise<void> {
  try {
    if (await $.sidebar.set({ consumer: SECTION.consumer, key: 'failed', title: 'a step failed', lines: [{ text, kind: 'warn' }], until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed; the transcript takes the line.
  }
  $.ui.log(text)
}

/** The effort line once a request told the session's effort, and the allowed levels under it. */
function sectionLines(state: State): [Line, ...Line[]] {
  const known = state.current !== undefined || state.last !== undefined || state.session !== undefined
  const allowed = allowedLine(state.allowed)
  return known ? [effortLine(state.current, state.last, state.session), allowed] : [allowed]
}

/** Draws the section as the state holds it now; `logs` writes the effort line when the pane is closed. */
async function drawLine($: EngineInterface, state: State, logs: boolean): Promise<void> {
  const lines = sectionLines(state)
  await toPerson($, state, lines, logs ? lines[0].text : undefined)
}

/** Drops the section when the mod is turned off, also one drawn before a hooks reload, which `inSidebar` forgot. */
async function dropLine($: EngineInterface, state: State): Promise<void> {
  state.inSidebar = false
  try {
    await $.sidebar.clear(SECTION)
  } catch {
    // The sidebar mod went away since the section was drawn; there is nothing to drop.
  }
}

/** Forgets the rating, the one kept, the running turn and every subagent's level, and drops the section. */
async function turnOff($: EngineInterface, state: State): Promise<void> {
  state.rating = undefined
  state.kept = undefined
  state.current = undefined
  state.pins.clear()
  await dropLine($, state)
}

/**
 * Reads the on/off setting and the allowed levels from the store, which every window shares, so a change
 * made in another window applies here at the next hook that acts on it. A mod turned off there drops its
 * rating and its section, as `off` does; new allowed levels redraw the section.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const was = state.enabled
  const allowed = levelsOf(await $.store.get(LEVELS_KEY))
  const changed = allowed.join() !== state.allowed.join()
  state.allowed = allowed
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  if (!state.enabled && was) return turnOff($, state)
  if (changed && state.enabled && state.inSidebar) await drawLine($, state, false)
}

/** A rater call the engine refuses to send (a blocked model, a bad cap) reads as an unanswered one. */
const RATER_REFUSED: ModelCompleteResult = { isAnswered: false, reason: 'api-error', status: null, error: 'unknown', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }

/**
 * The level a prompt's turn runs at and whether the prompt named it, or undefined when the rater did not
 * answer with a level. The rater rates on the whole scale; a rated level the person does not allow is
 * moved to the nearest allowed one, and so is a level the rater calls named that the prompt does not hold.
 * A prompt that only sends the work on takes the level of the last rated turn, and none before the first.
 * An answer that comes after the mod was turned off writes and rates nothing.
 */
async function rate($: EngineInterface, state: State, text: string): Promise<Rating | undefined> {
  const r = await $.model.complete({ model: RATER_MODEL, system: RATER_SYSTEM, prompt: raterPrompt(text), effort: 'low', maxTokens: RATE_MAX_TOKENS, timeoutMs: RATE_TIMEOUT_MS }).catch(() => RATER_REFUSED)
  if (!state.enabled) return undefined
  if (!r.isAnswered) {
    await sayFailed($, `the rater did not answer (${r.reason}), so this turn keeps the session's effort`)
    return undefined
  }
  const rating = ratingOf(r.text, text)
  if (rating === undefined) {
    await sayFailed($, `the rater answered "${r.text.slice(0, 40)}", so this turn keeps the session's effort`)
    return undefined
  }
  if (rating === 'same') return state.kept && { ...state.kept, level: levelFor(state.kept, state.allowed), same: true }
  return { level: levelFor(rating, state.allowed), named: rating.named }
}

async function switchTo($: EngineInterface, state: State, on: boolean): Promise<string> {
  await $.store.set(ENABLED_KEY, on)
  state.enabled = on
  if (!on) {
    await turnOff($, state)
    return "off: every turn runs at the session's effort"
  }
  state.rating = undefined
  state.current = undefined
  return 'on: each prompt is rated and its turn runs at that effort'
}

/** `levels` shows the allowed levels; `levels all` or `levels <level ...>` stores them. */
async function setLevels($: EngineInterface, state: State, args: string): Promise<string> {
  if (args === '') {
    await readSettings($, state)
    return `allowed ${state.allowed.join(', ')}`
  }
  const levels = parseLevels(args)
  if (typeof levels === 'string') return levels
  await $.store.set(LEVELS_KEY, levels)
  state.allowed = levels
  if (state.enabled) await drawLine($, state, false)
  return `allowed ${levels.join(', ')}: a rated turn runs at the nearest of these, and a level a prompt names still applies`
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const text = args.trim()
  if (text === 'on' || text === 'off') return switchTo($, state, text === 'on')
  const [word, ...rest] = text.split(/\s+/)
  if (word === 'levels') return setLevels($, state, rest.join(' '))
  if (text !== '') return USAGE
  await readSettings($, state)
  return state.enabled ? `on · allowed ${state.allowed.join(', ')}` : 'off'
}

/**
 * Whether a prompt is the person's own request in words. A slash command's line does not say what its
 * prompt asks, and a skill can name its own effort; `ultrathink` makes the engine raise the turn itself. A
 * rating would overwrite both.
 */
function isRated(e: PromptSubmitInput): boolean {
  const typed = e.origin.kind === 'composer' || e.origin.kind === 'bridge'
  return typed && e.command === undefined && !/\bultrathink\b/i.test(e.text)
}

/** A rated main-loop turn's level, which the subagents it starts run at. */
const ratedLevel = (t: TurnEffort | undefined): Level | undefined => (t?.rated === true ? t.level : undefined)

/** Pins a started subagent to the level its parent runs at: the rated main-loop turn's, or its parent subagent's. */
function pinAgent(state: State, agentId: string, parent: string | undefined): void {
  const level = parent === undefined ? ratedLevel(state.current) : state.pins.get(parent)?.level
  if (level !== undefined) state.pins.set(agentId, { level, checked: false })
}

/**
 * A subagent's request goes out at its pinned level, on a model whose cache survives the change. Measured
 * on 2.1.284: a subagent's requests carry the session's effort. So one whose first request carries another
 * has its own effort in its definition, keeps it, and loses the pin.
 */
function subagentStep(state: State, e: TurnStepInput, agentId: string): TurnStepInput {
  const pin = state.pins.get(agentId)
  if (pin === undefined || !keepsCacheAcrossEffort(e.model)) return e
  if (!pin.checked) {
    pin.checked = true
    if (e.effort !== state.session) {
      state.pins.delete(agentId)
      return e
    }
  }
  return { ...e, effort: pin.level }
}

export const register: Register = on => {
  const state: State = { enabled: true, allowed: levelsOf(undefined), inSidebar: false, pins: new Map() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'effort-auto', description: "Run each turn at the effort its prompt needs: status, on, off, levels (effort-auto)", argumentHint: '[on | off | levels all | levels <level ...>]' })
    await readSettings($, state)
    return r
  })

  // /clear, a resume and a fork arrive only here. The last turn belongs to the conversation left behind; a
  // subagent of it that still runs keeps its level.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined || !NEW_CONVERSATION.includes(e.source)) return r
    state.rating = undefined
    state.kept = undefined
    state.current = undefined
    state.last = undefined
    await readSettings($, state)
    if (state.enabled && state.inSidebar) await drawLine($, state, false)
    return r
  })

  // The engine prints the plugin name in front of command text, so the texts do not repeat it.
  on('command.run', { command: 'effort-auto' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  // Only the person's own prompt, typed while the session is idle, is rated: a prompt typed over a running
  // turn, a task notification or a plugin's prompt leaves the next turn at the session's effort. So is a
  // prompt of a session whose model, asked at each prompt because /model changes it, would lose its cache.
  // Every prompt reads the settings, so the turn it starts runs as the store says; turn.step, which runs at
  // each model request, does not read the store.
  on('prompt.submit', async ($, e, next) => {
    await readSettings($, state)
    // A fresh prompt's rating replaces the last one, so a prompt that is not rated (a notification, a
    // prompt on a cache-losing model) clears a rating a dropped prompt left behind. A prompt over a
    // running turn keeps it, because that turn's requests read it.
    if (e.turnId === undefined) {
      const rated = state.enabled && isRated(e) && keepsCacheAcrossEffort(await $.session.model())
      state.rating = rated ? await rate($, state, e.text) : undefined
    }
    const r = await next(e)
    // A `!` command starts its turn with no prompt.submit, so it would run at a dropped prompt's level.
    if (r.drop !== undefined && e.turnId === undefined) state.rating = undefined
    return r
  })

  // A main-loop request of a rated turn runs at the rated effort, on a model whose cache survives the change.
  // Nothing is stored, so the next turn starts from the session's own effort. A turn's first request draws
  // the section, a turn that was not rated with the session's effort. A subagent's request runs at the
  // level of the rated turn that started it.
  on('turn.step', async function* ($, e, next) {
    if (!state.enabled) return yield* next(e)
    if (e.agentId !== undefined) return yield* next(subagentStep(state, e, e.agentId))
    const rating = keepsCacheAcrossEffort(e.model) ? state.rating : undefined
    if (state.current === undefined) {
      state.session = e.effort
      state.current = rating === undefined ? { rated: false, value: e.effort } : { rated: true, ...rating }
      // Kept here, not at the prompt: a prompt a hook beneath drops starts no turn to go on from.
      state.kept = rating ?? state.kept
      await drawLine($, state, rating !== undefined)
    }
    // A later request at another effort: a skill the model ran names its own, and keeps it.
    return yield* next(rating === undefined || e.effort !== state.session ? e : { ...e, effort: rating.level })
  })

  // A subagent started while a rated turn runs, directly or by one of its subagents, takes that level.
  on('agent.spawn', async (_, e, next) => {
    const r = await next(e)
    if (state.enabled && r.agentId !== undefined) pinAgent(state, r.agentId, e.parentAgentId)
    return r
  })

  // The rated effort ends with the turn: the section keeps it as the last turn's, beside the session's
  // effort. A subagent's level ends with its own run.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      state.pins.delete(e.agentId)
      return next(e)
    }
    // Free this turn's state before the store read, so a read that fails does not strand the section:
    // the next turn finds current clear and redraws. The read then applies an off from another window
    // (readSettings runs turnOff), and the last turn is drawn only while the mod is still on.
    const ended = state.current
    state.rating = undefined
    state.current = undefined
    await readSettings($, state)
    if (state.enabled && ended !== undefined) {
      state.last = ended
      await drawLine($, state, false)
    }
    return next(e)
  })
}
