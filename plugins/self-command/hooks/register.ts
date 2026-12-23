import type { EngineInterface, Register } from 'claude-code'
import { INPUT_SCHEMA, isOwnSwitch, queuedText, reportText, requestOf, shown, TOOL_DESCRIPTION, TOOL_NAME, unrunText, type Request } from './commands'

type State = {
  /** The commands the model asked for that have not started. */
  queue: Request[]
  /** The commands a stopped turn left unrun, until a prompt told the model. */
  unrun: string
  /** The command the mod is running now, so the PreModelSwitch hook knows a switch is its own. */
  running?: Request
  /** Whether a timer works through the queue, so two turns' commands never run at once. */
  isWorking: boolean
  /** Counts the conversations of this window, so a late output is not handed to another one. */
  conversation: number
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * Hands the model a report as the person's own words (`asUser`), so the model reads the text alone,
 * without the plugin frame. A dropped or failed submit is logged, and the queue goes on.
 */
async function send($: EngineInterface, report: string): Promise<void> {
  try {
    const res = await $.prompt.submit({ text: report, asUser: true })
    if (res.drop !== undefined) $.ui.log(`the report was dropped: ${res.drop}`)
  } catch (err) {
    $.ui.log(`the report was not sent: ${messageOf(err)}`)
  }
}

/** Runs one command and hands its outcome to the model, unless another conversation began meanwhile. */
async function runAndReport($: EngineInterface, state: State, request: Request): Promise<void> {
  state.running = request
  const conversation = state.conversation
  const outcome = await $.command.run(request)
    .then(
      r => ({ text: r.text }),
      (err: unknown) => ({ error: messageOf(err) }),
    )
    .finally(() => {
      state.running = undefined
    })
  if (state.conversation === conversation) await send($, reportText(request, outcome))
  else $.ui.log(`${shown(request)} ended after its conversation, so its output was not handed to the model`)
}

/**
 * Runs the queued commands, in order, from a timer the main loop's turn.complete sets. The engine ties a
 * timer to the hook that set it and refuses a command from one a tool.call hook set ("run it from a later
 * event (turn.complete)"), so the tool only queues.
 */
function runQueued($: EngineInterface, state: State): void {
  if (state.isWorking || state.queue.length === 0) return
  state.isWorking = true
  $.clock.after(0, async () => {
    for (let request = state.queue.shift(); request !== undefined; request = state.queue.shift()) await runAndReport($, state, request)
    state.isWorking = false
  })
}

/** Drops what the model queued in a turn the person stopped, and says so: the stop holds for the commands too. */
function dropQueued($: EngineInterface, state: State): void {
  if (state.queue.length === 0) return
  state.unrun = state.queue.splice(0).map(shown).join(', ')
  $.ui.log(`not run, because the turn was stopped: ${state.unrun}`)
}

export const register: Register = on => {
  const state: State = { queue: [], unrun: '', isWorking: false, conversation: 0 }

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    if (e.isAborted) dropQueued($, state)
    else runQueued($, state)
    return r
  })

  on('prompt.submit', async (_, e, next) => {
    // A slash command can end without a request, so the note waits for a prompt the model reads.
    if (state.unrun === '' || e.command !== undefined) return next(e)
    const r = await next({ ...e, context: [...(e.context ?? []), unrunText(state.unrun)] })
    if (r.drop === undefined) state.unrun = ''
    return r
  })

  // What the model of one conversation asked for is not run in the next one. A compaction keeps the conversation.
  on('classic.SessionStart', async (_, e, next) => {
    if (e.source !== 'startup' && e.source !== 'compact') {
      state.conversation++
      state.queue.length = 0
      state.unrun = ''
    }
    return next(e)
  })

  // A /model run from a timer stops at a "Switch model?" screen nobody answers, and every queued command
  // waits behind it. Allow only the switch this mod's own run asked for, and keep a deny from beneath.
  on('classic.PreModelSwitch', async (_, e, next) => {
    const r = await next(e)
    if (r.permissionDecision === 'deny' || !isOwnSwitch(state.running, e)) return r
    return { ...r, permissionDecision: 'allow' }
  })

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    // Declared once at the start, so the tool list the prompt cache holds does not change mid-session.
    await $.tool.register({ name: TOOL_NAME, description: TOOL_DESCRIPTION, inputSchema: INPUT_SCHEMA })
    return r
  })

  // A plugin's tool waits behind ToolSearch by default; this one is listed, so the model can call it at once.
  on('tool.describe', { tool: /^mcp__self-command__run$/ }, async (_, e, next) => ({ ...(await next(e)), isDeferred: false }))

  on('tool.call', { tool: /^mcp__self-command__run$/ }, async ($, e) => {
    // A command runs at the end of the main loop's turn and reports there, so a subagent would wait for nothing.
    if (e.agentId !== undefined) return { deny: 'only the main conversation can run a command: name the command in your report instead' }
    const known = (await $.command.list()).map(c => c.name)
    const request = requestOf(e as Record<string, unknown>, known)
    if (typeof request === 'string') return { deny: request }
    state.queue.push(request)
    return { result: queuedText(request) }
  })
}
