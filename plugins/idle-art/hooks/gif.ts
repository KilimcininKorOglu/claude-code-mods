/** One composed frame of a GIF: RGBA pixels of the picture as it is read, and how long it shows. */
export type GifFrame = { rgba: Uint8Array; delayMs: number }

/** A picture's size in pixels. */
export type Size = { width: number; height: number }

/** The frame control a Graphic Control Extension sets for the next image. */
type Control = { delayMs: number; transparent: number; disposal: number }

/** A delay of 0 or 10 ms is played by browsers as 100 ms; so is it here. */
const MIN_DELAY_MS = 20
const DEFAULT_DELAY_MS = 100
/** Stop decoding past this many frames; the store could not hold more anyway. */
const MAX_FRAMES = 500
/** The largest single image, in pixels: a few bytes of a broken or hostile file can claim 65,535 by 65,535. */
const MAX_PIXELS = 50_000_000
/** How many LZW codes are read between two pauses, about a quarter of a second of work. */
const PAUSE_CODES = 500_000

/** The bytes of a base64 text, line breaks allowed, as `$.fs.read(path, { as: 'bytes' })` and `base64` hand them. */
export function bytesOf(base64: string): Uint8Array {
  return (Uint8Array as unknown as { fromBase64: (text: string) => Uint8Array }).fromBase64(base64)
}

class Reader {
  pos = 0
  readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
  isAtEnd(): boolean {
    return this.pos >= this.bytes.length
  }
  byte(): number {
    const b = this.bytes[this.pos]
    if (b === undefined) throw new Error('the GIF ends early')
    this.pos += 1
    return b
  }
  u16(): number {
    return this.byte() | (this.byte() << 8)
  }
  take(n: number): Uint8Array {
    if (this.pos + n > this.bytes.length) throw new Error('the GIF ends early')
    const out = this.bytes.subarray(this.pos, this.pos + n)
    this.pos += n
    return out
  }
  /** The data sub-blocks up to their zero terminator, joined. */
  blocks(): Uint8Array {
    const from = this.pos
    let total = 0
    for (let n = this.byte(); n !== 0; n = this.byte()) {
      this.pos += n
      total += n
    }
    const out = new Uint8Array(total)
    for (let at = 0, p = from; at < total; ) {
      const n = this.bytes[p] as number
      out.set(this.bytes.subarray(p + 1, p + 1 + n), at)
      at += n
      p += n + 1
    }
    return out
  }
}

/** A color table as one 32-bit RGBA value for each index, black where the table ends early. */
function colorTable(r: Reader, packed: number): Uint32Array {
  const n = 1 << ((packed & 7) + 1)
  const rgb = r.take(3 * n)
  const out = new Uint32Array(256).fill(0xff000000)
  for (let i = 0; i < n; i++) out[i] = ((rgb[i * 3] as number) | ((rgb[i * 3 + 1] as number) << 8) | ((rgb[i * 3 + 2] as number) << 16) | 0xff000000) >>> 0
  return out
}

/**
 * The LZW string table. Every string already stands in the output, so a code is where its string was written
 * and how long it is, and writing it again is one copy instead of a walk through its prefixes.
 */
class Strings {
  private readonly at = new Uint32Array(4096)
  private readonly len = new Uint32Array(4096)
  private readonly out: Uint8Array
  readonly clear: number
  private readonly minCodeSize: number
  /** The code the next new string takes, and the bits a code has now. */
  private next = 0
  size = 0
  /** Where the string of the code before was written, and its length; 0 right after a clear. */
  private prevAt = 0
  private prevLen = 0
  /** How much of the output is written. */
  o = 0
  constructor(minCodeSize: number, out: Uint8Array) {
    this.minCodeSize = minCodeSize
    this.clear = 1 << minCodeSize
    this.out = out
    this.reset()
  }
  reset(): void {
    this.size = this.minCodeSize + 1
    this.next = this.clear + 2
    this.prevLen = 0
  }
  /** Writes the string of `code`, and adds the string before it plus this one's first index to the table. */
  write(code: number): void {
    const at = this.o
    const len = code < this.clear ? this.one(code) : this.again(code)
    if (this.prevLen > 0 && this.next < 4096) this.add()
    this.prevAt = at
    this.prevLen = len
  }
  private one(code: number): number {
    this.out[this.o++] = code
    return 1
  }
  private again(code: number): number {
    if (code > this.next || this.prevLen === 0) throw new Error('the GIF image data is broken')
    const isNew = code === this.next
    const from = isNew ? this.prevAt : (this.at[code] as number)
    const len = isNew ? this.prevLen : (this.len[code] as number)
    this.out.copyWithin(this.o, from, Math.min(from + len, from + this.out.length - this.o))
    this.o += len
    // The code being defined is the string before it plus that string's own first index.
    if (isNew) this.out[this.o++] = this.out[from] as number
    return isNew ? len + 1 : len
  }
  private add(): void {
    this.at[this.next] = this.prevAt
    this.len[this.next] = this.prevLen + 1
    this.next += 1
    if (this.next === 1 << this.size && this.size < 12) this.size += 1
  }
}

/**
 * The LZW-coded pixel indices of one image, `count` of them; a short stream leaves the rest 0. It pauses on the
 * codes read, not on the pixels written, because a stream of clear codes alone writes none.
 */
function* lzwDecode(data: Uint8Array, minCodeSize: number, count: number): Generator<undefined, Uint8Array> {
  if (minCodeSize < 2 || minCodeSize > 8) throw new Error('the GIF image data is broken')
  const out = new Uint8Array(count)
  const strings = new Strings(minCodeSize, out)
  const clear = strings.clear
  let acc = 0
  let bits = 0
  let pos = 0
  for (let codes = 1; strings.o < count; codes++) {
    if (codes % PAUSE_CODES === 0) yield
    const size = strings.size
    for (; bits < size; bits += 8) {
      if (pos >= data.length) return out
      acc |= (data[pos++] as number) << bits
    }
    const code = acc & ((1 << size) - 1)
    acc >>>= size
    bits -= size
    if (code === clear) strings.reset()
    else if (code === clear + 1) return out
    else strings.write(code)
  }
  return out
}

/** Where each row of an interlaced image stands in its data: every 8th from 0, every 8th from 4, every 4th from 2, every 2nd from 1. */
function interlacedRows(h: number): Uint32Array {
  const at = new Uint32Array(h)
  let i = 0
  for (const [start, stepBy] of [[0, 8], [4, 8], [2, 4], [1, 2]] as const) for (let y = start; y < h; y += stepBy) at[y] = i++
  return at
}

function readControl(r: Reader): Control {
  const block = r.blocks()
  const packed = block[0] ?? 0
  const delay = ((block[1] ?? 0) | ((block[2] ?? 0) << 8)) * 10
  return { disposal: (packed >> 2) & 7, transparent: packed & 1 ? (block[3] ?? 0) : -1, delayMs: delay < MIN_DELAY_MS ? DEFAULT_DELAY_MS : delay }
}

/** The picture as it is composed: only the screen's columns `xs` and rows `ys` are kept. */
type Screen = { xs: Uint32Array; ys: Uint32Array; canvas: Uint32Array; global: Uint32Array | null }

/** `n` positions spread evenly over `size` pixels, each in the middle of its share; every pixel when `n` is not smaller. */
function spread(size: number, n: number): Uint32Array {
  return n >= size ? Uint32Array.from({ length: size }, (_, i) => i) : Uint32Array.from({ length: n }, (_, i) => Math.floor(((i + 0.5) * size) / n))
}

/** An image's place on the screen. */
type Rect = { x: number; y: number; w: number; h: number }

function readRect(r: Reader): Rect {
  const rect = { x: r.u16(), y: r.u16(), w: r.u16(), h: r.u16() }
  if (rect.w * rect.h > MAX_PIXELS) throw new Error(`a GIF image of ${rect.w}x${rect.h} pixels is too large`)
  return rect
}

/** The first and the one-past-last of the kept positions that fall in `from` to `from + n`. */
function within(kept: Uint32Array, from: number, n: number): [number, number] {
  const first = kept.findIndex(v => v >= from)
  if (first === -1) return [0, 0]
  const end = kept.findIndex(v => v >= from + n)
  return [first, end === -1 ? kept.length : end]
}

/** Draws one image onto the canvas and answers the frame the screen then shows. */
function* drawImage(r: Reader, s: Screen, ctl: Control): Generator<undefined, GifFrame> {
  const rect = readRect(r)
  const packed = r.byte()
  const table = packed & 0x80 ? colorTable(r, packed) : s.global
  if (table === null) throw new Error('a GIF image has no color table')
  const minCodeSize = r.byte()
  const indices = yield* lzwDecode(r.blocks(), minCodeSize, rect.w * rect.h)
  const saved = ctl.disposal === 3 ? s.canvas.slice() : null
  const rows = packed & 0x40 ? interlacedRows(rect.h) : null
  const [top, bottom] = within(s.ys, rect.y, rect.h)
  const cols = within(s.xs, rect.x, rect.w)
  for (let i = top; i < bottom; i++) {
    const y = (s.ys[i] as number) - rect.y
    paintRow(s, table, indices, (rows === null ? y : (rows[y] as number)) * rect.w - rect.x, i * s.xs.length, cols, ctl.transparent)
  }
  const frame = { rgba: new Uint8Array(s.canvas.slice().buffer), delayMs: ctl.delayMs }
  if (ctl.disposal === 2) for (let i = top; i < bottom; i++) s.canvas.fill(0, i * s.xs.length + cols[0], i * s.xs.length + cols[1])
  if (saved !== null) s.canvas = saved
  return frame
}

/** Draws one row's kept columns: `from` is where screen column 0 of the row stands in the image's data. */
function paintRow(s: Screen, table: Uint32Array, indices: Uint8Array, from: number, to: number, cols: [number, number], transparent: number): void {
  const { xs, canvas } = s
  const end = cols[1]
  for (let c = cols[0]; c < end; c++) {
    const index = indices[from + (xs[c] as number)] as number
    if (index !== transparent) canvas[to + c] = table[index] as number
  }
}

/** The signature, the logical screen and the global color table. */
function readScreen(r: Reader, keptOf: (size: Size) => Size): Screen {
  const sig = String.fromCharCode(...r.take(6))
  if (sig !== 'GIF87a' && sig !== 'GIF89a') throw new Error('the file is not a GIF')
  const size = { width: r.u16(), height: r.u16() }
  const packed = r.byte()
  r.take(2)
  if (size.width === 0 || size.height === 0) throw new Error('the GIF has no size')
  const kept = keptOf(size)
  const xs = spread(size.width, kept.width)
  const ys = spread(size.height, kept.height)
  return { xs, ys, canvas: new Uint32Array(xs.length * ys.length), global: packed & 0x80 ? colorTable(r, packed) : null }
}

/**
 * Decodes a GIF87a or GIF89a file one composed frame at a time, so no more than one frame's pixels are held at
 * once; it also yields nothing now and then within a large frame, so the caller can pause there too. `keptOf`
 * answers how many of the screen's columns and rows a frame keeps, spread evenly; the rest are never composed.
 * Throws with a reason on a file it cannot read.
 */
export function* gifFrames(bytes: Uint8Array, keptOf: (size: Size) => Size): Generator<(GifFrame & Size) | undefined> {
  const r = new Reader(bytes)
  const s = readScreen(r, keptOf)
  let count = 0
  let ctl: Control = { delayMs: DEFAULT_DELAY_MS, transparent: -1, disposal: 0 }
  // A file that ends after a whole image lacks only its trailer; ImageMagick and ffmpeg read it too.
  while (count < MAX_FRAMES && !(count > 0 && r.isAtEnd())) {
    const kind = r.byte()
    if (kind === 0x3b) break
    if (kind === 0x2c) {
      yield { ...(yield* drawImage(r, s, ctl)), width: s.xs.length, height: s.ys.length }
      count += 1
      ctl = { delayMs: DEFAULT_DELAY_MS, transparent: -1, disposal: 0 }
    } else if (kind === 0x21) ctl = readExtension(r, ctl)
    else throw new Error(`the GIF holds an unknown block 0x${kind.toString(16)}`)
  }
  if (count === 0) throw new Error('the GIF has no image')
}

function readExtension(r: Reader, ctl: Control): Control {
  const label = r.byte()
  if (label === 0xf9) return readControl(r)
  r.blocks()
  return ctl
}
