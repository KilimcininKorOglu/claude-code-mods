/**
 * The pure part of sidebar: the board of sections other mods wrote, their order, and the limits that
 * keep one mod from filling the pane.
 */

import type { SidebarButton, SidebarKind, SidebarLine, SidebarPart, SidebarSection, SidebarUntil } from '../types/index.d'

/** Lines one section may draw; the rest are counted. */
export const MAX_SECTION_LINES = 50

/** Lines the whole pane may draw. */
export const MAX_BOARD_LINES = 200

/** Entries the stream keeps in memory; the pane draws only as many as its rows take. */
export const MAX_STREAM = 100

/** Entries one consumer keeps in the stream; its own oldest drops first, never another mod's. */
export const MAX_STREAM_PER_CONSUMER = 20

/** Rows one consumer draws of the stream at least, while other consumers write too: a heading, a line and the gap. */
export const MIN_STREAM_SHARE = 3

/** The blank row between two drawn items. */
const GAP = 1

/** The part of the rows the standing sections leave to the stream while it holds entries, and its least. */
const STREAM_PART = 1 / 4
const MIN_STREAM_ROWS = 5

/** Buttons one section may draw. */
export const MAX_BUTTONS = 5

/** The order of a section that names none. */
export const DEFAULT_ORDER = 100

const NAME = /^[A-Za-z0-9._:-]+$/

/** A section as the board keeps it: read, cut to the limits, with its own id. */
export type Kept = {
  id: string
  consumer: string
  key: string
  title: string
  lines: SidebarLine[]
  buttons: SidebarButton[]
  until: SidebarUntil
  order: number
  /** Lines over `MAX_SECTION_LINES`, counted instead of drawn. */
  more: number
  /** When the entry was written, in milliseconds since the epoch; a stream entry alone carries it. */
  at?: number
}

export type Board = Map<string, Kept>

/** Characters of one text the board keeps; no pane draws a line this long, and the log would hold it all day. */
const MAX_TEXT = 20_000

/**
 * A text the pane can draw: on one line, with no escape sequence and no control character, because the
 * engine refuses the whole tree for one of them and the pane stays blank for every mod.
 */
export function clean(text: string): string {
  return text.slice(0, MAX_TEXT).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\p{Cc}+/gu, ' ')
}

function oneLine(text: string): string {
  return clean(text).trimEnd()
}

function isName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 && NAME.test(value)
}

const KINDS: readonly unknown[] = ['ok', 'warn', 'error', 'dim', 'info']
const isKind = (kind: unknown): kind is SidebarKind => KINDS.includes(kind)

/** Parts of a line this long at most; the rest joins the last one. */
const MAX_PARTS = 16

function partOf(value: unknown): SidebarPart | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { text, kind } = value as { text?: unknown; kind?: unknown }
  if (typeof text !== 'string' || text === '') return undefined
  const one = clean(text)
  return isKind(kind) ? { text: one, kind } : { text: one }
}

/**
 * The parts of a line, or undefined when it has none worth drawing. Their texts joined become the line's
 * text, so the rows the pane wraps and the parts it colours are cut from one string.
 */
function partsOf(value: unknown): SidebarPart[] | undefined {
  const parts = listOf(value, partOf, MAX_PARTS)
  return parts.length === 0 ? undefined : parts
}

/** The fields of a line besides its text: the colour, the coloured parts and the button, each only when it reads. */
function lineExtras(kind: unknown, parts: SidebarPart[] | undefined, button: unknown): Omit<SidebarLine, 'text'> {
  const press = buttonOf(button)
  return { ...(isKind(kind) ? { kind } : {}), ...(parts === undefined ? {} : { parts }), ...(press === undefined ? {} : { button: press }) }
}

function lineOf(value: unknown): SidebarLine | undefined {
  if (typeof value === 'string') return { text: oneLine(value) }
  if (typeof value !== 'object' || value === null) return undefined
  const { text, kind, parts: raw, button } = value as { text?: unknown; kind?: unknown; parts?: unknown; button?: unknown }
  if (typeof text !== 'string') return undefined
  const parts = partsOf(raw)
  const line: SidebarLine = { text: parts === undefined ? oneLine(text) : oneLine(parts.map(p => p.text).join('')) }
  return { ...line, ...lineExtras(kind, parts, button) }
}

/** A stream entry is history, so its lines keep no button: nothing it ran could still be there to press. */
function withoutButtons(lines: SidebarLine[]): SidebarLine[] {
  return lines.map(line => {
    const kept = { ...line }
    delete kept.button
    return kept
  })
}

function buttonOf(value: unknown): SidebarButton | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { label, command, args } = value as { label?: unknown; command?: unknown; args?: unknown }
  if (typeof label !== 'string' || label.trim() === '' || !isName(command)) return undefined
  return { label: oneLine(label), command, ...(typeof args === 'string' ? { args } : {}) }
}

function listOf<T>(value: unknown, read: (item: unknown) => T | undefined, max: number): T[] {
  if (!Array.isArray(value)) return []
  const out: T[] = []
  for (const item of value.slice(0, max)) {
    const read1 = read(item)
    if (read1 !== undefined) out.push(read1)
  }
  return out
}

export function sectionId(consumer: string, key: string): string {
  return `${consumer}:${key}`
}

function untilOf(value: unknown): SidebarUntil {
  if (value === 'turn') return 'turn'
  return value === 'stream' ? 'stream' : 'session'
}

/**
 * Reads a section another mod handed over. The input is untrusted: a field of another shape is
 * dropped, and the lines and buttons are cut to the limits.
 */
export function readSection(input: SidebarSection): Kept | string {
  if (!isName(input.consumer)) return 'consumer must be 1-64 characters of letters, digits, . _ : or -'
  if (!isName(input.key)) return 'key must be 1-64 characters of letters, digits, . _ : or -'
  if (typeof input.title !== 'string' || input.title.trim() === '') return 'title must be a non-empty string'
  const all = Array.isArray(input.lines) ? input.lines.length : 0
  const until = untilOf(input.until)
  const read = listOf(input.lines, lineOf, MAX_SECTION_LINES)
  const lines = until === 'stream' ? withoutButtons(read) : read
  return {
    id: sectionId(input.consumer, input.key),
    consumer: input.consumer,
    key: input.key,
    title: oneLine(input.title),
    lines,
    buttons: listOf(input.buttons, buttonOf, MAX_BUTTONS),
    until,
    order: typeof input.order === 'number' && Number.isFinite(input.order) ? input.order : DEFAULT_ORDER,
    more: Math.max(0, all - lines.length),
  }
}

/** A section that stays for the session sorts before one that goes at the turn's end. */
const rank = (s: Kept): number => (s.until === 'session' ? 0 : 1)

/**
 * The sections in drawing order: the session's own first, then by `order`, then by consumer and key.
 * A section that comes and goes with the turn never moves a standing one, so the pane does not jump.
 */
export function ordered(board: Board): Kept[] {
  return [...board.values()].sort((a, b) => rank(a) - rank(b) || a.order - b.order || a.consumer.localeCompare(b.consumer) || a.key.localeCompare(b.key))
}

/** Drops every section `goes` picks; answers whether the board changed. */
function dropWhere(board: Board, goes: (section: Kept) => boolean): boolean {
  let dropped = false
  for (const [id, section] of board) {
    if (goes(section) && board.delete(id)) dropped = true
  }
  return dropped
}

/** Drops every section of a turn; answers whether the board changed. */
export function dropTurn(board: Board): boolean {
  return dropWhere(board, section => section.until === 'turn')
}

/** A plugin's name from an `enabledPlugins` key or a command's plugin: `<name>@<marketplace>`, or the name alone. */
const pluginName = (id: string): string => id.split('@')[0] ?? id

/**
 * The consumers whose plugin is off: every `enabledPlugins` key of their name is false, and no command
 * of the session comes from them. A consumer no key names is off once a command of it was listed and is no
 * more, as after an uninstall; one that never had a command, such as a name that is not a plugin's, is never
 * off, and neither is a folder copy of a disabled plugin, because its own command is listed. `known` holds
 * the plugins that had a command in this session, and this call adds the ones listed now.
 */
export function offConsumers(board: Board, enabledPlugins: unknown, commandPlugins: readonly string[], known: Set<string> = new Set()): Set<string> {
  const keys = typeof enabledPlugins === 'object' && enabledPlugins !== null ? Object.entries(enabledPlugins) : []
  const live = new Set(commandPlugins.map(pluginName))
  for (const name of live) known.add(name)
  const off = new Set<string>()
  for (const { consumer } of board.values()) {
    const own = keys.filter(([key]) => pluginName(key) === consumer)
    const isOff = own.length > 0 ? own.every(([, on]) => on === false) : known.has(consumer)
    if (isOff && !live.has(consumer)) off.add(consumer)
  }
  return off
}

/** Drops every section of the consumers named; answers whether the board changed. */
export function dropConsumers(board: Board, consumers: ReadonlySet<string>): boolean {
  return dropWhere(board, section => consumers.has(section.consumer))
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** A character the screen draws two columns wide: an emoji, a flag, or an East Asian wide or fullwidth letter. */
const WIDE = /[\p{Emoji_Presentation}\p{Regional_Indicator}\ufe0f\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u

/**
 * The start of `text` that fits `columns` columns of the screen: a flag, a joined emoji or a letter
 * with a separate accent stays whole, so a cut never splits one. It reads no further than it keeps.
 */
export function headOf(text: string, columns: number): string {
  let used = 0
  for (const { index, segment } of GRAPHEMES.segment(text)) {
    used += WIDE.test(segment) ? 2 : 1
    if (used > columns) return text.slice(0, index)
  }
  return text
}

/** `[ stop ] sleep 600` cut to the body's width, so a long line does not wrap the pane. */
export function cut(text: string, columns: number): string {
  const width = Math.max(8, columns)
  return headOf(text, width) === text ? text : `${headOf(text, width - 1)}…`
}

/** What a wrapped line's second and further rows are written under, so a list reads as one finding. */
const INDENT = '  '

/** Rows one line may take; a line longer than that is cut, so one finding cannot fill the pane. */
export const MAX_WRAP_ROWS = 4

/**
 * Where a row ends whose most text is `fit`: after the last space that fits, so a word is not broken,
 * and at the end of `fit` itself, a character's end, when the space sits too far left to be worth it.
 */
function breakAt(text: string, fit: string): number {
  const space = text.lastIndexOf(' ', fit.length)
  return space > Math.floor(fit.length / 2) ? space : fit.length
}

/**
 * One line as the rows the pane draws: the text is wrapped at the body's width instead of cut, so the
 * person reads all of it. Every row after the first is indented. A line that asks for more than
 * `MAX_WRAP_ROWS` rows has its last row cut, because one line must not take the whole pane.
 */
export function wrapped(text: string, columns: number): string[] {
  const width = Math.max(8, columns)
  const out: string[] = []
  let rest = text.trimEnd()
  while (out.length + 1 < MAX_WRAP_ROWS) {
    const fit = headOf(rest, out.length === 0 ? width : width - INDENT.length)
    if (fit === rest) break
    const at = breakAt(rest, fit)
    out.push(out.length === 0 ? rest.slice(0, at).trimEnd() : INDENT + rest.slice(0, at).trimEnd())
    rest = rest.slice(at).trimStart()
  }
  out.push(out.length === 0 ? cut(rest, width) : INDENT + cut(rest, width - INDENT.length))
  return out
}

/** A piece of a drawn row in its own tone. */
export type RowPart = { text: string; tone?: SidebarKind }

/**
 * One drawn line of a section, with the tone it is drawn in, and its pieces when the line has parts.
 * A row with a `button` is a whole line the person can press; its text excludes the `[ label ] ` in front.
 */
export type Row = { text: string; tone?: SidebarKind; parts?: RowPart[]; button?: SidebarButton }

/** What the pane draws in front of a pressable row. */
export const buttonPrefix = (button: SidebarButton): string => `[ ${button.label} ] `

type Tone = SidebarKind | undefined

const toneOf = (tone: Tone): { tone?: SidebarKind } => (tone === undefined ? {} : { tone })

/** The tone of each character of a line, from its parts. */
function tonesOf(line: SidebarLine): Tone[] {
  return (line.parts ?? []).flatMap(p => Array.from({ length: p.text.length }, () => p.kind ?? line.kind))
}

/**
 * A row's UTF-16 units grouped into runs of one tone. Both halves of a surrogate pair come from one
 * part, so they carry one tone and stay in one run.
 */
function runsOf(text: string, tones: readonly Tone[]): RowPart[] {
  const out: RowPart[] = []
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1]
    if (last !== undefined && last.tone === tones[i]) last.text += text[i]
    else out.push({ text: text[i] ?? '', ...toneOf(tones[i]) })
  }
  return out
}

/**
 * The rows of a line with parts, each split into runs of one tone. Every row is found again in the
 * line's text, after the indent a wrapped row carries, so a part keeps its colour across a break; the
 * `…` of a cut row takes the colour of the character before it.
 */
function partRows(line: SidebarLine, rows: readonly string[]): Row[] {
  const tones = tonesOf(line)
  let from = 0
  return rows.map((row, i) => {
    const lead = i === 0 ? '' : INDENT
    const body = row.slice(lead.length)
    const isCut = body.endsWith('…') && !line.text.includes(body, from)
    const core = isCut ? body.slice(0, -1) : body
    const at = Math.max(from, line.text.indexOf(core, from))
    from = at + core.length
    const own = [...Array.from({ length: lead.length }, () => line.kind), ...tones.slice(at, from), ...(isCut ? [tones[from - 1]] : [])]
    return { text: row, ...toneOf(line.kind), parts: runsOf(row, own) }
  })
}

/**
 * The one row of a pressable line: never wrapped, so the button stays on the row its text starts on,
 * and cut to what is left of the width after the `[ label ] ` in front.
 */
function buttonRow(line: SidebarLine, button: SidebarButton, columns: number): Row {
  const room = Math.max(8, columns) - buttonPrefix(button).length
  const text = cut(line.text, Math.max(1, room))
  const [row] = line.parts === undefined ? [{ text, ...toneOf(line.kind) }] : partRows(line, [text])
  return { ...(row ?? { text }), button }
}

/** The rows one line draws. */
function lineRows(line: SidebarLine, columns: number): Row[] {
  if (line.button !== undefined) return [buttonRow(line, line.button, columns)]
  const wrap = wrapped(line.text, columns)
  return line.parts === undefined ? wrap.map(text => ({ text, ...toneOf(line.kind) })) : partRows(line, wrap)
}

/**
 * One section as the pane draws it: its heading, its lines cut to the width, and its buttons. The line
 * between the standing sections and the stream is one too, marked `divider`, its text in `head`, and so is
 * the count of the standing sections left out, marked `note`.
 */
export type Drawn = { id: string; head: string; rows: Row[]; buttons: SidebarButton[]; divider?: true; note?: true }

/** The rows one item takes, with the gap under it. */
const heightOf = (one: Drawn): number => 1 + one.rows.length + one.buttons.length + GAP

const heightsOf = (items: readonly Drawn[]): number => items.reduce((sum, one) => sum + heightOf(one), 0)

/** The ids of the divider and of the count; a section's id always holds a `:`, so they never meet one. */
export const DIVIDER_ID = 'sidebar-divider'
const NOTE_ID = 'sidebar-note'

/**
 * The line between the standing sections and the stream: dashes across the body, `o` in the middle,
 * or the count of newer entries scrolled out of view.
 */
export function dividerText(columns: number, newer = 0): string {
  const width = Math.max(8, columns)
  const mark = newer === 0 ? 'o' : ` ${newer} newer ^ `.slice(0, width)
  const left = Math.floor((width - mark.length) / 2)
  return `${'-'.repeat(left)}${mark}${'-'.repeat(width - mark.length - left)}`
}

/** The stream entries scrolled past after a move of `by`: 0 shows the newest, and one entry always stays in view. */
export function scrolledTo(skip: number, by: number, length: number): number {
  return Math.min(Math.max(0, skip + by), Math.max(0, length - 1))
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** When a stream entry was written, in the machine's own time zone: `21.09 14:32`. */
export function stamp(at: number): string {
  const d = new Date(at)
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * The heading of one section: the consumer and the title, and for a stream entry the day and time it
 * was written, because that log keeps every entry and the person reads it after the fact.
 */
export function headText(section: Kept): string {
  const head = `${section.consumer}: ${section.title}`
  return section.at === undefined ? head : `${head} (${stamp(section.at)})`
}

/** The lines' rows in `room` rows; the lines that find none, and the `more` the section had already lost, are counted in the last one. */
function fitted(lines: readonly Row[][], more: number, columns: number, room: number): Row[] {
  if (more === 0 && lines.flat().length <= room) return lines.flat()
  const rows: Row[] = []
  let shown = 0
  for (const line of lines) {
    if (rows.length + line.length > room - 1) break
    rows.push(...line)
    shown += 1
  }
  return [...rows, { text: cut(`+${more + lines.length - shown} more line(s)`, columns), tone: 'dim' }]
}

/** One section in at most `left` rows, its buttons and the gap under it among them; undefined when they are too few. */
function drawSection(section: Kept, columns: number, left: number): Drawn | undefined {
  const room = left - 1 - section.buttons.length - GAP
  if (room < Math.min(1, section.lines.length + section.more)) return undefined
  const rows = fitted(section.lines.map(line => lineRows(line, columns)), section.more, columns, room)
  return { id: section.id, head: cut(headText(section), columns), rows, buttons: section.buttons }
}

/** The sections in their order, up to the first one `left` rows are too few for. */
function drawEach(sections: readonly Kept[], columns: number, left: number): Drawn[] {
  const out: Drawn[] = []
  let room = left
  for (const section of sections) {
    const one = drawSection(section, columns, room)
    if (one === undefined) break
    out.push(one)
    room -= heightOf(one)
  }
  return out
}

/** The standing sections in `left` rows; the ones that find none are counted in a row of their own. */
function drawStanding(sections: readonly Kept[], columns: number, left: number): Drawn[] {
  const all = drawEach(sections, columns, left)
  if (all.length === sections.length) return all
  const some = drawEach(sections, columns, left - 1 - GAP)
  return [...some, { id: NOTE_ID, head: cut(`+${sections.length - some.length} more section(s)`, columns), rows: [], buttons: [], note: true }]
}

/** The rows a stream entry asks for, near enough to share the rows by: its heading, its wrapped lines and the gap. */
function cost(entry: Kept, columns: number): number {
  return entry.lines.reduce((sum, line) => sum + Math.min(MAX_WRAP_ROWS, Math.max(1, Math.ceil(line.text.length / columns))), 1 + GAP)
}

/**
 * The stream entries the pane draws, in the stream's own order. Each consumer takes at most its share
 * of the rows while another consumer writes too, so one talkative mod cannot push every other mod's
 * entry off the pane. A second pass hands the rows the shares left over to the entries they held
 * back, so a consumer writing alone still fills the whole area.
 */
export function picked(stream: readonly Kept[], columns: number, rows: number): Kept[] {
  const names = new Set(stream.map(s => s.consumer))
  if (names.size < 2) return [...stream]
  const share = Math.max(MIN_STREAM_SHARE, Math.floor(rows / names.size))
  const used = new Map<string, number>()
  const keep = new Set<Kept>()
  const later: Kept[] = []
  let left = rows
  for (const entry of stream) {
    const before = used.get(entry.consumer) ?? 0
    const asked = cost(entry, columns)
    if (before + asked > share) {
      later.push(entry)
      continue
    }
    used.set(entry.consumer, before + asked)
    left -= asked
    keep.add(entry)
  }
  for (const entry of later) {
    if (left < MIN_STREAM_SHARE) break
    left -= cost(entry, columns)
    keep.add(entry)
  }
  return stream.filter(e => keep.has(e))
}

/** The rows kept for the stream and its divider: what they ask for, up to their part of the room. */
function streamRows(stream: readonly Kept[], columns: number, room: number): number {
  if (stream.length === 0) return 0
  const asked = stream.reduce((sum, entry) => sum + cost(entry, columns), 1 + GAP)
  return Math.min(asked, Math.max(MIN_STREAM_ROWS, Math.floor(room * STREAM_PART)))
}

/**
 * The pane's content: the standing sections first, then the stream newest first, cut to `columns` and
 * to `rows`, the pane's own height, with every row the drawing takes counted: the headings, the buttons and
 * the gaps between the items. The stream's oldest entries are the ones the rows run out on, so a new entry
 * pushes the oldest off the pane. The standing sections leave the stream its part of the rows, because a
 * finding is written there once and would be seen nowhere; what they lose is counted. While both are drawn,
 * a divider sits between the standing sections and the stream. `skip` scrolls the stream alone: that many
 * of its newest entries are left out, the standing sections stay, and the divider counts what it left out.
 * The newest view shares the rows among the consumers; a scrolled view draws every entry in order, so
 * scrolling reaches each one.
 */
export function drawn(board: Board, stream: readonly Kept[], columns: number, rows: number, skip = 0): Drawn[] {
  // No gap is drawn under the last item, so the items may take one row more than the body has.
  const room = Math.min(Math.max(0, rows), MAX_BOARD_LINES) + GAP
  const newer = scrolledTo(skip, 0, stream.length)
  const standing = drawStanding(ordered(board), columns, room - streamRows(stream, columns, room))
  const divided = standing.length > 0 || newer > 0
  const left = room - heightsOf(standing) - (divided ? 1 + GAP : 0)
  const entries = drawEach(newer === 0 ? picked(stream, columns, left) : stream.slice(newer), columns, left)
  if (!divided || entries.length === 0) return [...standing, ...entries]
  return [...standing, { id: DIVIDER_ID, head: dividerText(columns, newer), rows: [], buttons: [], divider: true }, ...entries]
}

/** The width a snapshot is drawn at: wide enough that a line is seldom wrapped, as no pane is this wide. */
export const SNAPSHOT_COLUMNS = 200

/**
 * The pane's content as plain text, for the model and for the person to copy: each section's heading,
 * then its rows indented, the divider as a rule, and a button as `[ label ]`. Colours do not survive.
 */
export function snapshotText(sections: readonly Drawn[]): string {
  if (sections.length === 0) return EMPTY_TEXT
  return sections
    .map(one => (one.divider === true ? '---' : [one.head, ...one.rows.map(r => `  ${r.button === undefined ? '' : buttonPrefix(r.button)}${r.text}`), ...one.buttons.map(b => `  [ ${b.label} ]`)].join('\n')))
    .join('\n\n')
}

/**
 * The stream with the new entry at its head, cut to what it keeps in memory. A consumer over its own
 * count drops its own oldest entry, so a talkative mod never evicts another mod's finding.
 */
export function pushed(stream: readonly Kept[], entry: Kept): Kept[] {
  const mine = stream.filter(s => s.consumer === entry.consumer)
  const drop = new Set(mine.slice(MAX_STREAM_PER_CONSUMER - 1))
  const kept = drop.size === 0 ? stream : stream.filter(s => !drop.has(s))
  return [entry, ...kept].slice(0, MAX_STREAM)
}

/** Columns of the transcript line that stands for a section. */
const MAX_PLAIN = 500

/** A section as one line of the transcript, for a pane that never drew it. */
export function plainLine(section: Kept): string {
  return cut([`${section.consumer}: ${section.title}`, ...section.lines.map(line => line.text.trim())].join(' · '), MAX_PLAIN)
}

/** The line a pane with no section draws. */
export const EMPTY_TEXT = 'No mod wrote anything yet. A mod writes here while the sidebar is open.'

/** Lines one day's log file keeps; the oldest go when the file passes it. */
export const LOG_MAX = 500

/** Stream entries a new session takes back from the log. */
export const LOG_RESTORE = 10

/** The newest days with a log a new session looks through for them. */
export const RESTORE_DAYS = 7

/** One logged entry: what a stream entry was, and when it was written. */
export type Logged = { at: number; section: SidebarSection }

/** The project a directory names, as the log file's own name spells it. */
export function projectOf(cwd: string): string {
  const last = cwd.split('/').filter(p => p !== '').pop() ?? 'project'
  return last.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 64) || 'project'
}

/** The day a time falls on, as the log file's own name spells it: `2026-09-21`. */
export function dayOf(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** The log file of one project and one day. */
export function logName(project: string, at: number): string {
  return `${project}-${dayOf(at)}.log`
}

/** The log file of a project for the day of `at`, or empty when there is no log directory. */
export function logFileAt(dir: string, project: string, at: number): string {
  return dir === '' ? '' : `${dir}/${logName(project, at)}`
}

/**
 * Whether a file name is the log of that project. The day must follow the name at once, because a
 * project name may itself start with another's and a dash (`app` beside `app-server`).
 */
export function isLogOf(project: string, name: string): boolean {
  return name.startsWith(`${project}-`) && /^\d{4}-\d{2}-\d{2}\.log$/.test(name.slice(project.length + 1))
}

/** The directory a log line belongs to, written only when it is known. */
const rootField = (root: string): { root?: string } => (root === '' ? {} : { root })

/**
 * Whether a log line is of the project at `root`: two directories of one name write one file, and a finding
 * of one is not the other's. A line that names no directory, such as one an older version wrote, is of both.
 */
const isOfRoot = (written: unknown, root: string): boolean => typeof written !== 'string' || root === '' || written === root

/** One line of the log: the entry as data, on one line, so a log is read back line by line. */
export function logLineOf(entry: Kept, root = ''): string {
  const { consumer, key, title, lines } = entry
  return JSON.stringify({ at: entry.at ?? 0, ...rootField(root), consumer, key, title, lines })
}

/**
 * The log line of a `clear` that took stream entries down. The entries stay in the log as history, and
 * this line keeps a later session from taking them back, so a closed finding does not return beside its
 * own closing line.
 */
export function clearLineOf(consumer: string, key: string, at: number, root = ''): string {
  return JSON.stringify({ at, ...rootField(root), cleared: { consumer, key } })
}

/** The section id a clear line of this project took down, or undefined for a line of another shape. */
function clearedOf(line: string, root: string): string | undefined {
  try {
    const read = JSON.parse(line) as { root?: unknown; cleared?: { consumer?: unknown; key?: unknown } }
    const { consumer, key } = read.cleared ?? {}
    return isOfRoot(read.root, root) && isName(consumer) && isName(key) ? sectionId(consumer, key) : undefined
  } catch {
    return undefined
  }
}

/** The entries a log text still holds up, oldest first: an entry a later clear line took down is left out. */
export function readLive(text: string, root = ''): Logged[] {
  let out: Logged[] = []
  for (const line of text.split('\n')) {
    const gone = clearedOf(line, root)
    if (gone !== undefined) {
      out = out.filter(one => sectionId(one.section.consumer, one.section.key) !== gone)
      continue
    }
    const one = line.trim() === '' ? undefined : loggedOf(line, root)
    if (one !== undefined) out.push(one)
  }
  return out
}

/**
 * The entries a new session takes back, oldest first: each consumer's newest one, then each one's second
 * newest, and so on up to `count`, so a mod that writes all day does not take every place.
 */
export function shared(entries: readonly Logged[], count: number): Logged[] {
  const seen = new Map<string, number>()
  const ranked = [...entries].reverse().map(one => {
    const rank = seen.get(one.section.consumer) ?? 0
    seen.set(one.section.consumer, rank + 1)
    return { one, rank }
  })
  const taken = new Set(ranked.sort((a, b) => a.rank - b.rank).slice(0, count).map(r => r.one))
  return entries.filter(one => taken.has(one))
}

/** The section ids a log text still holds up, starting from the ids the older text before it left up. */
export function liveIdsOf(text: string, from: ReadonlySet<string>, root = ''): Set<string> {
  const ids = new Set(from)
  for (const line of text.split('\n')) {
    const gone = clearedOf(line, root)
    if (gone !== undefined) {
      ids.delete(gone)
      continue
    }
    const one = line.trim() === '' ? undefined : loggedOf(line, root)
    if (one !== undefined) ids.add(sectionId(one.section.consumer, one.section.key))
  }
  return ids
}

/** The part of the engine's file system a question to the log needs. */
export type LogDir = {
  list(path: string): Promise<readonly { name: string; kind: string }[]>
  exists(path: string): Promise<boolean>
  read(path: string): Promise<string>
}

/**
 * What the days before today still hold up for the project at `root`, kept under today's file name: those
 * files no longer change, so they are read once a day, and a new day or another project reads them again.
 */
export type LiveCache = { file: string; root?: string; ids: ReadonlySet<string> }

/** One question to the log: where it is, whose project asks, when, and the cache of the days before. */
export type LogQuestion = { fs: LogDir; dir: string; project: string; root?: string; at: number; cache: { live?: LiveCache } }

/** What the project's log files of the days before `file` still hold up, oldest day first. */
async function olderLive(q: LogQuestion, file: string): Promise<Set<string>> {
  const names = (await q.fs.list(q.dir)).filter(e => e.kind === 'file' && isLogOf(q.project, e.name) && e.name !== file).map(e => e.name)
  let ids = new Set<string>()
  for (const name of names.sort()) ids = liveIdsOf(String(await q.fs.read(`${q.dir}/${name}`)), ids, q.root)
  return ids
}

/**
 * Whether this project's log still holds up an entry of the section id: one that no later cleared line
 * took down. Today's file is read at every question, because another window writes it; the days before
 * are read once a day. A read that fails throws and keeps no cache, so the next question reads again.
 */
export async function isLiveInLog(q: LogQuestion, id: string): Promise<boolean> {
  if (q.dir === '' || !(await q.fs.exists(q.dir))) return false
  const file = logName(q.project, q.at)
  const held = q.cache.live
  const older = held?.file === file && held.root === q.root ? held.ids : await olderLive(q, file)
  q.cache.live = { file, root: q.root, ids: older }
  const path = `${q.dir}/${file}`
  const text = (await q.fs.exists(path)) ? String(await q.fs.read(path)) : ''
  return liveIdsOf(text, older, q.root).has(id)
}

/** The part of the engine's file system a log write needs. */
export type LogFs = {
  exists(path: string): Promise<boolean>
  read(path: string): Promise<string>
  /** Creates the file and answers whether it did; false while it is there. */
  claim(path: string): Promise<boolean>
  write(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(path: string): Promise<void>
  /** Waits `TURN_WAIT_MS`. */
  wait(): Promise<void>
}

/** How long a window waits before it asks for its turn again, and how often it asks. */
export const TURN_WAIT_MS = 10
const TURN_TRIES = 200

/** Creates the file that holds a window's turn to write. One that stays through every try belongs to a window that died in its turn. */
async function takeTurn(fs: LogFs, turn: string): Promise<void> {
  for (let i = 0; i < TURN_TRIES; i++) {
    if (await fs.claim(turn)) return
    await fs.wait()
  }
  await fs.remove(turn)
  if (!(await fs.claim(turn))) throw new Error(`${turn} is held by another window`)
}

/**
 * Adds one line to a log file and keeps its newest `LOG_MAX`. The file is read again right before the
 * write, because another session of the same project writes the same file, and a copy read earlier would
 * write its lines away. A file that is there and cannot be read throws, and is not written over. The new
 * text goes into a file beside the log that is renamed over it, so no window ever reads a part of it; one
 * window at a time holds that file, so two that write at once both keep their lines.
 */
export async function appendLog(fs: LogFs, file: string, line: string): Promise<void> {
  const turn = `${file}.tmp`
  await takeTurn(fs, turn)
  try {
    const text = (await fs.exists(file)) ? await fs.read(file) : ''
    await fs.write(turn, `${logKept(logLines(text), line).join('\n')}\n`)
    await fs.rename(turn, file)
  } catch (err) {
    await fs.remove(turn).catch((left: unknown) => { throw new AggregateError([err, left], `${file} was not written, and ${turn} stayed`) })
    throw err
  }
}

/** The lines of a log file's text, without the empty ones. */
export function logLines(text: string): string[] {
  return text.split('\n').filter(line => line.trim() !== '')
}

/** The consumer of a log line, or an empty name for a clear line and a line of another shape. */
const writerOf = (line: string): string => (line.includes('"cleared":') ? '' : (/"consumer":"([^"]+)"/.exec(line)?.[1] ?? ''))

/**
 * The line a full file gives up: the oldest entry of the consumer that wrote the most, so a talkative mod
 * never pushes another mod's finding out of the log. A clear line stays while an entry can go, because the
 * entry it took down may stand in an older day's file and would come back.
 */
function lineToDrop(lines: readonly string[]): number {
  const writers = lines.map(writerOf)
  const count = new Map<string, number>()
  for (const writer of writers) if (writer !== '') count.set(writer, (count.get(writer) ?? 0) + 1)
  const most = Math.max(0, ...count.values())
  const at = writers.findIndex(writer => count.get(writer) === most)
  return at === -1 ? 0 : at
}

/** The log's own lines, newest last, cut to what one file keeps. */
export function logKept(lines: readonly string[], line: string): string[] {
  const out = [...lines, line]
  while (out.length > LOG_MAX) out.splice(lineToDrop(out), 1)
  return out
}

/**
 * The entries one log file holds, oldest first. A line of another shape is dropped without a word,
 * because a log file is read as untrusted data: a hand-edited or truncated line must not stop a session.
 */
export function readLog(text: string, root = ''): Logged[] {
  const out: Logged[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const one = loggedOf(line, root)
    if (one !== undefined) out.push(one)
  }
  return out
}

function loggedOf(line: string, root: string): Logged | undefined {
  try {
    const read = JSON.parse(line) as { at?: unknown; root?: unknown; consumer?: unknown; key?: unknown; title?: unknown; lines?: unknown }
    if (!isOfRoot(read.root, root) || typeof read.at !== 'number' || !isName(read.consumer) || !isName(read.key) || typeof read.title !== 'string') return undefined
    const lines = listOf(read.lines, lineOf, MAX_SECTION_LINES)
    return { at: read.at, section: { consumer: read.consumer, key: read.key, title: read.title, lines, until: 'stream' } }
  } catch {
    return undefined
  }
}

/** The `/sidebar log` answer: where the log is, and its newest entries with their own times. */
export function tailText(path: string, entries: readonly Logged[]): string {
  if (entries.length === 0) return `${path}: no entry yet`
  const rows = entries.slice(-LOG_RESTORE).reverse()
  return [path, ...rows.map(one => `${stamp(one.at)} ${one.section.consumer}: ${one.section.title}`)].join('\n')
}
