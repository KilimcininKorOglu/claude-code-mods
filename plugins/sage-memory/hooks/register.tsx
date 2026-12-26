import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import {
  countsLine,
  jobText,
  workingLine,
  faint,
  launchOf,
  listed,
  NODE_PROBE,
  nodeFailure,
  nodeProblem,
  partsLine,
  setupText,
  loggedState,
  stateKey,
  stateLine,
  stateLines,
  statusText,
  storedLine,
  tokenOf,
  valueOf,
  wordLine,
  type Line,
  type LinkView,
  type Part,
  type SessionCounts,
  type StoredCounts,
  isCut,
  skippedLines,
} from './link'
import { hexOf, keySource, projectKey, projectNameFrom } from './project'
import {
  actedOn,
  CHANGE_TOOLS,
  isReminding,
  MAIN_LOOP,
  GLOB_TOOLS,
  globalBlocks,
  globReminder,
  triggerReminder,
  editedText,
  isFileTrigger,
  comesAtEvents,
  matchInputs,
  matchKey,
  heldBack,
  pathsOf,
  PROMPT_BUDGET,
  promptReminder,
  queryOf,
  reminderLine,
  responseText,
  seen,
  shownIn,
  spawnPrompt,
  subagentReminder,
  SYSTEM_NOTE,
  tasksInProgress,
  toolBudget,
  toolReminder,
  COMMAND_HEADER,
  FILES_HEADER,
  usedBy,
  type ToolCall,
} from './remind'
import {
  additionsOf,
  addedLine,
  CONSOLIDATE_MS,
  CONSOLIDATE_TOKENS,
  CONSOLIDATOR_SYSTEM,
  completedTasks,
  consolidatorPrompt,
  MAX_EXISTING,
  queryPieces,
  takeInTurn,
  DEFAULT_MODEL,
  MAX_ASKED,
  MAX_JUDGED,
  FRESH_RULES,
  FRESH_STORE,
  emptyEvidence,
  evidenceText,
  followedOf,
  followedEvidence,
  objectProblem,
  judgedNext,
  MIN_ANSWER,
  noted,
  relativeTo,
  safeCommand,
  touchedPath,
  topByImportance,
  type TurnEvidence,
} from './consolidate'
import { CURATE_MS, CURATE_TOKENS, CURATED_FILES, CURATOR_SYSTEM, curatorPrompt, emptyTally, MAX_TARGETS, PER_FILE, stepsOf, tallyLine, type Step, type Tally } from './curate'
import {
  auditText,
  bulletsOf,
  candidatesText,
  detailText,
  fileText,
  flagsOf,
  graphText,
  historyText,
  hygieneText,
  importFlagsOf,
  importInput,
  importReport,
  tallySettled,
  typedWords,
  type ImportTally,
  listText,
  memoryAuditText,
  patchOf as flagPatchOf,
  refusedLine,
  rememberInputOf,
  statsText,
  unreachableText,
  verifyText,
  wordsOf,
} from './commands'
import { captureOf, HOUR_MS, mayCapture, outputOf } from './capture'
import { mapLimited } from './pool'
import { COMPACT_MAX, COMPACT_MS, COMPACT_TOKENS, compactPrompt, compactSystem, planOf, planText, type Change, type Plan } from './compact'
import {
  actionOf,
  CONTAINS_SYSTEM,
  containsPrompt,
  containsVerdictOf,
  containedMerge,
  CONFLICT_SYSTEM,
  conflictProposal,
  discardDeletion,
  judgedOf,
  judgedTimes,
  MERGE_SYSTEM,
  mergeOf,
  mergeVerdictOf,
  oldestFirst,
  pairKey,
  pairPrompt,
  mergePatch,
  pairsOf,
  patchOf,
  preFilter,
  proposalInput,
  proposalOf,
  proposalsToFile,
  RATE_SYSTEM,
  ratePrompt,
  ratedDeletion,
  ratingOf,
  reportText,
  uniqueMerges,
  valueScore,
  type Deletion,
  type Judged,
  type Merge,
  type Pair,
  type Proposal,
  type Report,
  type Score,
} from './triage'
import { addedBy, callOf, keptStaleText, resultText, editLine, OFF_TEXT, toolName, TOOLS, type Input } from './tools'
import { notesOf, problemOf, SHORTEN_MS, SHORTEN_SYSTEM, SHORTEN_TOKENS, shortenPrompt } from './shorten'
import { adviceOf, adviceRequest, answeredOption, choiceOf, questionOf, reviewedText, reviewLines, waitingText, type Advice, type Choice } from './review'
import { REDATE_MS, REDATE_SYSTEM, REDATE_TOKENS, redatedOf, redatePrompt } from './redate'
import { holdsDay, writeDays } from './shared/days'
import { attributionsOf } from './shared/attribution'
import { namesOf } from './shared/names'
import { missingAnchors, RULE_SYSTEM, RULE_TOKENS, rulePrompt, ruleVerdictOf, settledLine, settledText, writtenText, type RuleVerdict, type Settled, type Writer } from './rule'
import { MAX_NOTE_CHARS, type AuditEntry, type Candidate, type ClosePair, type FileMemories, type GraphEdge, type HygieneRun, type Memory, type MemoryHistory, type MemoryPage, type OpenReview, type StoreStats, type Ranked, type Ranking, type Rejection, type RememberInput, type RememberResult, type RemapReport, type Resolution, type SimilarMemory, type SubagentRanking, type TriggerEvent, type Unreachable, type VerifyReport } from './shared/model'
import { layoutOf, MAX_SOCKET_BYTES, utf8Bytes, type Layout } from './shared/layout'
import type { EmbedStatus, ProjectRef, SetupJob, Status } from './shared/protocol'

const ENABLED_KEY = 'enabled'
const SECTION = { consumer: 'sage-memory', key: 'state' }
const USAGE = [
  'expects one of:',
  '  (nothing) the state · on · off · setup',
  '  show <id> · history <id> · search <query> · file <path> · graph <id|query> · audit [n|id] · stats · unreachable',
  '  remember [flags] [--] <text> · update <id> [flags] [text] · delete <id> · forget <query> · recover <id>',
  '  audience remember --role <type> <text> | clear <id> | transfer <from> <to>',
  '  review (asks you about each open review) · hygiene · verify [id] · candidates [list|accept|reject|resolve] · triage [apply] · compact [apply]',
  '  import <path> [--section <heading>] [--kind <kind>] [--scope project|global] [--policy <p>] [--tag <t>] [--importance <n>] [--confidence <n>]',
  '  webui (the browser memory manager)',
  '  model [name] · remind tools|prompt|subagent|guard [on|off] · consolidate|curate [on|off] · daily [on|off] · capture outcomes|errors [on|off]',
  'flags: --kind --scope --status --persistence --expires YYYY-MM-DD --policy --tag --anchor --directory --symbol path#Name --command --agent --role --mode --importance --confidence --freshness --supersedes --contradicts, and --distinct (no value) to write a memory that similar ones held back',
].join('\n')

/** How long each kind of call may take before the mod names it late. */
const NODE_MS = 10_000
const LAUNCH_MS = 30_000
const CALL_MS = 30_000
/** A reminder waits this long for the daemon, then goes without (SAGE's limit). */
const REMIND_MS = 5000
/** How many ranked candidates a reminder asks for; the budget keeps fewer. */
const CANDIDATES = 24
/** How often a running setup job is asked where it is. */
const SETUP_POLL_MS = 2000
/** How often an idle session draws the section again, so counts another window or project changed show. */
const REDRAW_MS = 60_000

/**
 * The on/off setting as last read, the project, the daemon's directory and token, and what the
 * person sees of the link.
 */
type State = {
  enabled: boolean
  /** How many of this mod's own TaskList reads are in flight: its own call passes its own tool hooks. */
  ownTaskReads: number
  /** Whether a dialog of this mod's own review is open: its call passes the mod's own tool hooks too. */
  asking: boolean
  /** Whether the open reviews are being asked, so a second start does not ask them beside the first. */
  reviewing: boolean
  project?: ProjectRef
  layout?: Layout
  token?: string
  link: LinkView
  polling: boolean
  /** The connection under way, which a hook that needs the daemon waits for. */
  connecting?: Promise<void>
  /** When the last connection failed, so a later prompt tries again once a minute at most. */
  failedAt?: number
  /** A relaunch after the daemon went away, shared by every request that found it gone. */
  relinking?: Promise<void>
  /** Whether the system prompt carries the plugin's note; fixed at a session's start and at /clear. */
  guidance: boolean
  /** Per loop: what its context already shows, and the memories it was reminded of and has not used yet. */
  loops: Map<string, Loop>
  /** The subjects of the tasks in progress, read once per main-loop turn, so parallel tool calls share one read. */
  tasks?: Promise<string[]>
  /** Whether this session declared the memory tools; a declared tool cannot be taken back. */
  declared: boolean
  /** What the main loop's turn touched, for the consolidator. */
  turn: TurnEvidence
  /** Whether the person typed a prompt or a main-loop tool ran since the last consolidation (memory-save's rule). */
  worth: boolean
  /** Whether this turn already ran its mid-turn consolidation, so a long turn consolidates once while it runs. */
  turnMid: boolean
  /** The prompts the person typed since the last consolidation, which the consolidator reads with the answer. */
  asked: string[]
  /** The memories relevance reminded the main loop of since the last consolidation, whose use the consolidator judges. */
  relevant: Memory[]
  /** A turn's material a consolidation could not read yet (the daemon was not ready, or the model gave no answer), joined into the next one. */
  pending?: Since
  /** The active memories of the project's store and the global one at the last draw; unset until the daemon answered. */
  stored?: StoredCounts
  /** How many reviews waited for the person at the last draw. */
  openReviews: number
  /** The broken stores this session already told the person about, by the daemon's reason. */
  skippedSaid: Set<string>
  /** The last compact proposal, which `/sage-memory compact apply` writes. */
  compactPlan?: Plan
  /** The commands outcome capture wrote in the last hour, by key. */
  captured: Map<string, number>
  /** The timer of the next daily cleanup. */
  daily?: { cancel: () => void }
  /** Which triage runs in this window, the one the person started or the daily cleanup's, so no second one runs beside it. */
  triaging?: 'manual' | 'daily'
  /** Whether this window rewrites the memories written before the length limit. */
  shortening: boolean
  /** A rewrite of memories that hold their write day runs in this window. */
  redating: boolean
  /** This session's reminded, used and added memories, shown under the daemon line. */
  counts: SessionCounts
  /** How many timers still wait to write the state into a new conversation's transcript. */
  screensDue: number
  /** Whether a timed redraw is under way, so a slow daemon answer does not stack a second one. */
  redrawing: boolean
  /** The job under way after the main-loop turn (consolidating, saving, curating), shown as the section's last line. */
  working?: string
  /** The daemon state the transcript last got while the sidebar did not take the section; '' once the sidebar takes it. */
  logged: string
}

/**
 * What one loop's context holds: the text it shows, the reminded memories it has not used yet, the
 * ids a tool reminder picked, marked at the pick so a parallel call does not pick them again,
 * whether the user's global rules went to it, and whether a call is opening its context now.
 */
type Loop = { visible: string; reminded: Memory[]; claimed: Set<string>; global: boolean; opening: boolean; held: Set<string>; globSent: Set<string>; globPending: Set<string>; guardDenied: Set<string>; matchDenied: Set<string>; role?: LoopRole }

/** The role and mode a subagent was spawned with, held on its loop until the daemon has recorded them. */
type LoopRole = { role: string; mode?: string }

const noCounts = (): SessionCounts => ({ reminded: 0, rules: 0, used: 0, added: 0 })

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Ends the work a turn-off overtook: it writes nothing more and says nothing, for it is no failure. */
class OffError extends Error {
  constructor() {
    super('the mod was turned off')
  }
}

/** A red entry `<what>: <error>`. A call cut with its dispatch is the person's stop, not a failure, and writes none. */
async function failureLine($: EngineInterface, state: State, what: string, err: unknown): Promise<void> {
  if (err instanceof OffError || isCut(errorText(err))) return
  await toStream($, state, 'error', { text: `${what}: ${errorText(err)}`, kind: 'error' })
}

/** Reads the on/off setting at the hook that acts on it, because every window shares the store. */
async function readEnabled($: EngineInterface, state: State): Promise<boolean> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  return state.enabled
}

/** Drops what waited for a consolidation: the person's prompts, the turn's evidence and the memories to judge. */
function dropWaiting(state: State): void {
  state.asked = []
  state.relevant = []
  state.pending = undefined
  state.worth = false
  state.turn = emptyEvidence()
}

/** What an off does in this window, given here or in another one: the link and the waiting material go, and the section with them. */
async function turnOff($: EngineInterface, state: State): Promise<void> {
  state.link = { state: 'off' }
  dropWaiting(state)
  await show($, state)
}

/** Races `work` with a timer, so a call that never answers is named instead of waited on. */
async function within<T>($: EngineInterface, ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: { cancel: () => void } | undefined
  const late = new Promise<never>((_, reject) => {
    timer = $.clock.after(ms, () => reject(new Error(`${what} gave no answer in ${ms / 1000} s`)))
  })
  try {
    return await Promise.race([work, late])
  } finally {
    timer?.cancel()
  }
}

/** Whether the sidebar took the section; a missing sidebar mod takes nothing. */
async function toSidebar($: EngineInterface, lines: Line[]): Promise<boolean> {
  try {
    return await $.sidebar.set({ ...SECTION, title: 'memory', lines, buttons: [{ label: 'manage', command: 'sage-memory', args: 'webui' }], until: 'session', order: 23 })
  } catch {
    // The sidebar mod is not installed; the transcript carries the state.
    return false
  }
}

/** Takes the section down: a mod that is off draws nothing. */
async function clearSection($: EngineInterface): Promise<void> {
  try {
    await $.sidebar.clear(SECTION)
  } catch {
    // The sidebar mod is not installed, so no section stands.
  }
}

/**
 * The sidebar section; while the sidebar does not take it, one transcript line when the daemon's
 * state changed or reviews began or stopped waiting. Nothing while off.
 */
async function toPerson($: EngineInterface, state: State, lines: Line[]): Promise<void> {
  if (!state.enabled) {
    state.logged = 'off'
    return clearSection($)
  }
  if (await toSidebar($, lines)) {
    state.logged = ''
    return
  }
  // The new conversation's own timer writes this line: one written before it is drawn over.
  if (state.screensDue > 0) return
  const waiting = state.link.state === 'ready' && state.openReviews > 0
  const key = `${stateKey(state.link)}${waiting ? ' reviews' : ''}`
  if (key === state.logged) return
  state.logged = key
  const line = loggedState(state.link, state.project?.name ?? '', await $.clock.now())
  $.ui.log(waiting ? `${line} · ${waitingText(state.openReviews)}: /sage-memory review` : line)
}

/** The active memories of the project's store and the global one, read again at each draw; a failed read keeps the last counts. */
async function readStored($: EngineInterface, state: State): Promise<void> {
  try {
    const stats = await ask<{ project: StoreStats; global: StoreStats; skipped?: unknown; reviews: number }>($, state, '/memory/stats', {})
    state.stored = { project: stats.project.byStatus.active, global: stats.global.byStatus.active }
    state.openReviews = stats.reviews
    for (const line of skippedLines(stats.skipped).filter(line => !state.skippedSaid.has(line))) {
      state.skippedSaid.add(line)
      await toStream($, state, 'error', { text: `a memory store was left out, so its memories are not reminded: ${line}`, kind: 'error' })
    }
  } catch (err) {
    await failureLine($, state, 'the store count was not read', err)
  }
}

/** The section: the daemon's state; once it answers, what the stores hold and what this session did. */
async function show($: EngineInterface, state: State): Promise<void> {
  const first = stateLines(state.link, state.project?.name ?? '')
  if (state.link.state !== 'ready') return toPerson($, state, first)
  await readStored($, state)
  const job = state.working === undefined ? [] : [workingLine(state.working)]
  await toPerson($, state, [...first, ...(state.stored === undefined ? [] : [storedLine(state.stored)]), countsLine(state.counts), ...reviewLines(state.openReviews), ...job])
}

/** Names the job under way after the turn in the section, or takes its line down with `undefined`. */
async function working($: EngineInterface, state: State, what: string | undefined): Promise<void> {
  if (state.working === what) return
  state.working = what
  await show($, state)
}

/**
 * The embeddings state read again: the daemon loads the model at its first use, and another window's
 * query can load it, so the state read at linking goes stale. A failed read keeps the last state.
 */
async function readEmbedding($: EngineInterface, state: State): Promise<void> {
  try {
    const status = await ask<EmbedStatus>($, state, '/embed/status', {})
    if (state.link.state === 'ready') state.link = { ...state.link, embedding: status.embedding, setup: status.setup }
  } catch (err) {
    await failureLine($, state, 'the embeddings state was not read', err)
  }
}

/** The timed redraw: the embeddings state and the store counts read again while the daemon is ready, one at a time. */
async function redraw($: EngineInterface, state: State): Promise<void> {
  if (state.redrawing || state.link.state !== 'ready') return
  state.redrawing = true
  try {
    await readEmbedding($, state)
    await show($, state)
  } finally {
    state.redrawing = false
  }
}

/** Git's words for a folder outside any repository, or one of a repository without a work tree. */
const NO_REPOSITORY = /not a git repository|must be run in a work tree/

/** Git's answer, or '' where no repository is. Any other failure throws, because the folder's own store would be the wrong one. */
async function git($: EngineInterface, cwd: string, args: string[]): Promise<string> {
  const r = await $.process.run(['git', ...args], { cwd, timeoutMs: 5000, env: { LC_ALL: 'C' } })
  if (r.exitCode === 0) return r.stdout.trim()
  if (NO_REPOSITORY.test(r.stderr)) return ''
  throw new Error(`git did not name the project: ${r.stderr.trim() || `exit code ${r.exitCode}`}`)
}

/**
 * The session's project: its name, the key of its store, its root and the git common dir. Git is asked
 * from `$.session.root()`, never from the shell's directory: a Bash `cd` moves the shell, and a reload
 * connects again there, which would pick another project's store.
 */
async function resolveProject($: EngineInterface): Promise<ProjectRef> {
  const root = await $.session.root()
  const commonDir = await git($, root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const topLevel = await git($, root, ['rev-parse', '--show-toplevel'])
  const name = projectNameFrom(commonDir, topLevel, root)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(keySource(commonDir, root)))
  return { key: projectKey(name, hexOf(new Uint8Array(digest))), name, root: topLevel !== '' ? topLevel : root, commonDir: keySource(commonDir, root) }
}

/** `<config dir>/sage-memory`, where the daemon, its socket and the stores live. */
async function layoutFor($: EngineInterface): Promise<Layout> {
  const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${(await $.env.get('HOME')) ?? ''}/.claude`
  const layout = layoutOf(`${config.replace(/\/+$/, '')}/sage-memory`)
  const bytes = utf8Bytes(layout.socket)
  if (bytes > MAX_SOCKET_BYTES) throw new Error(`the socket path ${layout.socket} is ${bytes} bytes, over ${MAX_SOCKET_BYTES}`)
  return layout
}

async function checkNode($: EngineInterface): Promise<void> {
  const r = await within($, NODE_MS, 'node', $.process.run(['node', '-p', NODE_PROBE], { timeoutMs: NODE_MS }))
  const problem = r.exitCode === 0 ? nodeProblem(r.stdout) : nodeFailure(r.stderr)
  if (problem !== null) throw new Error(problem)
}

/** Runs the launcher, which answers once a daemon of this plugin's protocol listens, and reads its token. */
async function launch($: EngineInterface, layout: Layout): Promise<string> {
  const argv = ['node', '--disable-warning=ExperimentalWarning', `${$.plugin.root}/daemon/launch.ts`, '--dir', layout.dir]
  const r = await within($, LAUNCH_MS, 'the launcher', $.process.run(argv, { timeoutMs: LAUNCH_MS }))
  const outcome = launchOf(r.stdout)
  if (!outcome.ready) throw new Error(outcome.log === undefined ? outcome.error : `${outcome.error}\n${outcome.log}`)
  return tokenOf(await $.fs.read(layout.serverFile))
}

type Sent = { response: { status: number; text: string } } | { gone: string }

/**
 * One request to the daemon. A refused connection (the daemon closed after five idle minutes) and a
 * 401 (another session replaced it, so the token changed) read as a daemon that is gone; a request
 * that runs past its time is only late, and throws. A request cut with its dispatch says nothing about
 * the daemon, so it throws too instead of starting the daemon again.
 */
async function send($: EngineInterface, state: State, path: string, body: Record<string, unknown>, ms: number): Promise<Sent> {
  if (state.layout === undefined || state.token === undefined) throw new Error('the daemon is not connected')
  const init = {
    method: 'POST',
    socketPath: state.layout.socket,
    headers: { authorization: `Bearer ${state.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ project: state.project, sessionId: await $.session.id(), ...body }),
  }
  const fetching = $.http.fetch(`http://sage-memory${path}`, init).then(
    (response): Sent => {
      if (response.status === 401) return { gone: 'the daemon refused the token' }
      // The daemon answers 503 only while it is shutting down, so a request that lands in that
      // closing window takes the same path as a dead socket: relaunch and ask again.
      if (response.status === 503) return { gone: 'the daemon is closing' }
      return { response }
    },
    (err: unknown): Sent => {
      if (isCut(errorText(err))) throw err
      return { gone: errorText(err) }
    },
  )
  return within($, ms, path, fetching)
}

/** Starts or joins the daemon again and reads its token; every request that found it gone waits for this one relaunch. */
function relink($: EngineInterface, state: State): Promise<void> {
  state.relinking ??= relaunch($, state).finally(() => {
    state.relinking = undefined
  })
  return state.relinking
}

/**
 * Joins the shared relaunch, and launches on its own when the shared one was cut with the dispatch
 * that started it: that cut says nothing about this caller, whose own calls still run.
 */
async function relinkOnce($: EngineInterface, state: State): Promise<void> {
  try {
    await relink($, state)
  } catch (err) {
    if (!isCut(errorText(err))) throw err
    await relaunch($, state)
  }
}

/**
 * A relaunch that fails leaves the window failed, so its line stops saying ready and the minute retry
 * takes it up. A relaunch cut with its dispatch leaves the link as it was: the next request tries again.
 */
async function relaunch($: EngineInterface, state: State): Promise<void> {
  if (state.layout === undefined) throw new Error('the daemon is not connected')
  try {
    state.token = await launch($, state.layout)
  } catch (err) {
    if (!state.enabled || isCut(errorText(err))) throw err
    await markFailed($, state, err)
    await show($, state)
    throw err
  }
}

async function markFailed($: EngineInterface, state: State, err: unknown): Promise<void> {
  state.link = { state: 'failed', error: errorText(err) }
  state.failedAt = await $.clock.now()
}

/** One daemon route, for this project and this session: its value, or an error that names the route. A daemon that is gone is started again once; a mod that is off asks nothing. */
async function ask<T>($: EngineInterface, state: State, path: string, body: Record<string, unknown>, ms = CALL_MS): Promise<T> {
  if (!state.enabled) throw new OffError()
  let sent = await send($, state, path, body, ms)
  if ('gone' in sent) {
    await relinkOnce($, state)
    sent = await send($, state, path, body, ms)
  }
  if ('gone' in sent) throw new Error(`${path}: the daemon is gone and did not come back: ${sent.gone}`)
  return valueOf<T>(path, sent.response.status, sent.response.text)
}

/** Checks Node, finds the project, starts or joins the daemon, and reads its embeddings. */
function connect($: EngineInterface, state: State): Promise<void> {
  const connecting = linkUp($, state)
  state.connecting = connecting
  return connecting
}

async function linkUp($: EngineInterface, state: State): Promise<void> {
  // A minute retry of a failed connection shows no starting state, so a daemon that keeps failing writes no line at each try.
  const isRetry = state.link.state === 'failed'
  state.link = { state: 'starting' }
  if (!isRetry) await show($, state)
  try {
    await checkNode($)
    state.project = await resolveProject($)
    state.layout = await layoutFor($)
    if (!state.enabled) throw new OffError()
    state.token = await launch($, state.layout)
    // A folder inside a project that has a store (a git repository in `app/client-ios`) keeps its notes in that store.
    state.project = await ask<ProjectRef>($, state, '/project/owner', {})
    const daemon = await ask<Status>($, state, '/status', {})
    const status = await ask<EmbedStatus>($, state, '/embed/status', {})
    state.link = { state: 'ready', pid: daemon.pid, embedding: status.embedding, setup: status.setup }
  } catch (err) {
    if (!(err instanceof OffError)) await linkFailed($, state, err)
  }
  if (!state.enabled) state.link = { state: 'off' }
  await show($, state)
}

/**
 * A connection that failed is marked failed for the minute retry. One cut with its dispatch is no
 * failure: the link stays starting with no connection under way, and the next hook connects at once.
 */
async function linkFailed($: EngineInterface, state: State, err: unknown): Promise<void> {
  if (!isCut(errorText(err))) return markFailed($, state, err)
  state.link = { state: 'starting' }
  state.connecting = undefined
}

/** Waits for this window's connection, starting it when none began: a command can come before session.start's. */
async function linked($: EngineInterface, state: State): Promise<void> {
  if (state.enabled) await (state.connecting ?? connect($, state))
}

/** The least time between two tries of a connection that failed. */
const RELINK_MS = 60_000

/**
 * Tries a failed connection again, at most once a minute. A git or a node that the engine cut at its
 * limit while the window opened would otherwise leave the whole session without memories; the store
 * is still chosen only from git's own answer.
 */
async function retryLink($: EngineInterface, state: State): Promise<void> {
  if (!state.enabled) return
  if (state.link.state === 'starting' && state.connecting === undefined) return connect($, state)
  if (state.link.state !== 'failed') return
  if ((await $.clock.now()) - (state.failedAt ?? 0) < RELINK_MS) return
  await connect($, state)
}

/** Follows a setup job every 2 s until it ends, and shows each step. */
async function pollSetup($: EngineInterface, state: State): Promise<void> {
  if (state.polling) return
  state.polling = true
  const tick = $.clock.every(SETUP_POLL_MS, () => {
    // An off mod asks the daemon nothing and writes nothing, also about a job it started while on.
    if (!state.enabled) {
      tick.cancel()
      state.polling = false
      return
    }
    void ask<EmbedStatus>($, state, '/embed/status', {}).then(
      async status => {
        if (!state.enabled) return
        if (state.link.state === 'ready') state.link = { ...state.link, embedding: status.embedding, setup: status.setup }
        if (status.setup.state !== 'running') {
          tick.cancel()
          state.polling = false
          await toStream($, state, 'setup', { text: setupText(status.setup), kind: status.setup.state === 'failed' ? 'error' : 'ok' })
        }
        return show($, state)
      },
      (err: unknown) => {
        tick.cancel()
        state.polling = false
        return failureLine($, state, 'the setup job could not be followed', err)
      },
    )
  })
}

async function setup($: EngineInterface, state: State): Promise<string> {
  if (state.link.state !== 'ready') return `the daemon is not ready: ${statusText(state.enabled, state.link, state.project?.name ?? '')}`
  const job = await ask<SetupJob>($, state, '/embed/setup', {})
  if (job.state === 'running') await pollSetup($, state)
  return setupText(job)
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  await $.store.set(ENABLED_KEY, on)
  state.enabled = on
  if (!on) {
    await turnOff($, state)
    return 'off: nothing is recalled or saved; the memories stay'
  }
  await connect($, state)
  return `on · ${stateLine(state.link, state.project?.name ?? '').text}`
}

/** Follows another window's on or off, as this window's own command would. */
async function follow($: EngineInterface, state: State): Promise<void> {
  const on = (await $.store.get(ENABLED_KEY)) !== false
  // Compared and set in one step, so of two jobs that read a change at once only one carries it out.
  if (on === state.enabled) return
  state.enabled = on
  if (on) await connect($, state)
  else await turnOff($, state)
}

/** A setting the person turns on or off, stored under `key`; without on or off, its state. */
async function toggle($: EngineInterface, key: string, what: string, word: string, isOnByDefault = false): Promise<string> {
  if (word !== 'on' && word !== 'off') return `${what} is ${((await $.store.get(key)) ?? isOnByDefault) === true ? 'on' : 'off'}`
  await $.store.set(key, word === 'on')
  return `${what} ${word}`
}

const CAPTURES: Record<string, { key: string; what: string }> = {
  outcomes: { key: 'captureOutcomes', what: 'capturing successful commands' },
  errors: { key: 'captureErrors', what: 'capturing failed commands' },
}

async function captureCommand($: EngineInterface, rest: string): Promise<string> {
  const [which = '', word = ''] = rest.toLowerCase().split(/\s+/)
  const capture = Object.hasOwn(CAPTURES, which) ? CAPTURES[which] : undefined
  return capture === undefined ? 'expects capture outcomes|errors [on|off]' : toggle($, capture.key, capture.what, word)
}

async function dailyCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const answer = await toggle($, 'daily', 'the daily cleanup', rest.trim().toLowerCase(), true)
  await scheduleDaily($, state)
  return answer
}

/** The answer while the daemon cannot take a request, or undefined once it can. */
async function notReady(state: State): Promise<string | undefined> {
  return (await isReady(state)) ? undefined : `the daemon is not ready: ${statusText(state.enabled, state.link, state.project?.name ?? '')}`
}

// ── Reading ────────────────────────────────────────────────────────────

async function showCommand($: EngineInterface, state: State, id: string): Promise<string> {
  if (id === '') return 'expects show <id>'
  const memory = await ask<Memory | null>($, state, '/memory/get', { id })
  return memory === null ? `no memory ${id}` : detailText(memory)
}

async function searchCommand($: EngineInterface, state: State, query: string): Promise<string> {
  if (query === '') return 'expects search <query>'
  return listText(await ask<Memory[]>($, state, '/memory/search', { query, limit: 30, includeStale: true, allSessions: true }), `nothing matches "${query}"`)
}

async function fileCommand($: EngineInterface, state: State, path: string): Promise<string> {
  if (path === '') return 'expects file <path>'
  return fileText(await ask<FileMemories>($, state, '/memory/for-file', { path, allSessions: true }))
}

async function graphCommand($: EngineInterface, state: State, query: string): Promise<string> {
  if (query === '') return 'expects graph <id or query>'
  return graphText(await ask<GraphEdge[]>($, state, '/memory/graph', { query, depth: 2, limit: 60, allSessions: true }))
}

async function auditCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const isCount = /^\d+$/.test(rest)
  if (rest !== '' && !isCount) return memoryAuditText(rest, await ask<AuditEntry[]>($, state, '/audit', { limit: 1000, memoryId: rest }))
  const limit = isCount ? Math.min(Number(rest), 1000) : 30
  return auditText(await ask<AuditEntry[]>($, state, '/audit', { limit: Math.max(limit, 1) }))
}

async function statsCommand($: EngineInterface, state: State): Promise<string> {
  return statsText(await ask<{ project: StoreStats; global: StoreStats }>($, state, '/memory/stats', {}))
}

async function historyCommand($: EngineInterface, state: State, id: string): Promise<string> {
  if (id === '') return 'expects history <id>'
  const history = await ask<MemoryHistory | null>($, state, '/memory/history', { id })
  return history === null ? `no memory ${id}` : historyText(history)
}

async function readCommand($: EngineInterface, state: State, word: string, rest: string): Promise<string> {
  if (word === 'show') return showCommand($, state, rest)
  if (word === 'history') return historyCommand($, state, rest)
  if (word === 'unreachable') return unreachableText(await ask<Unreachable[]>($, state, '/memory/unreachable', {}))
  if (word === 'search') return searchCommand($, state, rest)
  if (word === 'file') return fileCommand($, state, rest)
  if (word === 'graph') return graphCommand($, state, rest)
  return word === 'audit' ? auditCommand($, state, rest) : statsCommand($, state)
}

// ── Writing ────────────────────────────────────────────────────────────

/** A settled write's text; the --distinct hint follows only a write that did not become its own memory. */
function distinctHinted(settled: Settled): string {
  return settled.outcome === 'added' ? settledText(settled) : `${settledText(settled)}\n(to write it beside them anyway: remember --distinct <text>)`
}

async function rememberCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const flags = flagsOf(typedWords(rest))
  if (flags.errors.length > 0 || flags.text === '') return [...flags.errors, flags.text === '' ? 'expects remember [flags] [--] <text>' : ''].filter(line => line !== '').join('\n')
  const input = rememberInputOf(flags, await $.session.id())
  const result = await ask<RememberResult>($, state, '/memory/remember', { input })
  if (result.outcome === 'similar') return distinctHinted(await settleRule($, state, input, result.similar, 'author'))
  return `${result.outcome === 'added' ? 'added' : 'merged into'} ${detailText(result.memory)}`
}

async function updateCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const [id, ...words] = typedWords(rest)
  const flags = flagsOf(words)
  const patch = flagPatchOf(flags)
  if (id === undefined || Object.keys(patch).length === 0) return 'expects update <id> and at least one flag or a new text'
  if (flags.errors.length > 0) return flags.errors.join('\n')
  const result = await ask<{ memory: Memory }>($, state, '/memory/update', { id: id.value, patch })
  return `updated ${detailText(result.memory)}`
}

/** The person's own delete is the authorization `force` asks for. */
async function deleteCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const [id = '', ...reason] = wordsOf(rest)
  if (id === '') return 'expects delete <id> [reason]'
  await ask($, state, '/memory/delete', { id, force: true, reason: reason.join(' ') || 'deleted by the person' })
  return `deleted ${id}; /sage-memory recover ${id} brings it back`
}

/** A forget deletes with force, so a flag it cannot read or does not use refuses it rather than widening the deletion. */
async function forgetCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const flags = flagsOf(typedWords(rest))
  if (flags.errors.length > 0) return flags.errors.join('\n')
  if (Object.keys(flags).some(key => key !== 'text' && key !== 'errors' && key !== 'scope')) return 'forget takes no flag but --scope'
  if (flags.text.length < 3) return 'expects forget <query of at least 3 characters> [--scope project|global|session]'
  const result = await ask<{ removed: string[]; skippedPermanent: string[] }>($, state, '/memory/forget', { query: flags.text, scope: flags.scope, force: true })
  const named = (ids: readonly string[]): string => (ids.length === 0 ? '' : `: ${ids.join(', ')}`)
  const kept = result.skippedPermanent.length === 0 ? '' : `\nkept ${result.skippedPermanent.length} permanent${named(result.skippedPermanent)}`
  return `forgot ${result.removed.length} memory(ies)${named(result.removed)}${kept}`
}

async function recoverCommand($: EngineInterface, state: State, id: string): Promise<string> {
  if (id === '') return 'expects recover <id>'
  return `recovered ${detailText((await ask<{ memory: Memory }>($, state, '/memory/recover', { id, reason: 'recovered by the person' })).memory)}`
}

/** The memories written for one subagent type move to another, keeping their modes. */
async function transferAudience($: EngineInterface, state: State, from: string, to: string): Promise<string> {
  const scoped = (await allMemories($, state)).filter(m => m.audience?.roles?.some(role => role.toLowerCase() === from.toLowerCase()))
  const failed: string[] = []
  let moved = 0
  for (const m of scoped) {
    const roles = [...new Set((m.audience?.roles ?? []).map(role => (role.toLowerCase() === from.toLowerCase() ? to : role)))]
    if (await attempt(failed, m.id, () => ask($, state, '/memory/update', { id: m.id, patch: { audience: { ...m.audience, roles } } }))) moved += 1
  }
  return [`moved ${moved} of ${scoped.length} memory(ies) from ${from} to ${to}`, ...failed.map(line => `  failed: ${line}`)].join('\n')
}

async function audienceCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const [sub = '', ...words] = wordsOf(rest)
  if (sub === 'remember') return audienceRemember($, state, rest.replace(/^\s*remember\s*/, ''))
  if (sub === 'clear' && words[0] !== undefined) return updateAudience($, state, words[0])
  if (sub === 'transfer' && words.length === 2) return transferAudience($, state, words[0] ?? '', words[1] ?? '')
  return 'expects audience remember --role <type> <text> | clear <id> | transfer <from-type> <to-type>'
}

/** A memory for a subagent type or a permission mode; one of the two is required. */
async function audienceRemember($: EngineInterface, state: State, rest: string): Promise<string> {
  const flags = flagsOf(typedWords(rest))
  if (flags.roles === undefined && flags.modes === undefined) return 'expects audience remember --role <type> [--mode <mode>] <text>'
  return rememberCommand($, state, rest)
}

async function updateAudience($: EngineInterface, state: State, id: string): Promise<string> {
  await ask($, state, '/memory/update', { id, patch: { audience: {} } })
  return `${id} is general project memory now`
}

async function writeCommand($: EngineInterface, state: State, word: string, rest: string): Promise<string> {
  if (word === 'remember') return rememberCommand($, state, rest)
  if (word === 'update') return updateCommand($, state, rest)
  if (word === 'delete') return deleteCommand($, state, rest)
  if (word === 'forget') return forgetCommand($, state, rest)
  return word === 'recover' ? recoverCommand($, state, rest) : audienceCommand($, state, rest)
}

// ── Upkeep ─────────────────────────────────────────────────────────────

async function hygieneCommand($: EngineInterface, state: State): Promise<string> {
  const runs = await ask<{ project: HygieneRun; global: HygieneRun }>($, state, '/memory/hygiene', {})
  return [runs.project, runs.global].map(run => (run.state === 'done' ? hygieneText(run.report) : `hygiene ${run.state}`)).join('\n')
}

async function verifyCommand($: EngineInterface, state: State, id: string): Promise<string> {
  return verifyText(await ask<VerifyReport>($, state, '/memory/verify', id === '' ? {} : { id }))
}

async function candidatesCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const [action = 'list', id = '', ...more] = wordsOf(rest)
  if (action === 'list') return candidatesText(await ask<Candidate[]>($, state, '/candidates/list', {}))
  if (id === '') return 'expects candidates [list | accept <id> | reject <id> [reason] | resolve <id> delete|archive|keep]'
  return candidateAction($, state, action, id, more)
}

type Accepted = { candidate: Candidate; memory?: Memory; resolution?: { decision: string; applied: boolean }; alreadyResolved: boolean }

/** What an accept did: a new memory, a review's decision, or nothing for a candidate resolved before. */
function acceptedText(accepted: Accepted): string {
  if (accepted.alreadyResolved) return `${accepted.candidate.id} was ${accepted.candidate.status} already`
  if (accepted.resolution !== undefined) return `accepted the review: ${accepted.resolution.decision}${accepted.resolution.applied ? '' : ' (the target was left as it is)'}`
  return accepted.memory === undefined ? `accepted ${accepted.candidate.id}` : `accepted: ${detailText(accepted.memory)}`
}

async function candidateAction($: EngineInterface, state: State, action: string, id: string, more: readonly string[]): Promise<string> {
  if (action === 'accept') return acceptedText(await ask<Accepted>($, state, '/candidates/accept', { id }))
  if (action === 'reject') {
    await ask($, state, '/candidates/reject', { id, reason: more.join(' ') || 'rejected by the person' })
    return `rejected ${id}`
  }
  if (action !== 'resolve') return `unknown candidates action ${action}`
  const resolution = await ask<{ decision: string; applied: boolean }>($, state, '/candidates/resolve', { id, decision: more[0] ?? '', reason: more.slice(1).join(' ') || undefined })
  return `resolved ${id}: ${resolution.decision}${resolution.applied ? '' : ' (the target was left as it is)'}`
}

/**
 * Asks the person about each open review, on a timer: a question waits as long as the person takes,
 * and a press of the section's button is cut after 10 s.
 */
async function reviewCommand($: EngineInterface, state: State): Promise<string> {
  const open = await ask<OpenReview[]>($, state, '/candidates/reviews', {})
  if (open.length === 0) return 'no review waits for a decision'
  if (state.reviewing) return 'the reviews are being asked already'
  state.reviewing = true
  $.clock.after(0, () => void reviewJob($, state))
  return `asking about ${open.length} review(s), one at a time; a typed answer leaves one open`
}

/**
 * Asks the reviews in turn until the last one or until the person closes a question, then says what
 * was decided. The list is read again before each question: an answer can delete the memory of a
 * later review, and another window can decide one meanwhile.
 */
async function reviewJob($: EngineInterface, state: State): Promise<void> {
  const asked = new Set<string>()
  const failures = new Set<string>()
  let decided = 0
  let stopped: string | undefined
  try {
    const read = () => ask<OpenReview[]>($, state, '/candidates/reviews', {})
    const next = (reviews: readonly OpenReview[]) => reviews.find(({ candidate }) => !asked.has(candidate.id))
    let open = await read()
    for (let review = next(open); review !== undefined; review = next(open)) {
      asked.add(review.candidate.id)
      const answer = await askReview($, state, review, failures)
      // Another window can turn the mod off while the question stands.
      await follow($, state)
      if (!state.enabled) return
      if ('closed' in answer) {
        stopped = answer.closed
        break
      }
      const choice = choiceOf(review, answeredOption(answer.text))
      if (choice !== undefined && (await decideReview($, state, review, choice))) decided += 1
      open = await read()
    }
    toTranscript($, state, reviewedText(decided, open.length, stopped))
    await show($, state)
  } catch (err) {
    await failureLine($, state, 'the review', err)
  } finally {
    state.reviewing = false
  }
}

/** How long a question waits for its recommendation; past it, it opens without one. */
const ADVICE_MS = 20_000

/**
 * The job model's recommendation for one review, or undefined when it gave none in time. One call
 * with no retry, because the person waits for the question. `failures` holds what this run of the
 * reviews reported already, so a broken job model writes one red line, not one per question.
 */
async function adviceFor($: EngineInterface, state: State, review: OpenReview, failures: Set<string>): Promise<Advice | undefined> {
  const today = new Date(await $.clock.now()).toISOString().slice(0, 10)
  try {
    const r = await completeOnce($, state, { model: await jobModel($), ...adviceRequest(review, today), maxTokens: 1024, timeoutMs: ADVICE_MS })
    if (r.isAnswered) return adviceOf(review, r.text)
    if (r.reason === 'api-error') throw new Error(`no answer (${r.reason}${apiErrorDetail(r)})`)
  } catch (err) {
    if (err instanceof OffError) throw err
    const reason = errorText(err)
    if (!failures.has(reason)) await failureLine($, state, 'the recommendation', err)
    failures.add(reason)
  }
  return undefined
}

/** The person's answer to one review, or why there is none: a closed question and a run with nobody to ask both reject. */
async function askReview($: EngineInterface, state: State, review: OpenReview, failures: Set<string>): Promise<{ text: string } | { closed: string }> {
  const { text, options } = questionOf(review, await adviceFor($, state, review, failures))
  state.asking = true
  try {
    return { text: await $.ui.ask(text, { options, header: 'Memory' }) }
  } catch (err) {
    // The engine words a dismissed question as a refused tool call, which means nothing to the person who closed it.
    const reason = errorText(err)
    return { closed: reason.includes('$.ui.ask: no answer') ? 'a question was closed without an answer' : reason }
  } finally {
    state.asking = false
  }
}

/**
 * Carries out one choice; answers false when another window decided the review first, which leaves
 * every memory as that window did. The review closes before the other memory of a pair goes, so
 * nothing is deleted on a decision that was not taken here.
 */
async function decideReview($: EngineInterface, state: State, review: OpenReview, choice: Choice): Promise<boolean> {
  const { candidate, memory } = review
  const resolution = await ask<Resolution>($, state, '/candidates/resolve', { id: candidate.id, decision: choice.decision, reason: choice.reason })
  if (resolution.alreadyResolved === true) return false
  // A review alone never deletes a permanent memory; the person's own choice does.
  const own = choice.decision === 'delete' && !resolution.applied && memory.persistence === 'permanent' ? [memory] : []
  for (const { id } of [...own, ...(choice.drop === undefined ? [] : [choice.drop])]) await ask($, state, '/memory/delete', { id, force: true, reason: `review ${candidate.id}: the person did not keep it` })
  // A review staled the memory until someone decided; the person just did.
  for (const { id } of choice.kept.filter(kept => kept.status === 'stale' && kept.staleReason === 'review')) await ask($, state, '/memory/update', { id, patch: { status: 'active' } })
  return true
}

const IMPORT_USAGE = 'expects import <path> [--section <heading>] [--kind <kind>] [--scope project|global] [--policy auto|never] [--tag <tags>] [--importance <0-1>] [--confidence <0-1>]'

/** Writes one imported bullet and counts what the daemon did with it. */
async function importOne($: EngineInterface, state: State, input: RememberInput, tally: ImportTally): Promise<void> {
  try {
    if (input.text.length > MAX_NOTE_CHARS) {
      for (const text of await shortened($, state, input.text)) await importOne($, state, { ...input, text }, tally)
      return
    }
    const r = await ask<RememberResult>($, state, '/memory/remember', { input })
    if (r.outcome === 'added') tally.added += 1
    else if (r.outcome === 'similar') tallySettled(tally, input.text, await settleRule($, state, input, r.similar, 'author'))
    else tally.exact += 1
  } catch (err) {
    if (err instanceof OffError) throw err
    tally.refused.push(refusedLine(input.text, errorText(err)))
  }
}

/** Writes each bullet of a markdown file, or of one section of it, as a memory. */
async function importCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  const flags = importFlagsOf(typedWords(rest))
  if (flags.errors.length > 0) return [...flags.errors, IMPORT_USAGE].join('\n')
  const bullets = bulletsOf(await $.fs.read(flags.path), flags.section)
  if (bullets === undefined) return `${flags.path} has no heading "${flags.section ?? ''}"`
  const sessionId = await $.session.id()
  const tally: ImportTally = { added: 0, exact: 0, extended: 0, covered: [], similar: [], refused: [] }
  for (const bullet of bullets) await importOne($, state, importInput(bullet, flags, sessionId), tally)
  return importReport(flags.path, bullets.length, tally)
}

async function upkeepCommand($: EngineInterface, state: State, word: string, rest: string): Promise<string> {
  if (word === 'review') return reviewCommand($, state)
  if (word === 'hygiene') return hygieneCommand($, state)
  if (word === 'verify') return verifyCommand($, state, rest)
  if (word === 'candidates') return candidatesCommand($, state, rest)
  if (word === 'triage') return triageCommand($, state, rest)
  if (word === 'compact') return compactCommand($, state, rest)
  return importCommand($, state, rest)
}

// ── Settings ───────────────────────────────────────────────────────────

async function modelCommand($: EngineInterface, name: string): Promise<string> {
  if (name === '') return `the LLM jobs use ${await jobModel($)}`
  await $.store.set('model', name)
  return `the LLM jobs use ${name} from now on`
}

const REMINDS: Record<string, { key: string; what: string }> = {
  tools: { key: 'remindTools', what: 'reminders after file tools and Bash commands' },
  prompt: { key: 'remindPrompt', what: 'reminders with a prompt' },
  subagent: { key: 'remindSubagent', what: 'reminders for a subagent' },
  guard: { key: 'remindGuard', what: 'the rule checks before an edit or a command' },
}

/** An on-by-default setting: stored false turns it off. */
async function onByDefault($: EngineInterface, key: string, what: string, word: string): Promise<string> {
  if (word !== 'on' && word !== 'off') return `${what} ${(await $.store.get(key)) === false ? 'off' : 'on'}`
  await $.store.set(key, word === 'on')
  return `${what} ${word}`
}

async function remindCommand($: EngineInterface, rest: string): Promise<string> {
  const [which = '', word = ''] = rest.toLowerCase().split(/\s+/)
  const remind = Object.hasOwn(REMINDS, which) ? REMINDS[which] : undefined
  return remind === undefined ? 'expects remind tools|prompt|subagent|guard [on|off]' : onByDefault($, remind.key, remind.what, word)
}

async function settingCommand($: EngineInterface, state: State, word: string, rest: string): Promise<string> {
  const value = rest.trim().toLowerCase()
  if (word === 'model') return modelCommand($, rest.trim())
  if (word === 'remind') return remindCommand($, rest)
  if (word === 'consolidate') return onByDefault($, 'consolidate', 'the consolidator', value)
  if (word === 'curate') return onByDefault($, 'curate', 'the curator', value)
  return word === 'daily' ? dailyCommand($, state, rest) : captureCommand($, rest)
}

const READ_WORDS = new Set(['show', 'history', 'unreachable', 'search', 'file', 'graph', 'audit', 'stats'])
const WRITE_WORDS = new Set(['remember', 'update', 'delete', 'forget', 'recover', 'audience'])
const UPKEEP_WORDS = new Set(['review', 'hygiene', 'verify', 'candidates', 'triage', 'compact', 'import'])
const SETTING_WORDS = new Set(['model', 'remind', 'consolidate', 'curate', 'daily', 'capture'])

/** The subcommands past on, off and setup: a setting answers while the daemon is down, the rest need it. */
async function jobCommand($: EngineInterface, state: State, word: string, rest: string): Promise<string> {
  if (SETTING_WORDS.has(word)) return settingCommand($, state, word, rest)
  if (!READ_WORDS.has(word) && !WRITE_WORDS.has(word) && !UPKEEP_WORDS.has(word)) return USAGE
  const down = await notReady(state)
  if (down !== undefined) return down
  if (READ_WORDS.has(word)) return readCommand($, state, word, rest.trim())
  return WRITE_WORDS.has(word) ? writeCommand($, state, word, rest) : upkeepCommand($, state, word, rest.trim())
}

const NOT_YOURS_TEXT = 'ignored: only an off or a setting you change yourself works, not one from another plugin or an automated caller'

/**
 * Whether a run of the command would turn the mod off or change a setting without the person: the model
 * runs commands through other plugins, and the check before an edit holds the model.
 */
function isRefused(args: string, originKind: string): boolean {
  if (originKind === 'composer' || originKind === 'bridge') return false
  const [word = '', ...rest] = args.trim().toLowerCase().split(/\s+/)
  if (word === 'model') return rest.length > 0
  return word === 'off' || (SETTING_WORDS.has(word) && rest.some(value => value === 'on' || value === 'off'))
}

function stateText(state: State): string {
  return statusText(state.enabled, state.link, state.project?.name ?? '')
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  await follow($, state)
  await linked($, state)
  const [, first = '', rest = ''] = /^(\S*)\s*(.*)$/s.exec(args.trim()) ?? []
  const word = first.toLowerCase()
  if (word === '') return stateText(state)
  if (word === 'on' || word === 'off') return setEnabled($, state, word === 'on')
  if (word === 'setup') return setup($, state)
  if (word === 'webui') return openWebUi($, state)
  return jobCommand($, state, word, rest)
}

/**
 * One stream entry: a reminder faint; a memory added, changed or deleted with only its verb coloured
 * green, yellow or red; a failure red. The log line is the fallback when the sidebar is not there.
 */
async function toStream($: EngineInterface, state: State, key: string, line: Line): Promise<void> {
  if (!state.enabled) return
  try {
    if (await $.sidebar.set({ consumer: 'sage-memory', key, title: key, lines: [line], until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed; the log line carries the entry.
  }
  toTranscript($, state, line.text)
}

/** One transcript line while the mod is on; one that comes while a new conversation is being drawn waits until it stands. */
function toTranscript($: EngineInterface, state: State, text: string): void {
  if (!state.enabled) return
  if (state.screensDue === 0) return $.ui.log(text)
  $.clock.after(NEW_TRANSCRIPT_MS, () => {
    if (state.enabled) $.ui.log(text)
  })
}

/** Whether a reminder may go out now: the mod on, and the daemon ready once a connection under way settles. */
async function isReady(state: State): Promise<boolean> {
  await state.connecting
  return state.enabled && state.link.state === 'ready'
}

function loopOf(state: State, key: string): Loop {
  const found = state.loops.get(key)
  if (found !== undefined) return found
  const loop: Loop = { visible: '', reminded: [], claimed: new Set(), global: false, opening: false, held: new Set(), globSent: new Set(), globPending: new Set(), guardDenied: new Set(), matchDenied: new Set() }
  state.loops.set(key, loop)
  return loop
}

/** Runs one daemon call a hook can go without, and writes a red entry when it fails on its own. */
async function guarded<T>($: EngineInterface, state: State, what: string, work: () => Promise<T | undefined>): Promise<T | undefined> {
  try {
    return await work()
  } catch (err) {
    await failureLine($, state, `${what} failed`, err)
    return undefined
  }
}

type Block = { text: string; sent: Memory[] }

/** Records a reminder the hooks sent: the daemon counts it for the loop's context, and the loop keeps it for the use count. */
async function record($: EngineInterface, state: State, loopKey: string, trigger: string, block: Block): Promise<void> {
  const loop = loopOf(state, loopKey)
  loop.visible = seen(loop.visible, block.text)
  loop.reminded.push(...block.sent)
  if (trigger === 'global') state.counts.rules += block.sent.length
  else state.counts.reminded += block.sent.length
  if (trigger !== 'global' && loopKey === MAIN_LOOP) state.relevant = judgedNext(state.relevant, block.sent)
  await ask($, state, '/memory/reminded', { sessionId: await $.session.id(), loop: loopKey, trigger, ids: block.sent.map(memory => memory.id) })
  await show($, state)
  await toStream($, state, 'reminder', reminderLine(trigger, block.sent))
}

/** The block's text once recorded, or nothing when the block carries no memory. */
async function deliver($: EngineInterface, state: State, loopKey: string, trigger: string, block: Block): Promise<string | undefined> {
  if (block.sent.length === 0) return undefined
  await record($, state, loopKey, trigger, block)
  return block.text
}

/**
 * The subjects of the tasks in progress, read once per main-loop turn. A session without the task
 * tools answers with a refusal, which leaves the query without tasks.
 */
function tasksOf($: EngineInterface, state: State): Promise<string[]> {
  state.tasks ??= readTasks($, state)
  return state.tasks
}

async function readTasks($: EngineInterface, state: State): Promise<string[]> {
  state.ownTaskReads++
  try {
    return tasksInProgress(await taskList($))
  } finally {
    state.ownTaskReads--
  }
}

/** The TaskList result, or nothing while the session has no task tools (the call is refused). */
async function taskList($: EngineInterface): Promise<unknown> {
  const answer = await $.tool.call({ tool: 'TaskList' })
  return 'deny' in answer && answer.deny !== undefined ? undefined : answer.result
}

/** How much a reminder may carry: the main loop's by how full its context is, a subagent's the whole budget. */
async function budgetOf($: EngineInterface, loopKey: string): Promise<ReturnType<typeof toolBudget>> {
  return toolBudget(loopKey === MAIN_LOOP ? (await $.session.usage()).context.percent : 0)
}

/** The budget of a reminder on a tool's result, or nothing while none may go: the mod or that reminder off, no daemon, or a full context. */
async function openBudget($: EngineInterface, state: State, loopKey: string): Promise<ReturnType<typeof toolBudget> | undefined> {
  if (!(await isReady(state)) || (await $.store.get('remindTools')) === false) return undefined
  const budget = await budgetOf($, loopKey)
  return budget.count === 0 ? undefined : budget
}

/**
 * The reminder bound to one file tool's result, or nothing. The result joins what the loop shows first,
 * so a memory the file already states is not sent.
 */
async function afterCall($: EngineInterface, state: State, call: ToolCall, loopKey: string, shown: ReadonlySet<string>): Promise<string | undefined> {
  const loop = loopOf(state, loopKey)
  loop.visible = seen(loop.visible, responseText(call.tool_response))
  const budget = await openBudget($, state, loopKey)
  if (budget === undefined) return undefined
  const paths = pathsOf(call)
  const tasks = loopKey === MAIN_LOOP ? await tasksOf($, state) : []
  const body = {
    sessionId: await $.session.id(),
    loop: loopKey,
    paths,
    query: queryOf([call], paths, tasks, state.project?.root ?? ''),
    mutation: CHANGE_TOOLS.has(call.tool_name),
    limit: CANDIDATES,
    glob: GLOB_TOOLS.has(call.tool_name),
  }
  const ranking = await ask<Ranking>($, state, '/remind/tools', body, REMIND_MS)
  const rules = await globBlock($, state, loopKey, ranking.glob ?? [], shown)
  const header = tasks.length > 0 ? `task-aware ${FILES_HEADER}` : FILES_HEADER
  return joined(rules, await anchoredBlock($, state, loopKey, ranking, { budget, header, trigger: 'tools', paths }))
}

/**
 * The reminder bound to one Bash call's result, or nothing: the memories anchored to a file the
 * command names, a symbol in it or the command itself. A failed command brings them too, because it
 * names the same files. `cwd` is where the shell stood before the command.
 */
async function afterCommand($: EngineInterface, state: State, command: string, cwd: string, output: unknown, loopKey: string): Promise<string | undefined> {
  const loop = loopOf(state, loopKey)
  loop.visible = seen(loop.visible, responseText(output))
  const budget = await openBudget($, state, loopKey)
  if (budget === undefined) return undefined
  const ranking = await ask<Ranking>($, state, '/remind/command', { sessionId: await $.session.id(), loop: loopKey, command, cwd }, REMIND_MS)
  return anchoredBlock($, state, loopKey, ranking, { budget, header: COMMAND_HEADER, trigger: 'command', paths: [] })
}

/** What the anchored block is cut to and shown as: the context's budget, its header, the event it is recorded under, and the paths it is for. */
type BlockFit = { budget: ReturnType<typeof toolBudget>; header: string; trigger: string; paths: readonly string[] }

/** The memories the anchors, the query and the graph brought, picked to the budget, with why the rest stayed out logged. */
async function anchoredBlock($: EngineInterface, state: State, loopKey: string, ranking: Ranking, fit: BlockFit): Promise<string | undefined> {
  const loop = loopOf(state, loopKey)
  // The pick and its claim run in one synchronous step: a parallel call's pick comes after it and skips these ids.
  const fresh = ranking.candidates.filter(item => !loop.claimed.has(item.memory.id))
  const block = toolReminder(fresh, loop.visible, fit.budget, loopKey !== MAIN_LOOP, fit.header)
  const held = heldBack(ranking.held ?? [], ranking.candidates, loop.claimed, loop.visible, block.sent)
  for (const memory of block.sent) loop.claimed.add(memory.id)
  const text = await deliver($, state, loopKey, fit.trigger, block)
  await guarded($, state, 'logging the held memories', () => logHeld($, state, loop, held, fit))
  return text
}

/**
 * Marks that the loop's context holds these rules (`globSent`, which the check before an edit reads),
 * and answers the ids it did not hold before.
 */
function holdRules(loop: Loop, rules: readonly Ranked[]): Set<string> {
  const added = new Set(rules.map(item => item.memory.id).filter(id => !loop.globSent.has(id)))
  for (const id of added) {
    loop.globSent.add(id)
    loop.globPending.add(id)
  }
  return added
}

/**
 * The glob rules of the touched file, at every touch, but those `shown` names: the result already
 * carries them. Only a rule's first send in a context is recorded, so the repeats count toward no
 * reminder and no use judgment.
 */
async function globBlock($: EngineInterface, state: State, loopKey: string, glob: readonly Ranked[], shown: ReadonlySet<string>): Promise<string | undefined> {
  const added = holdRules(loopOf(state, loopKey), glob)
  const left = glob.filter(item => !shown.has(item.memory.id))
  if (left.length === 0) return undefined
  const block = globReminder(left, loopKey !== MAIN_LOOP)
  const first = block.sent.filter(memory => added.has(memory.id))
  if (first.length > 0) await record($, state, loopKey, 'tools', { text: block.text, sent: first })
  return block.text
}

/** What a trigger request names besides its event: the tool, the paths it named and what it wrote. */
type TriggerAsk = { event: TriggerEvent; tool?: string; paths?: readonly string[]; text?: string; inputs?: readonly string[]; gate?: boolean }

/**
 * The memories whose trigger fires for this event, or none while the daemon is not ready. A trigger
 * rule holds at every match, so a full context does not hold it back: no budget counts it.
 */
async function triggered($: EngineInterface, state: State, loopKey: string, request: TriggerAsk): Promise<Ranked[]> {
  if (!(await isReady(state))) return []
  return ask<Ranked[]>($, state, '/remind/trigger', { sessionId: await $.session.id(), loop: loopKey, paths: [], ...request }, REMIND_MS)
}

/**
 * The rules a trigger brings for this event, at every match, but those `skip` names: another block of
 * the same prompt or result already holds them.
 */
async function triggerBlock($: EngineInterface, state: State, loopKey: string, request: TriggerAsk, recordAs: string, skip: ReadonlySet<string>): Promise<string | undefined> {
  const ranked = await triggered($, state, loopKey, request)
  holdRules(loopOf(state, loopKey), ranked.filter(item => skip.has(item.memory.id)))
  return sendTriggered($, state, loopKey, ranked.filter(item => !skip.has(item.memory.id)), recordAs)
}

/**
 * The block of the rules a trigger fired. As with a glob rule, only a rule's first send in a context
 * is recorded, and the loop learns the context holds it.
 */
async function sendTriggered($: EngineInterface, state: State, loopKey: string, ranked: readonly Ranked[], recordAs: string): Promise<string | undefined> {
  if (ranked.length === 0) return undefined
  const block = triggerReminder(ranked, loopKey !== MAIN_LOOP)
  const added = holdRules(loopOf(state, loopKey), ranked)
  const first = block.sent.filter(memory => added.has(memory.id))
  if (first.length > 0) await record($, state, loopKey, recordAs, { text: block.text, sent: first })
  return block.text
}

/**
 * The subagent rules for a spawn prompt. The agent's loop has no id before the spawn answers, so
 * these sends are not recorded; they go with every spawn anyway.
 */
async function spawnTriggers($: EngineInterface, state: State): Promise<string | undefined> {
  const ranked = await triggered($, state, MAIN_LOOP, { event: 'subagent' })
  return ranked.length === 0 ? undefined : triggerReminder(ranked, true).text
}

/** What opens a context: its entries, and the ids its session block carried, which the same result's other trigger block leaves out. */
type Opening = { texts: string[]; shown: ReadonlySet<string> }

const NO_OPENING: Opening = { texts: [], shown: new Set() }

/**
 * What opens a main-loop context: the global rules it does not hold yet, then the session rules
 * when this call is the one that started the context. The other calls of the batch that starts it
 * send nothing: the mark is set before the first await, so the batch carries the opening once.
 */
async function contextOpening($: EngineInterface, state: State, atPrompt: boolean): Promise<Opening> {
  const loop = loopOf(state, MAIN_LOOP)
  const starting = !loop.global
  if (starting && loop.opening) return NO_OPENING
  loop.opening = starting
  try {
    const rules = await guarded($, state, 'the global rules', () => globalRules($, state, MAIN_LOOP, atPrompt))
    if (!starting || !loopOf(state, MAIN_LOOP).global) return { texts: entries(rules), shown: NO_OPENING.shown }
    const session = (await guarded($, state, 'the session rules', () => sessionOpening($, state))) ?? NO_OPENING
    return { texts: entries(rules, ...session.texts), shown: session.shown }
  } finally {
    loop.opening = false
  }
}

/** The session rules, with their ids only once their block was sent: a rule whose block failed stays in the prompt or tool block. */
async function sessionOpening($: EngineInterface, state: State): Promise<Opening> {
  const ranked = await triggered($, state, MAIN_LOOP, { event: 'session' })
  const text = await sendTriggered($, state, MAIN_LOOP, ranked, 'global')
  return { texts: entries(undefined, text), shown: new Set(ranked.map(item => item.memory.id)) }
}

/** What a tool's result opens a context with: the main loop's opening, or nothing for a subagent's tool. */
async function openingAfterTool($: EngineInterface, state: State, agentId: string | undefined): Promise<Opening> {
  return agentId === undefined ? contextOpening($, state, false) : NO_OPENING
}

/** The rules a tool's result fires: every tool trigger, and the tool_error ones when the call failed. */
async function toolTriggers($: EngineInterface, state: State, call: ToolCall, isError: boolean, loopKey: string, skip: ReadonlySet<string>): Promise<string | undefined> {
  const request: TriggerAsk = { event: isError ? 'tool_error' : 'tool', tool: call.tool_name, paths: pathsOf(call), text: editedText(call) }
  return triggerBlock($, state, loopKey, request, 'tools', skip)
}

/**
 * Logs why anchored memories did not come, each memory and gate once per context, so a note held
 * back at every touch of a deep directory writes one row, not one per tool call.
 */
async function logHeld($: EngineInterface, state: State, loop: Loop, held: readonly Rejection[], fit: BlockFit): Promise<undefined> {
  const fresh = held.filter(entry => !loop.held.has(`${entry.id}:${entry.gate}`))
  if (fresh.length === 0) return undefined
  for (const entry of fresh) loop.held.add(`${entry.id}:${entry.gate}`)
  await ask($, state, '/memory/held', { sessionId: await $.session.id(), trigger: fit.trigger, paths: fit.paths, held: fresh.slice(0, 64) })
  return undefined
}

/** The last sentence of the deny before an edit: the harness tells the model a deny is the user's no. */
const GUARD_RETRY = 'This is not the user declining: apply these rules and run the same call again.'

/**
 * The glob rules an edit of `target` runs blind to: ones the context never held, and ones a deny or a
 * result of the batch still in flight carried, which the model reads only once the batch ends. A path
 * is denied once while its rules wait, so the same call always runs on its retry. Marks what it picks,
 * in one synchronous step, so a parallel edit of the batch sees it.
 */
function blindRules(loop: Loop, glob: readonly Ranked[], target: string): { blind: Ranked[]; first: Memory[] } | undefined {
  const blind = glob.filter(item => !loop.globSent.has(item.memory.id) || loop.globPending.has(item.memory.id))
  const first = blind.filter(item => !loop.globSent.has(item.memory.id)).map(item => item.memory)
  if (blind.length === 0 || (first.length === 0 && loop.guardDenied.has(target))) return undefined
  loop.guardDenied.add(target)
  for (const item of blind) {
    loop.globSent.add(item.memory.id)
    loop.globPending.add(item.memory.id)
  }
  return { blind, first }
}

/**
 * The deny text for an edit of a file whose glob rules the model has not read yet, or nothing: the
 * edit then runs. A failed daemon call throws to `guarded`, which lets the edit run: the check only
 * adds to the edit.
 */
async function guardText($: EngineInterface, state: State, call: ToolCall, loopKey: string): Promise<string | undefined> {
  if (!(await isReady(state)) || (await $.store.get('remindGuard')) === false || (await $.store.get('remindTools')) === false) return undefined
  if ((await budgetOf($, loopKey)).count === 0) return undefined
  const { glob, triggers } = await editRules($, state, call, loopKey)
  const picked = blindRules(loopOf(state, loopKey), [...glob, ...triggers], pathsOf(call).join('\n'))
  if (picked === undefined) return undefined
  const { blind, first } = picked
  const fired = new Set(triggers.map(item => item.memory.id))
  const blocks = [globReminder(blind.filter(item => !fired.has(item.memory.id)), false), triggerReminder(blind.filter(item => fired.has(item.memory.id)), false)].filter(block => block.sent.length > 0)
  const text = blocks.map(block => block.text).join('\n\n')
  if (first.length > 0) await record($, state, loopKey, 'tools', { text, sent: first })
  return `${text}\n\n${GUARD_RETRY}`
}

/** The last sentence of the deny for a call a rule's match names: the model changes the call, it does not repeat it. */
const MATCH_RETRY = 'This is not the user declining. Change the call so that it follows these rules; send the same call again only if a rule does not apply to it.'

/** The most refused calls a loop remembers; the oldest goes first. */
const MAX_MATCH_DENIED = 256

/**
 * The deny text for a call that a rule's match names, or nothing: the call then runs. Each such call
 * is refused once, so the same call runs on its retry, which is right when the rule does not apply
 * to it. A failed daemon call throws to `guarded`, which lets the call run: the check only adds to it.
 */
async function matchText($: EngineInterface, state: State, call: ToolCall, loopKey: string): Promise<string | undefined> {
  const inputs = matchInputs(call)
  if (inputs.length === 0 || !(await isReady(state)) || (await $.store.get('remindGuard')) === false) return undefined
  const fired = await triggered($, state, loopKey, { event: 'tool', tool: call.tool_name, paths: pathsOf(call), inputs, gate: true })
  const denied = loopOf(state, loopKey).matchDenied
  const key = matchKey(fired.map(item => item.memory.id), call, inputs)
  if (fired.length === 0 || denied.has(key)) return undefined
  const text = await sendTriggered($, state, loopKey, fired, 'tools')
  // The call counts as refused only once its deny text exists: a send that failed lets it run, and its retry is still refused.
  if (denied.size >= MAX_MATCH_DENIED) denied.delete(denied.values().next().value ?? key)
  denied.add(key)
  return `${text}\n\n${MATCH_RETRY}`
}

/** The rules an edit is held to: the glob rules of its files, and the tool triggers narrowed to a file or symbol it names. */
async function editRules($: EngineInterface, state: State, call: ToolCall, loopKey: string): Promise<{ glob: Ranked[]; triggers: Ranked[] }> {
  const paths = pathsOf(call)
  const body = { sessionId: await $.session.id(), loop: loopKey, paths, query: '', mutation: true, limit: 1, glob: true, globOnly: true }
  const ranking = await ask<Ranking>($, state, '/remind/tools', body, REMIND_MS)
  const fired = await triggered($, state, loopKey, { event: 'tool', tool: call.tool_name, paths, text: editedText(call) })
  const glob = ranking.glob ?? []
  const triggers = fired.filter(item => isFileTrigger(item.memory) && !glob.some(rule => rule.memory.id === item.memory.id))
  return { glob, triggers }
}

/** Two reminder texts as one context text, or nothing when neither went. */
function joined(first: string | undefined, second: string | undefined): string | undefined {
  const texts = [first, second].filter((text): text is string => text !== undefined)
  return texts.length === 0 ? undefined : texts.join('\n\n')
}

/**
 * The user's global rules the main-loop context does not hold yet: all of them with its first prompt,
 * or with the first tool of any kind after a compaction started it over in the middle of a turn; with each
 * later prompt, a rule written or rewritten since (in this window or another). The daemon answers from
 * what it recorded for this loop, so a reloaded module does not send the held rules again. A
 * subagent's loop gets them in its spawn prompt instead, and after a compaction from `subagentRules`. A failed read leaves the context without
 * them, so the next prompt or tool tries again.
 */
async function globalRules($: EngineInterface, state: State, loopKey: string, atPrompt: boolean): Promise<string[] | undefined> {
  if (loopKey !== MAIN_LOOP) return undefined
  const loop = loopOf(state, MAIN_LOOP)
  if ((loop.global && !atPrompt) || !(await isReady(state))) return undefined
  const rules = await ask<Memory[]>($, state, '/remind/global', { sessionId: await $.session.id(), loop: MAIN_LOOP }, REMIND_MS)
  loop.global = true
  // Each block is its own context entry, so none passes the size past which the model reads only a head.
  // A rule with a trigger comes at its own events, so the global block would send it twice.
  const texts: string[] = []
  for (const block of globalBlocks(rules.filter(rule => !comesAtEvents(rule)))) {
    const text = await deliver($, state, MAIN_LOOP, 'global', block)
    if (text !== undefined) texts.push(text)
  }
  return texts.length === 0 ? undefined : texts
}

/**
 * The global rules and the memories written for its role that a subagent's context lost to a
 * compaction, with its next tool of any kind, in the spawn block's set and frame. The daemon answers
 * from what it recorded for the agent's loop: a fresh subagent's spawn block is recorded there, so it
 * gets none; a compaction opened a new epoch, so it gets them all again. A failed role memory read
 * still lets the global rules through but leaves the loop unmarked, so its next tool asks again; the
 * daemon then holds back the rules already sent.
 */
async function subagentRules($: EngineInterface, state: State, agentId: string): Promise<string | undefined> {
  const loop = loopOf(state, agentId)
  await guarded($, state, 'recording the subagent role', () => sendRole($, state, agentId))
  if (loop.global || !(await isReady(state))) return undefined
  const body = { sessionId: await $.session.id(), loop: agentId }
  const rules = await ask<Memory[]>($, state, '/remind/global', body, REMIND_MS)
  const audience = (await $.store.get('remindSubagent')) === false
    ? []
    : await guarded($, state, 'the role memories after a compaction', () => ask<Memory[]>($, state, '/remind/audience', body, REMIND_MS))
  // A role still held is unknown to the daemon, so its memories are still to come.
  loop.global = audience !== undefined && loop.role === undefined
  const block = subagentReminder(rules, audience ?? [], [])
  if (block.sent.length === 0) return undefined
  await recordSpawn($, state, agentId, block)
  return block.text
}

/** Records the role and mode a subagent was spawned with, so its audience memories come again after a compaction. */
async function recordRole($: EngineInterface, state: State, agentId: string, e: Spawn): Promise<void> {
  if (e.subagentType.trim() === '') return
  loopOf(state, agentId).role = { role: e.subagentType, mode: e.permissionMode }
  await sendRole($, state, agentId)
}

/** Sends a loop's held role to the daemon; one the daemon could not take yet stays held for the agent's next tool. */
async function sendRole($: EngineInterface, state: State, agentId: string): Promise<void> {
  const loop = loopOf(state, agentId)
  if (loop.role === undefined || !(await isReady(state))) return
  await ask($, state, '/context/audience', { sessionId: await $.session.id(), loop: agentId, ...loop.role })
  loop.role = undefined
}

/** A tool call as the reminder reads it: its name, its input, and its result as the model reads it. */
function callOfTool(e: { tool: string }, r: { text?: string; result?: unknown }): ToolCall {
  return { tool_name: e.tool, tool_input: e, tool_response: r.text ?? r.result }
}

/** The file tools a reminder rides on, and every MCP tool but this mod's own; `isReminding` narrows an MCP tool to one that names a file. */
const REMINDING_TOOLS = /^(Read|Grep|Glob|LSP|Edit|Write|NotebookEdit|MultiEdit|mcp__(?!sage-memory__).+)$/

/** Every tool but this mod's own, whose result a tool trigger can ride on. */
const TRIGGER_TOOLS = /^(?!mcp__sage-memory__).+$/

/** Whether the call is this mod's own task read or review question: the model did not run it, so it fires no rule and takes no context opening. */
function isOwnCall(state: State, tool: string): boolean {
  return (tool === 'TaskList' && state.ownTaskReads > 0) || (tool === 'AskUserQuestion' && state.asking)
}

/** The tools that change a file, which the glob rules check runs before. */
const GUARDED_TOOLS = /^(Edit|Write|NotebookEdit|MultiEdit)$/

/** The tools whose call a trigger's match reads before it runs: a command, and what an edit writes. */
const MATCHED_TOOLS = /^(Bash|Edit|Write|NotebookEdit|MultiEdit)$/

/**
 * What goes with a prompt: the user's global rules when the context has not had them, the rules of
 * every prompt, then the reminder of the person's own words (`asked`), or nothing. The global rules
 * are recorded first, so the prompt's ranking leaves them out.
 */
async function beforePrompt($: EngineInterface, state: State, asked: string | undefined): Promise<string[]> {
  const opening = await contextOpening($, state, true)
  const prompt = await guarded($, state, 'the prompt rules', () => triggerBlock($, state, MAIN_LOOP, { event: 'prompt' }, 'prompt', opening.shown))
  const related = asked === undefined ? undefined : await guarded($, state, 'the reminder with the prompt', () => promptRelated($, state, asked))
  return entries(opening.texts, prompt, related)
}

/** Context entries, each block on its own, the empty ones left out. */
function entries(first: readonly string[] | undefined, ...rest: (string | undefined)[]): string[] {
  return [...(first ?? []), ...rest].filter((text): text is string => text !== undefined && text !== '')
}

/**
 * The reminder of the memories a prompt's text finds, or nothing. The whole prompt goes: a cut at
 * its first 4,000 characters left out the question at the end of a longer pasted log.
 */
async function promptRelated($: EngineInterface, state: State, text: string): Promise<string | undefined> {
  if (!(await isReady(state)) || (await $.store.get('remindPrompt')) === false) return undefined
  const body = { sessionId: await $.session.id(), loop: MAIN_LOOP, query: text, limit: CANDIDATES, blockCount: PROMPT_BUDGET.count }
  const ranking = await ask<Ranking>($, state, '/remind/prompt', body, REMIND_MS)
  return deliver($, state, MAIN_LOOP, 'prompt', promptReminder(ranking.candidates, loopOf(state, MAIN_LOOP).visible))
}

type Spawn = { prompt: string; subagentType: string; permissionMode?: string }

type SpawnBlock = Block & { rules: Memory[] }

/** What a subagent starts with: the user's global rules, then its own memories unless the person turned them off; or nothing. */
async function forSubagent($: EngineInterface, state: State, e: Spawn): Promise<SpawnBlock | undefined> {
  await follow($, state)
  if (!(await isReady(state))) return undefined
  const rules = await ask<Memory[]>($, state, '/remind/global', {}, REMIND_MS)
  const ranking = await subagentRanking($, state, e)
  const block = subagentReminder(rules, ranking.audience, ranking.task)
  return block.sent.length > 0 ? block : undefined
}

/**
 * Records a subagent's reminder in two parts: its global rules under the `global` trigger, which
 * the daemon counts toward no memory's reminders, and its own memories under `subagent`.
 */
async function recordSpawn($: EngineInterface, state: State, agentId: string, block: SpawnBlock): Promise<void> {
  const own = block.sent.filter(memory => !block.rules.includes(memory))
  const parts = [{ trigger: 'global', sent: block.rules }, { trigger: 'subagent', sent: own }].filter(part => part.sent.length > 0)
  for (const [i, part] of parts.entries()) await record($, state, agentId, part.trigger, { text: i === 0 ? block.text : '', sent: part.sent })
}

/** The memories written for a subagent and the ones about its task; none while the person turned them off. */
async function subagentRanking($: EngineInterface, state: State, e: Spawn): Promise<SubagentRanking> {
  if ((await $.store.get('remindSubagent')) === false) return { audience: [], task: [] }
  const body = { sessionId: await $.session.id(), role: e.subagentType, mode: e.permissionMode, task: e.prompt, taskLimit: PROMPT_BUDGET.count }
  return ask<SubagentRanking>($, state, '/remind/subagent', body, REMIND_MS)
}

/**
 * Counts the reminded memories a loop used, each reminder once: `pick` names them among the loop's
 * reminded ones, the loop drops them, and the daemon records the source. An answer uses a memory by
 * quoting it (`usedBy`), a successful tool call by acting on its anchor (`actedOn`).
 */
async function countUse($: EngineInterface, state: State, loopKey: string, source: string, pick: (reminded: readonly Memory[]) => Memory[]): Promise<void> {
  const loop = state.loops.get(loopKey)
  if (loop === undefined || loop.reminded.length === 0 || !(await isReady(state))) return
  const used = pick(loop.reminded)
  if (used.length === 0) return
  loop.reminded = loop.reminded.filter(memory => !used.includes(memory))
  state.counts.used += used.length
  await show($, state)
  await ask($, state, '/memory/used', { sessionId: await $.session.id(), source, ids: used.map(memory => memory.id) })
}

/**
 * Starts a loop's context over after a compaction: the daemon opens a new epoch, and the loop forgets
 * what it showed. A role the daemon has not taken yet stays held, since the new context needs it most.
 */
async function newContext($: EngineInterface, state: State, loopKey: string): Promise<void> {
  const role = state.loops.get(loopKey)?.role
  state.loops.delete(loopKey)
  if (role !== undefined) loopOf(state, loopKey).role = role
  if (await isReady(state)) await ask($, state, '/context/new', { sessionId: await $.session.id(), loop: loopKey })
}

/** The line of a check that changed memories: the ones gone stale yellow, the ones back green. */
function verifiedLine(what: string, report: { staled: string[]; reactivated: string[] }): Line | undefined {
  const staled: Part[] = report.staled.length > 0 ? [{ text: `${report.staled.length} memory(ies) went stale`, kind: 'warn' }] : []
  const back: Part[] = report.reactivated.length > 0 ? [{ text: `${report.reactivated.length} came back`, kind: 'ok' }] : []
  const counts = listed([...staled, ...back])
  return counts.length === 0 ? undefined : partsLine([faint(`${what}: `), ...counts], staled.length > 0 ? 'warn' : 'ok')
}

/** Checks the memories anchored to files a tool just changed. */
async function verifyChanged($: EngineInterface, state: State, paths: readonly string[]): Promise<void> {
  if (paths.length === 0 || !(await isReady(state))) return
  const report = await ask<VerifyReport>($, state, '/memory/verify-paths', { sessionId: await $.session.id(), paths })
  const line = verifiedLine('after the edit', report)
  if (line !== undefined) await toStream($, state, 'verify', line)
}

/** A command that may move files: `mv`, `git mv` or `Move-Item`. */
const MOVES = /(^|[\s;&|(])(mv|Move-Item)\s/

/** Carries the anchors of the files a command moved, read from the directory it started in. */
async function remapMoved($: EngineInterface, state: State, command: string, cwd: string): Promise<void> {
  if (!MOVES.test(command) || !(await isReady(state))) return
  const report = await ask<RemapReport>($, state, '/memory/remap', { sessionId: await $.session.id(), command, cwd })
  const moved = report.moves.reduce((sum, move) => sum + move.memories.length, 0)
  if (moved > 0) await toStream($, state, 'verify', wordLine(`anchors of ${moved} memory(ies) `, 'moved', 'warn', ` with ${report.moves.length} file(s)`))
  const line = verifiedLine('after the move', report)
  if (line !== undefined) await toStream($, state, 'verify', line)
}

function succeeded(result: object): boolean {
  return !('deny' in result && result.deny !== undefined) && !('isError' in result && result.isError === true)
}

/**
 * Declares the memory tools once the mod is on, at a session's start or at the first turn after
 * another window turned it on. A declared tool stays for the session; while the mod is off it answers
 * that it is off.
 */
async function declareTools($: EngineInterface, state: State): Promise<void> {
  if (state.declared || !state.enabled) return
  state.declared = true
  for (const tool of TOOLS) await $.tool.register({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })
}

/** One memory tool call, answered with the daemon's value or the reason it failed. */
async function serveTool($: EngineInterface, state: State, name: string, input: Input): Promise<{ result: string; isError?: true }> {
  await follow($, state)
  if (!state.enabled) return { result: OFF_TEXT, isError: true }
  await state.connecting
  if (state.link.state !== 'ready') return { result: `the sage-memory daemon is not ready: ${statusText(state.enabled, state.link, state.project?.name ?? '')}`, isError: true }
  try {
    const call = callOf(name, input, await $.session.id())
    const value = await ask<unknown>($, state, call.path, { ...call.body, sessionId: await $.session.id() })
    const related = name === 'remember' ? relatedOf(value) : undefined
    if (related !== undefined) return settledTool($, state, call.body.input as RememberInput, related)
    await noteEdit($, state, name, input, value)
    const kept = keptStaleText(name, value)
    return { result: kept === undefined ? resultText(value) : `${kept}\n${resultText(value)}` }
  } catch (err) {
    return { result: err instanceof OffError ? OFF_TEXT : errorText(err), isError: true }
  }
}

/** The related memories a remember answered instead of writing, or undefined for any other answer. */
function relatedOf(value: unknown): SimilarMemory[] | undefined {
  const result = value as Partial<RememberResult>
  return result.outcome === 'similar' ? result.similar : undefined
}

/** The model's remember that the daemon answered with related memories, settled by the rule question. */
async function settledTool($: EngineInterface, state: State, input: RememberInput, related: readonly SimilarMemory[]): Promise<{ result: string; isError?: true }> {
  const settled = await settleRule($, state, input, related, 'author')
  if (settled.outcome === 'added') {
    state.counts.added += 1
    await show($, state)
  }
  const line = settled.outcome === 'added' ? addedLine(settled.memory) : settledLine(settled)
  if (line !== undefined) await toStream($, state, 'model', line)
  return settled.outcome === 'unjudged' ? { result: settledText(settled), isError: true } : { result: settledText(settled) }
}

/** Counts a memory the model added, and writes the stream line of any change it made to the store. */
async function noteEdit($: EngineInterface, state: State, name: string, input: Input, value: unknown): Promise<void> {
  if (addedBy(name, value)) {
    state.counts.added += 1
    await show($, state)
  }
  const line = editLine(name, input, value)
  if (line !== undefined) await toStream($, state, 'model', line)
}

const LISTED = new Set(TOOLS.filter(tool => tool.listed).map(tool => `mcp__sage-memory__${tool.name}`))

/** The model the LLM jobs use: the one the person named, else haiku. */
async function jobModel($: EngineInterface): Promise<string> {
  const stored = await $.store.get('model')
  return typeof stored === 'string' && stored !== '' ? stored : DEFAULT_MODEL
}

/** The subjects of the tasks completed, or none while the session has no task tools. */
async function completedOf($: EngineInterface): Promise<string[]> {
  return completedTasks(await taskList($))
}

/** The active memories of one store, most important first. */
async function topOf($: EngineInterface, state: State, scope: 'project' | 'global', limit: number): Promise<Memory[]> {
  const page = await ask<MemoryPage>($, state, '/memory/list', { scope, statuses: ['active'], limit: 200 })
  return topByImportance(page.memories, limit)
}

/** Whether `b` states everything `a` states, by the job model's containment answer; undefined when it gave none. */
async function states($: EngineInterface, state: State, a: string, b: string, misses?: Record<string, number>): Promise<boolean | undefined> {
  const raw = await answerOf($, state, CONTAINS_SYSTEM, containsPrompt(a, b), misses)
  return raw === undefined ? undefined : containsVerdictOf(raw)
}

/** The job model's verdict on what a new text adds to its related memories, or undefined when it gave none it could read. */
async function ruleVerdict($: EngineInterface, state: State, text: string, related: readonly SimilarMemory[]): Promise<RuleVerdict | undefined> {
  const r = await completeWithRetry($, state, { model: await jobModel($), system: RULE_SYSTEM, prompt: rulePrompt(related, text), maxTokens: RULE_TOKENS, timeoutMs: TRIAGE_MS })
  return r.isAnswered ? ruleVerdictOf(r.text, related.map(memory => memory.id)) : undefined
}

/**
 * Memory `id` rewritten as `text`, which joins the new information to it, when `text` fits in a memory
 * and the containment question finds both the stored text and the new one in it; the stored text is
 * superseded and stays recoverable. Undefined when the joined text does not hold both, so the new
 * information is written on its own and nothing is lost.
 */
async function extended($: EngineInterface, state: State, input: RememberInput, stored: SimilarMemory, text: string): Promise<Memory | undefined> {
  if (text.length > MAX_NOTE_CHARS) return undefined
  // The daemon refuses a replacement that drops a name of the stored text, which would lose the new information too.
  const names = new Set(namesOf(text))
  if ([...namesOf(stored.text), ...namesOf(input.text)].some(name => !names.has(name))) return undefined
  if ((await states($, state, stored.text, text)) !== true || (await states($, state, input.text, text)) !== true) return undefined
  const memory = await ask<Memory | undefined>($, state, '/memory/get', { id: stored.id })
  if (memory === undefined || memory === null) return undefined
  const result = await ask<{ parts: Memory[] }>($, state, '/memory/replace', { id: memory.id, revision: memory.revision, texts: [text] })
  return result.parts[0]
}

/**
 * A write the daemon answered with related memories, settled by the rule question (`hooks/rule.ts`):
 * a text they already cover is not written; new information joins the memory it belongs to when both
 * fit in one memory; otherwise the text is written on its own, an author's whole and a job's cut to
 * what no memory covers (`writtenText`).
 */
async function settleRule($: EngineInterface, state: State, input: RememberInput, related: readonly SimilarMemory[], writer: Writer): Promise<Settled> {
  const verdict = await ruleVerdict($, state, input.text, related)
  if (verdict === undefined) return { outcome: 'unjudged' }
  if (verdict.kind === 'same') {
    await anchorsKept($, state, verdict.id, input)
    return { outcome: 'same', id: verdict.id }
  }
  if (verdict.kind === 'add') {
    const joined = await joinedTo($, state, input, related, verdict)
    if (joined?.outcome === 'extended') return { ...joined, memory: (await anchorsKept($, state, joined.memory.id, input)) ?? joined.memory }
  }
  return writtenAlone($, state, input, writtenText(verdict, input.text, writer))
}

/**
 * The stored memory a new one was folded into, given every anchor the new one named that it lacked,
 * or undefined when it lacked none: the trigger or file the writer named is kept with the rule.
 */
async function anchorsKept($: EngineInterface, state: State, id: string, input: RememberInput): Promise<Memory | undefined> {
  const retired = (input.supersedes ?? []).filter(other => other !== id)
  if ((input.anchors ?? []).length === 0 && retired.length === 0) return undefined
  const memory = await ask<Memory | undefined>($, state, '/memory/get', { id })
  if (memory === undefined || memory === null) return undefined
  const patch = keptPatch(memory, input, retired)
  if (patch === undefined) return undefined
  const result = await ask<{ memory: Memory }>($, state, '/memory/update', { id, patch })
  return result.memory
}

/** The anchors and `supersedes` ids a folded write named that the stored memory lacks, so the writer's retirements happen too; undefined when none are missing. */
function keptPatch(memory: Memory, input: RememberInput, retired: readonly string[]): { anchors?: Memory['anchors']; supersedes?: string[] } | undefined {
  const missing = missingAnchors(input.anchors ?? [], memory.anchors)
  const known = memory.supersedes ?? []
  const added = retired.filter(other => !known.includes(other))
  if (missing.length === 0 && added.length === 0) return undefined
  return {
    ...(missing.length > 0 ? { anchors: [...memory.anchors, ...missing] } : {}),
    ...(added.length > 0 ? { supersedes: [...known, ...added] } : {}),
  }
}

/** The ADD verdict carried out on the memory it names, or undefined when that memory was not asked about or the joined text does not hold both. */
async function joinedTo($: EngineInterface, state: State, input: RememberInput, related: readonly SimilarMemory[], verdict: Extract<RuleVerdict, { kind: 'add' }>): Promise<Settled | undefined> {
  const stored = related.find(memory => memory.id === verdict.id)
  const memory = stored === undefined ? undefined : await extended($, state, input, stored, verdict.text)
  return memory === undefined ? undefined : { outcome: 'extended', id: verdict.id, memory }
}

/** Writes the new information as a memory of its own: `text` when it fits in a memory, else the text that was asked about. */
async function writtenAlone($: EngineInterface, state: State, input: RememberInput, text: string): Promise<Settled> {
  const kept = text.length <= MAX_NOTE_CHARS ? text : input.text
  const result = await ask<RememberResult>($, state, '/memory/remember', { input: { ...input, text: kept, distinct: true } })
  return result.outcome === 'similar' ? { outcome: 'unjudged' } : { outcome: 'added', memory: result.memory }
}

/** What the consolidator did with a write the daemon answered with related memories. */
async function settleSimilar($: EngineInterface, state: State, input: RememberInput, related: readonly SimilarMemory[], counts: SessionCounts): Promise<void> {
  const settled = await settleRule($, state, input, related, 'job')
  if (settled.outcome === 'unjudged') return toStream($, state, 'error', { text: `the consolidator's memory was not written: the job model gave no verdict on ${related.map(memory => memory.id).join(', ')}`, kind: 'error' })
  if (settled.outcome === 'added') return countAdded($, state, settled.memory, counts)
  const line = settledLine(settled)
  if (line !== undefined) await toStream($, state, 'consolidator', line)
}

async function countAdded($: EngineInterface, state: State, memory: Memory, counts: SessionCounts): Promise<void> {
  counts.added += 1
  await show($, state)
  await toStream($, state, 'consolidator', addedLine(memory))
}

/**
 * The job model's rewrite of a text longer than a memory holds, as texts within the limit that keep
 * every name of it; a refused answer is asked once more with what was wrong. Throws when no answer passes.
 */
async function shortened($: EngineInterface, state: State, text: string): Promise<string[]> {
  let problem: string | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await completeWithRetry($, state, { model: await jobModel($), system: SHORTEN_SYSTEM, prompt: shortenPrompt(text, problem), maxTokens: SHORTEN_TOKENS, timeoutMs: SHORTEN_MS })
    if (!r.isAnswered) throw new Error(`the job model gave no rewrite (${r.reason}${apiErrorDetail(r)})`)
    const notes = notesOf(r.text)
    problem = problemOf(text, notes)
    if (problem === undefined && notes !== undefined) return notes
  }
  throw new Error(`the job model's rewrite was refused twice: ${problem ?? ''}`)
}

/**
 * An input whose path anchors name files that exist: one the project does not hold is taken as the
 * touched file it is the end of. The daemon would mark a memory on a missing path stale at its next check.
 */
async function groundedInput($: EngineInterface, state: State, input: RememberInput, touched: readonly string[]): Promise<RememberInput> {
  const anchors: Memory['anchors'] = []
  for (const anchor of input.anchors ?? []) {
    const file = anchor.path === undefined ? undefined : touchedPath(anchor.path, touched)
    const isMissing = file !== undefined && (await guarded($, state, 'the look at an anchored file', () => $.fs.exists(`${state.project?.root ?? ''}/${anchor.path}`))) === false
    anchors.push(isMissing ? { ...anchor, path: file } : anchor)
  }
  return { ...input, anchors }
}

/** The files a turn read and wrote, by their paths from the project's root. */
function touchedBy(state: State, turn: TurnEvidence): string[] {
  return [...new Set([...turn.written, ...turn.read].map(path => relativeTo(state.project?.root ?? '', path)))]
}

/** Writes the parts of a consolidator text longer than a memory holds; a failed rewrite is a red line. */
async function writeParts($: EngineInterface, state: State, input: RememberInput, counts: SessionCounts): Promise<boolean> {
  try {
    for (const text of await shortened($, state, input.text)) await writeOne($, state, { ...input, text }, counts)
    return true
  } catch (err) {
    await failureLine($, state, "the consolidator's memory was not written", err)
    return false
  }
}

/**
 * The input without the related and replaced ids that are no longer live in its store: the entries the
 * model was shown were read before its answer, and one another job retired or deleted since then has
 * nothing left to link or retire, while the daemon would refuse the whole new memory for it.
 */
async function withLiveLinks($: EngineInterface, state: State, input: RememberInput): Promise<RememberInput> {
  const named = [...(input.supersedes ?? []), ...(input.related ?? [])]
  if (named.length === 0) return input
  const live = new Set(await ask<string[]>($, state, '/memory/live', { ids: named, scope: input.scope }))
  const kept = (ids: readonly string[] | undefined): string[] | undefined => {
    const left = (ids ?? []).filter(id => live.has(id))
    return left.length > 0 ? left : undefined
  }
  return { ...input, supersedes: kept(input.supersedes), related: kept(input.related) }
}

/** Writes one memory; a refusal (a progress note, a secret, a missing anchor) is a red line, and the rest still go. */
async function writeOne($: EngineInterface, state: State, given: RememberInput, counts: SessionCounts): Promise<boolean> {
  if (given.text.length > MAX_NOTE_CHARS) return writeParts($, state, given, counts)
  try {
    const input = await withLiveLinks($, state, given)
    const result = await ask<RememberResult>($, state, '/memory/remember', { input })
    if (result.outcome === 'added') await countAdded($, state, result.memory, counts)
    if (result.outcome === 'similar') await settleSimilar($, state, input, result.similar, counts)
    return true
  } catch (err) {
    await failureLine($, state, "the consolidator's memory was not written", err)
    return false
  }
}

/**
 * What a consolidation reads besides the answer: the person's prompts, the turn's evidence, and the memories
 * relevance reminded; `counts` are those of the conversation it comes from.
 */
type Since = { asked: readonly string[]; turn: TurnEvidence; relevant: readonly Memory[]; counts: SessionCounts }

/**
 * Calls the job model; one failed call is retried once. An empty reply means the thinking job model
 * spent the budget on its reasoning, so the retry doubles maxTokens (measured: max_tokens
 * 128 with a reasoning prompt returned a thinking block alone). An api-error is the HTTP layer
 * failing under load, so the retry repeats the same request. An aborted call is one cut at its
 * timeoutMs (measured: a call cut at exactly its limit settles as aborted), so the retry raises the
 * limit by 120 s.
 */
async function completeWithRetry(
  $: EngineInterface,
  state: State,
  request: ModelRequest,
): Promise<ModelAnswer> {
  return (await completeTracked($, state, request)).r
}

type ModelRequest = Parameters<EngineInterface['model']['complete']>[0]
type ModelAnswer = Awaited<ReturnType<EngineInterface['model']['complete']>>

/** One job model call, while the mod is on. The setting is read before it and after it, because a job outlives the turn that would read another window's off. */
async function completeOnce($: EngineInterface, state: State, request: ModelRequest): Promise<ModelAnswer> {
  await followOn($, state)
  const answer = await $.model.complete(request)
  await followOn($, state)
  return answer
}

/** Follows the setting, and ends the job that asks while the mod is off. */
async function followOn($: EngineInterface, state: State): Promise<void> {
  await follow($, state)
  if (!state.enabled) throw new OffError()
}

/** completeWithRetry, plus the token budget of the call that produced the result. */
async function completeTracked(
  $: EngineInterface,
  state: State,
  request: ModelRequest,
): Promise<{ r: ModelAnswer; maxTokens: number }> {
  let used = request
  let r = await completeOnce($, state, used)
  if (!r.isAnswered && r.reason === 'empty-reply') {
    used = { ...request, maxTokens: (request.maxTokens ?? 0) * 2 }
    r = await completeOnce($, state, used)
  }
  if (!r.isAnswered && r.reason === 'api-error') r = await completeOnce($, state, used)
  if (!r.isAnswered && r.reason === 'aborted') r = await completeOnce($, state, { ...used, timeoutMs: (request.timeoutMs ?? 0) + 120_000 })
  return { r, maxTokens: used.maxTokens ?? 0 }
}

/** The status and error text an api-error result carries, when the engine includes them. */
function apiErrorDetail(r: ModelAnswer): string {
  if (r.isAnswered || r.reason !== 'api-error') return ''
  const extra = r as unknown as { status?: number; error?: string }
  const status = extra.status !== undefined ? ` ${extra.status}` : ''
  const error = extra.error !== undefined && extra.error !== '' ? ` ${extra.error}` : ''
  return status + error
}

/**
 * A job answer and why it holds no usable JSON object, if it does not. An answer cut at its token
 * budget, or one with no object, is asked once more with twice the budget, as an empty reply is.
 */
async function jsonAnswer(
  $: EngineInterface,
  state: State,
  request: ModelRequest,
): Promise<{ r: ModelAnswer; problem?: string }> {
  const { r: first, maxTokens } = await completeTracked($, state, request)
  if (!first.isAnswered || objectProblem(first.text) === undefined) return { r: first }
  // Twice the budget the cut answer had, which an empty first reply already doubled.
  const r = await completeWithRetry($, state, { ...request, maxTokens: maxTokens * 2 })
  return { r, problem: r.isAnswered ? objectProblem(r.text) : undefined }
}

/**
 * The text of the consolidator's answer, or undefined when it gave none or one that holds no JSON
 * object that parses: the red line is written and the turn's material is handed back for the next
 * consolidation. An answer cut at its token budget once threw inside the parse and lost the turn's
 * material. A fresh store still lacks what a first scan teaches, so the loosened keep rules join the
 * system prompt there alone.
 */
async function consolidatorAnswer($: EngineInterface, state: State, prompt: string, since: Since): Promise<string | undefined> {
  await readStored($, state)
  const system = (state.stored?.project ?? 0) < FRESH_STORE ? CONSOLIDATOR_SYSTEM + FRESH_RULES : CONSOLIDATOR_SYSTEM
  const { r, problem } = await jsonAnswer($, state, { model: await jobModel($), system, prompt, maxTokens: CONSOLIDATE_TOKENS, timeoutMs: CONSOLIDATE_MS })
  if (r.isAnswered && problem === undefined) return r.text
  const why = r.isAnswered ? `an answer that is not usable JSON (${problem ?? ''})` : `no answer (${r.reason}${apiErrorDetail(r)})`
  await toStream($, state, 'error', { text: `the consolidator got ${why}`, kind: 'error' })
  handBack(state, since)
  return undefined
}

/** How many entries one search over a turn's words returns: the whole turn in one piece, or each of several pieces. */
const SEARCH_LIMIT = 10
const PIECE_LIMIT = 5

/**
 * The entries the consolidator compares a turn with, at most `MAX_EXISTING`: the ones about the files
 * the turn touched, the ones each piece of its words finds, then the weightiest of each store. Before,
 * it saw only the weightiest 25, so a fact on a topic the store already held became a second entry
 * beside it.
 */
async function existingFor($: EngineInterface, state: State, since: Since, answer: string): Promise<Memory[]> {
  const found = new Map<string, Memory>()
  const add = (memories: readonly Memory[]): void => {
    for (const memory of memories) if (found.size < MAX_EXISTING && memory.status === 'active') found.set(memory.id, memory)
  }
  for (const path of touchedBy(state, since.turn).slice(0, CURATED_FILES)) add(await ask<Memory[]>($, state, '/memory/for-path', { path, limit: PER_FILE }))
  // The answer comes first: three long prompts alone would fill every piece.
  const pieces = queryPieces([answer, ...since.asked].join(' '))
  const limit = pieces.length === 1 ? SEARCH_LIMIT : PIECE_LIMIT
  add(takeInTurn(await Promise.all(pieces.map(query => ask<Memory[]>($, state, '/memory/search', { query, limit })))))
  add([...(await topOf($, state, 'project', 5)), ...(await topOf($, state, 'global', 5))])
  return [...found.values()]
}

/**
 * Asks the model what the turn taught and writes each memory it kept. It also judges which of the
 * memories relevance reminded the turn followed; the verdict goes to the audit log alone, until it is
 * measured against real turns. A missed or unusable answer is asked again as jsonAnswer says.
 */
async function consolidate($: EngineInterface, state: State, answer: string, since: Since): Promise<void> {
  if (!(await isReady(state))) return handBack(state, since)
  if ((await $.store.get('consolidate')) === false) return
  await working($, state, 'consolidating…')
  // Read before the model call: the window may hold another conversation once it answers.
  const sessionId = await $.session.id()
  const root = state.project?.root ?? ''
  const existing = await existingFor($, state, since, answer)
  const now = await $.clock.now()
  const prompt = consolidatorPrompt(since.asked, answer, evidenceText(root, since.turn, await completedOf($)), existing, since.relevant, now)
  const text = await consolidatorAnswer($, state, prompt, since)
  if (text === undefined) return
  if (since.relevant.length > 0) await ask($, state, '/memory/judged', { sessionId, judged: since.relevant.map(memory => memory.id), followed: followedOf(text, since.relevant), evidence: followedEvidence(text, since.relevant) })
  const additions = additionsOf(text, { sessionId, root, existing, now })
  if (additions.length > 0) await working($, state, jobText('saving', additions.length))
  for (const input of additions) await writeOne($, state, await groundedInput($, state, input, touchedBy(state, since.turn)), since.counts)
}

/** The memories the curator audits: those anchored to the turn's written files, then the targets of pending candidates. */
async function curatorTargets($: EngineInterface, state: State, written: readonly string[]): Promise<Memory[]> {
  const found = new Map<string, Memory>()
  for (const path of written.slice(0, CURATED_FILES)) {
    for (const memory of await ask<Memory[]>($, state, '/memory/for-path', { path, limit: PER_FILE })) if (found.size < MAX_TARGETS) found.set(memory.id, memory)
  }
  const pending = (await ask<Candidate[]>($, state, '/candidates/list', {})).filter(candidate => candidate.status === 'pending' && candidate.targetMemoryId !== undefined)
  for (const candidate of pending) {
    if (found.size >= MAX_TARGETS || found.has(candidate.targetMemoryId ?? '')) continue
    const memory = await ask<Memory | undefined>($, state, '/memory/get', { id: candidate.targetMemoryId })
    if (memory !== undefined && memory !== null) found.set(memory.id, memory)
  }
  return [...found.values()]
}

/**
 * Writes the parts of a replace step. A refused part takes back the parts this step added, so no half
 * of a split stands beside the memory it was to replace; a part that joined a stored memory stays.
 */
async function writeStepParts($: EngineInterface, state: State, inputs: readonly RememberInput[], touched: readonly string[]): Promise<Memory[]> {
  const written: Memory[] = []
  const added: string[] = []
  try {
    for (const input of inputs) {
      const result = await ask<RememberResult>($, state, '/memory/remember', { input: { ...(await groundedInput($, state, input, touched)), distinct: true } })
      if (result.outcome === 'similar') continue
      written.push(result.memory)
      if (result.outcome === 'added') added.push(result.memory.id)
    }
  } catch (err) {
    if (err instanceof OffError) throw err
    throw new Error(`${errorText(err)}${await takeBack($, state, added)}`)
  }
  return written
}

/** Deletes the parts a refused step added; the ids it could not delete are named in the step's red line. */
async function takeBack($: EngineInterface, state: State, ids: readonly string[]): Promise<string> {
  const left: string[] = []
  for (const id of ids) {
    try {
      await ask($, state, '/memory/delete', { id, force: true, reason: 'curator: another part of the same step was refused' })
    } catch (err) {
      left.push(`${id} (${errorText(err)})`)
    }
  }
  return left.length > 0 ? `; parts left behind: ${left.join(', ')}` : ''
}

/**
 * New memories that take the place of old ones: each written, then the old ones a new one did not
 * merge into are deleted. The curator's model already judged their meaning against the ones they
 * replace (and the parts of a split are close to each other by design), so each is written as distinct.
 */
async function replaceWith($: EngineInterface, state: State, step: Extract<Step, { kind: 'replace' }>, touched: readonly string[]): Promise<void> {
  // Checked before the first write, so a refused part leaves no other part beside the memories it was to replace.
  const long = step.inputs.find(input => input.text.length > MAX_NOTE_CHARS)
  if (long !== undefined) throw new Error(`a text of ${long.text.length} characters; a memory holds at most ${MAX_NOTE_CHARS}`)
  const written = await writeStepParts($, state, step.inputs, touched)
  const replaced = step.replaced.filter(id => !written.some(memory => memory.id === id))
  const reason = `curator: ${step.count} into ${written.map(memory => memory.id).join(', ')}`
  for (const id of replaced) await ask($, state, '/memory/delete', { id, force: true, reason })
}

async function applyStep($: EngineInterface, state: State, step: Step, tally: Tally, touched: readonly string[]): Promise<void> {
  try {
    if (step.kind === 'update') await ask($, state, '/memory/update', { id: step.id, patch: step.patch })
    else if (step.kind === 'delete') await ask($, state, '/memory/delete', { id: step.id, force: true, reason: step.reason })
    else await replaceWith($, state, step, touched)
    tally[step.count] += 1
  } catch (err) {
    await failureLine($, state, 'a curator step was not applied', err)
  }
}

/** The curator's answer text, or nothing after a red line when the model gave none or no usable JSON. */
async function curatorAnswer($: EngineInterface, state: State, prompt: string): Promise<string | undefined> {
  const { r, problem } = await jsonAnswer($, state, { model: await jobModel($), system: CURATOR_SYSTEM, prompt, maxTokens: CURATE_TOKENS, timeoutMs: CURATE_MS })
  if (r.isAnswered && problem === undefined) return r.text
  const text = r.isAnswered ? `the curator got an answer that is not usable JSON (${problem})` : `the curator got no answer (${r.reason}${apiErrorDetail(r)})`
  await toStream($, state, 'error', { text, kind: 'error' })
  return undefined
}

/**
 * The curator's targets as stored once its answer came, without the ones another writer changed or
 * removed while the model read them: a step on such a memory would act on a text it no longer has.
 * The usage counters leave the revision alone, so a reminder in the meantime keeps a memory here.
 */
async function unchangedTargets($: EngineInterface, state: State, targets: readonly Memory[]): Promise<Memory[]> {
  const current: Memory[] = []
  for (const shown of targets) {
    const stored = await ask<Memory | null>($, state, '/memory/get', { id: shown.id })
    if (stored !== null && stored !== undefined && stored.revision === shown.revision) current.push(stored)
  }
  return current
}

/** Audits the memories about the files a turn wrote, and applies what the model decided about the ids it was shown. */
async function curate($: EngineInterface, state: State, answer: string, written: readonly string[]): Promise<void> {
  if (written.length === 0 || !(await isReady(state)) || (await $.store.get('curate')) === false) return
  const touched = written.map(path => relativeTo(state.project?.root ?? '', path))
  const targets = await curatorTargets($, state, touched)
  if (targets.length === 0) return
  await working($, state, jobText('curating', targets.length))
  const text = await curatorAnswer($, state, curatorPrompt(touched, answer, targets))
  if (text === undefined) return
  const tally = emptyTally()
  for (const step of stepsOf(text, await unchangedTargets($, state, targets), { sessionId: await $.session.id(), root: state.project?.root ?? '' })) await applyStep($, state, step, tally, touched)
  const line = tallyLine(tally)
  if (line !== undefined) await toStream($, state, 'curator', line)
}

/** Joins a turn's material that could not be consolidated yet with the next turn's, each list once. */
function joinedSince(pending: Since, since: Since): Since {
  return {
    counts: since.counts,
    asked: [...new Set([...pending.asked, ...since.asked])].slice(-MAX_ASKED),
    relevant: [...pending.relevant.filter(memory => !since.relevant.some(other => other.id === memory.id)), ...since.relevant].slice(-MAX_JUDGED),
    turn: {
      read: [...new Set([...pending.turn.read, ...since.turn.read])].slice(-20),
      written: [...new Set([...pending.turn.written, ...since.turn.written])].slice(-20),
      commands: [...new Set([...pending.turn.commands, ...since.turn.commands])].slice(-10),
    },
  }
}

/** Notes a prompt the person sent, which makes its turn worth a consolidation. */
function noteAsked(state: State, text: string): void {
  if (!state.enabled) return
  state.worth = true
  state.asked = noted(state.asked, text, MAX_ASKED)
}

/** Keeps a turn's material for the next consolidation: the daemon was not ready, or the model gave no answer. A conversation the window left hands nothing to the next one. */
function handBack(state: State, since: Since): void {
  if (!state.enabled || since.counts !== state.counts) return
  state.pending = state.pending === undefined ? since : joinedSince(state.pending, since)
}

/** Starts a consolidation after a main-loop answer the person asked for or a tool worked on; the turn does not wait for it. */
function afterAnswer($: EngineInterface, state: State, answer: string): void {
  if (!state.enabled || !state.worth || answer.trim().length < MIN_ANSWER) return
  state.worth = false
  const current: Since = { asked: state.asked, turn: state.turn, relevant: state.relevant, counts: state.counts }
  const since: Since = state.pending === undefined ? current : joinedSince(state.pending, current)
  state.asked = []
  state.relevant = []
  state.pending = undefined
  // The jobs run on a timer, not in the turn's dispatch: a model call still in
  // flight when the turn's dispatch closes is aborted, and every consolidation was lost that way.
  // A timer outlives the dispatch, so the model answers reach the daemon.
  $.clock.after(0, () => {
    void guarded($, state, 'the consolidator', () => consolidate($, state, answer, since))
      .then(() => guarded($, state, 'the curator', () => curate($, state, answer, since.turn.written)))
      .then(() => working($, state, undefined))
  })
}

/** Noted paths of a turn that make a mid-turn consolidation worth its call: past this, the evidence cap would cut. */
const MID_TURN_PATHS = 20

/** Notes what a main-loop tool batch touched, and consolidates mid-turn once a long turn's evidence grows past the cap. */
function noteBatch($: EngineInterface, state: State, calls: readonly ToolCall[]): void {
  if (!state.enabled) return
  state.worth = true
  for (const call of calls) {
    for (const path of pathsOf({ ...call, tool_response: undefined })) {
      if (CHANGE_TOOLS.has(call.tool_name)) state.turn.written = noted(state.turn.written, path)
      else if (call.tool_name === 'Read') state.turn.read = noted(state.turn.read, path)
    }
  }
  if (state.turnMid || state.turn.read.length + state.turn.written.length < MID_TURN_PATHS) return
  state.turnMid = true
  const since: Since = { asked: state.asked, turn: state.turn, relevant: state.relevant, counts: state.counts }
  state.asked = []
  state.relevant = []
  // The evidence stays in state.turn, so the turn's end still audits its written files and
  // consolidates over the whole evidence; the daemon folds what this call already wrote.
  $.clock.after(0, () => {
    void guarded($, state, 'the mid-turn consolidator', () => consolidate($, state, '', since))
      .then(() => working($, state, undefined))
  })
}

/** Notes a command the main loop ran, for the consolidator; one that names a secret is left out. */
function noteCommand(state: State, text: string): void {
  const command = safeCommand(text)
  if (state.enabled && command !== undefined) state.turn.commands = noted(state.turn.commands, command, 10)
}

// ── Triage ─────────────────────────────────────────────────────────────

/** How many model calls a triage may make: ratings, then compared pairs (SAGE's defaults, and the daily run's). */
type Limits = { calls: number; pairs: number }
const TRIAGE_LIMITS: Limits = { calls: 1000, pairs: 50 }
const DAILY_LIMITS: Limits = { calls: 40, pairs: 15 }
const TRIAGE_MS = 60_000
/** How many triage questions go to the job model at once; one at a time, a run of 164 ratings and 50 pairs blocked the command for 10 minutes. */
const JOB_PARALLEL = 4
const DAY_MS = 24 * 60 * 60 * 1000

/** Every active and stale memory of both stores, every session's included, page by page. */
async function allMemories($: EngineInterface, state: State): Promise<Memory[]> {
  const memories: Memory[] = []
  let cursor: string | null | undefined
  do {
    const page: MemoryPage = await ask($, state, '/memory/list', { statuses: ['active', 'stale'], limit: 500, cursor: cursor ?? undefined })
    memories.push(...page.memories)
    cursor = page.nextCursor
  } while (cursor !== null && cursor !== undefined && memories.length < 10_000)
  return memories
}

/** One short model answer, or undefined when the model gave none after one retry: no answer is no verdict. */
async function answerOf($: EngineInterface, state: State, system: string, prompt: string, misses?: Record<string, number>): Promise<string | undefined> {
  const r = await completeWithRetry($, state, { model: await jobModel($), system, prompt, maxTokens: 512, timeoutMs: TRIAGE_MS })
  const text = r.isAnswered ? r.text.trim() : ''
  if (text !== '') return text
  const reason = r.isAnswered ? 'empty-reply' : `${r.reason}${apiErrorDetail(r)}`
  if (misses !== undefined) misses[reason] = (misses[reason] ?? 0) + 1
  return undefined
}

type Gray = { memory: Memory; score: Score }

/** Phases 1 and 2: the rule and score verdicts, with a deletion for each discard. */
function classify(memories: readonly Memory[], now: number): { kept: number; discards: Deletion[]; gray: Gray[] } {
  const result = { kept: 0, discards: [] as Deletion[], gray: [] as Gray[] }
  for (const memory of memories) {
    const verdict = preFilter(memory, now)
    if (verdict.verdict === 'discard') result.discards.push(discardDeletion(memory, verdict.reasons))
    if (verdict.verdict !== 'uncertain') {
      if (verdict.verdict === 'keep') result.kept += 1
      continue
    }
    const score = valueScore(memory, now)
    if (score.band === 'keep') result.kept += 1
    else if (score.band === 'discard') result.discards.push(discardDeletion(memory, [`value score ${score.total}/100`]))
    else result.gray.push({ memory, score })
  }
  return result
}

/**
 * Phase 3: the model rates the gray memories judged longest ago, and each rating becomes a patch and
 * perhaps a proposal; answers the ids it rated. A memory without a rating stays first for the next run.
 */
async function rateGray($: EngineInterface, state: State, gray: readonly Gray[], limit: number, now: number, report: Report): Promise<string[]> {
  const rated: string[] = []
  const chosen = gray.slice(0, limit)
  const answers = await mapLimited(chosen, JOB_PARALLEL, ({ memory, score }) => answerOf($, state, RATE_SYSTEM, ratePrompt(memory, score, now), report.misses))
  for (const [index, { memory, score }] of chosen.entries()) {
    const raw = answers[index]
    const rating = raw === undefined ? undefined : ratingOf(raw)
    if (rating === undefined) {
      report.unrated += 1
      continue
    }
    report.rated += 1
    rated.push(memory.id)
    const action = actionOf(memory, score, rating)
    if (action === 'delete') report.deletions.push(ratedDeletion(memory, rating))
    const patch = patchOf(memory, action, rating)
    if (Object.keys(patch).length > 0) report.patches.push({ memory, patch })
    const proposal = proposalOf(memory, action, rating)
    if (proposal !== undefined) report.proposals.push(proposal)
  }
  report.unrated += Math.max(0, gray.length - limit)
  return rated
}

/** What the model said of one pair: the merge it implies, whether it is an overlap, a review it asks for, or no verdict. */
type Compared = { merge?: Merge; overlap: boolean; proposal?: Proposal } | undefined

/** Whether the two memories cannot both hold, by the job model's answer; undefined when it gave none. */
async function conflicts($: EngineInterface, state: State, pair: Pair, misses: Record<string, number>): Promise<boolean | undefined> {
  const raw = await answerOf($, state, CONFLICT_SYSTEM, containsPrompt(pair.a.text, pair.b.text), misses)
  return raw === undefined ? undefined : containsVerdictOf(raw)
}

/**
 * A close pair: whether each memory states the other whole, asked both ways on the whole texts;
 * when neither does, whether both can hold, and a review of the newer one when they cannot.
 */
async function compareClose($: EngineInterface, state: State, pair: Pair, misses: Record<string, number>): Promise<Compared> {
  const aInB = await states($, state, pair.a.text, pair.b.text, misses)
  const bInA = aInB === undefined ? undefined : await states($, state, pair.b.text, pair.a.text, misses)
  if (aInB === undefined || bInA === undefined) return undefined
  const merge = containedMerge(pair, aInB, bInA)
  if (merge !== undefined) return { merge, overlap: false }
  const conflict = await conflicts($, state, pair, misses)
  if (conflict === undefined) return undefined
  return { overlap: !conflict, proposal: conflict ? conflictProposal(pair) : undefined }
}

/** A cluster pair: the merge question on the opening of both texts. */
async function compareCluster($: EngineInterface, state: State, pair: Pair, misses: Record<string, number>): Promise<Compared> {
  const raw = await answerOf($, state, MERGE_SYSTEM, pairPrompt(pair), misses)
  const verdict = raw === undefined ? undefined : mergeVerdictOf(raw)
  if (verdict === undefined) return undefined
  return { merge: verdict === 'YES' ? mergeOf(pair) : undefined, overlap: verdict === 'OVERLAP' }
}

/**
 * Phase 4: the model compares the pairs, `JOB_PARALLEL` at once, a close pair by the containment
 * question and a cluster pair by the merge question; answers the keys of the pairs it gave a verdict.
 */
async function comparePairs($: EngineInterface, state: State, pairs: readonly Pair[], report: Report): Promise<string[]> {
  const merges: Merge[] = []
  const compared: string[] = []
  const results = await mapLimited(pairs, JOB_PARALLEL, pair => (pair.close === true ? compareClose($, state, pair, report.misses) : compareCluster($, state, pair, report.misses)))
  for (const [index, pair] of pairs.entries()) {
    const result = results[index]
    if (result === undefined) {
      report.unjudged += 1
      continue
    }
    compared.push(pairKey(pair))
    if (result.merge !== undefined) merges.push(result.merge)
    if (result.proposal !== undefined) report.proposals.push(result.proposal)
    if (result.overlap) report.overlaps.push(pair)
  }
  report.pairs = pairs.length
  report.merges = uniqueMerges(merges)
  return compared
}

/** Runs phases 1 to 5 and writes nothing; the memories and pairs judged longest ago go first. */
async function triageReport($: EngineInterface, state: State, limits: Limits, judged: Judged): Promise<Report> {
  const memories = await allMemories($, state)
  const now = await $.clock.now()
  const classified = classify(memories, now)
  const gray = oldestFirst(classified.gray, entry => entry.memory.id, judged.notes)
  const close = await ask<ClosePair[]>($, state, '/memory/close-pairs', {})
  const pairs = oldestFirst(pairsOf(memories, close), pairKey, judged.pairs)
  const report: Report = { total: memories.length, kept: classified.kept, discarded: classified.discards.length, gray: classified.gray.length, rated: 0, unrated: 0, patches: [], deletions: [...classified.discards], proposals: [], merges: [], overlaps: [], pairs: 0, unjudged: 0, misses: {}, judged }
  const rated = await rateGray($, state, gray, limits.calls, now, report)
  const compared = await comparePairs($, state, pairs.slice(0, limits.pairs), report)
  report.judged = {
    notes: judgedTimes(judged.notes, classified.gray.map(entry => entry.memory.id), rated, now),
    pairs: judgedTimes(judged.pairs, pairs.map(pairKey), compared, now),
  }
  return report
}

/** The store key of a project's triage progress; one store file serves every project. */
const triagedKey = (state: State): string => `triaged:${state.project?.key ?? ''}`

/** A triage of this project, ordered by its stored progress; the progress is stored when `apply` writes the result. */
async function triageRun($: EngineInterface, state: State, limits: Limits, apply: boolean): Promise<{ report: Report; applied: string | undefined }> {
  const report = await triageReport($, state, limits, judgedOf(await $.store.get(triagedKey(state))))
  if (!apply) return { report, applied: undefined }
  const applied = await applyTriage($, state, report)
  await $.store.set(triagedKey(state), report.judged)
  return { report, applied }
}

/** Files each proposal a pending or recent review does not already cover. */
async function fileProposals($: EngineInterface, state: State, proposals: readonly Proposal[]): Promise<{ filed: number; failed: string[] }> {
  const candidates = await ask<Candidate[]>($, state, '/candidates/list', { includeResolved: true })
  const result = { filed: 0, failed: [] as string[] }
  for (const proposal of proposalsToFile(proposals, candidates, await $.clock.now())) {
    try {
      await ask($, state, '/candidates/propose', { input: proposalInput(proposal) })
      result.filed += 1
    } catch (err) {
      if (err instanceof OffError) throw err
      result.failed.push(`${proposal.memory.id}: ${errorText(err)}`)
    }
  }
  return result
}

/** One write that may fail on its own: its error joins the list, the rest still go. */
async function attempt(failed: string[], what: string, work: () => Promise<unknown>): Promise<boolean> {
  try {
    await work()
    return true
  } catch (err) {
    if (err instanceof OffError) throw err
    failed.push(`${what}: ${errorText(err)}`)
    return false
  }
}

/** A merge: the keeper, read again and still live, supersedes the loser, which takes the keeper as its successor. */
async function applyMerge($: EngineInterface, state: State, merge: Merge): Promise<void> {
  const keeper = await ask<Memory | null>($, state, '/memory/get', { id: merge.keeper.id })
  if (keeper === null || (keeper.status !== 'active' && keeper.status !== 'stale')) throw new Error(`keeper ${merge.keeper.id} is no longer live`)
  await ask($, state, '/memory/update', { id: keeper.id, patch: mergePatch(keeper, merge.loser) })
}

/** Applies the deletions, patches and merges and files the proposals; returns the lines that say what was written. */
async function applyTriage($: EngineInterface, state: State, report: Report): Promise<string> {
  const failed: string[] = []
  let deleted = 0
  let patched = 0
  let merged = 0
  for (const { memory, reason } of report.deletions) if (await attempt(failed, `delete ${memory.id}`, () => ask($, state, '/memory/delete', { id: memory.id, force: true, reason }))) deleted += 1
  for (const { memory, patch } of report.patches) if (await attempt(failed, `patch ${memory.id}`, () => ask($, state, '/memory/update', { id: memory.id, patch }))) patched += 1
  for (const merge of report.merges) if (await attempt(failed, `merge ${merge.loser.id}`, () => applyMerge($, state, merge))) merged += 1
  const proposals = await fileProposals($, state, report.proposals)
  const lines = [`applied: ${deleted} deletion(s), ${patched} patch(es), ${merged} merge(s), ${proposals.filed} review proposal(s) filed`, ...[...failed, ...proposals.failed].map(line => `  failed: ${line}`)]
  return lines.join('\n')
}

/**
 * Starts a triage on a timer and answers at once, because a run of 164 ratings and 50 pairs held the
 * command for 10 minutes; the report goes to the transcript when the run ends, and a second start
 * waits for it.
 */
async function triageCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  if (!(await isReady(state))) return `the daemon is not ready: ${statusText(state.enabled, state.link, state.project?.name ?? '')}`
  if (state.triaging === 'daily') return 'the daily cleanup runs a triage now; start one when its line in the sidebar says it ended'
  if (state.triaging === 'manual') return 'a triage runs already; its report comes when it ends'
  const apply = rest.trim().toLowerCase() === 'apply'
  state.triaging = 'manual'
  $.clock.after(0, () => void triageJob($, state, apply))
  return `triage started${apply ? ' (apply)' : ' (dry run)'}: ${JOB_PARALLEL} questions at a time go to the job model; the report comes when it ends`
}

async function triageJob($: EngineInterface, state: State, apply: boolean): Promise<void> {
  try {
    const done = await guarded($, state, 'the triage', () => triageRun($, state, TRIAGE_LIMITS, apply))
    if (done === undefined || !state.enabled) return
    toTranscript($, state, reportText(done.report, done.applied))
    await toStream($, state, 'triage', { text: `triage of ${done.report.total} memories ended; the report is in the transcript`, kind: 'ok' })
  } finally {
    state.triaging = undefined
  }
}

// ── Memories written before the length limit ───────────────────────────

/** How many long memories one request hands this window; the daemon holds them from other windows. */
const SHORTEN_BATCH = JOB_PARALLEL * 2

/** Records a failed rewrite in the daemon, so the memory is handed out again only up to its limit; a failed record is a red line. */
async function shortenFailed($: EngineInterface, state: State, memory: Memory, err: unknown): Promise<void> {
  try {
    await ask($, state, '/memory/shorten-failed', { id: memory.id, reason: errorText(err) })
  } catch (recordError) {
    await failureLine($, state, `the failed rewrite of ${memory.id} was not recorded`, recordError)
  }
}

/** Rewrites one long memory as short ones in its place; answers whether it was replaced. */
async function shortenOne($: EngineInterface, state: State, memory: Memory): Promise<boolean> {
  try {
    const texts = await shortened($, state, memory.text)
    await ask($, state, '/memory/replace', { id: memory.id, revision: memory.revision, texts })
    return true
  } catch (err) {
    if (err instanceof OffError) throw err
    await shortenFailed($, state, memory, err)
    return false
  }
}

/**
 * Rewrites every live memory of both stores longer than a memory now holds, `JOB_PARALLEL` at a time,
 * and writes the count to the sidebar after each batch. It ends when the daemon hands out no more:
 * each memory is replaced, failed its tries, or is held by another window.
 */
async function shortenJob($: EngineInterface, state: State): Promise<void> {
  if (state.shortening || !(await isReady(state))) return
  state.shortening = true
  const tally = { replaced: 0, failed: 0 }
  try {
    for (let batch = await ask<Memory[]>($, state, '/memory/long', { limit: SHORTEN_BATCH }); batch.length > 0; batch = await ask<Memory[]>($, state, '/memory/long', { limit: SHORTEN_BATCH })) {
      for (const replaced of await mapLimited(batch, JOB_PARALLEL, memory => shortenOne($, state, memory))) tally[replaced ? 'replaced' : 'failed'] += 1
      await toStream($, state, 'shorten', { text: shortenLine(tally), kind: 'warn' })
    }
  } finally {
    state.shortening = false
  }
  if (tally.replaced + tally.failed > 0) await toStream($, state, 'shorten', { text: `${shortenLine(tally)}; done`, kind: tally.failed > 0 ? 'error' : 'ok' })
}

function shortenLine(tally: { replaced: number; failed: number }): string {
  return `rewrote ${tally.replaced} memories longer than ${MAX_NOTE_CHARS} characters as short ones${tally.failed > 0 ? `, ${tally.failed} failed` : ''}`
}

// ── Memories that hold the day they were written ──────────────────────

/** What to tell the job model to fix in its redate answer, or undefined when the answer passes. */
function redateRetry(text: string | undefined, days: readonly string[]): string | undefined {
  if (text === undefined) return 'the answer was not {"text":"..."} JSON'
  if (text.length > MAX_NOTE_CHARS) return `the text is ${text.length} characters; rewrite it to hold the same fact in at most ${MAX_NOTE_CHARS}`
  if (days.find(day => holdsDay(text, day)) !== undefined) return `the text still holds ${days.join(', ')}`
  return undefined
}

/**
 * The job model's text of a memory without its write days; a refused answer is asked once more
 * with what was wrong, and the daemon checks the answer again. Throws when no answer passes.
 */
async function redated($: EngineInterface, state: State, memory: Memory): Promise<string> {
  const days = writeDays(memory)
  const phrases = attributionsOf(memory.text)
  let problem: string | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await completeWithRetry($, state, { model: await jobModel($), system: REDATE_SYSTEM, prompt: redatePrompt(memory.text, days, phrases, problem), maxTokens: REDATE_TOKENS, timeoutMs: REDATE_MS })
    if (!r.isAnswered) throw Object.assign(new Error(`the job model gave no text (${r.reason}${apiErrorDetail(r)})`), { transient: true })
    const text = redatedOf(r.text)
    problem = redateRetry(text, days)
    if (problem === undefined && text !== undefined) return text
  }
  throw new Error(`the job model's text was refused twice: ${problem ?? ''}`)
}

/** Rewrites one memory without its write days; answers whether it was rewritten, and records a failure. */
async function redateOne($: EngineInterface, state: State, memory: Memory): Promise<boolean> {
  try {
    await ask($, state, '/memory/redate', { id: memory.id, revision: memory.revision, text: await redated($, state, memory) })
    return true
  } catch (err) {
    if (err instanceof OffError) throw err
    // A rate limit or empty reply is transient: do not spend one of the memory's per-version tries on it.
    if ((err as { transient?: boolean }).transient === true) return false
    try {
      await ask($, state, '/memory/redate-failed', { id: memory.id, reason: errorText(err) })
    } catch (recordError) {
      await failureLine($, state, `the failed rewrite of ${memory.id} was not recorded`, recordError)
    }
    return false
  }
}

function redateLine(tally: { rewritten: number; failed: number }): string {
  const seen = tally.rewritten + tally.failed
  return `took the record day and who decided out of ${seen} memories${tally.failed > 0 ? `, ${tally.failed} failed` : ''}`
}

/** Rewrites every live memory of both stores whose text holds its write day, as the shorten job does. */
async function redateJob($: EngineInterface, state: State): Promise<void> {
  if (state.redating || !(await isReady(state))) return
  state.redating = true
  const tally = { rewritten: 0, failed: 0 }
  try {
    for (let batch = await ask<Memory[]>($, state, '/memory/dated', { limit: SHORTEN_BATCH }); batch.length > 0; batch = await ask<Memory[]>($, state, '/memory/dated', { limit: SHORTEN_BATCH })) {
      for (const done of await mapLimited(batch, JOB_PARALLEL, memory => redateOne($, state, memory))) tally[done ? 'rewritten' : 'failed'] += 1
      await toStream($, state, 'redate', { text: redateLine(tally), kind: 'warn' })
    }
  } finally {
    state.redating = false
  }
  if (tally.rewritten + tally.failed > 0) await toStream($, state, 'redate', { text: `${redateLine(tally)}; done`, kind: tally.failed > 0 ? 'error' : 'ok' })
}

/** The daily cleanup is on unless the person turned it off. */
async function isDailyOn($: EngineInterface): Promise<boolean> {
  return (await $.store.get('daily')) !== false
}

/**
 * The store key of a project's last daily run. The store is one file for every project, so a single
 * key let the first project of the day hold the run and left every other project uncleaned.
 */
const dailyKey = (state: State): string => `dailyAt:${state.project?.key ?? ''}`

/**
 * The daily cleanup: hygiene, then a triage bounded to 40 ratings and 15 pairs, applied as
 * `/sage-memory triage apply` applies it. The time of each project's last run is kept in the store,
 * so one window per project runs it. Every exit schedules the next run: a daemon not ready yet or a
 * failed run once ended the chain, and the window cleaned nothing more until a restart.
 */
async function dailyRun($: EngineInterface, state: State): Promise<void> {
  state.daily = undefined
  try {
    await dailyCleanup($, state)
  } finally {
    await scheduleDaily($, state)
  }
}

/** One daily cleanup, when it is on, the daemon is ready and this project's last run is a day old. */
async function dailyCleanup($: EngineInterface, state: State): Promise<void> {
  if (!(await isDailyOn($)) || !(await isReady(state))) return
  const last = await $.store.get(dailyKey(state))
  const now = await $.clock.now()
  if (typeof last === 'number' && now - last < DAY_MS) return
  // A triage the person started holds this window's store; the cleanup steps aside before it stamps
  // the day, so the next try comes an hour on, not a day. No await may sit between check and claim.
  if (state.triaging !== undefined) return
  state.triaging = 'daily'
  try {
    await $.store.set(dailyKey(state), now)
    await ask($, state, '/memory/hygiene', { automatic: true })
    const { report, applied = '' } = await triageRun($, state, DAILY_LIMITS, true)
    await toStream($, state, 'triage', { text: `daily cleanup of ${report.total} memories: ${applied}`, kind: applied.includes('failed:') ? 'error' : 'ok' })
  } finally {
    state.triaging = undefined
  }
}

/** Schedules the next daily run: an hour after the start when the last run is a day old, else a day after it. */
async function scheduleDaily($: EngineInterface, state: State): Promise<void> {
  state.daily?.cancel()
  state.daily = undefined
  if (!(await isDailyOn($))) return
  const last = await $.store.get(dailyKey(state))
  const now = await $.clock.now()
  const wait = typeof last === 'number' && now - last < DAY_MS ? last + DAY_MS - now : HOUR_MS
  state.daily = $.clock.after(Math.max(wait, HOUR_MS), () => void guarded($, state, 'the daily triage', () => dailyRun($, state)))
}

// ── Compact ────────────────────────────────────────────────────────────

/** Asks the model for a compact proposal over the active and stale project memories, and keeps it. */
async function proposeCompact($: EngineInterface, state: State): Promise<string> {
  // A failed proposal must not leave an older plan for `compact apply` to write.
  state.compactPlan = undefined
  // Session memories stay out: they belong to their own session, and one kept in a merge would supersede project memories with a note that expires.
  const memories = (await allMemories($, state)).filter(memory => memory.scope === 'project').slice(0, COMPACT_MAX)
  if (memories.length === 0) return 'no active or stale project memory to compact'
  const { r, problem } = await jsonAnswer($, state, { model: await jobModel($), system: compactSystem(memories), prompt: compactPrompt(memories.length), maxTokens: COMPACT_TOKENS, timeoutMs: COMPACT_MS })
  if (!r.isAnswered) return `the model gave no answer (${r.reason}${apiErrorDetail(r)}); nothing was proposed`
  if (problem !== undefined) return `the model's answer is not usable JSON (${problem}); nothing was proposed`
  state.compactPlan = planOf(r.text, memories)
  return planText(state.compactPlan)
}

/** Writes one change of the plan, unless the memory changed since the model saw it. */
async function applyChange($: EngineInterface, state: State, change: Change): Promise<void> {
  const current = await ask<Memory | null>($, state, '/memory/get', { id: change.id })
  if (current === null || current.revision !== change.revision) throw new Error(`${change.id} changed since the proposal`)
  if (change.kind === 'delete') await ask($, state, '/memory/delete', { id: change.id, reason: `compact: ${change.reason}`, force: true })
  else if (change.kind === 'rewrite') await ask($, state, '/memory/update', { id: change.id, patch: { text: change.text } })
  else await ask($, state, '/memory/update', { id: change.id, patch: { text: change.text, ...(change.others.length > 0 ? { supersedes: change.others } : {}) } })
}

async function applyCompact($: EngineInterface, state: State): Promise<string> {
  const plan = state.compactPlan
  if (plan === undefined) return 'no compact proposal in this window; /sage-memory compact makes one'
  state.compactPlan = undefined
  const failed: string[] = []
  let applied = 0
  for (const change of plan.changes) if (await attempt(failed, `${change.kind} ${change.id}`, () => applyChange($, state, change))) applied += 1
  return [`compact applied: ${applied} of ${plan.changes.length} change(s)`, ...failed.map(line => `  failed: ${line}`)].join('\n')
}

async function compactCommand($: EngineInterface, state: State, rest: string): Promise<string> {
  if (!(await isReady(state))) return `the daemon is not ready: ${statusText(state.enabled, state.link, state.project?.name ?? '')}`
  return rest.trim().toLowerCase() === 'apply' ? applyCompact($, state) : proposeCompact($, state)
}

// ── Outcome capture ────────────────────────────────────────────────────

/**
 * Writes what a finished Bash command teaches, while the person turned that capture on. An outcome
 * the daemon answers with related memories goes through the rule question, so one a memory already
 * states is not written again.
 */
async function captureOutcome($: EngineInterface, state: State, command: string, result: unknown, failed: boolean): Promise<void> {
  if ((await $.store.get(failed ? 'captureErrors' : 'captureOutcomes')) !== true || !(await isReady(state))) return
  const input = captureOf(command, outputOf(result), failed, await $.session.id())
  const key = `${failed ? 'error' : 'outcome'}:${command.trim()}`
  if (input === undefined || !mayCapture(state.captured, key, await $.clock.now())) return
  state.captured.set(key, await $.clock.now())
  const written = await ask<RememberResult>($, state, '/memory/remember', { input })
  if (written.outcome !== 'similar') return
  const line = settledLine(await settleRule($, state, input, written.similar, 'job'))
  if (line !== undefined) await toStream($, state, 'capture', line)
}

/** Browser openers tried in order; the first that exits 0 opened the page. The hooks build types no platform global, so the opener is found by trying, not by name. */
const WEB_OPENERS: readonly string[][] = [['open'], ['xdg-open'], ['cmd', '/c', 'start', '']]

/**
 * Opens the browser memory manager: asks the daemon to start its on-demand 127.0.0.1 listener, then
 * opens the page with the first opener that runs. The URL is always returned, so a machine where no
 * opener ran still shows where it is.
 */
async function openWebUi($: EngineInterface, state: State): Promise<string> {
  const down = await notReady(state)
  if (down !== undefined) return down
  const { port } = await ask<{ port: number }>($, state, '/webui/start', {})
  const url = `http://127.0.0.1:${port}`
  for (const opener of WEB_OPENERS) {
    try {
      const r = await $.process.run([...opener, url], { timeoutMs: 5000 })
      if (r.exitCode === 0) return `web ui at ${url}`
    } catch {
      // This opener is not on the machine; try the next.
    }
  }
  return `web ui at ${url}, open it in your browser`
}

/** A session's end is the whole chain's 1.5 s, so the request waits at most 1 s. */
const END_MS = 1000

/** Asks for the automatic hygiene run; the daemon starts it in the background, at most once an hour per store. */
async function endHygiene($: EngineInterface, state: State): Promise<void> {
  if (!state.enabled || state.link.state !== 'ready') return
  await ask($, state, '/memory/hygiene', { automatic: true }, END_MS)
}

/** A tool result with one more context text the model reads right after it, or unchanged when there is none. */
function withToolContext<R extends { context?: readonly string[] }>(r: R, texts: readonly string[]): R {
  return texts.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...texts] }
}

/** Drops what belongs to the conversation the window left: what its loops hold, its counts and the material no job read yet. */
function newConversation(state: State): void {
  dropWaiting(state)
  state.loops.clear()
  state.counts = noCounts()
  state.turnMid = false
  state.tasks = undefined
  state.compactPlan = undefined
}

/**
 * A /clear and a resume begin another conversation, and /clear fixes the system prompt note again; a
 * fork goes on with the one it left; a compaction starts the main loop over.
 */
async function atSessionStart($: EngineInterface, state: State, source: string): Promise<void> {
  if (source === 'clear') {
    await follow($, state)
    state.guidance = state.enabled
  }
  if (source === 'clear' || source === 'resume') newConversation(state)
  if (source === 'compact') await guarded($, state, 'starting the context over', () => newContext($, state, MAIN_LOOP))
  // A new transcript holds none of the old one's lines, so it gets the daemon's state again.
  if (NEW_TRANSCRIPT.includes(source)) showLater($, state)
}

const NEW_TRANSCRIPT: readonly string[] = ['clear', 'resume', 'fork']

/** The engine draws a resumed or branched transcript after this event, over any line written before; one written this much later stays. */
const NEW_TRANSCRIPT_MS = 1000

/** Draws the state once the new conversation stands on the screen. */
function showLater($: EngineInterface, state: State): void {
  state.screensDue += 1
  state.logged = ''
  $.clock.after(NEW_TRANSCRIPT_MS, () => {
    state.screensDue -= 1
    void guarded($, state, 'drawing the state', () => show($, state))
  })
}

/** Where the person's own words come from: the terminal, Remote Control, or a script that runs the session. */
const PERSON_ORIGINS: readonly string[] = ['composer', 'bridge', 'sdk']

/** Whether a prompt is the person's own words, also the ones a press in prompt-deck sends; a prompt another mod or the engine sends is not. */
function isAsked(origin: { kind: string; name?: string; asUser?: boolean }): boolean {
  return PERSON_ORIGINS.includes(origin.kind) || (origin.kind === 'plugin' && origin.name === 'prompt-deck' && origin.asUser === true)
}

/** A prompt the engine dropped never reached the model: its text is not consolidated, and what went with it goes again. */
async function takeBackPrompt($: EngineInterface, state: State, text: string, isSent: boolean): Promise<void> {
  state.asked = state.asked.filter(asked => asked !== text)
  if (isSent) await newContext($, state, MAIN_LOOP)
}

export const register: Register = on => {
  const state: State = { enabled: true, ownTaskReads: 0, asking: false, reviewing: false, openReviews: 0, link: { state: 'off' }, polling: false, guidance: false, loops: new Map(), declared: false, turn: emptyEvidence(), worth: false, turnMid: false, asked: [], relevant: [], skippedSaid: new Set(), captured: new Map(), shortening: false, redating: false, counts: noCounts(), screensDue: 0, redrawing: false, logged: '' }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'sage-memory', description: 'Project memory recalled when it is relevant: state, on, off, setup, webui, review, search, remember; help lists the rest (sage-memory)', argumentHint: '[help | on | off | setup | webui | review | search <query> | remember <text> | show <id>]' })
    state.guidance = await readEnabled($, state)
    await declareTools($, state)
    await scheduleDaily($, state)
    // A -p run draws nothing, so only an interactive session redraws on a timer.
    if (e.isInteractive) $.clock.every(REDRAW_MS, () => void redraw($, state))
    if (state.enabled) await linked($, state)
    else await show($, state)
    // A -p run ends before a rewrite of many memories would, so only an interactive window takes the job.
    // The write days go after the split, so a memory too long to rewrite in one piece is short first.
    if (e.isInteractive && state.enabled) {
      $.clock.after(0, () =>
        void guarded($, state, 'the rewrite of long memories', () => shortenJob($, state)).then(() => guarded($, state, 'the rewrite of dated memories', () => redateJob($, state))),
      )
    }
    return r
  })

  // remember, search, for_file, update and delete are listed at once; the other tools wait behind ToolSearch.
  on('tool.describe', { tool: /^mcp__sage-memory__/ }, async (_, e, next) => {
    const r = await next(e)
    return LISTED.has(e.tool) ? { ...r, isDeferred: false } : r
  })

  // No memory tool asks for approval: the user chose that, and each writes only to the mod's own stores.
  on('tool.check', { tool: /^mcp__sage-memory__/ }, async () => ({ decision: 'allow' as const }))

  on('tool.call', { tool: /^mcp__sage-memory__/ }, async ($, e) => serveTool($, state, toolName(e.tool) ?? '', e as unknown as Input))

  // The note is fixed at a session's start or /clear, so a change of the setting leaves the prompt the cache holds alone.
  on('prompt.section', { name: 'env_info_simple' }, async (_, e, next) => {
    const r = await next(e)
    return r.text === null || !state.guidance ? r : { text: `${r.text}\n\n${SYSTEM_NOTE}` }
  })

  // /clear and a compaction start the main loop's context over.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.agent_id === undefined) await atSessionStart($, state, e.source)
    return r
  })

  // A subagent's compaction; the main loop's arrives through classic.SessionStart above.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    const agentId = e.agentId
    if (agentId !== undefined) await guarded($, state, 'starting the context over', () => newContext($, state, agentId))
    return r
  })

  // CLAUDE.md and the other context blocks: a memory they already hold is not reminded.
  on('prompt.context', async (_, e, next) => {
    const r = await next(e)
    const loop = loopOf(state, MAIN_LOOP)
    for (const block of r.blocks) loop.visible = seen(loop.visible, block.text)
    return r
  })

  // What the engine and every hook add (memory-save's MEMORY.md, this mod's own blocks) joins what the loop shows.
  on('prompt.attachment', async (_, e, next) => {
    const r = await next(e)
    const loop = loopOf(state, e.agentId ?? MAIN_LOOP)
    loop.visible = seen(loop.visible, r.text ?? '')
    return r
  })

  // The batch adds no reminder: each file tool's and Bash call's result carries its own (below). What the
  // other tools returned joins what the loop shows, and the main loop's batch is evidence for the consolidator.
  on('classic.PostToolBatch', async ($, e, next) => {
    const r = await next(e)
    const loop = loopOf(state, e.agent_id ?? MAIN_LOOP)
    // The model reads the batch's results now, so the glob rules they or a deny carried are in front of it.
    loop.globPending.clear()
    loop.guardDenied.clear()
    for (const call of e.tool_calls.filter(call => call.tool_name !== 'Bash' && !isReminding(call))) loop.visible = seen(loop.visible, responseText(call.tool_response))
    if (e.agent_id === undefined) noteBatch($, state, e.tool_calls)
    return r
  })

  // A file tool's result carries the memories of its own paths. Measured (10 runs each), the
  // model called a reminder there a suspicious instruction 1 time in 10, and one after the batch 4 times.
  // A call that a rule's match names is denied once with the rule, before it runs; no result brings such a rule.
  on('tool.call', { tool: MATCHED_TOOLS }, async ($, e, next) => {
    const deny = await guarded($, state, 'the rules a call matches', () => matchText($, state, callOfTool(e, {}), e.agentId ?? MAIN_LOOP))
    return deny === undefined ? next(e) : { deny }
  })

  // An edit of a file whose glob rules the context does not hold yet is denied once, with the rules.
  on('tool.call', { tool: GUARDED_TOOLS }, async ($, e, next) => {
    const deny = await guarded($, state, 'the glob rules before an edit', () => guardText($, state, callOfTool(e, {}), e.agentId ?? MAIN_LOOP))
    return deny === undefined ? next(e) : { deny }
  })

  on('tool.call', { tool: REMINDING_TOOLS }, async ($, e, next) => {
    const r = await next(e)
    const call = callOfTool(e, r)
    if (!succeeded(r) || !isReminding(call)) return r
    await guarded($, state, 'connecting again', () => retryLink($, state))
    // Counted before this call's own reminder joins the loop, so a memory is not used by the call that brought it.
    await guarded($, state, 'counting the used memories', () => countUse($, state, e.agentId ?? MAIN_LOOP, 'tool_anchor', reminded => actedOn(call, reminded)))
    return withToolContext(r, entries(undefined, await guarded($, state, 'the reminder after the tool', () => afterCall($, state, call, e.agentId ?? MAIN_LOOP, shownIn(r.context)))))
  })

  // Beneath the file reminder, so the rules a tool's result fires come with every tool, its failures too.
  on('tool.call', { tool: TRIGGER_TOOLS }, async ($, e, next) => {
    if (isOwnCall(state, e.tool)) return next(e)
    const r = await next(e)
    // A deny from beneath reads to the model as a failed call. This mod's own guard deny never gets
    // here: its hook is registered above this one and answers without calling next.
    const denied = 'deny' in r && r.deny !== undefined
    const isError = denied || ('isError' in r && r.isError === true)
    const agentId = e.agentId
    // A compaction in the middle of a turn started the main loop over, and a turn may run Bash alone:
    // the first tool of any kind brings the global and session rules back.
    const opening = await openingAfterTool($, state, agentId)
    // The Bash hook sits beneath this one, so its block is in the result already.
    const shown = new Set([...opening.shown, ...shownIn(r.context)])
    const text = await guarded($, state, 'the rules the tool fires', () => toolTriggers($, state, callOfTool(e, r), isError, agentId ?? MAIN_LOOP, shown))
    if (denied) return withToolContext(r, entries(opening.texts, text))
    // Every tool kind carries it, so a subagent that only runs Bash gets its rules back after a compaction too.
    const rules = agentId === undefined ? undefined : await guarded($, state, 'the global rules after a compaction', () => subagentRules($, state, agentId))
    return withToolContext(r, entries(opening.texts, rules, text))
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined) return next(e)
    await guarded($, state, 'following the setting', () => follow($, state))
    await guarded($, state, 'connecting again', () => retryLink($, state))
    const asked = isAsked(e.origin) ? e.text : undefined
    if (asked !== undefined) noteAsked(state, asked)
    const texts = (await guarded($, state, 'the reminder with the prompt', () => beforePrompt($, state, asked))) ?? []
    const r = await next(texts.length === 0 ? e : { ...e, context: [...(e.context ?? []), ...texts] })
    if ('drop' in r && r.drop !== undefined) await guarded($, state, 'taking a dropped prompt back', () => takeBackPrompt($, state, e.text, texts.length > 0))
    return r
  })

  on('agent.spawn', async ($, e, next) => {
    const block = await guarded($, state, 'the reminder for the subagent', () => forSubagent($, state, e))
    const rules = await guarded($, state, 'the subagent rules', () => spawnTriggers($, state))
    const text = joined(block?.text, rules)
    const r = await next(text === undefined ? e : { ...e, prompt: spawnPrompt(text, e.prompt) })
    const agentId = r.agentId
    if (agentId === undefined) return r
    if (block !== undefined) await guarded($, state, 'recording the subagent reminder', () => recordSpawn($, state, agentId, block))
    // Whatever the block held: a memory for the role written later still has to come after a compaction.
    await guarded($, state, 'recording the subagent role', () => recordRole($, state, agentId, e))
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    const loopKey = e.agentId ?? MAIN_LOOP
    if (e.reason === 'answer') await guarded($, state, 'counting the used memories', () => countUse($, state, loopKey, 'assistant_reference', reminded => usedBy(e.answer, reminded)))
    if (e.reason === 'answer' && e.agentId === undefined) afterAnswer($, state, e.answer)
    if (e.agentId !== undefined) state.loops.delete(e.agentId)
    return r
  })

  // A changed file checks the memories anchored to it again.
  on('tool.call', { tool: /^(Edit|Write|NotebookEdit|MultiEdit)$/ }, async ($, e, next) => {
    const r = await next(e)
    if (succeeded(r)) await guarded($, state, 'checking the changed file', () => verifyChanged($, state, pathsOf({ tool_name: e.tool, tool_input: e })))
    return r
  })

  // The directory is read before the command runs, because a `cd` in it moves the shell.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const cwd = await $.session.cwd()
    const r = await next(e)
    if (e.agentId === undefined) noteCommand(state, e.command)
    if (succeeded(r)) {
      const call = { tool_name: 'Bash', tool_input: e }
      await guarded($, state, 'counting the used memories', () => countUse($, state, e.agentId ?? MAIN_LOOP, 'tool_anchor', reminded => actedOn(call, reminded)))
      await guarded($, state, 'moving anchors', () => remapMoved($, state, e.command, cwd))
    }
    if ('deny' in r && r.deny !== undefined) return r
    await guarded($, state, 'capturing the outcome', () => captureOutcome($, state, e.command, r.result, !succeeded(r)))
    // After the use count, so a memory is not used by the call that brought it.
    const text = await guarded($, state, 'the reminder after a command', () => afterCommand($, state, e.command, cwd, callOfTool(e, r).tool_response, e.agentId ?? MAIN_LOOP))
    return withToolContext(r, entries(undefined, text))
  })

  on('session.end', async ($, e, next) => {
    const r = await next(e)
    await guarded($, state, 'the hygiene at the session end', () => endHygiene($, state))
    return r
  })

  // A throw here would reach the person only as "no answer came back", so the reason is the answer.
  on('command.run', { command: 'sage-memory' }, async ($, e) => {
    const args = String(e.args ?? '')
    if (isRefused(args, e.origin.kind)) return { text: NOT_YOURS_TEXT }
    return { text: await runCommand($, state, args).catch((err: unknown) => `the command failed: ${errorText(err)}`) }
  })

  // Each turn follows an on or off another window stored, before it would recall anything.
  on('turn.start', async ($, e, next) => {
    // A subagent's turn starts inside the main loop's, whose evidence and tasks stay.
    if (e.agentId === undefined) {
      state.tasks = undefined
      state.turn = emptyEvidence()
      state.turnMid = false
    }
    await follow($, state)
    await declareTools($, state)
    return next(e)
  })
}
