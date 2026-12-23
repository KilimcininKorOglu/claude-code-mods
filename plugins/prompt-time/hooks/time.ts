function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Whether two times fall on the same local day. */
export function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** `21:58` for a message sent today, `17.09.2026 21:58` for an older one, in local time. */
export function formatSent(at: Date, now: Date): string {
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`
  if (isSameDay(at, now)) return clock
  return `${pad(at.getDate())}.${pad(at.getMonth() + 1)}.${at.getFullYear()} ${clock}`
}

export interface TranscriptIndex {
  /** The time of each row the screen can show, in epoch milliseconds, by the row's uuid. */
  times: Map<string, number>
  /** Lines that are not JSON; a transcript being written can end in a partial one. */
  broken: number
  /** The uuid of the oldest row a resume shows; null while no compaction was met. */
  oldest: string | null
  /** Whether that oldest row was read, so nothing before it is needed. */
  isComplete: boolean
}

export function emptyIndex(): TranscriptIndex {
  return { times: new Map(), broken: 0, oldest: null, isComplete: false }
}

/** `attachment` holds a message that was queued while a turn ran. */
const MESSAGE_TYPES = new Set(['user', 'assistant', 'attachment'])

type Row = Record<string, unknown>

function rowOf(line: string): Row | null {
  const row: unknown = JSON.parse(line)
  return typeof row === 'object' && row !== null ? (row as Row) : null
}

function rowTime({ type, uuid, timestamp }: Row): [string, number] | null {
  if (!MESSAGE_TYPES.has(String(type)) || typeof uuid !== 'string' || typeof timestamp !== 'string') return null
  const at = Date.parse(timestamp)
  return Number.isNaN(at) ? null : [uuid, at]
}

/** The oldest row shown after a compaction: the first message it kept, which lies before the boundary, or the boundary. */
function oldestShown({ uuid, compactMetadata }: Row): string {
  const kept = (compactMetadata as { preservedSegment?: { headUuid?: unknown } } | undefined)?.preservedSegment?.headUuid
  return typeof kept === 'string' ? kept : String(uuid)
}

function addRow(index: TranscriptIndex, row: Row): void {
  const entry = rowTime(row)
  if (entry) index.times.set(entry[0], entry[1])
  if (row.subtype === 'compact_boundary') index.oldest ??= oldestShown(row)
  if (index.oldest !== null) index.isComplete ||= row.uuid === index.oldest || index.times.has(index.oldest)
}

/**
 * Adds a piece of a transcript (JSONL) to the index, its newest line first. The
 * pieces come from the file's end to its start.
 *
 * @returns the piece's cut first line, which goes at the end of the next piece; '' at the file's start
 */
export function indexPiece(index: TranscriptIndex, piece: string, isStart: boolean): string {
  const lines = piece.split('\n')
  const cut = isStart ? '' : (lines.shift() ?? '')
  for (const line of lines.reverse()) {
    if (index.isComplete) break
    if (!line.trim()) continue
    try {
      const row = rowOf(line)
      if (row) addRow(index, row)
    } catch {
      index.broken++
    }
  }
  return cut
}
