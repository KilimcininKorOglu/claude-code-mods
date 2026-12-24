import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import { addSplit, DEFAULT_LIMIT_K, limitOf, limitText, loggedTotals, NO_SPLIT, sidebarLines, stateKey, statusAfter, statusText, tokensOf, type Run, type Usage } from './ledger'

const ENABLED_KEY = 'enabled'
const LIMIT_KEY = 'limit'

const USAGE = 'expects nothing (the status), on, off or limit <k>'

/** The section this mod owns in the shared sidebar. */
const SECTION = { consumer: 'subagent-ledger', key: 'subagents' }

/**
 * The on/off setting, the limit in thousands of tokens, the session id of this conversation, one run per
 * subagent of it, the session id each subagent and each Workflow call belongs to, and the state
 * (`stateKey`) of the last line written to the transcript while the sidebar did not take the ledger.
 */
type State = { enabled: boolean; limitK: number; sid: string; runs: Map<string, Run>; owners: Map<string, string>; shown?: string }

/** The session starts that begin a new conversation; a compaction keeps the one it compacts. */
const NEW_CONVERSATION: readonly string[] = ['clear', 'resume', 'fork']

/**
 * The ledger the person watches: a section of the shared sidebar, rewritten at each subagent turn. With
 * the sidebar closed, and without that mod installed, the transcript gets a line instead, only when a
 * subagent started, answered, stopped, resumed or passed the limit: totals that drift add nothing.
 */
async function show($: EngineInterface, state: State): Promise<void> {
  const runs = [...state.runs.values()]
  // A session with no subagent has nothing to show, so draw no empty titled section.
  if (runs.length === 0) return
  try {
    if (await $.sidebar.set({ ...SECTION, title: 'subagents', lines: sidebarLines(runs, state.limitK), until: 'session', order: 20 })) return
  } catch {
    // The sidebar mod is not installed.
  }
  const key = stateKey(runs, state.limitK)
  if (key === state.shown) return
  state.shown = key
  $.ui.log(loggedTotals(runs, state.limitK, await $.clock.now()))
}

/** Takes the ledger down, because a session with no subagent has nothing to show. */
async function clearShown($: EngineInterface, state: State): Promise<void> {
  state.shown = undefined
  try {
    await $.sidebar.clear(SECTION)
  } catch {
    // The sidebar mod is not installed.
  }
}

/** Whether a subagent is this conversation's; one whose spawn was not seen belongs to where it is first met. */
function isOurs(state: State, agentId: string): boolean {
  return (state.owners.get(agentId) ?? state.sid) === state.sid
}

/** The fields of an `agent.spawn` that say whose the subagent is. */
type Spawned = { parentAgentId?: string; tool_use_id: string; workflow?: object }

/**
 * Files a started subagent under the conversation it belongs to: its parent's for one a subagent started, the
 * run's for a workflow's agent (all of them carry the Workflow call's id), else `sid`, the one it was spawned in.
 */
function own(state: State, e: Spawned, agentId: string, sid: string): void {
  const call = e.workflow === undefined ? '' : e.tool_use_id
  const owner = state.owners.get(e.parentAgentId ?? '') ?? state.owners.get(call) ?? sid
  state.owners.set(agentId, owner)
  // A resumed run can carry an empty id, which would tie every such run to one conversation.
  if (call !== '') state.owners.set(call, owner)
}

/** The run of one subagent, started with what its spawn said it is. */
function runOf(state: State, agentId: string): Run {
  const had = state.runs.get(agentId)
  if (had !== undefined) return had
  state.owners.set(agentId, state.sid)
  const made: Run = { type: 'agent', description: '', model: '', turns: 0, ms: 0, tokens: 0, split: NO_SPLIT, status: 'running' }
  state.runs.set(agentId, made)
  return made
}

/**
 * Starts the ledger of the conversation `sid`. A subagent of a conversation left behind can still finish a
 * turn or start another one; `owners` keeps those out, and lets them in again after a resume back into
 * theirs. While off, the counts go without a word (rule 1).
 */
async function newConversation($: EngineInterface, state: State, sid: string): Promise<void> {
  state.runs.clear()
  state.sid = sid
  if (state.enabled) await clearShown($, state)
}

/** Draws a subagent's row as running again, once per run: a SendMessage resumes a subagent that had answered. */
async function markRunning($: EngineInterface, state: State, agentId: string): Promise<void> {
  if (!isOurs(state, agentId)) return
  const run = runOf(state, agentId)
  if (run.status === 'running') return
  run.status = 'running'
  await show($, state)
}

/** The fields of a subagent's `turn.complete` the ledger counts. */
type Ended = { agentId: string; durationMs: number; reason: string; usage?: Usage }

/** Counts one turn of one subagent (its turns, duration, tokens and model) and where the turn left it. */
async function countTurn($: EngineInterface, state: State, e: Ended): Promise<void> {
  if (!isOurs(state, e.agentId)) return
  const run = runOf(state, e.agentId)
  const usage = e.usage
  run.turns += 1
  run.ms += e.durationMs
  run.tokens += tokensOf(usage)
  run.split = addSplit(run.split, usage)
  run.status = statusAfter(e.reason)
  // The turn's own model is what answered; the spawn's resolved model stands until a turn names one.
  if (usage?.model !== undefined) run.model = usage.model
  await show($, state)
}

/** Writes the limit the person set; it holds across sessions, because it lives in $.store. */
async function setLimit($: EngineInterface, state: State, arg: string): Promise<string> {
  const limit = limitOf(arg)
  if (limit === undefined) return limitText(undefined)
  state.limitK = limit
  await $.store.set(LIMIT_KEY, limit)
  // An off mod draws nothing; the stored limit applies once it is on.
  if (state.enabled) await show($, state)
  return limitText(limit)
}

/** The stored limit, or the default when nothing is stored and when the stored value is not one. */
async function readLimit($: EngineInterface): Promise<number> {
  const stored = await $.store.get(LIMIT_KEY)
  return typeof stored === 'number' && limitOf(String(stored)) !== undefined ? stored : DEFAULT_LIMIT_K
}

/**
 * Reads the on/off setting and the limit from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it. `turn.step` runs on every model request
 * and never reads the store; it uses the copy that `agent.spawn` and `turn.complete` refresh. A mod turned
 * off there takes the ledger down here too, as `off` does.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const was = state.enabled
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.limitK = await readLimit($)
  if (was && !state.enabled) await clearShown($, state)
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  state.enabled = on
  await $.store.set(ENABLED_KEY, on)
  if (on) await show($, state)
  else await clearShown($, state)
  return on ? 'on: each subagent is counted' : 'off: subagents are not counted; the counts stay'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const arg = args.trim()
  await readSettings($, state)
  if (arg === 'on' || arg === 'off') return setEnabled($, state, arg === 'on')
  if (arg.startsWith('limit')) return setLimit($, state, arg.slice(5).trim())
  if (arg !== '' && arg !== 'status') return USAGE
  return statusText(state.enabled, [...state.runs.values()], state.limitK)
}

export const register: Register = on => {
  const state: State = { enabled: true, limitK: DEFAULT_LIMIT_K, sid: '', runs: new Map(), owners: new Map() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    // A hooks reload gets no classic.SessionStart, so the id is asked for here when none named it yet.
    state.sid ||= await $.session.id()
    await readSettings($, state)
    await $.command.register({
      name: 'subagent-ledger',
      description: 'What each subagent of this session spent: status, on, off, limit <k> (subagent-ledger)',
      argumentHint: '[on | off | limit <k>]',
      immediate: true,
    })
    return r
  })

  // /clear, a resume and a fork arrive only here; a subagent's own session start names its agent id. The new
  // conversation's id is the event's: $.session.id() still answers the one left behind on a resume and a fork.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id !== undefined || !NEW_CONVERSATION.includes(e.source)) return r
    await readSettings($, state)
    await newConversation($, state, e.session_id)
    return r
  })

  // The engine prints the plugin name in front of command text and transcript lines, so the texts do not repeat it.
  on('command.run', { command: 'subagent-ledger' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  // The spawn names what the subagent is and draws it running; only its own turns say what it spent.
  on('agent.spawn', async ($, e, next) => {
    const sid = state.sid
    const r = await next(e)
    if (r.agentId === undefined) return r
    // A SendMessage spawns a finished subagent again under its old id, also from a fork of its conversation,
    // and the conversation that continues it is the one it now belongs to.
    own(state, e, r.agentId, sid)
    await readSettings($, state)
    if (!state.enabled || !isOurs(state, r.agentId)) return r
    // A subagent continued in this conversation keeps what it has spent: the message starts another turn of it.
    state.runs.set(r.agentId, { ...runOf(state, r.agentId), type: e.subagentType, description: e.description, model: r.model, status: 'running' })
    await show($, state)
    return r
  })

  // A subagent's model request means its loop runs, also after a SendMessage resumed it.
  on('turn.step', async function* ($, e, next) {
    if (state.enabled && e.agentId !== undefined) await markRunning($, state, e.agentId)
    return yield* next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) return r
    await readSettings($, state)
    if (!state.enabled) return r
    await countTurn($, state, { agentId: e.agentId, durationMs: e.durationMs, reason: e.reason, usage: e.usage })
    return r
  })
}
