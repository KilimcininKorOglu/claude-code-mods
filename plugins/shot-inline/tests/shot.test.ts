import { describe, expect, test, tier } from 'claude-code/testing'

import { absolute, allBytes, base64, blockCells, cells, CLEAR, commandDir, commandImagePaths, copyName, halfBlocks, headBytes, isCut, isPictureCall, pixelsOf, pngSize, quadrant, readBmp, screenshotPath, splitCell } from '../hooks/shot'

tier('user')

const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]

/** The head of a PNG: signature, IHDR length and type, width, height. */
const pngHead = (width: number, height: number): string =>
  btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), ...[...'IHDR'].map(c => c.charCodeAt(0)), ...u32(width), ...u32(height), 8, 6, 0, 0, 0))

const u32le = (b: Uint8Array, at: number, n: number): void => { b[at] = n & 0xff; b[at + 1] = (n >> 8) & 0xff; b[at + 2] = (n >> 16) & 0xff; b[at + 3] = (n >> 24) & 0xff }

/** A 24-bit bottom-up BMP, as `sips -s format bmp` writes one but for its 32-bit pixels. */
function bmp24(width: number, height: number, color: (x: number, y: number) => [number, number, number]): Uint8Array {
  const stride = Math.ceil((width * 3) / 4) * 4
  const b = new Uint8Array(54 + stride * height)
  b[0] = 0x42
  b[1] = 0x4d
  u32le(b, 2, b.length)
  u32le(b, 10, 54)
  u32le(b, 14, 40)
  u32le(b, 18, width)
  u32le(b, 22, height)
  b[26] = 1
  b[28] = 24
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, bl] = color(x, y)
      const at = 54 + (height - 1 - y) * stride + x * 3
      b[at] = bl
      b[at + 1] = g
      b[at + 2] = r
    }
  }
  return b
}

describe('shot', () => {
  test('finds the file a screenshot result links to', async () => {
    expect(screenshotPath('### Result\n- [Screenshot of viewport](.playwright-mcp/shot-probe.png)\n### Ran Playwright code')).toBe('.playwright-mcp/shot-probe.png')
    expect(screenshotPath('### Result\n- [Snapshot](.playwright-mcp/page.yml)')).toBe(undefined)
  })

  test('finds the image paths a command names, the last first', async () => {
    expect(commandImagePaths('sips -s format png in.jpg --out "out dir/x.png" && open ./shots/a.PNG')).toEqual(['./shots/a.PNG', 'out dir/x.png', 'in.jpg'])
    expect(commandImagePaths('convert a.png b.png; echo a.png')).toEqual(['a.png', 'b.png'])
    expect(commandImagePaths('ls *.txt')).toEqual([])
  })

  test('tells a Read or Bash call that named a picture', async () => {
    expect(isPictureCall('Read', { file_path: '/r/a.PNG' })).toBe(true)
    expect(isPictureCall('Bash', { command: 'shot a.png' })).toBe(true)
    for (const [tool, input] of [['Read', { file_path: '/r/a.ts' }], ['Read', undefined], ['Read', { file_path: 3 }], ['Bash', { command: 'ls' }], ['Bash', null], ['Write', { file_path: '/r/a.png' }]] as const) {
      expect(isPictureCall(tool, input), tool).toBe(false)
    }
  })

  test('takes the directory a command works in from the cd at its start', async () => {
    expect(commandDir('cd docs/img && magick a.png b.png', '/r')).toBe('/r/docs/img')
    expect(commandDir('cd "/out dir"; shot x.png', '/r')).toBe('/out dir')
    expect(commandDir("cd 'a b'\nshot x.png", '/r')).toBe('/r/a b')
    expect(commandDir('shot x.png && cd docs', '/r')).toBe('/r')
  })

  test('reads a PNG size from its IHDR', async () => {
    expect(headBytes(btoa('abc'), 3)).toEqual([97, 98, 99])
    expect(pngSize(pngHead(1200, 1047))).toEqual({ width: 1200, height: 1047 })
    expect(pngSize(btoa('GIF89a not a png at all.....'))).toBe(undefined)
  })

  test('keeps the picture shape inside 80 columns and 24 rows', async () => {
    expect(cells({ width: 1200, height: 1047 }, 80)).toEqual({ columns: 55, rows: 24 })
    expect(cells({ width: 1600, height: 400 }, 80)).toEqual({ columns: 80, rows: 10 })
    expect(cells({ width: 40, height: 40 }, 80)).toEqual({ columns: 5, rows: 3 })
  })

  test('resolves a relative path and names a copy by its call, inside its directory', async () => {
    expect(absolute('./a.png', '/r/')).toBe('/r/a.png')
    expect(absolute('/abs/a.png', '/r')).toBe('/abs/a.png')
    expect(copyName('toolu_01Ab-c')).toBe('toolu_01Ab-c.png')
    expect(copyName('../../x/y')).not.toContain('/')
  })

  test('names the terminals that draw a picture themselves', async () => {
    const other = { term: 'xterm-256color', program: '', version: '', ssh: '' }
    expect(pixelsOf({ ...other, term: 'xterm-kitty' })).toBe('file')
    expect(pixelsOf({ ...other, term: 'xterm-ghostty' })).toBe('file')
    expect(pixelsOf({ ...other, term: 'xterm-kitty', ssh: '192.0.2.1 5000 192.0.2.2 22' })).toBe('bytes')
    for (const version of ['3.5.0', '3.7.10', '4.0']) expect(pixelsOf({ ...other, program: 'iTerm.app', version }), version).toBe('fullscreen')
    for (const version of ['3.4.20', '2.9', '', 'x']) expect(pixelsOf({ ...other, program: 'iTerm.app', version }), version).toBe('none')
    for (const term of ['xterm-256color', 'tmux-256color', 'screen', '']) expect(pixelsOf({ ...other, term, program: 'vscode', version: '1.107.0' }), term).toBe('none')
  })

  test('tells a cut dispatch from a time limit', async () => {
    expect(isCut('shot-inline: $.process.run(sips) aborted')).toBe(true)
    expect(isCut('shot-inline: $.process.run(sips) aborted: still running after 20000ms')).toBe(false)
    expect(isCut('sips failed: /tmp/aborted.png')).toBe(false)
  })

  test('reads a BMP header and reads a pixel from its rows', async () => {
    const bmp = readBmp(bmp24(2, 2, (x, y) => [x * 100, y * 100, 7]))
    expect({ ...bmp, bytes: undefined }).toEqual({ width: 2, height: 2, offset: 54, topDown: false, step: 3, stride: 8, bytes: undefined })
    expect(readBmp(new Uint8Array([0x89, 0x50]))).toBe(undefined)
  })

  test('packs a picture into half-block cells, each cell two pixels of one column', async () => {
    const grid = halfBlocks(readBmp(bmp24(2, 2, (x, y) => [x * 100, y * 100, 7])) ?? { width: 0, height: 0, offset: 0, topDown: true, step: 3, stride: 0, bytes: new Uint8Array() }, 2, 1)
    const words = new Uint32Array(allBytes(grid).slice().buffer)
    expect([...words]).toEqual([0x2580, 0x000007, 0x006407, 0x2580, 0x640007, 0x646407])
  })

  test('splits a cell at the channel that spreads widest, the brighter side lit', async () => {
    // Red spreads 0..200, blue barely: the two red pixels are the glyph.
    expect(splitCell([0x000010, 0xc80012, 0x000011, 0xc80013])).toEqual({ mask: 0b1010, fg: 0xc80013, bg: 0x000011 })
    expect(splitCell([0x333333, 0x333333, 0x333333, 0x333333])).toEqual({ mask: 0, fg: 0x333333, bg: 0x333333 })
  })

  test('a transparent pixel shows the terminal\'s background, not black', async () => {
    // One column: a transparent pixel above a black one, 32 bits a pixel, top row first.
    const bmp = { width: 1, height: 2, offset: 0, topDown: true, step: 4, stride: 4, bytes: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 255) }
    const words = (grid: string) => [...new Uint32Array(allBytes(grid).slice().buffer)]
    expect(words(blockCells(bmp, 1, 1, 'half'))).toEqual([0x2584, 0x000000, CLEAR])
    expect(words(blockCells({ ...bmp, height: 1 }, 1, 1, 'half'))).toEqual([0x20, CLEAR, CLEAR])
    expect(splitCell([CLEAR, 0x102030, CLEAR, 0x102030])).toEqual({ mask: 0b1010, fg: 0x102030, bg: CLEAR })
    expect(splitCell([CLEAR, CLEAR, CLEAR, CLEAR])).toEqual({ mask: 0, fg: CLEAR, bg: CLEAR })
  })

  test('names the quadrant character of each mask', async () => {
    expect([0, 1, 6, 10, 15].map(m => String.fromCodePoint(quadrant(m)))).toEqual([' ', '▘', '▞', '▐', '█'])
  })

  test('packs a picture into quadrant cells of two by two pixels', async () => {
    // Left column dark, right column bright: every cell is a right half block.
    const bmp = readBmp(bmp24(4, 2, x => (x % 2 === 0 ? [0, 0, 0] : [200, 200, 200])))
    if (bmp === undefined) throw new Error('no bmp')
    const bytes = allBytes(blockCells(bmp, 2, 1, 'quadrant'))
    expect([...new Uint32Array(bytes.buffer, bytes.byteOffset, 6)]).toEqual([0x2590, 0xc8c8c8, 0, 0x2590, 0xc8c8c8, 0])
  })

  test('writes and reads standard padded base64', async () => {
    for (const text of ['a', 'ab', 'abc', 'abcd', '']) {
      const bytes = Uint8Array.from([...text].map(c => c.charCodeAt(0)))
      expect(base64(bytes), text).toBe(btoa(text))
      expect([...allBytes(btoa(text))], text).toEqual([...bytes])
    }
  })
})
