/** The background shell tasks the session started, and their texts in the sidebar, the transcript and the pane. */

import type { Task } from '../types/index.d'

/** The tasks an agent started that the engine ends with that agent's final answer. */
export function endingWith(tasks: Iterable<Task>, agentId: string): Task[] {
  return [...tasks].filter(t => t.agentId === agentId && t.endsWithAgent === true)
}

/** Whether any task was started in that agent's loop. */
export function hasAgentTask(tasks: Iterable<Task>, agentId: string): boolean {
  return [...tasks].some(t => t.agentId === agentId)
}

const MINUTE = 60_000

/** The longest label shown. */
const MAX_LABEL = 80

/** The part of a command's first line a label is made from, so a huge line costs nothing. */
const MAX_READ = 1000

/** Characters that move the cursor or turn the text's direction, which would let a command draw over its row. */
const UNDRAWN = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * The first line of the command, cut to `MAX_LABEL` characters. It counts what the screen draws as one
 * character (a flag, a joined emoji, a letter with a separate accent), so a cut never splits one.
 */
export function labelOf(command: string): string {
  const line = command.trim().split('\n')[0] ?? ''
  const chars = Array.from(GRAPHEMES.segment(line.slice(0, MAX_READ).replace(UNDRAWN, ' ')), s => s.segment)
  return chars.length > MAX_LABEL || line.length > MAX_READ ? `${chars.slice(0, MAX_LABEL - 1).join('')}…` : chars.join('')
}

/** Durations as limit-watch and cache-warm write them: `<1m`, `45m`, `2h 36m`, `3h`, `5d 11h`. */
export function durationText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / MINUTE)
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 > 0 ? `${hours}h ${minutes % 60}m` : `${hours}h`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** A task a notification reports as ended, with the status it ended in and the call it names. */
export type Ended = { id: string; status: string; toolUseId?: string }

/**
 * The tasks a notification reports as ended. The engine sends
 * `<task-notification><task-id>ID</task-id><tool-use-id>CALL</tool-use-id>…<status>completed</status>…`.
 * The text is split at the closing tags, because a pattern that looks for each opening's end reads a text
 * full of unclosed openings once per opening.
 */
export function endedTasks(text: string): Ended[] {
  return text.split('</task-notification>').slice(0, -1).flatMap(part => {
    const at = part.indexOf(OPENING)
    return at === -1 ? [] : endedOf(part.slice(at + OPENING.length))
  })
}

const OPENING = '<task-notification>'

/** One notification block's task, when it reports one that ended. */
function endedOf(body: string): Ended[] {
  const id = tagText(body, 'task-id')
  const status = tagText(body, 'status') ?? 'ended'
  const toolUseId = tagText(body, 'tool-use-id')
  if (id === undefined || status === 'running') return []
  return [{ id, status, ...(toolUseId === undefined ? {} : { toolUseId }) }]
}

/** The trimmed text of the first `<name>…</name>` in a block. */
function tagText(body: string, name: string): string | undefined {
  return new RegExp(`<${name}>([^<]+)</${name}>`).exec(body)?.[1]?.trim()
}

/**
 * Whether a notification names the Bash call that started the task. Every shell notification in 2111
 * measured pairs named that call's id, and text a person or a peer typed cannot know it in advance. A
 * task recorded without a call id is matched by its task id alone.
 */
export function namesItsCall(task: Task, ended: Ended): boolean {
  return task.toolUseId === undefined || ended.toolUseId === task.toolUseId
}

/**
 * An engine failure's text without the error class and the mod's name the engine puts in front of it,
 * which the engine already prints in front of every line the mod logs, and without the tag a tool's
 * error carries for the model.
 */
export function bareError(message: string): string {
  return message.replace(/^HooksError: /, '').replace(/^bg-tasks: /, '').replace(/<\/?tool_use_error>/g, '')
}

/**
 * Whether TaskStop refused because the task runs no longer: `Task b1 is not running (status: killed)`, or
 * `No task found with ID: b1` once the engine dropped it.
 */
export function isGone(reason: string): boolean {
  return /\bis not running \(status: |^No task found\b/.test(reason)
}

/** Tasks from the oldest to the newest. */
export function byAge(tasks: Iterable<Task>): Task[] {
  return [...tasks].sort((a, b) => a.startedAt - b.startedAt)
}

const EMPTY = 'no background shell task is running'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** A local clock time as `15:00`, with the weekday in front when it is not today. */
export function clockText(at: number, now: number): string {
  const date = new Date(at)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return date.toDateString() === new Date(now).toDateString() ? time : `${WEEKDAYS[date.getDay()]} ${time}`
}

/**
 * The transcript line: how many run, and when the oldest started as a clock time, because a line that
 * stays in the transcript cannot count down.
 */
export function logLine(tasks: readonly Task[], now: number): string {
  const oldest = byAge(tasks)[0]
  if (oldest === undefined) return EMPTY
  const long = now - oldest.startedAt >= LONG_MS ? ', running over an hour' : ''
  return `${tasks.length} running · oldest started ${clockText(oldest.startedAt, now)}${long} (${oldest.label})`
}

/**
 * What the transcript line says, without its clock text: a new line is due only when the count, the
 * oldest task or its hour mark changes, so an age that only drifts writes none.
 */
export function logKey(tasks: readonly Task[], now: number): string {
  const oldest = byAge(tasks)[0]
  if (oldest === undefined) return ''
  return `${tasks.length} ${oldest.id}${now - oldest.startedAt >= LONG_MS ? ' long' : ''}`
}

/** One pane or list row: age, who backgrounded it, the command. */
export function rowText(task: Task, now: number): string {
  return rowOf(durationText(now - task.startedAt), task)
}

/** A pane row; with no clock reading the age reads `?`, and the row and its stop button stay. */
export function paneRowText(task: Task, now: number | undefined): string {
  return now === undefined ? rowOf('?', task) : rowText(task, now)
}

function rowOf(age: string, task: Task): string {
  return `${age.padStart(6)}  ${task.by.padEnd(5)}  ${task.label}`
}

/** A task that has run this long draws its age in yellow, so a runaway one stands out. */
const LONG_MS = 60 * MINUTE

/**
 * One sidebar row, the same text the pane draws: the age faint, or yellow past an hour, who
 * backgrounded it faint, and the command in the default colour.
 */
function rowLine(task: Task, now: number): Line {
  const age = now - task.startedAt
  const parts: Part[] = [
    { text: durationText(age).padStart(6), kind: age >= LONG_MS ? 'warn' : 'dim' },
    { text: '  ' },
    { text: task.by.padEnd(5), kind: 'dim' },
    { text: `  ${task.label}` },
  ]
  return { text: parts.map(p => p.text).join(''), parts, button: { label: 'stop', command: 'bg-tasks', args: `stop ${task.id}` } }
}

/** The sidebar section's lines: the same rows the pane draws, each with its own stop button (`/bg-tasks stop <id>`). */
export function sidebarLines(tasks: readonly Task[], now: number): Line[] {
  return byAge(tasks).map(t => rowLine(t, now))
}

type Kind = 'ok' | 'warn' | 'error' | 'dim'

/** A piece of a sidebar line in its own colour. */
type Part = { text: string; kind?: Kind }

/** A sidebar line made of parts; `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Kind; parts?: Part[]; button?: { label: string; command: string; args: string } }

/**
 * How an ended task is named and coloured: `completed` finished in green, `killed` in yellow, and
 * `failed` or any status the engine adds later in red, under its own name.
 */
function endedWord(status: string): { word: string; kind: Kind } {
  if (status === 'completed') return { word: 'finished', kind: 'ok' }
  return status === 'killed' ? { word: 'killed', kind: 'warn' } : { word: status, kind: 'error' }
}

/** The stream entry's title for an ended task: `task finished`, `task failed`, `task killed`. */
export function doneTitle(status: string): string {
  return `task ${endedWord(status).word}`
}

/**
 * The stream entry of a task that ended by itself: what it ran, how it ended and how long it took.
 * Only the status word is coloured, so a failed task does not read as a finished one.
 */
export function doneLine(task: Task, status: string, now: number): Line {
  const { word, kind } = endedWord(status)
  const parts: Part[] = [{ text: `${task.label} · ` }, { text: word, kind }, { text: ` after ${durationText(now - task.startedAt)}` }]
  return { text: parts.map(p => p.text).join(''), parts }
}

/** A sidebar section key: the task id cut to what the sidebar takes, so each task keeps its own entry. */
export function sectionKey(id: string): string {
  return `done-${id.replace(/[^A-Za-z0-9._:-]+/g, '-')}`.slice(0, 64)
}

export function listText(tasks: readonly Task[], now: number): string {
  if (tasks.length === 0) return EMPTY
  return byAge(tasks).map(t => `${t.id}  ${rowText(t, now)}`).join('\n')
}
