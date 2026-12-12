import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import {
  DEFAULT_CODE,
  DEFAULT_PLAN,
  PLAN_NOTE,
  mainLoopMode,
  parseModel,
  planTriggerText,
  resolved,
  routeFor,
  sectionLines,
  startsWithPlanla,
  storedModel,
  switchText,
  type Line,
  type Route,
} from './split'

const ENABLED_KEY = 'enabled'
const PLAN_KEY = 'plan'
const CODE_KEY = 'code'

const USAGE = 'expects nothing (the status), on, off, plan <model> or code <model>'

const SECTION = { consumer: 'plan-split', key: 'models' }

/**
 * The on/off setting and the route as the store and the environment held them at the last read, the
 * main loop's permission mode as the last classic hook or plan-mode tool call told it, the model the
 * last routed main-loop request went to, and whether the sidebar holds the section now.
 */
type State = { enabled: boolean; route: Route; mode?: string; model?: string; inSidebar: boolean; entered: boolean; started: boolean }

/** How long the trigger waits for EnterPlanMode before it counts the entry as failed. */
const ENTER_TIMEOUT_MS = 10_000

type Entry = { kind: 'already' } | { kind: 'entered' } | { kind: 'failed'; reason: string }

/** The prompt input the trigger reads. */
type Submit = { text: string; command?: { name: string; args: string }; turnId?: string; context?: readonly string[] }

/** The section, standing in the sidebar while the pane is open, else `log` as one transcript line. */
async function toPerson($: EngineInterface, state: State, lines: Line[], log: string | undefined): Promise<void> {
  try {
    const taken = await $.sidebar.set({ ...SECTION, title: 'plan-split', lines, until: 'session', order: 7 })
    state.inSidebar = taken
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  if (log !== undefined) $.ui.log(log)
}

async function draw($: EngineInterface, state: State, log?: string): Promise<void> {
  await toPerson($, state, sectionLines(state.route, state.mode, state.model), log)
}

/** Drops the section and the conversation's mode and model, when the mod is turned off or a new conversation begins. */
async function dropSection($: EngineInterface, state: State): Promise<void> {
  state.model = undefined
  state.mode = undefined
  if (!state.inSidebar) return
  state.inSidebar = false
  try {
    await $.sidebar.clear(SECTION)
  } catch {
    // The sidebar mod went away since the section was drawn; there is nothing to drop.
  }
}

/** Seeds the main loop's permission mode from the engine, so a mod turned on names and routes its mode at once. */
async function seedMode($: EngineInterface, state: State): Promise<void> {
  const mode = (await $.state.get({ plugin: 'engine', key: 'mode' })).value
  if (typeof mode === 'string') state.mode = mode
}

/** The model ids Claude Code's own aliases stand for in this environment. */
async function aliasEnv($: EngineInterface): Promise<Route['env']> {
  return {
    ANTHROPIC_DEFAULT_FABLE_MODEL: await $.env.get('ANTHROPIC_DEFAULT_FABLE_MODEL'),
    ANTHROPIC_DEFAULT_OPUS_MODEL: await $.env.get('ANTHROPIC_DEFAULT_OPUS_MODEL'),
    ANTHROPIC_DEFAULT_SONNET_MODEL: await $.env.get('ANTHROPIC_DEFAULT_SONNET_MODEL'),
    ANTHROPIC_DEFAULT_HAIKU_MODEL: await $.env.get('ANTHROPIC_DEFAULT_HAIKU_MODEL'),
  }
}

/**
 * Reads the settings from the store, which every window shares, so a change made in another window
 * applies here at the next hook that acts on it. A mod turned off there drops its section, as `off` does.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const was = state.enabled
  const hadPlan = state.route.plan
  const hadCode = state.route.code
  state.enabled = (await $.store.get(ENABLED_KEY)) === true
  const plan = storedModel(await $.store.get(PLAN_KEY), DEFAULT_PLAN)
  const code = storedModel(await $.store.get(CODE_KEY), DEFAULT_CODE)
  state.route = { plan, code, env: await aliasEnv($) }
  if (was && !state.enabled) return dropSection($, state)
  // A window that learns "on" from the store seeds the mode, as `/plan-split on` typed here would, so its
  // status names the mode at once. Not on the first read: a session starts with no known mode until its
  // first prompt, and that read only learns the stored setting.
  if (!was && state.enabled && state.started) return seedMode($, state)
  // A model another window set reaches the open section here, as `/plan-split plan|code` would redraw it.
  if (state.enabled && state.inSidebar && (plan !== hadPlan || code !== hadCode)) await draw($, state)
}

const sidesText = (route: Route): string => `plan mode on ${resolved(route.plan, route.env)}, every other mode on ${resolved(route.code, route.env)}`

async function switchTo($: EngineInterface, state: State, on: boolean): Promise<string> {
  await $.store.set(ENABLED_KEY, on)
  state.enabled = on
  if (!on) {
    await dropSection($, state)
    return 'off: the main loop keeps the session model'
  }
  await seedMode($, state)
  await draw($, state)
  return `on: ${sidesText(state.route)}`
}

async function setModel($: EngineInterface, state: State, side: 'plan' | 'code', text: string): Promise<string> {
  const parsed = parseModel(text)
  if ('error' in parsed) return parsed.error
  await $.store.set(side === 'plan' ? PLAN_KEY : CODE_KEY, parsed.model)
  state.route = { ...state.route, [side]: parsed.model }
  if (state.enabled) await draw($, state)
  return `${side}: ${resolved(parsed.model, state.route.env)}`
}

function statusText(state: State): string {
  const now = state.mode === undefined ? '' : ` · mode now ${state.mode}`
  return `${state.enabled ? 'on' : 'off'}: ${sidesText(state.route)}${now}`
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  await readSettings($, state)
  const text = args.trim()
  if (text === 'on' || text === 'off') return switchTo($, state, text === 'on')
  const [word, ...rest] = text.split(/\s+/)
  if (word === 'plan' || word === 'code') return setModel($, state, word, rest.join(' '))
  return text === '' ? statusText(state) : USAGE
}

/** Whether a prompt is one the trigger acts on: plan-split is on, the prompt starts a turn and starts with `planla`. */
function startsTrigger(state: State, e: Submit): boolean {
  if (!state.enabled || e.turnId !== undefined) return false
  const text = planTriggerText(e.text, e.command)
  return text !== undefined && startsWithPlanla(text)
}

/** Enters plan mode through the engine, unless it is on already. A refusal, an error, a throw or no answer in time is a failure. */
async function enterPlanMode($: EngineInterface): Promise<Entry> {
  try {
    if ((await $.state.get({ plugin: 'engine', key: 'mode' })).value === 'plan') return { kind: 'already' }
    const timer = $.clock.sleep(ENTER_TIMEOUT_MS).then(() => 'timeout' as const)
    const r = await Promise.race([$.tool.call({ tool: 'EnterPlanMode' } as never), timer])
    if (r === 'timeout') return { kind: 'failed', reason: `no answer within ${ENTER_TIMEOUT_MS / 1000} s` }
    if (r.deny !== undefined) return { kind: 'failed', reason: r.deny }
    return r.isError === true ? { kind: 'failed', reason: 'the tool answered with an error' } : { kind: 'entered' }
  } catch (err) {
    return { kind: 'failed', reason: String(err) }
  }
}

/**
 * A prompt that starts with `planla` enters plan mode before the model reads it. The engine's own plan-mode
 * note reaches the model one request late on a plain prompt, so the prompt carries PLAN_NOTE beside it. A
 * failed entry stops the prompt, so the model never answers a planning request outside plan mode.
 */
async function planTrigger($: EngineInterface, state: State, e: Submit): Promise<'pass' | { drop: string } | 'noted'> {
  if (!startsTrigger(state, e)) return 'pass'
  const entry = await enterPlanMode($)
  if (entry.kind === 'already') return 'pass'
  if (entry.kind === 'failed') {
    const text = `plan mode could not be entered: ${entry.reason}`
    $.ui.log(text)
    return { drop: text }
  }
  state.mode = 'plan'
  state.entered = true
  return 'noted'
}

export const register: Register = on => {
  const state: State = { enabled: false, route: { plan: DEFAULT_PLAN, code: DEFAULT_CODE, env: {} }, inSidebar: false, entered: false, started: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({
      name: 'plan-split',
      description: 'Run plan mode on one model and every other mode on another: status, on, off, plan <model>, code <model> (plan-split)',
      argumentHint: '[on | off | plan <model> | code <model>]',
    })
    await readSettings($, state)
    state.started = true
    return r
  })

  // A /clear, a resume or a fork begins a new conversation: the old mode, model and section belong to the one
  // before and must not reach the new one. A compaction is the same conversation, so it keeps them. A hooks
  // reload arrives as a fresh module with a fresh state, so it needs no reset here.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.source === 'clear' || e.source === 'resume' || e.source === 'fork') {
      await dropSection($, state)
      state.entered = false
    }
    return next(e)
  })

  // The engine prints the plugin name in front of command text, so the texts do not repeat it.
  on('command.run', { command: 'plan-split' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  // Every prompt reads the settings, so the turn it starts routes as the store says; turn.step, which runs
  // at each model request, does not read the store.
  on('prompt.submit', async ($, e, next) => {
    await readSettings($, state)
    const trigger = await planTrigger($, state, e)
    if (trigger === 'pass') return next(e)
    if (typeof trigger === 'object') return trigger
    return next({ ...e, context: [...(e.context ?? []), PLAN_NOTE] })
  })

  // The permission mode reaches a function hook only through the classic hooks: a prompt's carries the mode
  // its turn starts in, a tool's the mode after it, so a Shift+Tab between two tool calls applies at the next.
  // The prompt hook of a `planla` prompt entered plan mode itself, and its classic event can carry the mode
  // from before that entry, so that one event keeps `plan`.
  on('classic.UserPromptSubmit', async (_, e, next) => {
    if (state.enabled) {
      state.mode = state.entered ? 'plan' : (mainLoopMode(e) ?? state.mode)
      state.entered = false
    }
    return next(e)
  })
  on('classic.PostToolUse', async (_, e, next) => {
    if (state.enabled) {
      state.mode = mainLoopMode(e) ?? state.mode
      state.entered = false
    }
    return next(e)
  })

  // An accepted EnterPlanMode or ExitPlanMode moves the mode at once, so the request right after it routes
  // to the new side. ExitPlanMode can land in default, acceptEdits or auto; all of them are the code side,
  // and the tool's classic PostToolUse names the exact one.
  // The generated tool-name union lacks both tools in a headless session, so the name is compared as text.
  on('tool.call', { tool: /^(EnterPlanMode|ExitPlanMode)$/ }, async (_, e, next) => {
    const r = await next(e)
    if (state.enabled && e.agentId === undefined && r.deny === undefined && r.isError !== true) state.mode = String(e.tool) === 'EnterPlanMode' ? 'plan' : 'default'
    return r
  })

  // A main-loop request goes to its mode's model. A subagent keeps its own, and a request with no known mode
  // keeps the session's. Each change of model is drawn, or logged while the sidebar is closed.
  on('turn.step', async function* ($, e, next) {
    if (!state.enabled || e.agentId !== undefined) return yield* next(e)
    const model = routeFor(state.mode, state.route)
    if (model === undefined) return yield* next(e)
    if (model !== state.model) {
      state.model = model
      await draw($, state, switchText(state.mode ?? '', model))
    }
    return yield* next(model === e.model ? e : { ...e, model })
  })
}
