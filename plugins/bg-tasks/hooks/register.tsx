import type {} from '../types/sidebar'
import type { Task, Who } from '../types/index.d'
import type { BuiltinToolResults, EngineInterface, Register, ToolCallResult } from 'claude-code'
import { bareError, byAge, doneLine, doneTitle, endedTasks, endingWith, hasAgentTask, isGone, labelOf, listText, logKey, logLine, namesItsCall, paneRowText, sectionKey, sidebarLines, type Line } from './tasks'

type Elements = ReturnType<EngineInterface['ui']['resolve']>

/** The list as the host keeps it for the session, which outlives a reload of this module. */
const KEPT = { plugin: 'bg-tasks', key: 'tasks' } as const

const ENABLED_KEY = 'enabled'

const PANE_ID = 'bg-tasks'

const USAGE = 'expects nothing (the pane), list, stop <id>, on or off'

/** How often the ages are redrawn. */
const TICK_MS = 30_000

/**
 * How long after a new conversation's start its transcript gets the list. A resume and a fork in the same
 * window put the new transcript on the screen after the start hooks, and drop a line written before that.
 */
const NEW_TRANSCRIPT_MS = 1000

/** The classic SessionStart sources that begin a new conversation in the same window. */
const NEW_CONVERSATION: readonly string[] = ['clear', 'resume', 'fork']

/** What the transcript last read while no task ran, so a session with none writes no line. */
const NONE_LOGGED = ''

/**
 * The running tasks by id, the on/off setting, the last stop's result for the pane, the last failure line
 * of each step, and what the last transcript line said.
 */
type State = { tasks: Map<string, Task>; enabled: boolean; message?: string; lastErrors: Map<string, string>; logged: string }

/** Drops the list, as `off` does; the transcript then reads as one where no task ran. */
function dropTasks(state: State): void {
  state.tasks.clear()
  state.logged = NONE_LOGGED
}

/**
 * Reads the on/off setting from the store, which every window shares, so a change made in another
 * window applies here at the next hook that acts on it. A mod turned off drops its list, as `off` does.
 * Answers whether the setting changed since the last read.
 */
async function readSettings($: EngineInterface, state: State): Promise<boolean> {
  const was = state.enabled
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  if (!state.enabled) dropTasks(state)
  return state.enabled !== was
}

/** Reads the setting, and redraws as this window's own `on` or `off` would when another window changed it. */
async function syncSettings($: EngineInterface, state: State): Promise<void> {
  if (await readSettings($, state)) await changed($, state)
}

type BashResult = BuiltinToolResults['Bash']

/**
 * Who moved the command to the background. Each field the engine sets when it moved the command on its
 * own (a timeout, a turn abort, a plugin, a message that had to reach the model, the end of the job a
 * command waited for) reads as `auto`.
 */
function whoMoved(b: BashResult): Who {
  if (b.backgroundedByUser === true) return 'you'
  const byEngine = [b.backgroundedByTurnAbort, b.backgroundedByPlugin, b.backgroundedToDeliverMessage, b.backgroundedForAgentReport, b.backgroundedAfterJob]
  return b.timedOutAfterMs !== undefined || byEngine.includes(true) ? 'auto' : 'model'
}

/**
 * The background task a Bash call started, who moved it there, and whether the engine ends it with the
 * final answer of the subagent that started it.
 */
function startedTask(r: ToolCallResult<'Bash'>): { id: string; by: Who; endsWithAgent: boolean } | undefined {
  if (r.deny !== undefined || r.isError === true) return undefined
  const id = r.result.backgroundTaskId
  return id === undefined ? undefined : { id, by: whoMoved(r.result), endsWithAgent: r.result.backgroundEndsWithFinalResponse === true }
}

function errorText(err: unknown): string {
  return bareError(err instanceof Error ? err.message : String(err))
}

/** One line as an entry in the sidebar's stream, or as a transcript line while the sidebar does not take it. */
async function toStream($: EngineInterface, key: string, title: string, line: Line): Promise<void> {
  try {
    if (await $.sidebar.set({ consumer: 'bg-tasks', key, title, lines: [line], until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed; the transcript takes the line.
  }
  $.ui.log(line.text)
}

/** Tells the person that a step of the mod failed, in yellow. */
async function sayFailed($: EngineInterface, text: string): Promise<void> {
  await toStream($, 'failed', 'a step failed', { text, kind: 'warn' })
}

/**
 * Writes a step's line once until that step writes a different one, so a failure at every call writes one
 * line per step, also while two steps fail in turn. An off mod keeps the failure to itself.
 */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (!state.enabled || text === state.lastErrors.get(step)) return
  state.lastErrors.set(step, text)
  await sayFailed($, text)
}

/** A hook failure's text; one that ran out of its time carries no message. */
function failureText(error: { message?: string }): string {
  return error.message === undefined ? 'it took too long' : bareError(error.message)
}

/**
 * Lets the event go on past a failed step of the mod's own, with one line. Before `next` ran, the
 * replay runs the event as it would run without the mod. After it ran, the replay hands back the result
 * it settled with and runs nothing again; a replay that rejects means the event failed beneath the
 * mod, which reaches the caller as it came and is not the mod's failure, so it writes no line.
 */
async function goOn<R>($: EngineInterface, state: State, step: string, failure: { error: { message?: string }; called: boolean }, replay: () => Promise<R>): Promise<R> {
  if (!failure.called) {
    await logOnce($, state, step, `the ${step} step failed, ${failureText(failure.error)}`)
    return replay()
  }
  const r = await replay()
  await logOnce($, state, step, `the ${step} step failed, ${failureText(failure.error)}`)
  return r
}

/** Writes the task list into the shared sidebar; false when the sidebar mod is absent or closed. */
async function toSidebar($: EngineInterface, tasks: Task[], now: number): Promise<boolean> {
  try {
    return await $.sidebar.set({
      consumer: 'bg-tasks',
      key: 'tasks',
      title: `${tasks.length} running`,
      lines: sidebarLines(tasks, now),
      until: 'session',
      // Below every order-20 section (cache-warm, memory-save), which sorts by consumer name.
      order: 21,
    })
  } catch {
    return false
  }
}

async function offSidebar($: EngineInterface): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: 'bg-tasks', key: 'tasks' })
  } catch {
    // The sidebar mod is not installed; there is nothing to clear.
  }
}

/**
 * The sidebar takes the list while it is open; otherwise the transcript gets a line, only when the count,
 * the oldest task or its hour mark changed. The list and the setting are read after the last await, so a
 * line never says what an `off` or a notification in between already changed.
 */
async function show($: EngineInterface, state: State): Promise<void> {
  const now = await $.clock.now()
  if (state.enabled && state.tasks.size > 0 && (await toSidebar($, byAge(state.tasks.values()), now))) return
  await offSidebar($)
  if (state.enabled) logChange($, state, now)
}

function logChange($: EngineInterface, state: State, now: number): void {
  const tasks = [...state.tasks.values()]
  const key = logKey(tasks, now)
  if (key === state.logged) return
  state.logged = key
  $.ui.log(logLine(tasks, now))
}

/** Redraws the sidebar, the transcript line and the pane. */
async function draw($: EngineInterface, state: State): Promise<void> {
  await show($, state)
  $.ui.invalidate('ui.render')
}

/** Keeps the changed list with the session, then redraws it, so a redraw that fails loses no task. */
async function changed($: EngineInterface, state: State): Promise<void> {
  await $.state.set(KEPT, [...state.tasks.values()])
  await draw($, state)
}

/**
 * Takes back the list a reload of this module (a plugin update, `/reload-plugins`) would lose while its
 * tasks run on. The transcript already holds the list's line, so it is not written again.
 */
async function restore($: EngineInterface, state: State): Promise<void> {
  const tasks = (await $.state.get(KEPT)).value ?? []
  if (tasks.length === 0) return
  for (const task of tasks) state.tasks.set(task.id, task)
  state.logged = logKey(tasks, await $.clock.now())
  await readSettings($, state)
  await changed($, state)
}

/** A timer's redraw, which nothing awaits: a failure writes one line, and the next tick tries again. */
async function tick($: EngineInterface, state: State): Promise<void> {
  try {
    await syncSettings($, state)
    await draw($, state)
  } catch (err) {
    await logOnce($, state, 'redraw', `the redraw step failed, ${errorText(err)}`)
  }
}

/**
 * Stops one task through the engine's TaskStop tool, on the person's press. A task the engine says runs no
 * longer (stopped in the engine's own task view, whose notification waits for the next turn) leaves the
 * list too.
 */
async function stopTask($: EngineInterface, state: State, task: Task): Promise<void> {
  try {
    const r = await $.tool.call({ tool: 'TaskStop', task_id: task.id, consent: `The user pressed "stop" for "${task.label}"` })
    if (r.deny !== undefined || r.isError === true) throw new Error(r.deny ?? r.text ?? 'TaskStop failed')
    state.tasks.delete(task.id)
    state.message = `stopped: ${task.label}`
  } catch (err) {
    const reason = errorText(err)
    if (isGone(reason)) state.tasks.delete(task.id)
    state.message = isGone(reason) ? `already ended: ${task.label}` : `not stopped: ${task.label}: ${reason}`
  }
  await changed($, state)
}

/** The answer of a step whose work was done before its redraw failed: it says both. */
function redrawFailed(result: string, err: unknown): string {
  return `${result}; the redraw step failed, ${errorText(err)}`
}

/**
 * A pane press, which nothing awaits. A redraw that fails leaves the pane as it was, so the person reads
 * the stop's result nowhere else: the line carries it and is written at every press, not once per step. A
 * mod turned off while the stop ran writes none.
 */
async function pressStop($: EngineInterface, state: State, task: Task): Promise<void> {
  try {
    await stopTask($, state, task)
  } catch (err) {
    if (state.enabled) await sayFailed($, redrawFailed(state.message ?? task.label, err))
  }
}

/**
 * Drops the tasks a notification reports as ended and writes each into the stream. A task already
 * dropped is not found again, so a notification read on two paths writes one entry. With `checked`, the
 * text comes from a channel anyone can write to (a queued message, a subagent's messages), so a block
 * closes a task only when it names the Bash call that started it. Each text is read on its own, so an
 * opening one message never closes cannot take in a block of the next.
 */
async function closeEnded($: EngineInterface, state: State, texts: readonly string[], checked: boolean): Promise<void> {
  await closeTasks($, state, texts.flatMap(endedTasks).flatMap(ended => {
    const task = state.tasks.get(ended.id)
    return task === undefined || (checked && !namesItsCall(task, ended)) ? [] : [{ task, status: ended.status }]
  }))
}

/** Drops the tasks that ended and writes each into the stream by the status it ended in. */
async function closeTasks($: EngineInterface, state: State, ended: { task: Task; status: string }[]): Promise<void> {
  if (ended.length === 0) return
  // The engine sends one notification per task, so an ended task leaves the list before any call that can fail.
  for (const { task } of ended) state.tasks.delete(task.id)
  // Read the setting the close acts on, after the removal so a store that cannot answer still frees the task;
  // a mod another window turned off writes no finished entry, only the clear its own `off` writes.
  await readSettings($, state)
  if (state.enabled) {
    const now = await $.clock.now()
    for (const { task, status } of ended) await toStream($, sectionKey(task.id), doneTitle(status), doneLine(task, status, now))
  }
  await changed($, state)
}

/**
 * The end of a subagent's turn. A subagent the engine resumed with the notification of its own task
 * reads it as a message no hook sees, so its messages are read for the notifications of its tasks. A
 * task the engine ends with the agent's final answer sends no notification, so it closes as killed.
 */
async function afterAgentTurn($: EngineInterface, state: State, agentId: string): Promise<void> {
  if (!hasAgentTask(state.tasks.values(), agentId)) return
  const messages = await $.session.messages({ agentId })
  // Each agent is its own step, so two agents whose turns alternate do not write their lines again.
  if ('deny' in messages) await logOnce($, state, `subagent messages ${agentId}`, `the messages of a subagent were not read, so a task that ended there stays listed: ${messages.deny}`)
  else await closeEnded($, state, messages.filter(m => m.role === 'user').map(m => m.text), true)
  await closeTasks($, state, endingWith(state.tasks.values(), agentId).map(task => ({ task, status: 'killed' })))
}

async function togglePane($: EngineInterface, state: State): Promise<string> {
  if ((await $.ui.panes()).some(p => p.id === PANE_ID)) {
    await $.ui.close({ id: PANE_ID })
    return 'pane closed'
  }
  state.message = undefined
  const rows = Math.min(state.tasks.size + 4, 20)
  const opened = await $.ui.open({ id: PANE_ID, title: 'Background tasks', focus: true, closeOnEscape: true, holdToasts: true, rows })
  // Where no surface draws panes the engine places none, and the text commands are the way left.
  if (!opened.isPlaced) return `pane not shown: ${opened.reason}; list and stop <id> work without it`
  return 'pane open: Enter on a row stops it, Esc closes'
}

/** Stops the task a sidebar button names, so a press reaches this mod as `/bg-tasks stop <id>`. */
async function stopById($: EngineInterface, state: State, id: string): Promise<string> {
  const task = state.tasks.get(id)
  if (task === undefined) return `no running task with id ${id}`
  try {
    await stopTask($, state, task)
  } catch (err) {
    // stopTask answers a failed stop itself, so what reaches here is the redraw after the stop.
    return redrawFailed(state.message ?? task.label, err)
  }
  return state.message ?? `stopped ${task.label}`
}

/** Stores an on or an off before the redraw, so a redraw that fails keeps the answer that it took. */
async function setEnabled($: EngineInterface, state: State, enabled: boolean): Promise<string> {
  await $.store.set(ENABLED_KEY, enabled)
  state.enabled = enabled
  if (!enabled) dropTasks(state)
  const result = enabled ? 'on: background shell tasks started from now on are listed' : 'off: background tasks are not listed'
  try {
    await changed($, state)
  } catch (err) {
    return redrawFailed(result, err)
  }
  return result
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const word = args.trim()
  // The pane, a stop and the list start from the setting as the store holds it.
  await syncSettings($, state)
  if (word.startsWith('stop ')) return stopById($, state, word.slice(5).trim())
  if (word === 'on' || word === 'off') return setEnabled($, state, word === 'on')
  if (word !== 'list') return word === '' ? togglePane($, state) : USAGE
  return `${state.enabled ? 'on' : 'off'}\n${listText([...state.tasks.values()], await $.clock.now())}`
}

function paneTree(els: Elements, state: State, now: number | undefined, onStop: (task: Task) => void) {
  const { Box, Button, Text } = els
  const tasks = byAge(state.tasks.values())
  return (
    <Box flexDirection="column">
      {tasks.length === 0 ? <Text>No background shell task is running.</Text> : <Text dimColor>{'   age  who    command'}</Text>}
      {tasks.map((t, i) => (
        <Button key={`stop:${t.id}`} plain {...(i === 0 ? { autoFocus: true as const } : {})} label={`[ stop ] ${paneRowText(t, now)}`} onPress={() => onStop(t)} />
      ))}
      {state.message === undefined ? null : <Text dimColor>{state.message}</Text>}
    </Box>
  )
}

export const register: Register = on => {
  const state: State = { tasks: new Map(), enabled: true, lastErrors: new Map(), logged: NONE_LOGGED }

  // Every hook that acts on the setting reads it itself, so a start with no list to take back reads none.
  // The tick is set first, so a command the engine refuses leaves the ages running.
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    // The tick redraws the pane's and the sidebar's ages and writes the line for a task that passes the
    // hour. A -p run draws none of them, so only an interactive session ticks.
    if (e.isInteractive) $.clock.every(TICK_MS, () => void tick($, state))
    await $.command.register({ name: 'bg-tasks', description: 'Background shell tasks: the pane with stop buttons, list, stop <id>, on, off (bg-tasks)', argumentHint: '[list | stop <id> | on | off]' })
    await restore($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', next, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'bg-tasks' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  // A clear, a resume and a fork begin a new transcript, which gets the list of the tasks still listed again.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.agent_id === undefined && NEW_CONVERSATION.includes(e.source)) {
      $.clock.after(NEW_TRANSCRIPT_MS, () => {
        state.logged = NONE_LOGGED
        void tick($, state)
      })
    }
    return next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const r = await next(e)
    const started = startedTask(r)
    if (started === undefined) return r
    await syncSettings($, state)
    if (!state.enabled) return r
    const { agentId, tool_use_id: toolUseId } = e
    state.tasks.set(started.id, {
      ...started, label: labelOf(e.command), startedAt: await $.clock.now(),
      ...(toolUseId === undefined ? {} : { toolUseId }), ...(agentId === undefined ? {} : { agentId }),
    })
    await changed($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'new task', next, () => next(e)))

  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const r = await next(e)
    const id = e.task_id ?? e.shell_id
    // Remove first, then read the setting, so a mod another window turned off redraws nothing here, and a
    // store that cannot answer still frees the task.
    if (r.deny === undefined && r.isError !== true && id !== undefined && state.tasks.delete(id)) {
      await readSettings($, state)
      await changed($, state)
    }
    return r
  }).catch(($, e, next) => goOn($, state, 'task stop', next, () => next(e)))

  // The engine pins this origin, so only its own notification reaches the hook here.
  on('prompt.submit', { origin: { kind: 'task-notification' } }, async ($, e, next) => {
    await closeEnded($, state, [e.text], false)
    return next(e)
  }).catch(($, e, next) => goOn($, state, 'task notification', next, () => next(e)))

  // A subagent reads the notification of its own task inside its loop, never as a main-loop prompt. A
  // person's or a peer's queued message arrives here with the same engine origin, so the text is checked.
  on('prompt.attachment', { type: 'queued_command' }, async ($, e, next) => {
    await closeEnded($, state, [e.text], true)
    return next(e)
  }).catch(($, e, next) => goOn($, state, 'queued message', next, () => next(e)))

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) await afterAgentTurn($, state, e.agentId)
    return r
  }).catch(($, e, next) => goOn($, state, 'subagent turn end', next, () => next(e)))

  // A failed step draws the rows with no age, so the stop buttons stay. Another mod's pane passes `next`
  // first, so its failure replays as it came and never gets this mod's rows.
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) return next(e)
    const now = await $.clock.now()
    return paneTree($.ui.resolve(e), state, now, task => void pressStop($, state, task))
  }).catch(($, e, next) => goOn($, state, 'pane', next, async () => next.called ? next(e) : paneTree($.ui.resolve(e), state, undefined, task => void pressStop($, state, task))))
}
