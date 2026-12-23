/** The mermaid blocks of a reply, their file names, and the box of cells a rendered picture is drawn in. */

/** An open code fence: its marks, how far it is indented, and, for a mermaid block, the lines so far. */
type Fence = { marks: string; indent: number; lines?: string[] }

function fenceOf(line: string): Fence | undefined {
  const [, space = '', marks = '', info = ''] = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line) ?? []
  // Backquotes after the marks are code inside a sentence, not a fence.
  if (marks === '' || (marks.startsWith('`') && info.includes('`'))) return undefined
  return { marks, indent: space.length, ...(/^[ \t]*mermaid(?![\w-])/.test(info) ? { lines: [] } : {}) }
}

/** A fence closes on a line of its own mark alone, at least as long as it opened. */
function closes(fence: Fence, line: string): boolean {
  const marks = line.trim()
  return marks.length >= fence.marks.length && marks === fence.marks.charAt(0).repeat(marks.length)
}

/** The line without the indentation its fence has: mermaid takes a title block only at the line's start. */
function unindented(line: string, indent: number): string {
  return line.slice(Math.min(indent, line.length - line.trimStart().length))
}

/**
 * The source of each closed ```mermaid block in `text`, in order; a block still streaming has no closing
 * fence yet. The text is read line by line, so a block shown inside another fence is not taken for a
 * diagram.
 */
export function mermaidBlocks(text: string): string[] {
  const blocks: string[] = []
  let open: Fence | undefined
  for (const line of text.split(/\r?\n/)) {
    if (open === undefined) open = fenceOf(line)
    else if (closes(open, line)) {
      const source = open.lines?.join('\n').trim() ?? ''
      if (source !== '') blocks.push(source)
      open = undefined
    } else open.lines?.push(unindented(line, open.indent))
  }
  return blocks
}

/** A file name for a block, FNV-1a 32 of its source, so the same block renders once. */
export function blockHash(source: string): string {
  let h = 0x811c9dc5
  for (const ch of source) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0')
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** The first bytes of a base64 string; a module has no Node Buffer. */
export function headBytes(base64: string, count: number): number[] {
  const bytes: number[] = []
  let bits = 0
  let value = 0
  for (const ch of base64) {
    const n = B64.indexOf(ch)
    if (n < 0 || bytes.length >= count) break
    value = (value << 6) | n
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >> bits) & 0xff)
    }
  }
  return bytes
}

export type Size = { width: number; height: number }

const u32 = (b: number[], at: number): number => (((b[at] ?? 0) << 24) >>> 0) + ((b[at + 1] ?? 0) << 16) + ((b[at + 2] ?? 0) << 8) + (b[at + 3] ?? 0)

/** The size in a PNG's IHDR chunk, or undefined for bytes that are not a PNG. */
export function pngSize(base64: string): Size | undefined {
  const b = headBytes(base64, 24)
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (!signature.every((v, i) => b[i] === v) || String.fromCharCode(...b.slice(12, 16)) !== 'IHDR') return undefined
  const size = { width: u32(b, 16), height: u32(b, 20) }
  return size.width > 0 && size.height > 0 ? size : undefined
}

/** The most picture bytes a drawn reply carries itself; the engine refuses a drawing that holds more. */
export const INLINE_BYTES = 2 * 1024 * 1024

/** A rendered diagram: its file, the file's first INLINE_BYTES + 1 bytes, and its size in pixels. */
export type Picture = { file: string; base64: string; size: Size }

/**
 * What each picture of one reply is drawn from: its bytes while they fit, else its file. Only a terminal
 * on this machine can open a file; the bytes reach iTerm2, tmux and a terminal across ssh too.
 */
export function sourcesOf(pictures: readonly Picture[]): ({ png: string } | { file: string; format: 'png' })[] {
  let left = INLINE_BYTES
  return pictures.map(p => {
    const bytes = Math.floor((p.base64.replace(/=+$/, '').length * 3) / 4)
    if (bytes > left) return { file: p.file, format: 'png' as const }
    left -= bytes
    return { png: p.base64 }
  })
}

/** The tallest diagram, in rows. */
export const MAX_ROWS = 30

/** Pixels per cell across; a cell is about twice as tall as it is wide. */
const PX_PER_COLUMN = 8

/** The box of cells that keeps the picture's shape, at most `maxColumns` wide and MAX_ROWS tall. */
export function cells(size: Size, maxColumns: number): { columns: number; rows: number } {
  const fit = Math.max(1, Math.min(maxColumns, Math.round(size.width / PX_PER_COLUMN)))
  const rows = Math.max(1, Math.round((fit * size.height) / size.width / 2))
  if (rows <= MAX_ROWS) return { columns: fit, rows }
  return { columns: Math.max(1, Math.round((MAX_ROWS * 2 * size.width) / size.height)), rows: MAX_ROWS }
}

/** The line of an mmdc failure worth showing: the first that names an error, else the first. */
export function failureLine(output: string): string {
  const lines = output.split('\n').map(l => l.trim()).filter(l => l !== '')
  return (lines.find(l => /error/i.test(l)) ?? lines[0] ?? 'no output').slice(0, 200)
}
