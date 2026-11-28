import type { EngineInterface, Register } from 'claude-code'
import { INPUT_SCHEMA, queuedText, reportText, requestOf, TOOL_DESCRIPTION, TOOL_NAME, type Request } from './commands'

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Hands the model a report as a prompt of its own, through the send command, else as a plugin prompt. */
async function send($: EngineInterface, report: string): Promise<void> {
  try {
    await $.command.run({ command: 'self-command:send', args: report })
  } catch (err) {
    $.ui.log(`the report could not be sent (${messageOf(err)}), so it went as a plugin prompt`)
    await $.prompt.submit({ text: report })
  }
}

/** Whether a main-loop turn runs now, and the reports that wait for its end. */
type State = { busy: boolean; pending: string[] }

/**
 * Runs the command from a timer, because the engine runs a plugin's command once the session is idle and
 * refuses one from a hook the turn waits on; then reports its outcome to the model. A command can finish
 * while the turn still runs, and the engine refuses the send command then, so the report waits for the
 * main loop's turn.complete.
 */
function runLater($: EngineInterface, state: State, request: Request): void {
  $.clock.after(0, async () => {
    const outcome = await $.command.run(request).then(
      r => ({ text: r.text }),
      (err: unknown) => ({ error: messageOf(err) }),
    )
    const report = reportText(request, outcome)
    if (state.busy) state.pending.push(report)
    else await send($, report)
  })
}

/** Sends the reports that waited for the turn's end, in order, from a timer outside the turn's hooks. */
function flushLater($: EngineInterface, state: State): void {
  if (state.pending.length === 0) return
  const reports = state.pending.splice(0)
  $.clock.after(0, async () => {
    for (const report of reports) await send($, report)
  })
}

export const register: Register = on => {
  const state: State = { busy: false, pending: [] }

  on('turn.start', async (_, e, next) => {
    if (e.agentId === undefined) state.busy = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    state.busy = false
    flushLater($, state)
    return r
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
    const known = (await $.command.list()).map(c => c.name)
    const request = requestOf(e as Record<string, unknown>, known)
    if (typeof request === 'string') return { deny: request }
    runLater($, state, request)
    return { result: queuedText(request) }
  })
}
