/**
 * Text normalization shared by the hooks module and the daemon. Pure code: no `$`, no Node API,
 * because both the hooks environment and Node import this file.
 */

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * The start of a text within `max` UTF-16 code units, ended where a character ends: a cut inside
 * a character would leave half a surrogate pair or half a flag, which reads as a broken glyph.
 */
export function cutAt(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, GRAPHEMES.segment(text).containing(max)?.index ?? max)
}

/** Collapses every run of whitespace to one space and trims the ends. */
export function collapseSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * A text without the characters nobody sees (a zero width space, a soft hyphen, a direction mark).
 * One inside a key copied from a web page hides the key from a pattern. For a check only: the
 * joiners of an emoji go too.
 */
export function withoutHidden(text: string): string {
  return text.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
}

/** How much of each end of a tool input a trigger's match reads. */
const MATCH_SPAN = 2000

/**
 * The part of a tool input a trigger's match reads: all of a short one, the head and the tail of a
 * long one on two lines, so a pattern never runs over a whole file's text. Its result is short, so
 * the hook and the daemon can both cut the same text.
 */
export function matchWindow(text: string): string {
  return text.length <= MATCH_SPAN * 2 ? text : `${text.slice(0, MATCH_SPAN)}\n${text.slice(1 - MATCH_SPAN)}`
}

/** The comparison key of a text: NFKC, lowercase, whitespace collapsed. */
export function textKey(text: string): string {
  return collapseSpace(text.normalize('NFKC').toLowerCase())
}

/**
 * The duplicate key of a memory text: `textKey` without trailing sentence punctuation, so
 * "Use pnpm." and "Use pnpm" match while `C++` and `foo.bar` inside the text stay whole.
 */
export function canonicalText(text: string): string {
  return textKey(text).replace(/[.!?,;:]+$/u, '')
}

/**
 * The terms of a text for scoring, repeats kept: NFKC, lowercase, split on anything that is not a
 * letter, a digit, `_`, `.` or `-` (so `snake_case`, `edge-case` and `foo.bar` stay whole), and
 * terms of fewer than 3 characters dropped, because those match nearly every text.
 */
export function allTerms(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}_.-]+/u)
    .filter(term => term.length >= 3)
}

/** The distinct terms of a text (`allTerms` without repeats). */
export function tokenize(text: string): string[] {
  return [...new Set(allTerms(text))]
}

/** Tags lowercased, a leading `#` dropped, blanks and repeats removed. */
export function normalizeTags(tags: readonly string[] | undefined): string[] {
  const cleaned = (tags ?? []).map(tag => tag.replace(/^#/, '').trim().toLowerCase())
  return [...new Set(cleaned.filter(tag => tag !== ''))]
}
