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

/** Runs one command and hands its outcome to the model. */
async function runAndReport($: EngineInterface, request: Request): Promise<void> {
  const outcome = await $.command.run(request).then(
    r => ({ text: r.text }),
    (err: unknown) => ({ error: messageOf(err) }),
  )
  await send($, reportText(request, outcome))
}

/**
 * Runs the queued commands, in order, from a timer the main loop's turn.complete sets. The engine ties a
 * timer to the hook that set it and refuses a command from one a tool.call hook set ("run it from a later
 * event (turn.complete)"), so the tool only queues.
 */
function runQueued($: EngineInterface, queue: Request[]): void {
  if (queue.length === 0) return
  const requests = queue.splice(0)
  $.clock.after(0, async () => {
    for (const request of requests) await runAndReport($, request)
  })
}

export const register: Register = on => {
  const queue: Request[] = []

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) runQueued($, queue)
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
    queue.push(request)
    return { result: queuedText(request) }
  })
}
