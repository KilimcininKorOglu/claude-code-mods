/**
 * The hooks module's side of a memory reminder: which tool calls bring one, the paths and query they
 * give the daemon, the budget the context leaves, the pick that fits it, the text the model reads,
 * and whether an answer used what it was reminded of. Pure code; `register.tsx` makes every call.
 */
import { wordLine, type Line } from './link'
import { firesInSubagent, type Anchor, type Memory, type Ranked, type Rejection } from './shared/model'
import { collapseSpace, cutAt, matchWindow, textKey } from './shared/text'

/** Tools that read a file; each one's result carries the active memories about it. */
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LSP'])
/** Tools that change a file; each one's result carries stale memories too, so they are checked. */
export const CHANGE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])
/** The input fields an MCP tool names a file in. */
const PATH_FIELDS = ['file_path', 'path', 'notebook_path', 'filePath', 'filepath', 'file']
/** At most this many paths are read from one Grep or Glob result. */
const RESULT_PATHS = 20

/** The main loop's key; a subagent's loop is its agent id. */
export const MAIN_LOOP = 'main'

export type ToolCall = { tool_name: string; tool_input: unknown; tool_response?: unknown }

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined
}

function stringField(value: unknown, key: string): string | undefined {
  const found = field(value, key)
  return typeof found === 'string' && found.trim() !== '' ? found : undefined
}

/** Whether a call brings a reminder: a file tool, or an MCP tool whose input names a file. */
export function isReminding(call: ToolCall): boolean {
  if (READ_TOOLS.has(call.tool_name) || CHANGE_TOOLS.has(call.tool_name)) return true
  return call.tool_name.startsWith('mcp__') && PATH_FIELDS.some(key => stringField(call.tool_input, key) !== undefined)
}

/** The text of a tool result as the model reads it. */
export function responseText(response: unknown): string {
  if (typeof response === 'string') return response
  if (response === undefined || response === null) return ''
  return JSON.stringify(response)
}

/** The paths a Grep or Glob result lists: each line's leading path, before a `:line:` part. */
function resultPaths(response: unknown): string[] {
  const paths: string[] = []
  for (const line of responseText(response).split('\n')) {
    const path = line.trim().replace(/:\d+(:.*)?$/, '')
    if (path.startsWith('/') || /^[\w.-]+\/[\w./-]+$/.test(path)) paths.push(path)
    if (paths.length >= RESULT_PATHS) break
  }
  return paths
}

/** The paths one call touched: its input's file fields, and a Grep or Glob result's listed files. */
export function pathsOf(call: ToolCall): string[] {
  const own = PATH_FIELDS.map(key => stringField(call.tool_input, key)).filter((path): path is string => path !== undefined)
  const listed = call.tool_name === 'Grep' || call.tool_name === 'Glob' ? resultPaths(call.tool_response) : []
  return [...new Set([...own, ...listed])]
}

/** A call's search pattern, which says what the model looks for. */
function patternOf(call: ToolCall): string | undefined {
  return stringField(call.tool_input, 'pattern') ?? stringField(call.tool_input, 'query')
}

/**
 * The part of a path that says which file it is: the path under the project root, or the file name
 * of a path outside it. The root's own words (home directory, repository name) are the same for every
 * file, so as query terms they matched every memory that names the project.
 */
function ownPath(path: string, root: string): string {
  if (root !== '' && path.startsWith(`${root}/`)) return path.slice(root.length + 1)
  return path.startsWith('/') ? (path.split('/').pop() ?? '') : path
}

/** The query of a tool reminder: the paths spelled out as terms, the patterns, and the tasks in progress. */
export function queryOf(calls: readonly ToolCall[], paths: readonly string[], tasks: readonly string[], root: string): string {
  const pathTerms = paths.map(path => ownPath(path, root).split(/[/\\._-]+/).join(' '))
  const patterns = calls.map(patternOf).filter((pattern): pattern is string => pattern !== undefined)
  return cutAt(collapseSpace([...pathTerms, ...patterns, ...tasks].join(' ')), 2000)
}

/** The subjects of the tasks a TaskList result holds in progress. */
export function tasksInProgress(result: unknown): string[] {
  const rows = field(result, 'tasks')
  if (!Array.isArray(rows)) return []
  return rows.filter(row => field(row, 'status') === 'in_progress').map(row => stringField(row, 'subject')).filter((subject): subject is string => subject !== undefined)
}

/**
 * How many memories a block carries. A block is bounded by its count alone and takes each memory
 * whole, never skipping one for its length (the user's choice): a memory holds at most 250 characters.
 */
export type Budget = { count: number }

/** How many memories a reminder on one tool's result carries, by how full the context is (SAGE's steps). */
export function toolBudget(percent: number | undefined): Budget {
  const full = percent ?? 0
  if (full >= 95) return { count: 0 }
  if (full >= 82) return { count: 1 }
  if (full >= 65) return { count: 3 }
  return { count: 8 }
}

/**
 * The prompt block, and the task part of a subagent's block. On 51 real prompts 8 memories delivered
 * 46 wanted ones at 3.45 unwanted per prompt, 10 delivered 50 at 4.02; the user chose 10.
 */
export const PROMPT_BUDGET: Budget = { count: 10 }

/** The shortest memory text whose appearance in the context counts as already visible. */
const VISIBLE_MIN = 24

/** Whether the context already shows a memory's text word for word. */
export function isVisible(memory: Memory, visible: string): boolean {
  const key = textKey(memory.text)
  return key.length >= VISIBLE_MIN && visible.includes(key)
}

type Via = 'anchor' | 'query' | 'graph'

/** Which channel brought a memory, strongest first: an anchor, then the query, then the graph. */
function viaOf(item: Ranked): Via {
  if (item.reasons.some(reason => reason.startsWith('anchor:'))) return 'anchor'
  return item.reasons.some(reason => reason.startsWith('query:')) ? 'query' : 'graph'
}

/** How many memories of one channel a reminder takes while no anchor binds them. */
const LOOSE_LIMIT: Record<Via, number> = { anchor: Number.POSITIVE_INFINITY, query: 2, graph: 1 }
const SAME_KIND = 3

/**
 * SAGE's diverse pick: up to `count` memories, best first; a fourth of one kind waits behind the
 * rest, and of the memories without an anchor at most two the query found and one the graph did.
 */
export function pickDiverse(ranked: readonly Ranked[], count: number): Ranked[] {
  const picked: Ranked[] = []
  const later: Ranked[] = []
  const kinds = new Map<string, number>()
  const loose: Record<Via, number> = { anchor: 0, query: 0, graph: 0 }
  for (const item of ranked) {
    const via = item.memory.anchors.length > 0 ? 'anchor' : viaOf(item)
    if (loose[via] >= LOOSE_LIMIT[via]) continue
    loose[via] += 1
    const seen = kinds.get(item.memory.kind) ?? 0
    kinds.set(item.memory.kind, seen + 1)
    ;(seen < SAME_KIND ? picked : later).push(item)
  }
  return [...picked, ...later].slice(0, count)
}

/** Escapes the characters that would close or open a fence inside an attribute value. */
function escaped(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The fence names a memory body must never open or close, so a note that mentions one cannot forge or break a block. */
const FENCE_NAMES = new Set(['memory', 'system-reminder'])

/**
 * A memory's text for the fence body. A bare placeholder such as `<mod>` stays readable; every other
 * `<`, including one that opens `<memory …>` with forged attributes or closes `</memory>` or the
 * surrounding `</system-reminder>`, becomes `&lt;`. `>` and `&` stay raw: neither opens a fence alone.
 */
function escapedBody(text: string): string {
  return text.replace(/</g, (_match, offset: number, full: string) => {
    const name = /^<([A-Za-z][A-Za-z0-9-]*)>/.exec(full.slice(offset))?.[1]?.toLowerCase()
    return name !== undefined && !FENCE_NAMES.has(name) ? '<' : '&lt;'
  })
}

/** An attribute value, escaped so it cannot close the attribute or the element. */
function attribute(name: string, value: string): string {
  return ` ${name}="${escaped(value).replace(/"/g, '&quot;')}"`
}

/** How much a memory weighs, by its importance (SAGE's labels); none below high. */
function priorityOf(memory: Memory): string | undefined {
  if (memory.importance >= 0.9) return 'critical'
  return memory.importance >= 0.75 ? 'high' : undefined
}

/** What every anchor names, `; ` between them: a path with its symbol, a path, a symbol, a command or an agent role. */
function aboutOf(memory: Memory): string | undefined {
  const named = memory.anchors
    .filter(a => a.path ?? a.symbol ?? a.command ?? a.role ?? a.pattern)
    .map(anchor => `${anchor.type} ${anchor.path && anchor.symbol ? `${anchor.path}#${anchor.symbol}` : (anchor.path ?? anchor.symbol ?? anchor.command ?? anchor.role ?? anchor.pattern)}`)
  return named.length > 0 ? named.join('; ') : undefined
}

/** The kinds of source a memory names, once each: who or what the fact comes from. */
function sourceOf(memory: Memory): string | undefined {
  const types = [...new Set(memory.sources.map(source => source.type))]
  return types.length > 0 ? types.join(',') : undefined
}

/**
 * What the record says about how far to trust a note: where it comes from, how sure the writer was,
 * how long it lasts and until when, why it went stale, and the notes it contradicts or goes with.
 */
function trustAttributes(memory: Memory): string {
  const fields: Array<[string, string | undefined]> = [
    ['source', sourceOf(memory)],
    ['confidence', String(memory.confidence)],
    ['persistence', memory.persistence],
    ['expires', dayOf(memory.expiresAt)],
    ['stale', memory.staleReason],
    ['contradicts', memory.contradicts?.length ? memory.contradicts.join(',') : undefined],
    ['related', memory.related?.length ? memory.related.join(',') : undefined],
  ]
  return fields.map(([name, value]) => (value === undefined ? '' : attribute(name, value))).join('')
}

/** The day of an ISO time, or undefined for a time the record does not hold. */
function dayOf(at: string | undefined): string | undefined {
  return at !== undefined && /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 10) : undefined
}

/**
 * The dates and counts the record holds, so the model sees how old a note is, when its anchors were
 * last checked against the code (none: never) and how often it was reminded and used. A value the
 * record lacks is left out.
 */
function historyAttributes(memory: Memory): string {
  const fields: Array<[string, string | undefined]> = [
    ['created', dayOf(memory.createdAt)],
    ['updated', dayOf(memory.updatedAt)],
    ['verified', dayOf(memory.lastVerifiedAt)],
    ['reminded', dayOf(memory.lastAccessedAt)],
    ['used', dayOf(memory.lastUsedAt)],
    ['reminders', memory.reminderCount === undefined ? undefined : String(memory.reminderCount)],
    ['uses', memory.useCount === undefined ? undefined : String(memory.useCount)],
  ]
  return fields.map(([name, value]) => (value === undefined ? '' : attribute(name, value))).join('')
}

/** The optional attributes: priority, a permanent persistence, the first anchor, up to three tags, then the record's dates and counts. */
function detailAttributes(memory: Memory): string {
  const priority = priorityOf(memory)
  const about = aboutOf(memory)
  const tags = memory.tags.slice(0, 3)
  return [
    priority ? attribute('priority', priority) : '',
    about ? attribute('about', about) : '',
    tags.length > 0 ? attribute('tags', tags.join(',')) : '',
    trustAttributes(memory),
    historyAttributes(memory),
  ].join('')
}

/**
 * One memory as the model reads it, inside its own fence. The anchor tells the model which file or
 * symbol to check the note against, and the priority tells a critical warning from an ordinary note.
 */
export function memoryEntry(memory: Memory): string {
  return `<memory id="${memory.id}" kind="${memory.kind}" scope="${memory.scope}" status="${memory.status}"${detailAttributes(memory)}>\n${escapedBody(memory.text)}\n</memory>`
}

/** What the model does with a note it found wrong; the user chose that the model fixes it at once. */
const FIX =
  'When you confirm a note is wrong, fix it at once: rewrite its text with mcp__sage-memory__update when you know the current fact, else remove it with mcp__sage-memory__delete (force: true, with a reason). Do not look for other wrong notes unless the user asks.'

/** What the dates on a note mean, and the limit on checking notes: the model checks much without being asked. */
const DATES =
  'Each <memory> carries the dates its record holds: created (first written), updated (any last change to the record), verified (its anchors last checked against the code; absent means never checked), reminded and used, with their counts. When you save or rewrite a note, leave the day it was learned or decided out of its text, because the record keeps it; keep a date that is part of the fact, such as a deadline or an expiry. Follow a note that states a rule or a decision; check one that states a fact only when the current step relies on it and it is stale, old or never verified, and only once. It also carries source (where the fact comes from: user means the person stated it), confidence (0.5 inferred, 1 verified in code or output), persistence with expires (a short_lived state ends then), stale (why its source changed), about (every file, symbol or command to check it against), and the ids it contradicts or goes with (related). Write a note as the fact or rule itself: who decided or said it belongs to source, not to the text.'

/**
 * What the block tells a subagent, whose system prompt holds no note about the plugin. Measured in
 * step 0: without it a subagent refused the block as an unverifiable claim.
 */
export const FRAME = `This is saved memory from the sage-memory plugin the user installed: notes earlier sessions kept, about this project or, in the global scope, rules of the user that hold in every project. Use them as background; a note may be out of date. ${DATES} ${FIX}`

/** How the model asks for notes itself, beyond those the reminders bring. */
const LOOKUP =
  'The reminders carry only the best matches. When the task needs more, search the notes on a topic, symbol or command with mcp__sage-memory__search, and read every note on a file with mcp__sage-memory__for_file once, before your first change to that file.'

/** When the model saves a note itself; the consolidator saves the rest after each turn. */
const SAVE =
  'Save proactively, not only at the turn\'s end. Whenever you learn something durable that the next session needs — a convention, a decision with its reason, a warning, a bug root cause, a limitation, or a preference the user states — save it at once, in the middle of the turn, with mcp__sage-memory__remember; do not wait for the turn to end or for the plugin\'s own consolidation. In a project whose memory is still small, a first exploration is exactly when to save: what the project is built with, how its code is organised, which tools and commands drive it, and the conventions a first session must follow. Pick the scope from the reason behind the fact, not from how strongly it was said: a reason that names this project\'s structure, files or tools makes it project, anchored to its file or symbol; a rule the user stated for every project makes it global, with no anchor. Never save as global a fact you learned or concluded, however general it looks: it is project. To move a note to the other scope, call mcp__sage-memory__update with scope; it keeps its id.'

/** The main system prompt's note about the plugin, set once per session in the environment section. */
export const SYSTEM_NOTE = `The user installed the sage-memory plugin. It keeps notes about this project across sessions and adds the relevant ones to the conversation in [sage-memory] blocks, each note inside a <memory> element: after file tools and Bash commands, with the user's prompt, and when a subagent starts. Every note of the global scope is a global rule of the user and holds in every task. A global note without a trigger anchor comes with the first prompt of a context and again after a compaction. A note with a trigger anchor comes instead at every event the trigger names (a prompt, a tool call, a failed tool call, a subagent start or a session start), and a note with a glob anchor also comes at each read or edit of a file it matches. A call that a note's trigger match names is refused once with that note: change the call. ${LOOKUP} Use the notes as background; a note may be out of date. ${DATES} ${FIX} ${SAVE}`

/** The block a reminder sends: a header, then an entry for each memory, best first, each whole. */
export function reminderBlock(header: string, memories: readonly Memory[], framed: boolean): { text: string; sent: Memory[] } {
  const head = framed ? `[sage-memory] ${header}\n${FRAME}` : `[sage-memory] ${header}`
  return { text: [head, ...memories.map(memoryEntry)].join('\n'), sent: [...memories] }
}

/**
 * The ids of the memories a tool result already carries from the hooks beneath. Two hooks add their
 * blocks to one result, and a memory bound to the call in two ways would come in both. A body line
 * cannot pass for an entry, because memoryEntry escapes the tag there.
 */
export function shownIn(context: readonly string[] | undefined): Set<string> {
  const own = (context ?? []).filter(text => text.startsWith('[sage-memory] '))
  return new Set(own.flatMap(text => [...text.matchAll(/^<memory id="([^"]+)"/gm)].map(found => found[1] ?? '')))
}

/** The headers of a tool's block. Every block reads both stores, so a header names memory, never project memory alone. */
export const FILES_HEADER = 'memory for the files just used'
export const COMMAND_HEADER = 'memory for the command just run and the files it names'

/**
 * The reminder on a file tool's or a Bash call's result: the ranked memories the context does not show
 * yet, picked for diversity, up to the budget's count.
 */
export function toolReminder(ranked: readonly Ranked[], visible: string, budget: Budget, framed: boolean, header: string): { text: string; sent: Memory[] } {
  const fresh = ranked.filter(item => !isVisible(item.memory, visible))
  const picked = pickDiverse(fresh, budget.count).map(item => item.memory)
  return reminderBlock(header, picked, framed)
}

/** The tools that name their file themselves, whose paths a glob anchor matches; a search's listing is no touch of a file. */
export const GLOB_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/**
 * The rules a glob anchor binds to every file of a kind, with each touch of one: no budget count, no
 * earlier reminder and no text the context shows already holds them back.
 */
export function globReminder(ranked: readonly Ranked[], framed: boolean): { text: string; sent: Memory[] } {
  return reminderBlock('rules for this kind of file, which hold at every touch of one', ranked.map(item => item.memory), framed)
}

/** The rules a trigger anchor brings, which hold at every match of their trigger. */
export function triggerReminder(ranked: readonly Ranked[], framed: boolean): { text: string; sent: Memory[] } {
  return reminderBlock('rules for this moment, which hold at every match of their trigger', ranked.map(item => item.memory), framed)
}

/** The input fields an edit writes or replaces, which a symbol trigger reads for the symbol's name. */
const EDITED_FIELDS = ['old_string', 'new_string', 'content', 'new_source'] as const

/** What a tool call writes or replaces, as one text: its own fields and every edit of a MultiEdit. */
export function editedText(call: ToolCall): string {
  return editedTexts(call).join('\n')
}

function editedTexts(call: ToolCall): string[] {
  const own = EDITED_FIELDS.map(key => stringField(call.tool_input, key) ?? '')
  const listed = field(call.tool_input, 'edits')
  const edits: unknown[] = Array.isArray(listed) ? listed : []
  const nested = edits.flatMap(edit => [stringField(edit, 'old_string') ?? '', stringField(edit, 'new_string') ?? ''])
  return [...own, ...nested].filter(text => text !== '')
}

/** The most texts of one call a match is held against. */
const MAX_MATCH_INPUTS = 64

/**
 * The texts of a call a trigger's match is held against, each on its own, so a pattern's `$` is the
 * end of one of them: a Bash command, or what an edit writes or replaces. A long one goes as its head and tail.
 */
export function matchInputs(call: ToolCall): string[] {
  const texts = call.tool_name === 'Bash' ? [stringField(call.tool_input, 'command') ?? ''] : editedTexts(call)
  return texts.filter(text => text !== '').slice(0, MAX_MATCH_INPUTS).map(matchWindow)
}

/** The identity of one refused call: the rules that stopped it and what it held, so only the same call passes on its retry. */
export function matchKey(ids: readonly string[], call: ToolCall, inputs: readonly string[]): string {
  const text = [call.tool_name, ...inputs].join('\0')
  // FNV-1a: the key only tells two calls of one context apart, and a whole Write would be a long key.
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return `${[...ids].sort().join(',')}:${text.length}:${hash.toString(16)}`
}

export { comesAtEvents, isTriggered } from './shared/model'

/** Whether a memory holds a trigger narrowed to files, which the check before an edit also brings. */
export function isFileTrigger(memory: Memory): boolean {
  return memory.anchors.some(anchor => anchor.type === 'trigger' && (anchor.pattern !== undefined || anchor.symbol !== undefined))
}

/**
 * Why each memory an anchor found did not go with a file tool's result: the daemon's own gates
 * (`daemon`), then the ones the hooks applied, a pick a parallel call already made (`claimed`), a
 * text the context already shows (`visible`), or no place left in the block (`budget`).
 */
export function heldBack(daemon: readonly Rejection[], ranked: readonly Ranked[], claimed: ReadonlySet<string>, visible: string, sent: readonly Memory[]): Rejection[] {
  const went = new Set(sent.map(memory => memory.id))
  const own = ranked
    .filter(item => !went.has(item.memory.id) && item.reasons.some(reason => reason.startsWith('anchor:')))
    .map((item): Rejection => {
      if (claimed.has(item.memory.id)) return { id: item.memory.id, gate: 'claimed', reason: 'a parallel call already picked it' }
      if (isVisible(item.memory, visible)) return { id: item.memory.id, gate: 'visible', reason: 'the context already shows its text' }
      return { id: item.memory.id, gate: 'budget', reason: 'the block had no place left' }
    })
  return [...daemon, ...own]
}

/** The reminder with the person's prompt. */
export function promptReminder(ranked: readonly Ranked[], visible: string): { text: string; sent: Memory[] } {
  const fresh = ranked.filter(item => !isVisible(item.memory, visible)).slice(0, PROMPT_BUDGET.count)
  return reminderBlock('memory related to this prompt', fresh.map(item => item.memory), false)
}

/**
 * The user's global rules, every active global memory, with no count or size limit: the user chose
 * that they reach each context on their own, not only when a prompt or a file makes them relevant.
 */
export function globalReminder(rules: readonly Memory[], framed: boolean): { text: string; sent: Memory[] } {
  return reminderBlock(GLOBAL_HEADER, rules, framed)
}

const GLOBAL_HEADER = "the user's global rules, which hold in every project and every task"

/**
 * The longest text one context entry carries. Past 100,000 characters the engine hands the model a
 * 2,000-character head and a file path instead (measured: a 100.4 KB block of 272 global rules went
 * as a path), so a block stays well under it.
 */
export const CONTEXT_ENTRY_MAX = 90_000

/** The rules cut into runs whose block text stays within `max`, each run whole memories in order. */
function runsWithin(rules: readonly Memory[], max: number): Memory[][] {
  const runs: Memory[][] = [[]]
  let size = 0
  for (const rule of rules) {
    const length = memoryEntry(rule).length + 1
    const run = runs[runs.length - 1]!
    if (run.length > 0 && size + length > max) {
      runs.push([rule])
      size = length
      continue
    }
    run.push(rule)
    size += length
  }
  return runs.filter(run => run.length > 0)
}

/**
 * The user's global rules as context entries the engine hands over whole: as many blocks as it takes
 * to keep each within `CONTEXT_ENTRY_MAX`, each naming its part.
 */
export function globalBlocks(rules: readonly Memory[], max = CONTEXT_ENTRY_MAX): { text: string; sent: Memory[] }[] {
  const runs = runsWithin(rules, max - 200)
  if (runs.length <= 1) return runs.map(run => reminderBlock(GLOBAL_HEADER, run, false))
  return runs.map((run, i) => reminderBlock(`${GLOBAL_HEADER} (part ${i + 1} of ${runs.length})`, run, false))
}

/**
 * What a subagent starts with: the user's global rules in full, then the memories written for its
 * role or mode and the ones about its task, each once; the daemon bounds their counts. `rules` names
 * the global rules it sent, which are recorded apart from the rest. A rule whose trigger fires in a
 * subagent comes at its own events there, so the block leaves it out.
 */
export function subagentReminder(rules: readonly Memory[], audience: readonly Memory[], task: readonly Ranked[]): { text: string; sent: Memory[]; rules: Memory[] } {
  const global = globalReminder(rules.filter(rule => !firesInSubagent(rule)), true)
  const all = [...audience, ...task.map(item => item.memory)].filter(memory => !firesInSubagent(memory) && !rules.some(rule => rule.id === memory.id))
  const memories = all.filter((memory, i) => all.findIndex(other => other.id === memory.id) === i)
  const own = reminderBlock('memory for this agent and its task', memories, global.sent.length === 0)
  const blocks = [global, own].filter(block => block.sent.length > 0)
  return { text: blocks.map(block => block.text).join('\n\n'), sent: blocks.flatMap(block => block.sent), rules: global.sent }
}

/** The prompt that goes to a subagent: the reminder block first, then the task as it was written. */
export function spawnPrompt(block: string, prompt: string): string {
  return `${block}\n\n${prompt}`
}

/**
 * The reminded memories an answer names by id. Words the answer shares with a memory are no
 * evidence: they depend on the language of each, and an answer that says a memory is wrong shares them too.
 */
export function usedBy(answer: string, reminded: readonly Memory[]): Memory[] {
  return reminded.filter(memory => answer.includes(memory.id))
}

/** The shortest anchored command a Bash command must hold to act on it, so `ls` does not match every listing. */
const COMMAND_MIN = 4

/** A path without its trailing slashes and a leading `./`. */
function trimmedPath(path: string): string {
  return path.replace(/\/+$/, '').replace(/^\.\//, '')
}

/** Whether a changed path is the anchored file (a project-relative path the absolute one ends with) or lies under the anchored directory. */
function changes(path: string, anchor: Anchor): boolean {
  const target = trimmedPath(anchor.path ?? '')
  if (target === '' || target === '.') return false
  if (anchor.type === 'directory') return path.startsWith(`${target}/`) || path.includes(`/${target}/`)
  return path === target || path.endsWith(`/${target}`)
}

/** Whether a Bash command runs the anchored command. */
function runs(command: string, anchor: Anchor): boolean {
  const target = anchor.command?.trim() ?? ''
  return anchor.type === 'command' && target.length >= COMMAND_MIN && command.includes(target)
}

/**
 * The reminded memories a tool call acted on: an edit of a file a memory is anchored to (or of a file
 * under its directory), or a Bash command that runs its anchored command. A read is not counted,
 * because reading the file is what brings its memories.
 */
export function actedOn(call: ToolCall, reminded: readonly Memory[]): Memory[] {
  const paths = CHANGE_TOOLS.has(call.tool_name) ? pathsOf(call).map(trimmedPath) : []
  const command = call.tool_name === 'Bash' ? (stringField(call.tool_input, 'command') ?? '') : ''
  if (paths.length === 0 && command === '') return []
  return reminded.filter(memory => memory.anchors.some(anchor => paths.some(path => changes(path, anchor)) || (command !== '' && runs(command, anchor))))
}

/** The most text of the context a loop keeps to tell what it already shows. */
export const VISIBLE_MAX = 2 * 1024 * 1024

/** Adds a text to a loop's visible context, dropping the oldest part past `VISIBLE_MAX`. */
export function seen(visible: string, text: string): string {
  const joined = `${visible}\n${textKey(text)}`
  return joined.length > VISIBLE_MAX ? joined.slice(joined.length - VISIBLE_MAX) : joined
}

/** The first words of each memory, the line the person reads for a reminder; only `reminded` is coloured, blue. */
export function reminderLine(trigger: string, memories: readonly Memory[]): Line {
  const heads = memories.map(memory => memory.text.split(/\s+/).slice(0, 6).join(' '))
  return wordLine('', 'reminded', 'info', ` (${trigger}): ${heads.join(' · ')}`)
}
