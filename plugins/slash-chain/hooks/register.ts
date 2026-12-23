import type { CommandRunInput, CommandRunResult, EngineInterface, PromptSubmitInput, Register, SkillPromptInput, ToolCallInput, ToolCallResult } from 'claude-code'
import { busyText, cancelledText, doneText, droppedWhy, FAIL_DESCRIPTION, FAIL_SCHEMA, FAIL_TOOL, failedWhy, failNote, parseChain, reasonOf, statusText, stepText, stoppedText, thrownWhy, turnWhy, workIds, workText, type Step, type Wait } from './chain'

const ENABLED_KEY = 'enabled'
const COMMAND = 'slash-chain'
const USAGE = 'expects nothing (the status), stop, on or off'

/**
 * How long a finished step waits before the next one is handed to the engine. The engine runs a handed command
 * after everything in its queue and no call takes it back, so what the person typed during the turn goes first
 * here, and a chain it cancels hands over nothing more.
 */
const STEP_GAP_MS = 300

/**
 * How long a headless turn's end is held after the timer for the next step was set, so the step is in the queue
 * when it is through: `claude -p` ends with the first turn that leaves the queue empty. A command's own end is
 * not held, because the engine refuses a command while another's hook runs.
 */
const HEADLESS_HOLD_MS = 50

/** A `/resume` and a `/branch` draw the new transcript after their hook, and a line written before it is lost. */
const NEW_TRANSCRIPT_MS = 1000

/** The engine's commands that change the conversation, by every name they are typed with. */
const SWITCHES: ReadonlySet<string> = new Set(['clear', 'reset', 'new', 'resume', 'continue', 'branch', 'fork'])

/** The person's own input: the prompt's Enter, the bridge, or the prompt of a headless run. */
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])

/**
 * The running chain: the step that runs, the steps after it, and what the step waits for. A step that
 * handed the model a prompt waits for its turn; one that opened a focused pane waits for that pane to close.
 * `before` is the command of the step before it. `isSent` is set once the step's command is with the engine.
 * `submitted` is the prompt command's name as the engine resolved it, set when its line is submitted.
 * `started` holds the ids of the background work its tools started, and `work` names what of it still ran when the
 * main loop last stopped. `turnEnded` and `paneClosed` hold an end that came before the step's run resolved.
 */
type Running = {
  step: Step
  before?: string
  left: Step[]
  index: number
  total: number
  wait: Wait
  isSent: boolean
  sawPrompt: boolean
  submitted?: string
  turnEnded?: string
  pane?: string
  paneClosed: boolean
  started: Set<string>
  work: string[]
}

type State = { enabled: boolean; hasTool: boolean; isHeadless: boolean; running?: Running }

type Next = (e: CommandRunInput) => Promise<CommandRunResult>

function startStep(state: State, step: Step, left: Step[], index: number, total: number): Running {
  const running: Running = { step, left, index, total, wait: 'run', isSent: false, sawPrompt: false, paneClosed: false, started: new Set(), work: [] }
  state.running = running
  return running
}

function stop($: EngineInterface, state: State, why: string): void {
  const r = state.running
  if (r === undefined) return
  state.running = undefined
  $.ui.log(stoppedText(r.step, why, r.left))
}

/** Ends the chain and says so; a step already with the engine runs to its end all the same. */
function cancel(state: State): string {
  const r = state.running
  if (r === undefined) return 'no chain runs'
  state.running = undefined
  return r.isSent ? cancelledText(r.left, r.step) : cancelledText([r.step, ...r.left])
}

/** Whether a cancel would keep a step from running. */
function hasMore(r: Running): boolean {
  return !r.isSent || r.left.length > 0
}

/** Whether the chain itself changed the conversation: the change is told while the step runs, or just after it. */
function isSwitching(r: Running): boolean {
  return SWITCHES.has(r.isSent ? r.step.command : (r.before ?? ''))
}

/** Makes the next step the running one and hands it back; the last one ends the chain. */
function advance($: EngineInterface, state: State, r: Running): Running | undefined {
  const [step, ...left] = r.left
  if (step !== undefined) return Object.assign(startStep(state, step, left, r.index + 1, r.total), { before: r.step.command })
  state.running = undefined
  $.ui.log(doneText(r.total))
  return undefined
}

/**
 * After a turn of the step ended. An answer that left background work running is no end yet: the engine wakes
 * the model when that work ends, and the turn it wakes is measured the same way.
 */
function endTurn($: EngineInterface, state: State, r: Running, reason: string): Running | undefined {
  if (reason !== 'answer') {
    stop($, state, turnWhy(reason))
    return undefined
  }
  if (r.work.length === 0 || r.left.length === 0) return advance($, state, r)
  if (r.wait !== 'work') $.ui.log(workText(r.index, r.total, r.step, r.work))
  r.wait = 'work'
  return undefined
}

/** After a step's run resolved: wait for the turn it started or the pane it opened, else the next step. */
function afterRun($: EngineInterface, state: State, r: Running): Running | undefined {
  if (state.running !== r) return undefined
  if (r.sawPrompt) {
    if (r.turnEnded !== undefined) return endTurn($, state, r, r.turnEnded)
    r.wait = 'turn'
    return undefined
  }
  if (r.pane === undefined || r.paneClosed) return advance($, state, r)
  r.wait = 'pane'
  return undefined
}

/**
 * Runs a step after the first as a plugin, which the engine answers as it would the typed command, and the steps
 * after it as long as each is done when its command returns.
 */
async function runSteps($: EngineInterface, state: State, first: Running): Promise<void> {
  let r: Running | undefined = first
  while (r !== undefined && state.running === r) {
    $.ui.log(stepText(r.index, r.total, r.step))
    r.isSent = true
    try {
      await $.command.run({ command: r.step.command, args: r.step.args })
    } catch (err) {
      if (state.running === r) stop($, state, thrownWhy(err))
      return
    }
    r = afterRun($, state, r)
    if (r !== undefined && !state.isHeadless) await $.clock.sleep(STEP_GAP_MS)
  }
}

/** Runs the next step from a timer, because a command does not run from inside another's hook. */
function follow($: EngineInterface, state: State, next: Running | undefined): void {
  if (next !== undefined) $.clock.after(state.isHeadless ? 0 : STEP_GAP_MS, () => void runSteps($, state, next))
}

/**
 * Reads the on/off setting from the store, which every window shares, so a change made in another
 * window applies here at the next hook that acts on it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
}

/**
 * Declares the `fail` tool while the mod is on: at the session's start, or at the next turn's start when it was
 * turned on later, so the tool list the prompt cache holds changes at most once.
 */
async function declareTool($: EngineInterface, state: State): Promise<void> {
  if (state.hasTool || !state.enabled) return
  await $.tool.register({ name: FAIL_TOOL, description: FAIL_DESCRIPTION, inputSchema: FAIL_SCHEMA })
  state.hasTool = true
}

/**
 * The typed first command of a chain runs with its own arguments alone; the steps after it wait their turn. A new
 * chain the person types while one waits ends the waiting one.
 */
async function runFirst($: EngineInterface, state: State, e: CommandRunInput, next: Next): Promise<CommandRunResult> {
  const chain = parseChain(e.args)
  if (chain.rest.length === 0) return next(e)
  await readSettings($, state)
  if (!state.enabled) return next(e)
  if (state.running !== undefined) {
    // The model can start a chain through another plugin; the person's own is not lost to it.
    if (!PERSON.has(e.origin.kind)) return { text: busyText(state.running) }
    $.ui.log(cancel(state))
  }
  const step = { command: e.command, args: chain.head }
  const r = startStep(state, step, chain.rest, 1, chain.rest.length + 1)
  r.isSent = true
  $.ui.log(stepText(1, r.total, step))
  let result: CommandRunResult
  try {
    result = await next({ ...e, args: chain.head })
  } catch (err) {
    if (state.running === r) stop($, state, thrownWhy(err))
    throw err
  }
  follow($, state, afterRun($, state, r))
  return result
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  state.enabled = on
  await $.store.set(ENABLED_KEY, on)
  if (on) return 'on: /a && /b runs /b once /a ended well'
  const ended = state.running === undefined ? '' : `; ${cancel(state)}`
  return `off: the engine runs the first command alone, as it does without the mod${ended}`
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  if (word === 'on' || word === 'off') return setEnabled($, state, word === 'on')
  if (word === 'stop') return cancel(state)
  if (word !== '') return USAGE
  await readSettings($, state)
  const r = state.running
  return statusText(state.enabled, r === undefined ? undefined : { step: r.step, index: r.index, total: r.total, wait: r.wait })
}

/**
 * The model's report that the step it was handed failed: the chain stops before the next step. Only a step
 * that handed the main loop a prompt can be reported, because only that step waits on the model's turn.
 */
async function failStep($: EngineInterface, state: State, e: ToolCallInput): Promise<ToolCallResult> {
  await readSettings($, state)
  const r = state.running
  if (r === undefined && !state.enabled) return { deny: 'off, so no chain runs and there is nothing to stop' }
  if (r === undefined || !r.sawPrompt || e.agentId !== undefined) return { deny: 'no chained step waits on this turn, so there is nothing to stop' }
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
  const state: State = { enabled: true, hasTool: false, isHeadless: false }

  on('session.start', async ($, e, next) => {
    state.isHeadless = !e.isInteractive
    const r = await next(e)
    await $.command.register({ name: COMMAND, description: 'Runs /a && /b one after another: status, stop, on, off (slash-chain)', argumentHint: '[stop | on | off]', immediate: true })
    await readSettings($, state)
    await declareTool($, state)
    return r
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && !state.hasTool) {
      await readSettings($, state)
      await declareTool($, state)
    }
    return next(e)
  })

  // The steps were typed for the conversation the person leaves; a compaction leaves none.
  on('classic.SessionStart', async ($, e, next) => {
    const r = state.running
    if (r !== undefined && e.source !== 'compact' && !isSwitching(r)) {
      const isTold = hasMore(r)
      const text = cancel(state)
      if (isTold) $.clock.after(NEW_TRANSCRIPT_MS, () => $.ui.log(text))
    }
    return next(e)
  })

  // A plugin's tool waits behind ToolSearch by default; this one is listed, so the model can call it at once.
  on('tool.describe', { tool: 'mcp__slash-chain__fail' }, async (_, e, next) => ({ ...(await next(e)), isDeferred: false }))

  on('tool.call', { tool: 'mcp__slash-chain__fail' }, async ($, e) => failStep($, state, e))

  on('command.run', { command: COMMAND }, async ($, e) => ({ text: await runCommand($, state, e.args) }))

  // Only a command whose arguments hold `&& /<name>` (SEPARATOR in chain.ts) runs this hook, so a single
  // command typed while a chain waits does not cancel it. The engine still names this plugin in front of
  // every command's output: it picks those names by a hook's `command` matcher alone, and a chain can start
  // with any command. A literal, so `claude plugin validate` prints the pattern.
  on('command.run', { args: /(?:^|\s)&&\s*\/[A-Za-z0-9_:.-]+(?=\s|$)/ }, async ($, e, next) => runFirst($, state, e, next))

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
      if (r.wait === 'pane') follow($, state, advance($, state, r))
      else r.paneClosed = true
    }
    return next(e)
  })

  // The work a step starts is told by its tools' results. The list of running tasks cannot tell it from older
  // work: a turn stopped with Esc raises no Stop, so what it left running shows first at the step's own end. A
  // subagent's shell is in that list too; the step waits for the subagent it started, not for an older one's shell.
  on('tool.call', { tool: /^(?:Bash|PowerShell|Agent|SendMessage|Skill|Monitor|Workflow)$/ }, async (_, e, next) => {
    const result = await next(e)
    const r = state.running
    if (r?.sawPrompt === true && e.agentId === undefined) for (const id of workIds(result.result)) r.started.add(id)
    return result
  })

  // The engine tells the background tasks here, just before the turn completes; a subagent stops with SubagentStop.
  on('classic.Stop', async (_, e, next) => {
    const r = state.running
    if (r?.sawPrompt === true) r.work = (e.background_tasks ?? []).filter(t => r.started.has(t.id)).map(t => t.description)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    const r = state.running
    // A subagent's turn ends inside the step's own; only the main loop's end is the step's.
    if (r === undefined || !r.sawPrompt || e.agentId !== undefined) return result
    if (r.wait === 'run') {
      r.turnEnded = e.reason
      return result
    }
    const step = endTurn($, state, r, e.reason)
    follow($, state, step)
    if (step !== undefined && state.isHeadless) await $.clock.sleep(HEADLESS_HOLD_MS)
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    const r = state.running
    if (r === undefined || !isOwnPrompt(e, r)) {
      if (r !== undefined && PERSON.has(e.origin.kind) && hasMore(r)) $.ui.log(cancel(state))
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
