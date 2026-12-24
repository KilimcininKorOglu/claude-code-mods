/** Which prompts the person sends often, counted from what they type. */

/** Uses and the time of the last use, per prompt text. */
export type Counts = Record<string, { n: number; last: number }>

/** A prompt longer than this is not a one-press prompt. */
export const MAX_CHARS = 80

/** The deck keeps at most this many prompts; the least used and oldest go first. */
export const MAX_KEPT = 200

/** A prompt reaches the band from this many uses. */
export const MIN_USES = 3

/** The band draws at most this many prompts, on the hotkeys 1 to 5. */
export const BAND_SIZE = 5

/** True for a stored counts entry that is a `{ n: number; last: number }` and not a corrupt shape. */
function isUse(v: unknown): v is { n: number; last: number } {
  return typeof v === 'object' && v !== null && typeof (v as { n: unknown }).n === 'number' && typeof (v as { last: unknown }).last === 'number'
}

/** A stored counts value coerced to a map of prompts the deck keeps, dropping every other entry, so a bad store reads as empty. */
export function asCounts(raw: unknown): Counts {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter(([text, use]) => normalize(text) === text && isUse(use)))
}

/** A stored pins value coerced to the pins the deck can draw, so a corrupt store never crashes the band. */
export function asPins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const x of raw) {
    const pin = typeof x === 'string' ? normalizePin(x) : undefined
    if (pin !== undefined) out.push(pin)
  }
  return out
}

/** A line break, or a control character: the engine draws no tree that holds one, so one prompt would hide the whole band. */
const UNDRAWABLE = /[^\P{Cc}\t]/u

/** The prompt as it is counted, or undefined for a prompt the deck does not keep. */
export function normalize(text: string): string | undefined {
  const t = normalizePin(text)
  return t === undefined || t.length > MAX_CHARS ? undefined : t
}

/**
 * The prompt as `/prompt-deck add` keeps it, or undefined for one the deck cannot draw. A pinned prompt has no
 * length limit, because the person typed it themselves; the band cuts its label to the width.
 */
export function normalizePin(text: string): string | undefined {
  const t = text.trim()
  return t === '' || UNDRAWABLE.test(t) || t.startsWith('/') ? undefined : t
}

const byUse =([, a]: [string, { n: number; last: number }], [, b]: [string, { n: number; last: number }]): number => b.n - a.n || b.last - a.last

/** Every kept prompt, the most used first, the latest first on a tie. */
export function ranked(counts: Counts): string[] {
  return Object.entries(counts).sort(byUse).map(([text]) => text)
}

/** The store key of one project's counts, by its root path; each project counts its own prompts. */
export function countsKey(root: string): string {
  return `counts:${root}`
}

/** The last part of a path, without a trailing slash: the project name. */
export function projectName(path: string): string {
  return path.replace(/\/+$/, '').split('/').at(-1) ?? path
}

/** The counts after one more use of `text`, trimmed to MAX_KEPT. */
export function record(counts: Counts, text: string, now: number): Counts {
  const next: Counts = { ...counts, [text]: { n: (counts[text]?.n ?? 0) + 1, last: now } }
  const kept = Object.entries(next).sort(byUse).slice(0, MAX_KEPT)
  return Object.fromEntries(kept)
}

/** The store key of one project's pinned prompts, by its root path. */
export function pinsKey(root: string): string {
  return `pins:${root}`
}

/**
 * The prompts the band draws: the pinned ones in the order they were added, then the most used, up to
 * five. A pinned prompt keeps its place whatever the counts say.
 */
export function band(counts: Counts, pins: readonly string[] = []): string[] {
  const kept = pins.slice(0, BAND_SIZE)
  const counted = ranked(counts).filter(t => (counts[t]?.n ?? 0) >= MIN_USES && !kept.includes(t))
  return [...kept, ...counted].slice(0, BAND_SIZE)
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * The first `count` characters of `text` as the screen draws them: a flag, a joined emoji or a letter
 * with a separate accent is one, so a cut never splits one. It reads no further than it keeps.
 */
function headOf(text: string, count: number): string {
  let seen = 0
  for (const { index } of GRAPHEMES.segment(text)) {
    if (seen === count) return text.slice(0, index)
    seen++
  }
  return text
}

/** One band label cut to fit `count` buttons across `columns` cells; `N: ` and a gap take 5 cells each. */
export function fit(text: string, count: number, columns: number): string {
  const width = Math.max(8, Math.floor(columns / Math.max(count, 1)) - 5)
  return headOf(text, width) === text ? text : `${headOf(text, width - 1).trimEnd()}…`
}

/** The prompts of the `/prompt-deck` list in order: the pinned ones, then the counted ones. */
function listed(counts: Counts, pins: readonly string[]): string[] {
  return [...pins, ...ranked(counts).filter(t => !pins.includes(t))]
}

/** The `/prompt-deck` list: every pinned and counted prompt, each with the number `/prompt-deck remove` takes. */
export function listText(counts: Counts, pins: readonly string[] = []): string {
  const all = listed(counts, pins)
  if (all.length === 0) return `no prompt counted yet; a prompt reaches the band after ${MIN_USES} uses, or add one with /prompt-deck add <text>`
  return all.map((t, i) => `${i + 1}. ${t} ${pins.includes(t) ? '(pinned)' : `(${counts[t]?.n ?? 0})`}`).join('\n')
}

/** The prompt at 1-based place `place` of the `/prompt-deck` list and the deck without it, or undefined for no such place. */
export function removeAt(counts: Counts, pins: readonly string[], place: number): { text: string; counts: Counts; pins: string[] } | undefined {
  const text = listed(counts, pins)[place - 1]
  if (text === undefined) return undefined
  return {
    text,
    counts: Object.fromEntries(Object.entries(counts).filter(([t]) => t !== text)),
    pins: pins.filter(p => p !== text),
  }
}
