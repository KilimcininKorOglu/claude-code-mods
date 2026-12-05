/**
 * The record days of a memory: the dates its text holds that fall within a day of a date the record
 * keeps in its own field (created, updated, verified, reminded, used). The reminder shows those
 * fields, so the text must not repeat them. Time zones move the day by one, so a date a day before
 * or after counts too; every other date is part of the fact. Shared by the daemon,
 * which enforces the rewrite, and the hooks, which name the days to the job model.
 *
 * A date counts only where it stands as its own token. A date inside a path, a slug or another
 * identifier (`/root/backups/2026-11-15-cutover`, `release-2026-11-15`) is part of that name, which
 * the fact needs, so it is never a write day; a timestamp's date (`2026-11-15T13:10`) is left alone too.
 */

// Mirrors tokensOf in names.ts. A file in hooks/shared cannot import a sibling: the daemon runs it
// through Node, which needs the `.ts` suffix the plugin validator rejects (TS5097), so the tokenizer
// is copied here and kept in sync with names.ts.
const TOKEN = /[\p{L}\p{N}_][\p{L}\p{N}_./-]*/gu
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/u
const TRAILING = /[./-]+$/

/** Every token of a text, lower case, a trailing `.`, `/` or `-` cut off; the same rule as tokensOf in names.ts. */
function tokensOf(text: string): string[] {
  const tokens: string[] = []
  for (const run of text.normalize('NFKC').split(CJK)) {
    for (const match of run.matchAll(TOKEN)) {
      const token = match[0].replace(TRAILING, '').toLowerCase()
      if (token !== '') tokens.push(token)
    }
  }
  return tokens
}

const DAY_MS = 86_400_000

/** A date in the text: ISO `2026-11-16`, or day first `16.11.2026` and `16/11/2026`. */
const DATE = /\b(\d{4})-(\d{2})-(\d{2})\b|\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b/g

/** The UTC midnight of a date the text writes, or undefined for one that is no calendar day. */
function dayOf(match: RegExpMatchArray): number | undefined {
  const [year, month, day] = match[1] !== undefined ? [match[1], match[2], match[3]] : [match[6], match[5], match[4]]
  const at = Date.UTC(Number(year), Number(month) - 1, Number(day))
  const back = new Date(at)
  return back.getUTCDate() === Number(day) && back.getUTCMonth() === Number(month) - 1 ? at : undefined
}

/** The dates a memory's record keeps in its own fields; the text must not repeat any of them. */
export type RecordDates = { text: string; createdAt: string; updatedAt?: string; lastVerifiedAt?: string; lastAccessedAt?: string; lastUsedAt?: string }

function recordDays(memory: RecordDates): number[] {
  return [memory.createdAt, memory.updatedAt, memory.lastVerifiedAt, memory.lastAccessedAt, memory.lastUsedAt]
    .map(at => (at === undefined ? NaN : Date.parse(at.slice(0, 10))))
    .filter(day => !Number.isNaN(day))
}

/** Whether `text` holds `day` as its own token, so a date that only sits inside a path, slug or other identifier does not count as held. */
export function holdsDay(text: string, day: string): boolean {
  return tokensOf(text).includes(day)
}

/** The dates of `text` within a day of a date the record keeps, as the text writes them, lower case; a date embedded in a longer identifier is part of the fact and is left out. */
export function writeDays(memory: RecordDates): string[] {
  const kept = recordDays(memory)
  const tokens = new Set(tokensOf(memory.text))
  const found = new Set<string>()
  for (const match of memory.text.matchAll(DATE)) {
    const day = dayOf(match)
    const written = match[0].toLowerCase()
    if (day !== undefined && tokens.has(written) && kept.some(at => Math.abs(day - at) <= DAY_MS)) found.add(written)
  }
  return [...found]
}
