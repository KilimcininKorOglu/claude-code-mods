import type {} from '../types/sidebar'
import type { EngineInterface, Register, Timer } from 'claude-code'
import { blockedLines, DEFAULT_MAX_POKES, decide, eventLines, isKeepWarmOrigin, isPersonOrigin, limitLines, limitOf, limitText, limitWait, limitWaitLines, POKE_TEXT, pokeDelay, pokeLines, statusText, type LimitWait, type Line } from './poke'

const ENABLED_KEY = 'enabled'
const LIMIT_KEY = 'limit'

const USAGE = 'expects nothing (the status), on, off or limit <n>'

/**
 * The on/off setting, the limit, the prompts sent for one stretch of failures, how the last turn ended, and the continue prompt waiting on its timer, so a prompt of the person or `off` can cancel it.
 * `epoch` counts what ended a stretch: work still in flight then belongs to a stretch that is over.
 * `queued` holds what the person sent while the running turn was still at work, and `failure` the kind and
 * the text of the error that just ended a turn, because `turn.complete` names neither. `keepWarm` is the
 * text of cache-warm's prompt until its turn starts, and `isKeepWarm` whether the running turn is that one.
 */
type State = {
  enabled: boolean
  max: number
  pokes: number
  limitLogged: boolean
  lastReason?: string
  pending?: Timer
  epoch: number
  queued: string[]
  failure?: Failure
  keepWarm?: string
  isKeepWarm: boolean
}

/** `epoch` is the state's at the error, so what the person sends right after it still counts. */
type Failure = { error: string; text: string; epoch: number }

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line. The model reads nothing of this; it reads the continue prompt itself.
 */
async function toPerson($: EngineInterface, key: string, title: string, lines: Line[]): Promise<void> {
  try {
    if (await $.sidebar.set({ consumer: 'error-poke', key, title, lines, until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(lines.map(l => l.text).join('\n'))
}

/**
 * Sends the continue prompt when its timer fires, unless the stretch ended meanwhile: the person spoke, the
 * conversation changed, or the mod was turned off in any window. It goes out as the person's own words
 * (`asUser`), so the model reads the text alone, without the `The error-poke plugin sent a message:` frame.
 * A settings read that fails and a dropped or failed submit are reported, never retried, and a mod turned
 * off by then stays silent.
 */
async function pokeIfOn($: EngineInterface, state: State): Promise<void> {
  const epoch = state.epoch
  try {
    await readSettings($, state)
    if (epoch !== state.epoch) return
    const { drop } = await $.prompt.submit({ text: POKE_TEXT, asUser: true })
    if (drop !== undefined && state.enabled) await toPerson($, 'dropped', 'continue prompt dropped', eventLines('the continue prompt was dropped', drop))
  } catch (err) {
    if (state.enabled) await toPerson($, 'failed', 'continue prompt not sent', eventLines('the continue prompt was not submitted', String(err)))
  }
}

/**
 * Until when a usage limit holds the continue prompt back, read from the session's limits and the error's
 * text. Only a rate-limit error is held: a full limit stops no request while usage credits pay for it, so a
 * lost connection there takes the usual wait. A read that fails is said once and leaves that wait in place.
 */
async function readLimitWait($: EngineInterface, failure: Failure | undefined, now: number): Promise<LimitWait | undefined> {
  if (failure?.error !== 'rate_limit') return undefined
  try {
    return limitWait((await $.session.usage()).rateLimits, failure.text, now)
  } catch (err) {
    await toPerson($, 'limit-read', 'usage limits not read', eventLines('the usage limits were not read, the usual wait applies', String(err)))
    return undefined
  }
}

/** Acts on one main-loop turn that ended: a continue prompt, the limit, or nothing. */
async function afterTurn($: EngineInterface, state: State, reason: string, failure: Failure | undefined, epoch: number): Promise<void> {
  // The person spoke after the error and before this: a slash command queued behind the turn that died is
  // submitted in the same millisecond as the turn's end.
  if (epoch !== state.epoch) return
  const decision = decide(reason, failure?.error, state.pokes, state.max)
  if (decision === 'blocked') {
    await toPerson($, 'blocked', 'turn not continued', blockedLines(failure?.error ?? ''))
    return
  }
  if (decision === 'idle') {
    settle(state, reason)
    return
  }
  if (decision === 'limit') {
    if (state.limitLogged) return
    state.limitLogged = true
    await toPerson($, 'limit', 'continue prompts stopped', limitLines(state.max))
    return
  }
  await armPoke($, state, failure, epoch)
}

/** What a turn that needs no continue prompt changes. */
function settle(state: State, reason: string): void {
  // The API answered, so the failures are no longer in a row. A prompt that waits still goes out: the turn
  // that answered may be a background task's, and the work cut off before it is not done.
  if (reason === 'answer') countFromZero(state)
  // The person stopped the work, so nothing restarts it behind their back.
  if (reason === 'aborted') resetCount(state)
}

/** Sets the timer of one continue prompt and says when it goes out, unless the stretch ended meanwhile. */
async function armPoke($: EngineInterface, state: State, failure: Failure | undefined, epoch: number): Promise<void> {
  state.pokes += 1
  const now = await $.clock.now()
  const wait = await readLimitWait($, failure, now)
  if (epoch !== state.epoch) return
  state.pending?.cancel()
  state.pending = $.clock.after(wait === undefined ? pokeDelay(state.pokes, failure?.text) : wait.until - now, () => {
    state.pending = undefined
    void pokeIfOn($, state)
  })
  const lines = wait === undefined ? pokeLines(state.pokes, state.max, failure?.text) : limitWaitLines(wait, now, state.pokes, state.max)
  await toPerson($, `poke-${state.pokes}`, 'turn continued after an API error', lines)
}

/** Writes the limit the person set; it holds across sessions, because it lives in $.store. */
async function setLimit($: EngineInterface, state: State, arg: string): Promise<string> {
  const limit = limitOf(arg)
  if (limit === undefined) return limitText(undefined)
  state.max = limit
  await $.store.set(LIMIT_KEY, limit)
  return limitText(limit)
}

/** The stored limit, or the default when nothing is stored and when the stored value is not one. */
async function readLimit($: EngineInterface): Promise<number> {
  const stored = await $.store.get(LIMIT_KEY)
  return typeof stored === 'number' && limitOf(String(stored)) !== undefined ? stored : DEFAULT_MAX_POKES
}

/** The next failure is the first of a stretch: its continue prompt waits seconds again, not minutes. */
function countFromZero(state: State): void {
  state.pokes = 0
  state.limitLogged = false
}

/**
 * Starts the count again; a continue prompt still waiting is not sent once the person spoke, turned the mod
 * off or changed the conversation.
 */
function resetCount(state: State): void {
  state.epoch += 1
  countFromZero(state)
  state.pending?.cancel()
  state.pending = undefined
}

/**
 * Reads the on/off setting and the limit from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it. A mod turned off there starts its count
 * again here, as `off` does.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const was = state.enabled
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.max = await readLimit($)
  if (was && !state.enabled) resetCount(state)
}

export const register: Register = on => {
  const state: State = { enabled: true, max: DEFAULT_MAX_POKES, pokes: 0, limitLogged: false, epoch: 0, queued: [], isKeepWarm: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    // First, so a failed read of the store leaves the person a command to run.
    await $.command.register({
      name: 'error-poke',
      description: 'Continue automatically after a turn an API error killed: status, on, off, limit (error-poke)',
      argumentHint: '[on | off | limit <n>]',
      immediate: true,
    })
    // A reload runs this hook again over the same conversation, so the count and a waiting continue prompt
    // stand: only the person and the switch start the count again. A first start begins at zero anyway.
    await readSettings($, state)
    return r
  })

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'error-poke' }, async ($, e) => {
    const arg = String(e.args ?? '').trim()
    // The status after a change also shows the other setting as the store holds it.
    await readSettings($, state)
    if (arg === 'on' || arg === 'off') {
      state.enabled = arg === 'on'
      await $.store.set(ENABLED_KEY, state.enabled)
      resetCount(state)
    } else if (arg.startsWith('limit')) {
      return { text: await setLimit($, state, arg.slice(5).trim()) }
    } else if (arg !== '') {
      return { text: USAGE }
    }
    return { text: statusText(state.enabled, state.pokes, state.max, state.lastReason) }
  })

  // The origin decides, and the text is kept only to know the prompt's own turn; it passes through untouched.
  // A prompt whose origin the engine does not name is left alone, so a missing origin cannot fail this hook.
  // The count starts again before the prompt goes on, so a waiting continue prompt cannot overtake it.
  on('prompt.submit', async (_, e, next) => {
    const origin = e.origin as { kind?: string; name?: string } | undefined
    if (isPersonOrigin(origin)) {
      resetCount(state)
      if (e.turnId !== undefined) state.queued.push(e.text)
    }
    if (isKeepWarmOrigin(origin)) state.keepWarm = e.text
    return next(e)
  })

  // A prompt the person sent into a turn that then died starts its own turn at once (measured: 11 ms after
  // the end), and the person has said what comes next. One the model read before the turn died starts none,
  // and another turn, such as a background task's, continues nothing: both leave the continue prompt waiting.
  on('turn.start', async (_, e, next) => {
    if (e.agentId === undefined) {
      if (state.queued.some(q => e.text === q || (q !== '' && e.text.includes(q)))) resetCount(state)
      state.queued = []
      state.isKeepWarm = e.text === state.keepWarm
      state.keepWarm = undefined
    }
    return next(e)
  })

  // A /clear, a resume or a branch puts another conversation under the running process, and the turn that
  // died is not in it. A compaction keeps the conversation, and a subagent's start belongs to its own run.
  on('classic.SessionStart', async (_, e, next) => {
    if (e.agent_id === undefined && e.source !== 'compact') {
      resetCount(state)
      state.lastReason = undefined
    }
    return next(e)
  })

  // It comes just before the turn.complete of the same turn (measured: 1 to 12 ms).
  on('classic.StopFailure', async (_, e, next) => {
    if (e.agent_id === undefined) state.failure = { error: e.error, text: e.last_assistant_message ?? '', epoch: state.epoch }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const failure = state.failure
    const epoch = failure?.epoch ?? state.epoch
    state.failure = undefined
    const r = await next(e)
    state.lastReason = e.reason
    await readSettings($, state)
    // cache-warm's own turn did no work, so there is nothing to continue: the prompt would start old work.
    const hasNoWork = state.isKeepWarm && e.reason === 'error'
    state.isKeepWarm = false
    if (state.enabled && !hasNoWork) await afterTurn($, state, e.reason, failure, epoch)
    return r
  })
}
