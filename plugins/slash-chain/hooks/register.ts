import type { CommandRunInput, CommandRunResult, EngineInterface, PromptSubmitInput, Register, SkillPromptInput, ToolCallInput, ToolCallResult } from 'claude-code'
import { cancelledText, doneText, droppedWhy, FAIL_DESCRIPTION, FAIL_SCHEMA, FAIL_TOOL, failedWhy, failNote, parseChain, reasonOf, statusText, stepText, stoppedText, thrownWhy, turnWhy, type Step, type Wait } from './chain'

const ENABLED_KEY = 'enabled'
const COMMAND = 'slash-chain'
const USAGE = 'expects nothing (the status), stop, on or off'

/** The person's own input: the prompt's Enter or the bridge. */
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge'])

/**
 * The running chain: the step that runs, the steps after it, and what the step waits for. A step that
 * handed the model a prompt waits for its turn; one that opened a focused pane waits for that pane to close.
 * `submitted` is the prompt command's name as the engine resolved it, set when its line is submitted.
 * `turnEnded` and `paneClosed` hold an end that came before the step's run resolved.
 */
type Running = {
  step: Step
  left: Step[]
  index: number
  total: number
  wait: Wait
  sawPrompt: boolean
  submitted?: string
  turnEnded?: string
  pane?: string
  paneClosed: boolean
}

type State = { enabled: boolean; running?: Running }

type Next = (e: CommandRunInput) => Promise<CommandRunResult>

function startStep(state: State, step: Step, left: Step[], index: number, total: number): Running {
  const running: Running = { step, left, index, total, wait: 'run', sawPrompt: false, paneClosed: false }
  state.running = running
  return running
}

function stop($: EngineInterface, state: State, why: string): void {
  const r = state.running
  if (r === undefined) return
  state.running = undefined
  $.ui.log(stoppedText(r.step, why, r.left))
}

function cancel($: EngineInterface, state: State): string {
  const r = state.running
  if (r === undefined) return 'no chain runs'
  state.running = undefined
  const text = cancelledText(r.left)
  $.ui.log(text)
  return text
}

/** Runs the next step from a timer, because a command does not run from inside another's hook; the last one ends the chain. */
function advance($: EngineInterface, state: State, r: Running): void {
  const [step, ...left] = r.left
  if (step === undefined) {
    state.running = undefined
    $.ui.log(doneText(r.total))
    return
  }
  const next = startStep(state, step, left, r.index + 1, r.total)
  $.ui.log(stepText(next.index, next.total, step))
  $.clock.after(0, () => void runStep($, state, next))
}

function endTurn($: EngineInterface, state: State, r: Running, reason: string): void {
  if (reason === 'answer') advance($, state, r)
  else stop($, state, turnWhy(reason))
}

/** After a step's run resolved: wait for the turn it started or the pane it opened, else go on. */
function afterRun($: EngineInterface, state: State, r: Running): void {
  if (state.running !== r) return
  if (r.sawPrompt) {
    if (r.turnEnded === undefined) r.wait = 'turn'
    else endTurn($, state, r, r.turnEnded)
    return
  }
  if (r.pane !== undefined && !r.paneClosed) {
    r.wait = 'pane'
    return
  }
  advance($, state, r)
}

/** A step after the first, run as a plugin: the engine answers it as it would the typed command. */
async function runStep($: EngineInterface, state: State, r: Running): Promise<void> {
  if (state.running !== r) return
  try {
    await $.command.run({ command: r.step.command, args: r.step.args })
  } catch (err) {
    if (state.running === r) stop($, state, thrownWhy(err))
    return
  }
  afterRun($, state, r)
}

/**
 * Reads the on/off setting from the store, which every window shares, so a change made in another
 * window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
}

/** The typed first command of a chain runs with its own arguments alone; the steps after it wait their turn. */
async function runFirst($: EngineInterface, state: State, e: CommandRunInput, next: Next): Promise<CommandRunResult> {
  const chain = parseChain(e.args)
  if (chain.rest.length === 0) return next(e)
  await readSettings($, state)
  if (!state.enabled) return next(e)
  const step = { command: e.command, args: chain.head }
  const r = startStep(state, step, chain.rest, 1, chain.rest.length + 1)
  $.ui.log(stepText(1, r.total, step))
  let result: CommandRunResult
  try {
    result = await next({ ...e, args: chain.head })
  } catch (err) {
    if (state.running === r) stop($, state, thrownWhy(err))
    throw err
  }
  afterRun($, state, r)
  return result
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  state.enabled = on
  await $.store.set(ENABLED_KEY, on)
  if (!on && state.running !== undefined) cancel($, state)
  return on ? 'on: /a && /b runs /b once /a ended well' : 'off: the engine runs the first command alone, as it does without the mod'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  if (word === 'on' || word === 'off') return setEnabled($, state, word === 'on')
  if (word === 'stop') return cancel($, state)
  if (word !== '') return USAGE
  await readSettings($, state)
  const r = state.running
  return statusText(state.enabled, r === undefined ? undefined : { step: r.step, index: r.index, total: r.total, wait: r.wait })
}

/**
 * The model's report that the step it was handed failed: the chain stops before the next step. Only a step
 * that handed the main loop a prompt can be reported, because only that step waits on the model's turn.
 */
function failStep($: EngineInterface, state: State, e: ToolCallInput): ToolCallResult {
  const r = state.running
  if (r === undefined || !r.sawPrompt || e.agentId !== undefined) return { deny: 'no slash-chain step waits on this turn, so there is nothing to stop' }
  const reason = reasonOf(e as Record<string, unknown>)
  if (reason === undefined) return { deny: 'reason is required: say in one sentence why the step failed' }
  stop($, state, failedWhy(reason))
  return { result: 'The chain stopped; the steps after this one do not run.' }
}

/**
 * Whether a submission is the running step's own line, which a prompt command submits once. A step after the
 * first may be typed by an alias, so its line is told by its sender.
 */
function isOwnPrompt(e: PromptSubmitInput, r: Running): boolean {
  if (e.command === undefined || r.submitted !== undefined) return false
  return e.command.name === r.step.command || (e.origin.kind === 'plugin' && e.origin.name === COMMAND)
}

/**
 * Whether a skill's text is the running step's own. While the step waits in the engine's queue another turn can
 * run, and a skill the model opens there is not the step. A skill that runs as a fork submits no line, so its
 * name alone tells it.
 */
function isOwnSkill(e: SkillPromptInput, r: Running): boolean {
  if (r.wait !== 'run') return false
  if (isFork(e)) return e.skill === r.step.command || e.skill.endsWith(`:${r.step.command}`)
  return e.skill === r.submitted
}

function isFork(e: SkillPromptInput): boolean {
  return e.frontmatter.context === 'fork'
}

export const register: Register = on => {
  const state: State = { enabled: true }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await readSettings($, state)
    await $.command.register({ name: COMMAND, description: 'Runs /a && /b one after another: status, stop, on, off (slash-chain)', argumentHint: '[stop | on | off]', immediate: true })
    // Declared once at the start, so the tool list the prompt cache holds does not change mid-session.
    await $.tool.register({ name: FAIL_TOOL, description: FAIL_DESCRIPTION, inputSchema: FAIL_SCHEMA })
    return r
  })

  // A plugin's tool waits behind ToolSearch by default; this one is listed, so the model can call it at once.
  on('tool.describe', { tool: 'mcp__slash-chain__fail' }, async (_, e, next) => ({ ...(await next(e)), isDeferred: false }))

  on('tool.call', { tool: 'mcp__slash-chain__fail' }, async ($, e) => failStep($, state, e))

  on('command.run', { command: COMMAND }, async ($, e) => ({ text: await runCommand($, state, e.args) }))

  // Only a command whose arguments hold `&& /<name>` (SEPARATOR in chain.ts) runs this hook, so a single
  // command typed while a chain waits does not cancel it. The engine still names this plugin in front of
  // every command's output: it picks those names by a hook's `command` matcher alone, and a chain can start
  // with any command (measured on 2.1.281). A literal, so `claude plugin validate` prints the pattern.
  on('command.run', { args: /(?:^|\s)&&\s*\/[A-Za-z0-9_:.-]+(?=\s|$)/ }, async ($, e, next) => {
    // A new chain the person types while one waits ends the waiting one, then starts its own.
    if (state.running !== undefined && PERSON.has(e.origin.kind)) cancel($, state)
    return runFirst($, state, e, next)
  })

  // A step that hands the model a prompt waits for its turn; the text tells the model how to report a failure.
  on('skill.prompt', async (_, e, next) => {
    const result = await next(e)
    const r = state.running
    if (r === undefined || !isOwnSkill(e, r)) return result
    r.sawPrompt = true
    // A fork's agent is a subagent, whose `fail` call is refused, so it gets no line about the tool.
    return r.left.length === 0 || isFork(e) ? result : { ...result, text: `${result.text.trimEnd()}\n\n${failNote(r.index, r.total, r.left)}` }
  })

  on('ui.open', async (_, e, next) => {
    const result = await next(e)
    const r = state.running
    if (r?.wait === 'run' && e.focus === true && result.value?.isPlaced === true) r.pane = e.id
    return result
  })

  on('ui.close', async ($, e, next) => {
    const r = state.running
    if (r !== undefined && r.pane === e.id) {
      if (r.wait === 'pane') advance($, state, r)
      else r.paneClosed = true
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    const r = state.running
    // A subagent's turn ends inside the step's own; only the main loop's end is the step's.
    if (r === undefined || !r.sawPrompt || e.agentId !== undefined) return result
    if (r.wait === 'turn') endTurn($, state, r, e.reason)
    else if (r.wait === 'run') r.turnEnded = e.reason
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    const r = state.running
    if (r === undefined || !isOwnPrompt(e, r)) {
      if (PERSON.has(e.origin.kind)) cancel($, state)
      return next(e)
    }
    r.submitted = e.command?.name
    r.sawPrompt = true
    const result = await next(e)
    // A dropped prompt starts no turn, so nothing else would tell the chain that the step did not run.
    if (result.drop !== undefined && state.running === r) stop($, state, droppedWhy(result.drop))
    return result
  })
}
