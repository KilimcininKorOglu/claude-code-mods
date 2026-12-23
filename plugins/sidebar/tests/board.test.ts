import { describe, expect, test, tier } from 'claude-code/testing'
import type { SidebarSection } from '../types/index.d'

import { appendLog, plainLine, isLiveInLog, liveIdsOf, type LiveCache, type LogDir, type LogFs, clearLineOf, cut, dayOf, DIVIDER_ID, dividerText, drawn, dropConsumers, dropTurn, headText, offConsumers, wrapped, MAX_WRAP_ROWS, isLogOf, logFileAt, logKept, logLineOf, logName, projectOf, readLive, readLog, tailText, MAX_BOARD_LINES, MAX_BUTTONS, MAX_SECTION_LINES, MAX_STREAM, MAX_STREAM_PER_CONSUMER, ordered, pushed, readSection, scrolledTo, snapshotText, SNAPSHOT_COLUMNS, EMPTY_TEXT, stamp, type Board, type Kept } from '../hooks/board'
import { createSidebar, emptyState, standDown, type State } from '../hooks/register'

tier('user')

/** One fixed local time, so the stamp of a stream entry is the same on every run of this file. */
const AT = new Date(2026, 8, 21, 14, 32, 7).getTime()

const section = (over: Partial<SidebarSection> = {}): SidebarSection => ({
  consumer: 'edit-loop',
  key: 'note',
  title: 'the 5th edit',
  lines: [{ text: 'src/app.ts: 5 edits' }],
  until: 'turn',
  ...over,
})

function kept(input: SidebarSection): Kept {
  const r = readSection(input)
  if (typeof r === 'string') throw new Error(r)
  return r
}

function boardOf(...sections: SidebarSection[]): Board {
  const board: Board = new Map()
  for (const s of sections) {
    const one = kept(s)
    board.set(one.id, one)
  }
  return board
}

/** A log directory in memory. A write puts half of the text there first, as a real file may be seen half written. */
function memoryFs(files: Map<string, string>): LogFs {
  return {
    exists: async path => files.has(path),
    read: async path => files.get(path) ?? '',
    claim: async path => {
      if (files.has(path)) return false
      files.set(path, '')
      return true
    },
    write: async (path, text) => {
      files.set(path, text.slice(0, text.length / 2))
      await Promise.resolve()
      files.set(path, text)
    },
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? '')
      files.delete(from)
    },
    remove: async path => { files.delete(path) },
    wait: () => Promise.resolve(),
  }
}

describe('readSection', () => {
  test('reads a section and keeps its defaults', () => {
    expect(kept(section())).toEqual({
      id: 'edit-loop:note', consumer: 'edit-loop', key: 'note', title: 'the 5th edit',
      lines: [{ text: 'src/app.ts: 5 edits' }], buttons: [], until: 'turn', order: 100, more: 0,
    })
  })

  test('names a consumer, a key and a title of another shape', () => {
    expect(readSection(section({ consumer: 'a mod' }))).toContain('consumer must be')
    expect(readSection(section({ key: '' }))).toContain('key must be')
    expect(readSection(section({ title: '  ' }))).toContain('title must be')
  })

  test('drops a line, a button and a field of another shape, and folds a multi-line text', () => {
    const r = kept(section({
      lines: [{ text: 'one\ntwo' }, { text: 'tone', kind: 'ok' }, { kind: 'warn' } as never, 'plain' as never],
      buttons: [{ label: 'stop', command: 'bg-tasks', args: 'stop 1' }, { label: '', command: 'x' }, { label: 'no command', command: 'a b' } as never],
      order: Number.NaN,
      until: 'forever' as never,
    }))
    expect(r.lines).toEqual([{ text: 'one two' }, { text: 'tone', kind: 'ok' }, { text: 'plain' }])
    expect(kept(section({ lines: [{ text: 'bad', kind: 'error' }] })).lines).toEqual([{ text: 'bad', kind: 'error' }])
    expect(r.buttons).toEqual([{ label: 'stop', command: 'bg-tasks', args: 'stop 1' }])
    expect(r.order).toBe(100)
    expect(r.until).toBe('session')
  })

  test('no control character or escape sequence of a mod reaches the pane, which draws nothing at all for one', () => {
    for (const bad of ['\u001b[31mred\u001b[0m', '\u001b]0;title\u0007', '\u0000', '\u0007', '\u007f', '\u009b']) {
      const r = kept(section({
        title: `t${bad}t`,
        lines: [{ text: `a${bad}b` }, { text: '', parts: [{ text: `a${bad}b` }] }, { text: 'x', button: { label: `s${bad}s`, command: 'x' } }],
        buttons: [{ label: `u${bad}u`, command: 'x' }],
      }))
      expect(JSON.stringify([r.title, r.lines.map(l => [l.text, l.parts, l.button?.label]), r.buttons])).not.toMatch(/\\u00|\p{Cc}/u)
    }
    expect(kept(section({ lines: [{ text: 'a \u001b[31mred\u001b[0m word' }] })).lines).toEqual([{ text: 'a red word' }])
  })

  test('a text far longer than any pane is not kept whole', () => {
    expect(kept(section({ lines: [{ text: 'x'.repeat(5_000_000) }] })).lines[0]?.text.length).toBeLessThan(100_000)
  })

  test('cuts the lines and the buttons to the limits and counts what it left out', () => {
    const r = kept(section({
      lines: Array.from({ length: MAX_SECTION_LINES + 7 }, (_, i) => ({ text: `line ${i}` })),
      buttons: Array.from({ length: MAX_BUTTONS + 3 }, (_, i) => ({ label: `b${i}`, command: 'bg-tasks' })),
    }))
    expect(r.lines).toHaveLength(MAX_SECTION_LINES)
    expect(r.buttons).toHaveLength(MAX_BUTTONS)
    expect(r.more).toBe(7)
  })
})

describe('board', () => {
  test('orders by order, then by consumer and key', () => {
    const board = boardOf(
      section({ consumer: 'z-mod', key: 'a' }),
      section({ consumer: 'a-mod', key: 'b', order: 10 }),
      section({ consumer: 'a-mod', key: 'a' }),
    )
    expect(ordered(board).map(s => s.id)).toEqual(['a-mod:b', 'a-mod:a', 'z-mod:a'])
  })

  test("the session's sections stand above the turn's, whatever their order", () => {
    const board = boardOf(
      section({ consumer: 'a-mod', key: 'a', order: 1 }),
      section({ consumer: 'z-mod', key: 'b', order: 900, until: 'session' }),
      section({ consumer: 'm-mod', key: 'c', order: 500, until: 'session' }),
    )
    expect(ordered(board).map(s => s.id)).toEqual(['m-mod:c', 'z-mod:b', 'a-mod:a'])
  })

  test("drops the turn's sections and keeps the session's", () => {
    const board = boardOf(section({ key: 'a' }), section({ key: 'b', until: 'session' }))
    expect(dropTurn(board)).toBe(true)
    expect([...board.keys()]).toEqual(['edit-loop:b'])
    expect(dropTurn(board)).toBe(false)
  })

  test('the sections of a plugin turned off go; a folder copy, an enabled plugin and a name the settings lack stay', () => {
    const board = boardOf(
      section({ consumer: 'memory-save', key: 'state', until: 'session' }),
      section({ consumer: 'memory-save', key: 'note' }),
      section({ consumer: 'cache-warm', key: 'state', until: 'session' }),
      section({ consumer: 'env-sync', key: 'note', until: 'session' }),
      section({ consumer: 'other-mod', key: 'state', until: 'session' }),
      section({ consumer: 'twin', key: 'state', until: 'session' }),
    )
    const enabled = {
      'memory-save@kilimcininkoroglu-mods': false,
      // Disabled, but its checkout is loaded with --plugin-dir and lists its own command.
      'cache-warm@kilimcininkoroglu-mods': false,
      'env-sync@kilimcininkoroglu-mods': true,
      // One marketplace's copy is off, the other's is on.
      'twin@a': false,
      'twin@b': true,
    }
    const commands = ['cache-warm', 'env-sync@kilimcininkoroglu-mods']
    const off = offConsumers(board, enabled, commands)
    expect([...off]).toEqual(['memory-save'])
    expect(dropConsumers(board, off)).toBe(true)
    expect([...board.keys()]).toEqual(['cache-warm:state', 'env-sync:note', 'other-mod:state', 'twin:state'])
    expect(dropConsumers(board, offConsumers(board, enabled, commands))).toBe(false)
    // Once the folder copy is gone too, its sections go.
    expect([...offConsumers(board, enabled, [])]).toEqual(['cache-warm'])
    expect(offConsumers(board, undefined, [])).toEqual(new Set())
  })

  test('the section of a plugin uninstalled in this session goes; one whose name never had a command stays', () => {
    const board = boardOf(section({ consumer: 'gone-mod', until: 'session' }), section({ consumer: 'not-a-plugin', until: 'session' }))
    const known = new Set<string>()
    expect(offConsumers(board, { 'gone-mod@a': true }, ['gone-mod@a'], known)).toEqual(new Set())
    expect(offConsumers(board, {}, [], known)).toEqual(new Set(['gone-mod']))
  })

  test('cuts a line to the width', () => {
    expect(cut('abcdefghij', 40)).toBe('abcdefghij')
    expect(cut('abcdefghij', 5)).toBe('abcdefg…')
    expect(cut('abcdefghij', 9)).toBe('abcdefgh…')
  })

  test('a cut counts the columns the screen draws and never splits a character', () => {
    // A flag is two code points, a family emoji five joined ones, and each draws two columns; `é` here is a letter
    // and a separate accent.
    expect(cut('abcdef🇹🇷xyz', 9)).toBe('abcdef🇹🇷…')
    expect(cut('abcdef🇹🇷xyz', 8)).toBe('abcdef…')
    expect(cut('abcdef👨‍👩‍👧xyz', 9)).toBe('abcdef👨‍👩‍👧…')
    expect(cut('漢字漢字漢', 8)).toBe('漢字漢…')
    expect(cut('abcdeféxyz', 8)).toBe('abcdefé…')
    // Nine columns fit a width of nine, however many code units they take.
    expect(cut('abcdef🇹🇷x', 9)).toBe('abcdef🇹🇷x')
    expect(cut('漢字漢字', 8)).toBe('漢字漢字')
  })

  test('a wrapped row breaks between characters, never inside one', () => {
    const family = '👨‍👩‍👧'
    expect(wrapped(`${'a'.repeat(18)}${family}${'b'.repeat(10)}`, 20)).toEqual([`${'a'.repeat(18)}${family}`, `  ${'b'.repeat(10)}`])
    expect(wrapped('漢'.repeat(19), 20)).toEqual(['漢'.repeat(10), `  ${'漢'.repeat(9)}`])
    const rows = wrapped(`${'a'.repeat(18)}🇹🇷${'b'.repeat(80)}`, 20)
    expect(rows[0]).toBe(`${'a'.repeat(18)}🇹🇷`)
    // No row holds half of a surrogate pair.
    for (const row of rows) expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(row)).toBe(false)
  })

  test('a coloured line wrapped on an emoji keeps the emoji whole in its own colour', () => {
    const family = '👨‍👩‍👧'
    const board = boardOf(section({ lines: [{ text: `${'a'.repeat(18)}${family}${'b'.repeat(10)}`, parts: [{ text: 'a'.repeat(18) }, { text: `${family}${'b'.repeat(10)}`, kind: 'error' }] }] }))
    const [one] = drawn(board, [], 20, MAX_BOARD_LINES)
    expect(one?.rows).toEqual([
      { text: `${'a'.repeat(18)}${family}`, parts: [{ text: 'a'.repeat(18) }, { text: family, tone: 'error' }] },
      { text: `  ${'b'.repeat(10)}`, parts: [{ text: '  ' }, { text: 'b'.repeat(10), tone: 'error' }] },
    ])
  })

  test('wraps a line at the width instead of cutting it', () => {
    expect(wrapped('short one', 40)).toEqual(['short one'])
    // The break takes the last space that fits, and every row after the first is indented.
    expect(wrapped('23 uncommitted file(s): includes/functions.php, index.php, lang/az.mo', 40)).toEqual([
      '23 uncommitted file(s):',
      '  includes/functions.php, index.php,',
      '  lang/az.mo',
    ])
    // A line longer than the rows it may take has its last row cut.
    const long = wrapped('word '.repeat(80), 20)
    expect(long).toHaveLength(MAX_WRAP_ROWS)
    expect(long.at(-1)?.endsWith('…')).toBe(true)
  })

  test('a wrapped line takes its rows from the section, and the rest are counted', () => {
    const board = boardOf(section({ lines: [{ text: 'a'.repeat(30) }, { text: 'b' }, { text: 'c' }] }))
    const [one] = drawn(board, [], 20, 4)
    expect(one?.rows).toEqual([{ text: 'aaaaaaaaaaaaaaaaaaaa' }, { text: '  aaaaaaaaaa' }, { text: '+2 more line(s)', tone: 'dim' }])
  })

  test('a line with parts draws each part in its own tone, and a part without one takes the line\'s', () => {
    const board = boardOf(section({ lines: [{ text: 'old text', kind: 'dim', parts: [{ text: 'model ' }, { text: 'opus-5-5', kind: 'error' }, { text: ' · thinking ' }, { text: 'high', kind: 'warn' }] }] }))
    const [one] = drawn(board, [], 80, MAX_BOARD_LINES)
    // The parts' texts joined are the line, so the stale `text` is not drawn.
    expect(one?.rows).toEqual([{
      text: 'model opus-5-5 · thinking high',
      tone: 'dim',
      parts: [{ text: 'model ', tone: 'dim' }, { text: 'opus-5-5', tone: 'error' }, { text: ' · thinking ', tone: 'dim' }, { text: 'high', tone: 'warn' }],
    }])
  })

  test('a wrapped line with parts keeps each part\'s tone across the break and on the cut mark', () => {
    const board = boardOf(section({ lines: [{ text: '', parts: [{ text: 'aaaa bbbb ' }, { text: 'cccc dddd', kind: 'ok' }] }] }))
    const [one] = drawn(board, [], 12, MAX_BOARD_LINES)
    expect(one?.rows).toEqual([
      { text: 'aaaa bbbb', parts: [{ text: 'aaaa bbbb' }] },
      { text: '  cccc dddd', parts: [{ text: '  ' }, { text: 'cccc dddd', tone: 'ok' }] },
    ])
    const cutOne = drawn(boardOf(section({ lines: [{ text: '', parts: [{ text: 'x' }, { text: 'y'.repeat(80), kind: 'error' }] }] })), [], 10, MAX_BOARD_LINES)[0]
    const last = cutOne?.rows.at(-1)
    expect(last?.text.endsWith('…')).toBe(true)
    expect(last?.parts?.at(-1)).toEqual({ text: `${'y'.repeat(7)}…`, tone: 'error' })
  })

  test('a snapshot is the pane as plain text: headings, indented rows, the divider and the buttons', () => {
    const board = boardOf(section({ lines: [{ text: 'ctx 29%', parts: [{ text: 'ctx ' }, { text: '29%', kind: 'ok' }] }], buttons: [{ label: 'fix', command: 'x' }] }))
    const text = snapshotText(drawn(board, [], SNAPSHOT_COLUMNS, MAX_BOARD_LINES))
    expect(text).toBe('edit-loop: the 5th edit\n  ctx 29%\n  [ fix ]')
    expect(snapshotText([])).toBe(EMPTY_TEXT)
  })

  test('an info part keeps its tone', () => {
    expect(kept(section({ lines: [{ text: '', parts: [{ text: 'gemini-3.8-flash', kind: 'info' }] }] })).lines)
      .toEqual([{ text: 'gemini-3.8-flash', parts: [{ text: 'gemini-3.8-flash', kind: 'info' }] }])
  })

  test('a part of another shape is dropped, and a line whose parts are all dropped draws its text', () => {
    expect(kept(section({ lines: [{ text: 'plain', parts: [{ text: '' }, { text: 3 } as unknown as { text: string }, { text: 'x', kind: 'pink' } as unknown as { text: string }] }] })).lines)
      .toEqual([{ text: 'x', parts: [{ text: 'x' }] }])
    expect(kept(section({ lines: [{ text: 'plain', parts: [{ text: '' }] }] })).lines).toEqual([{ text: 'plain' }])
  })

  test('draws the heading, the lines and the count of the lines left out', () => {
    const board = boardOf(section({ lines: Array.from({ length: MAX_SECTION_LINES + 2 }, () => ({ text: 'x' })) }))
    const [one] = drawn(board, [], 80, MAX_BOARD_LINES)
    expect(one?.head).toBe('edit-loop: the 5th edit')
    expect(one?.rows.at(-1)).toEqual({ text: '+2 more line(s)', tone: 'dim' })
  })

  test('keeps the whole pane under the board limit', () => {
    const many = Array.from({ length: 10 }, (_, i) => section({ key: `k${i}`, lines: Array.from({ length: MAX_SECTION_LINES }, () => ({ text: 'x' })) }))
    const rows = drawn(boardOf(...many), [], 80, MAX_BOARD_LINES).reduce((n, one) => n + 1 + one.rows.length + one.buttons.length + 1, -1)
    expect(rows).toBeLessThanOrEqual(MAX_BOARD_LINES)
  })
})

describe('stream', () => {
  const entry = (n: number, consumer = 'edit-loop'): Kept => kept(section({ consumer, key: `k${n}`, title: `t${n}`, until: 'stream' }))

  test('the stream draws under the standing sections, newest first, past a divider', () => {
    const board = boardOf(section({ consumer: 'cache-warm', key: 'window', until: 'session' }))
    const stream = [entry(3), entry(2), entry(1)]
    expect(drawn(board, stream, 20, MAX_BOARD_LINES).map(d => d.head)).toEqual([
      'cache-warm: the 5th…', '---------o----------', 'edit-loop: t3', 'edit-loop: t2', 'edit-loop: t1',
    ])
  })

  test('the divider spans the body with its o in the middle', () => {
    expect(dividerText(11)).toBe('-----o-----')
    expect(dividerText(12)).toBe('-----o------')
    expect(dividerText(20)).toHaveLength(20)
  })

  test('the divider draws only while standing sections and stream entries both draw', () => {
    const board = boardOf(section({ consumer: 'cache-warm', key: 'window', until: 'session' }))
    const ids = (d: ReturnType<typeof drawn>) => d.map(one => one.id)
    expect(ids(drawn(board, [], 80, MAX_BOARD_LINES))).not.toContain(DIVIDER_ID)
    expect(ids(drawn(new Map(), [entry(1)], 80, MAX_BOARD_LINES))).not.toContain(DIVIDER_ID)
    // The section takes two rows, the divider one and the entry two, with a blank row between each.
    expect(ids(drawn(board, [entry(1)], 80, 7))).toEqual(['cache-warm:window', DIVIDER_ID, 'edit-loop:k1'])
  })

  test('a scrolled stream leaves its newest entries out, the standing sections stay, and the divider counts what it left out', () => {
    const board = boardOf(section({ consumer: 'cache-warm', key: 'window', until: 'session' }))
    const stream = [entry(3), entry(2), entry(1)]
    expect(drawn(board, stream, 20, MAX_BOARD_LINES, 2).map(d => d.head)).toEqual(['cache-warm: the 5th…', '---- 2 newer ^ -----', 'edit-loop: t1'])
    // With no standing section the divider still draws, so the person sees the stream is scrolled.
    expect(drawn(new Map(), stream, 20, MAX_BOARD_LINES, 1).map(d => d.head)).toEqual(['---- 1 newer ^ -----', 'edit-loop: t2', 'edit-loop: t1'])
    // A skip past the end keeps the oldest entry in view.
    expect(drawn(new Map(), stream, 20, MAX_BOARD_LINES, 9).map(d => d.head)).toEqual(['---- 2 newer ^ -----', 'edit-loop: t1'])
  })

  test('a scrolled view draws every entry in order, also the ones the shared rows of the newest view held back', () => {
    // Seven rows shared by two mods: edit-loop's share holds t3 alone, so the newest view holds t2 back.
    const stream = [entry(3), entry(2), entry(1, 'env-sync')]
    const heads = (skip: number) => drawn(new Map(), stream, 80, 7, skip).filter(d => d.divider !== true).map(d => d.head)
    expect(heads(0)).toEqual(['edit-loop: t3', 'env-sync: t1'])
    expect(heads(1)).toEqual(['edit-loop: t2', 'env-sync: t1'])
  })

  test('a scroll moves by the entries it asks for, never above the newest nor past the oldest', () => {
    expect(scrolledTo(0, 1, 3)).toBe(1)
    expect(scrolledTo(1, -5, 3)).toBe(0)
    expect(scrolledTo(1, 5, 3)).toBe(2)
    expect(scrolledTo(0, 1, 0)).toBe(0)
  })

  test('the divider of a scrolled stream names how many newer entries are out of view', () => {
    expect(dividerText(20, 3)).toBe('---- 3 newer ^ -----')
    expect(dividerText(8, 120)).toBe(' 120 new')
  })

  test("the pane's rows cut the oldest entries off the end", () => {
    const stream = [entry(3), entry(2), entry(1)]
    // Each entry draws a heading and one line, with a blank row between two, so five rows take two entries.
    expect(drawn(new Map(), stream, 80, 5).map(d => d.head)).toEqual(['edit-loop: t3', 'edit-loop: t2'])
  })

  test('a consumer over its count drops its own oldest entry, never another mod one', () => {
    let stream: Kept[] = [entry(0, 'env-sync')]
    for (let i = 1; i <= MAX_STREAM_PER_CONSUMER + 10; i++) stream = pushed(stream, entry(i))
    expect(stream.filter(s => s.consumer === 'edit-loop')).toHaveLength(MAX_STREAM_PER_CONSUMER)
    expect(stream.filter(s => s.consumer === 'env-sync')).toHaveLength(1)
    expect(stream[0]?.title).toBe(`t${MAX_STREAM_PER_CONSUMER + 10}`)
  })

  test('the stream keeps at most MAX_STREAM entries, the newest', () => {
    let stream: Kept[] = []
    for (let c = 0; c < 6; c++) for (let i = 0; i < MAX_STREAM_PER_CONSUMER; i++) stream = pushed(stream, entry(i, `mod-${c}`))
    expect(stream).toHaveLength(MAX_STREAM)
    expect(stream[0]?.consumer).toBe('mod-5')
  })

  test('two consumers share the rows, so the older mod entry still draws', () => {
    const stream = [entry(6, 'sql-concat-watch'), entry(5, 'sql-concat-watch'), entry(4, 'sql-concat-watch'), entry(3, 'sql-concat-watch'), entry(2, 'sql-concat-watch'), entry(1, 'env-sync')]
    expect(drawn(new Map(), stream, 80, 11).map(d => d.head)).toEqual([
      'sql-concat-watch: t6', 'sql-concat-watch: t5', 'sql-concat-watch: t4', 'env-sync: t1',
    ])
  })

  test('one consumer writing alone takes the whole area', () => {
    const stream = [entry(6), entry(5), entry(4), entry(3), entry(2), entry(1)]
    expect(drawn(new Map(), stream, 80, 11).map(d => d.head)).toEqual(['edit-loop: t6', 'edit-loop: t5', 'edit-loop: t4', 'edit-loop: t3'])
  })
})

describe('the heading', () => {
  test('a stream entry carries the day and the time, a standing section none', () => {
    expect(stamp(AT)).toBe('21.09 14:32')
    expect(headText({ ...kept(section({ until: 'stream' })), at: AT })).toBe('edit-loop: the 5th edit (21.09 14:32)')
    expect(headText(kept(section()))).toBe('edit-loop: the 5th edit')
  })
})

describe('the log', () => {
  test('names the file of a project and a day', () => {
    expect(projectOf('/Users/u/Desktop/claude-code-mods/')).toBe('claude-code-mods')
    expect(projectOf('/')).toBe('project')
    expect(projectOf('/Users/u/my project!')).toBe('my-project-')
    expect(dayOf(AT)).toBe('2026-09-21')
    expect(logName('mods', AT)).toBe('mods-2026-09-21.log')
    // The file follows the day of the write, so a write after midnight lands in the new day's file.
    expect(logFileAt('/l', 'mods', AT)).toBe('/l/mods-2026-09-21.log')
    expect(logFileAt('/l', 'mods', AT + 24 * 3_600_000)).toBe('/l/mods-2026-09-22.log')
    expect(logFileAt('', 'mods', AT)).toBe('')
    expect(isLogOf('mods', 'mods-2026-09-21.log')).toBe(true)
    expect(isLogOf('mods', 'other-2026-09-21.log')).toBe(false)
    expect(isLogOf('mods', 'mods-2026-09-21.txt')).toBe(false)
  })

  test("a log of a project whose name starts with this one's and a dash is not this project's", () => {
    // Real neighbours on one machine: btk-sorgu beside btk-sorgu-go, magitrickle beside magitrickle-cli.
    expect(isLogOf('btk-sorgu', 'btk-sorgu-go-2026-09-21.log')).toBe(false)
    expect(isLogOf('mods', 'mods-2026-09-21-old.log')).toBe(false)
    expect(isLogOf('mods', 'mods-26-09-21.log')).toBe(false)
    expect(isLogOf('mods', 'mods-2026-09-21.log.bak')).toBe(false)
    // A name of the same length as this one's, so only the name itself tells them apart.
    expect(isLogOf('mods', 'mod2-2026-09-21.log')).toBe(false)
    expect(isLogOf('btk-sorgu-go', 'btk-sorgu-go-2026-09-21.log')).toBe(true)
  })

  test('reads back what it wrote and drops a line of another shape', () => {
    const one = { ...kept(section({ until: 'stream' })), at: AT }
    const text = [logLineOf(one), 'not json', '{"at":"soon"}', '{"at":1,"consumer":"a mod","key":"k","title":"t","lines":[]}'].join('\n')
    const read = readLog(text)
    expect(read).toHaveLength(1)
    expect(read[0]?.section.title).toBe('the 5th edit')
    expect(readLog('')).toEqual([])
  })

  test('a clear line takes down the entries of its key written before it, not those written after', () => {
    const at = (key: string, title: string) => logLineOf({ ...kept(section({ until: 'stream', key, title })), at: AT })
    const text = [at('a', 'red'), at('b', 'other'), clearLineOf('edit-loop', 'a', AT), at('a', 'green'), '{"at":1,"cleared":{"consumer":"a mod","key":"b"}}'].join('\n')
    expect(readLive(text).map(one => one.section.title)).toEqual(['other', 'green'])
    // The history reads every entry and skips the clear lines.
    expect(readLog(text).map(one => one.section.title)).toEqual(['red', 'other', 'green'])
  })

  test('keeps the newest lines of a day and tails the newest entries', () => {
    const lines = Array.from({ length: 502 }, (_, i) => `l${i}`)
    expect(logKept(lines, 'new')).toHaveLength(500)
    expect(logKept(lines, 'new').at(-1)).toBe('new')
    const one = { ...kept(section({ until: 'stream' })), at: AT }
    expect(tailText('/l.log', readLog(logLineOf(one)))).toBe('/l.log\n21.09 14:32 edit-loop: the 5th edit')
    expect(tailText('/l.log', [])).toBe('/l.log: no entry yet')
  })

  test("a full log gives up the busiest mod's oldest entry, never another mod's finding or a clear line", () => {
    const at = (consumer: string, title: string) => logLineOf({ ...kept(section({ until: 'stream', consumer, title })), at: AT })
    const finding = at('env-sync', 'missing variable')
    const clear = clearLineOf('dep-sentinel', 'note', AT)
    const day = [clear, finding, ...Array.from({ length: 498 }, (_, i) => at('sage-memory', `reminder ${i}`))]
    const after = logKept(day, at('sage-memory', 'reminder new'))
    expect(after).toHaveLength(500)
    expect(after.slice(0, 2)).toEqual([clear, finding])
    expect(readLog(after.join('\n')).map(one => one.section.title)).not.toContain('reminder 0')
    expect(readLog(after.at(-1) ?? '')[0]?.section.title).toBe('reminder new')
  })

  test('a write reads the file again, so the lines another session wrote stay', async () => {
    const files = new Map<string, string>()
    const disk = memoryFs(files)
    await appendLog(disk, '/l.log', 'first session')
    // Another session of the same project writes the file between two writes of this one.
    files.set('/l.log', `${files.get('/l.log')}second session\n`)
    await appendLog(disk, '/l.log', 'first session again')
    expect(files.get('/l.log')).toBe('first session\nsecond session\nfirst session again\n')
    // A file that is there and cannot be read is not written over.
    const locked: LogFs = { ...disk, read: async () => { throw new Error('EACCES') } }
    await expect(appendLog(locked, '/l.log', 'lost')).rejects.toThrow('EACCES')
    expect(files.get('/l.log')).toBe('first session\nsecond session\nfirst session again\n')
  })

  test('two windows that write at once both keep every line', async () => {
    const files = new Map([['/l.log', 'before\n']])
    const disk = memoryFs(files)
    const window = async (name: string) => { for (let i = 0; i < 20; i++) await appendLog(disk, '/l.log', `${name} ${i}`) }
    await Promise.all([window('a'), window('b')])
    const all = ['a', 'b'].flatMap(name => Array.from({ length: 20 }, (_, i) => `${name} ${i}`))
    expect(new Set(files.get('/l.log')?.trimEnd().split('\n'))).toEqual(new Set(['before', ...all]))
  })

  test('a window that reads during a write finds the whole log, and a write that fails leaves it as it was', async () => {
    const files = new Map([['/l.log', 'one\ntwo\n']])
    const disk = memoryFs(files)
    const seen = new Set<string>()
    let done = false
    const writing = appendLog(disk, '/l.log', 'three').finally(() => { done = true })
    while (!done) {
      seen.add(files.get('/l.log') ?? 'gone')
      await Promise.resolve()
    }
    await writing
    seen.add(files.get('/l.log') ?? 'gone')
    expect([...seen]).toEqual(['one\ntwo\n', 'one\ntwo\nthree\n'])
    await expect(appendLog({ ...disk, rename: async () => { throw new Error('EPERM') } }, '/l.log', 'four')).rejects.toThrow('EPERM')
    expect([...files]).toEqual([['/l.log', 'one\ntwo\nthree\n']])
  })

  test('a turn left behind by a window that died in it does not stop the writes for good', async () => {
    const files = new Map([['/l.log', 'one\n'], ['/l.log.tmp', 'on']])
    await appendLog(memoryFs(files), '/l.log', 'two')
    expect([...files]).toEqual([['/l.log', 'one\ntwo\n']])
  })
})

describe('$.sidebar', () => {
  const stateOf = (open: boolean): State => ({ ...emptyState(), open })
  /** A log that holds nothing up, for a test whose clears are of entries this window holds or of none at all. */
  const NOT_LIVE = async (): Promise<boolean> => false

  test('a new stream entry keeps a scrolled view on the entries the person reads, and the newest view takes it at the top', async () => {
    const state = stateOf(true)
    const sidebar = createSidebar(() => {}, async () => AT, async () => {}, state, NOT_LIVE)
    const write = (title: string) => sidebar.set(section({ key: title, title, until: 'stream' }))
    await write('a')
    await write('b')
    expect(state.skip).toBe(0)
    await write('c')
    expect(state.skip).toBe(0)
    state.skip = 1
    await write('d')
    expect(state.skip).toBe(2)
    expect(drawn(new Map(), state.stream, 80, MAX_BOARD_LINES, state.skip).filter(d => d.divider !== true).map(d => d.head.split(' (')[0])).toEqual(['edit-loop: b', 'edit-loop: a'])
  })

  /** The clock the engine hands the noun; a fixed time keeps a stream entry's stamp readable. */
  const NOW = async (): Promise<number> => AT

  /** The log the engine hands the noun; the lines land here instead of on disk. */
  const logged: string[] = []
  const LOG = async (line: string): Promise<void> => { logged.push(line) }

  test('keeps nothing while the sidebar is closed', async () => {
    const state = stateOf(false)
    let draws = 0
    const bar = createSidebar(() => { draws += 1 }, NOW, LOG, state, NOT_LIVE)
    expect(await bar.set(section())).toBe(false)
    expect(await bar.isOpen()).toBe(false)
    expect(state.board.size).toBe(0)
    expect(draws).toBe(0)
  })

  test('what no drawing showed goes to the transcript when the pane leaves the screen, and what one did does not', async () => {
    const state = stateOf(true)
    const bar = createSidebar(() => {}, NOW, LOG, state, NOT_LIVE)
    await bar.set(section({ key: 'seen', until: 'stream' }))
    // A drawing of the pane forgets what was new.
    state.undrawn.clear()
    await bar.set(section({ consumer: 'env-sync', key: 'a', title: 'missing variable', until: 'stream', lines: [{ text: 'PORT' }, { text: '  HOST' }] }))
    await bar.set(section({ consumer: 'bg-tasks', key: 'b', title: 'tasks', until: 'session', lines: [{ text: 'one running' }] }))
    await bar.set(section({ consumer: 'task-poke', key: 'c', title: 'task list', until: 'session' }))
    await bar.clear({ consumer: 'task-poke', key: 'c' })
    const told: string[] = []
    let later = (): void => undefined
    const ui = { log: (text: string) => { told.push(text) }, close: async () => undefined, open: async () => ({ isPlaced: false }) }
    standDown({ ui, clock: { after: (_: number, run: () => void) => { later = run } } } as never, state, true)
    // A redraw cuts the dispatch it stands down in, so nothing is written before the timer.
    expect(told).toEqual([])
    later()
    expect(told).toEqual(['bg-tasks: tasks · one running', 'env-sync: missing variable · PORT · HOST'])
    expect(await bar.isOpen()).toBe(false)
    expect(plainLine(kept(section({ lines: Array.from({ length: 50 }, () => ({ text: 'x'.repeat(5000) })) }))).length).toBeLessThan(1000)
    logged.length = 0
  })

  test('a waiting pane drops the section a mod tries to replace, so it never comes back out of date', async () => {
    const state = stateOf(true)
    const bar = createSidebar(() => {}, NOW, LOG, state, NOT_LIVE)
    await bar.set(section({ consumer: 'bg-tasks', key: 'tasks', until: 'session' }))
    await bar.set(section({ consumer: 'mod-doctor', key: 'updates', until: 'session' }))
    state.open = false
    expect(await bar.set(section({ consumer: 'bg-tasks', key: 'tasks', until: 'session', title: 'newer' }))).toBe(false)
    expect([...state.board.keys()]).toEqual(['mod-doctor:updates'])
  })

  test('writes, replaces and clears a section while it is open', async () => {
    const state = stateOf(true)
    let draws = 0
    const bar = createSidebar(() => { draws += 1 }, NOW, LOG, state, NOT_LIVE)
    expect(await bar.set(section())).toBe(true)
    expect(await bar.set(section({ title: 'again' }))).toBe(true)
    expect(state.board.size).toBe(1)
    expect(state.board.get('edit-loop:note')?.title).toBe('again')
    await bar.clear({ consumer: 'edit-loop', key: 'note' })
    await bar.clear({ consumer: 'edit-loop', key: 'gone' })
    expect(state.board.size).toBe(0)
    expect(draws).toBe(3)
  })

  test('a stream section adds an entry instead of replacing one, and clear drops every entry of that key', async () => {
    const state = stateOf(true)
    const bar = createSidebar(() => {}, NOW, LOG, state, NOT_LIVE)
    await bar.set(section({ until: 'stream' }))
    await bar.set(section({ until: 'stream', title: 'again' }))
    await bar.set(section({ until: 'stream', key: 'other' }))
    expect(state.stream.map(s => s.title)).toEqual(['the 5th edit', 'again', 'the 5th edit'])
    expect(state.board.size).toBe(0)
    await bar.clear({ consumer: 'edit-loop', key: 'note' })
    expect(state.stream.map(s => s.key)).toEqual(['other'])
    // Each stream entry also went to the log, with its own time, and the clear left one line after them.
    expect(logged).toHaveLength(4)
    expect(readLog(logged.join('\n'))[0]).toEqual({ at: AT, section: { consumer: 'edit-loop', key: 'note', title: 'the 5th edit', lines: [{ text: 'src/app.ts: 5 edits' }], until: 'stream' } })
    // The history keeps all three entries; what a next session takes back keeps only the one still up.
    expect(readLog(logged.join('\n'))).toHaveLength(3)
    expect(readLive(logged.join('\n')).map(one => one.section.key)).toEqual(['other'])
    // A clear that took no stream entry down writes nothing, so a standing section's clears stay out of the log.
    await bar.clear({ consumer: 'edit-loop', key: 'note' })
    expect(logged).toHaveLength(4)
    logged.length = 0
  })

  test('entries several mods write at once all reach the log', async () => {
    const files = new Map<string, string>([['/l.log', '']])
    const disk = memoryFs(files)
    const bar = createSidebar(() => {}, NOW, line => appendLog(disk, '/l.log', line), stateOf(true), NOT_LIVE)
    await Promise.all(Array.from({ length: 10 }, (_, i) => bar.set(section({ until: 'stream', key: `k${i}` }))))
    expect(readLog(files.get('/l.log') ?? '').map(one => one.section.key)).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'k9'])
  })

  test('a write that fails does not stop the ones after it', async () => {
    const lines: string[] = []
    const write = async (line: string): Promise<void> => {
      if (line.includes('"k0"')) throw new Error('ENOSPC')
      lines.push(line)
    }
    const bar = createSidebar(() => {}, NOW, write, stateOf(true), NOT_LIVE)
    await expect(bar.set(section({ until: 'stream', key: 'k0' }))).rejects.toThrow('ENOSPC')
    await bar.set(section({ until: 'stream', key: 'k1' }))
    expect(lines).toHaveLength(1)
  })

  test('a clear of a key this window holds nothing of writes its cleared line only while the log still holds that key up', async () => {
    const lines: string[] = []
    const asked: string[] = []
    let isLive = true
    const ask = async (id: string): Promise<boolean> => { asked.push(id); return isLive }
    const bar = createSidebar(() => {}, NOW, async line => { lines.push(line) }, stateOf(true), ask)
    // Another window wrote the entry, or this pane was closed when it came: the log still holds it up.
    await bar.clear({ consumer: 'commit-cadence', key: 'dirty-2' })
    expect(lines).toEqual([clearLineOf('commit-cadence', 'dirty-2', AT)])
    expect(asked).toEqual(['commit-cadence:dirty-2'])
    // A key the log holds nothing of up writes no line, so a clear at every measure leaves the file alone.
    isLive = false
    await bar.clear({ consumer: 'orphan-server', key: 'servers' })
    expect(lines).toHaveLength(1)
    expect(asked).toEqual(['commit-cadence:dirty-2', 'orphan-server:servers'])
  })

  test('a clear that takes entries of this window down writes its line without asking the log', async () => {
    const lines: string[] = []
    const asked: string[] = []
    const ask = async (id: string): Promise<boolean> => { asked.push(id); return false }
    const bar = createSidebar(() => {}, NOW, async line => { lines.push(line) }, stateOf(true), ask)
    await bar.set(section({ until: 'stream' }))
    await bar.clear({ consumer: 'edit-loop', key: 'note' })
    expect(lines.slice(1)).toEqual([clearLineOf('edit-loop', 'note', AT)])
    expect(asked).toEqual([])
  })

  test('a clear takes the section down and redraws before it asks the log, and a log that cannot answer writes no line', async () => {
    const lines: string[] = []
    let draws = 0
    const state = stateOf(true)
    const seen: { size: number; draws: number }[] = []
    const ask = async (): Promise<boolean> => {
      seen.push({ size: state.board.size, draws })
      throw new Error('EACCES')
    }
    const bar = createSidebar(() => { draws += 1 }, NOW, async line => { lines.push(line) }, state, ask)
    await bar.set(section({ until: 'session' }))
    const logged = lines.length
    const before = draws
    await bar.clear({ consumer: 'edit-loop', key: 'note' })
    expect(seen).toEqual([{ size: 0, draws: before + 1 }])
    expect(state.board.size).toBe(0)
    expect(lines).toHaveLength(logged)
  })

  test('refuses a section of another shape', async () => {
    const bar = createSidebar(() => {}, NOW, LOG, stateOf(true), NOT_LIVE)
    await expect(bar.set(section({ key: 'a key' }))).rejects.toThrow('key must be')
  })
})

describe('the question to the log', () => {
  const DIR = '/Users/u/.claude/sidebar'
  const D0 = new Date(2026, 8, 20, 10, 0).getTime()
  const D1 = new Date(2026, 8, 21, 10, 0).getTime()
  const D2 = new Date(2026, 8, 22, 10, 0).getTime()
  const ID = 'commit-cadence:dirty-2'
  const entry = (at: number): string => logLineOf({ ...kept(section({ consumer: 'commit-cadence', key: 'dirty-2', until: 'stream' })), at })
  const cleared = (at: number): string => clearLineOf('commit-cadence', 'dirty-2', at)

  type Disk = { files: Map<string, string>; reads: string[]; lists: number; fs: LogDir & LogFs }

  /** A log directory in memory that counts what the question reads. */
  function diskOf(seed: Record<string, string>): Disk {
    const files = new Map(Object.entries(seed).map(([name, text]) => [`${DIR}/${name}`, text]))
    const disk: Disk = { files, reads: [], lists: 0, fs: undefined as never }
    disk.fs = {
      list: async path => {
        disk.lists += 1
        return [...files.keys()].filter(f => f.startsWith(`${path}/`)).map(f => ({ name: f.slice(path.length + 1), kind: 'file' }))
      },
      exists: async path => path === DIR || files.has(path),
      read: async path => {
        disk.reads.push(path.slice(DIR.length + 1))
        const text = files.get(path)
        if (text === undefined) throw new Error('ENOENT')
        return text
      },
      claim: async () => true,
      write: async (path, text) => { files.set(path, text) },
      rename: async (from, to) => { files.set(to, files.get(from) ?? ''); files.delete(from) },
      remove: async path => { files.delete(path) },
      wait: () => Promise.resolve(),
    }
    return disk
  }

  const askOf = (disk: Disk, at: number, cache: { live?: LiveCache }, project = 'app') =>
    (id: string): Promise<boolean> => isLiveInLog({ fs: disk.fs, dir: DIR, project, at, cache }, id)

  test('an entry stays up until a later cleared line of its key, and an entry after that puts it up again', () => {
    expect(liveIdsOf([entry(D0), cleared(D0)].join('\n'), new Set()).has(ID)).toBe(false)
    expect(liveIdsOf([cleared(D0), entry(D0)].join('\n'), new Set()).has(ID)).toBe(true)
    expect(liveIdsOf([entry(D0), cleared(D0), entry(D0)].join('\n'), new Set()).has(ID)).toBe(true)
    // A cleared line takes down an entry the days before left up, and leaves the set it started from as it was.
    const before = new Set([ID])
    expect(liveIdsOf(cleared(D1), before).has(ID)).toBe(false)
    expect(before.has(ID)).toBe(true)
    expect(liveIdsOf('not json\n{"at":1}\n', new Set()).size).toBe(0)
  })

  test('an entry of a day before still holds its key up, and a cleared line of a later day takes it down', async () => {
    const disk = diskOf({ [logName('app', D0)]: `${entry(D0)}\n` })
    expect(await askOf(disk, D1, {})(ID)).toBe(true)
    disk.files.set(`${DIR}/${logName('app', D1)}`, `${cleared(D1)}\n`)
    expect(await askOf(disk, D2, {})(ID)).toBe(false)
  })

  test('the days before are read oldest first, whatever order the directory lists them in', async () => {
    // The map keeps insertion order, so the list gives the later day first.
    const disk = diskOf({ [logName('app', D1)]: `${cleared(D1)}\n`, [logName('app', D0)]: `${entry(D0)}\n` })
    expect(await askOf(disk, D2, {})(ID)).toBe(false)
  })

  test('the log of another project whose name starts with this one holds nothing up here', async () => {
    const disk = diskOf({ [logName('app-server', D0)]: `${entry(D0)}\n`, [logName('app-server', D1)]: `${entry(D1)}\n` })
    expect(await askOf(disk, D1, {})(ID)).toBe(false)
    expect(await askOf(disk, D1, {}, 'app-server')(ID)).toBe(true)
  })

  test("an entry of another directory of the same name holds nothing up here, and that directory's clear closes nothing here", async () => {
    const mine = logLineOf({ ...kept(section({ consumer: 'commit-cadence', key: 'dirty-2', until: 'stream' })), at: D0 }, '/a/app')
    const disk = diskOf({ [logName('app', D0)]: `${mine}\n`, [logName('app', D1)]: `${clearLineOf('commit-cadence', 'dirty-2', D1, '/b/app')}\n` })
    const cache: { live?: LiveCache } = {}
    const ask = (root: string) => isLiveInLog({ fs: disk.fs, dir: DIR, project: 'app', root, at: D1, cache }, ID)
    expect(await ask('/a/app')).toBe(true)
    expect(await ask('/b/app')).toBe(false)
    expect(await ask('/a/app')).toBe(true)
  })

  test('the days before are read once a day, and the file of the day at every question', async () => {
    const day0 = logName('app', D0)
    const day1 = logName('app', D1)
    const disk = diskOf({ [day0]: `${entry(D0)}\n`, [day1]: '' })
    const cache: { live?: LiveCache } = {}
    expect(await askOf(disk, D1, cache)(ID)).toBe(true)
    expect(await askOf(disk, D1 + 60_000, cache)(ID)).toBe(true)
    expect(disk.lists).toBe(1)
    expect(disk.reads).toEqual([day0, day1, day1])
    // Another window clears the key today: the next question reads it.
    disk.files.set(`${DIR}/${day1}`, `${cleared(D1)}\n`)
    expect(await askOf(disk, D1 + 120_000, cache)(ID)).toBe(false)
    // A new day reads the days before again, and finds the cleared line there.
    expect(await askOf(disk, D2, cache)(ID)).toBe(false)
    expect(disk.lists).toBe(2)
  })

  test('a day before that cannot be read keeps no cache, so the next question reads the days before again', async () => {
    const disk = diskOf({ [logName('app', D0)]: `${entry(D0)}\n` })
    const cache: { live?: LiveCache } = {}
    const read = disk.fs.read
    disk.fs.read = async () => { throw new Error('EACCES') }
    await expect(askOf(disk, D1, cache)(ID)).rejects.toThrow('EACCES')
    expect(cache.live).toBeUndefined()
    disk.fs.read = read
    expect(await askOf(disk, D1, cache)(ID)).toBe(true)
  })

  test('a window with no log directory, or a directory that is not there, holds nothing up and lists nothing', async () => {
    const disk = diskOf({ [logName('app', D0)]: `${entry(D0)}\n` })
    let calls = 0
    const counted: LogDir = {
      list: async path => { calls += 1; return disk.fs.list(path) },
      exists: async path => { calls += 1; return disk.fs.exists(path) },
      read: async path => { calls += 1; return disk.fs.read(path) },
    }
    expect(await isLiveInLog({ fs: counted, dir: '', project: 'app', at: D1, cache: {} }, ID)).toBe(false)
    expect(calls).toBe(0)
    const gone: LogDir = { ...disk.fs, exists: async () => false }
    expect(await isLiveInLog({ fs: gone, dir: DIR, project: 'app', at: D1, cache: {} }, ID)).toBe(false)
    expect(disk.lists).toBe(0)
  })

  test('a key cleared twice with the pane closed writes one cleared line, and the next pane open brings no entry of it back', async () => {
    const day1 = logName('app', D1)
    const disk = diskOf({ [day1]: `${entry(D1)}\n` })
    const state: State = { ...emptyState(), dir: DIR, project: 'app' }
    const log = (line: string): Promise<void> => appendLog(disk.fs, `${DIR}/${day1}`, line)
    const bar = createSidebar(() => {}, async () => D1, log, state, askOf(disk, D1, {}))
    await bar.clear({ consumer: 'commit-cadence', key: 'dirty-2' })
    await bar.clear({ consumer: 'commit-cadence', key: 'dirty-2' })
    const text = disk.files.get(`${DIR}/${day1}`) ?? ''
    expect(text.split('\n').filter(line => line.includes('"cleared"'))).toEqual([cleared(D1)])
    expect(readLive(text)).toEqual([])
  })
})

describe('a line with a button', () => {
  const STOP = { label: 'stop', command: 'bg-tasks', args: 'stop b1' }
  const lineWith = (text: string, button: unknown = STOP) => ({ text, button }) as never

  test('keeps a valid button and drops one of another shape, the line staying', () => {
    const r = kept(section({ lines: [lineWith('one'), lineWith('two', { label: '', command: 'bg-tasks' }), lineWith('three', { label: 'stop', command: 'a b' }), lineWith('four', 'stop'), lineWith('five', null)] }))
    expect(r.lines).toEqual([{ text: 'one', button: STOP }, { text: 'two' }, { text: 'three' }, { text: 'four' }, { text: 'five' }])
  })

  test('a button on a line is no section button: more than the section limit all stay', () => {
    const lines = Array.from({ length: MAX_BUTTONS + 3 }, (_, i) => lineWith(`task ${i}`, { ...STOP, args: `stop b${i}` }))
    const r = kept(section({ lines }))
    expect(r.buttons).toEqual([])
    expect(r.lines.filter(l => l.button !== undefined)).toHaveLength(MAX_BUTTONS + 3)
  })

  test('a stream entry keeps no button, because what it ran is history', () => {
    const r = kept(section({ until: 'stream', lines: [lineWith('stopped b1')] }))
    expect(r.lines).toEqual([{ text: 'stopped b1' }])
  })

  test('draws one row, never wrapped, cut to the width left after the label in front', () => {
    const long = 'x'.repeat(100)
    const [one] = drawn(boardOf(section({ lines: [lineWith(long)] })), [], 40, MAX_BOARD_LINES)
    expect(one?.rows).toHaveLength(1)
    // `[ stop ] ` takes 9 columns of the 40, so 31 remain for the text: 30 characters and the cut mark.
    expect(one?.rows[0]?.text).toBe(`${'x'.repeat(30)}…`)
    expect(one?.rows[0]?.button).toEqual(STOP)
  })

  test('a line with parts keeps each part in its tone beside the button', () => {
    const line = { text: 'old', button: STOP, parts: [{ text: '  5m', kind: 'warn' }, { text: '  sleep 600' }] } as never
    const [one] = drawn(boardOf(section({ lines: [line] })), [], 80, MAX_BOARD_LINES)
    expect(one?.rows[0]).toEqual({ text: '  5m  sleep 600', parts: [{ text: '  5m', tone: 'warn' }, { text: '  sleep 600' }], button: STOP })
  })

  test('a snapshot writes the button in front of its line, and a line without one as before', () => {
    const board = boardOf(section({ lines: [lineWith('  5m  sleep 600'), { text: 'plain' }] }))
    expect(snapshotText(drawn(board, [], SNAPSHOT_COLUMNS, MAX_BOARD_LINES))).toBe('edit-loop: the 5th edit\n  [ stop ]   5m  sleep 600\n  plain')
  })
})
