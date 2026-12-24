import { describe, expect, test, tier } from 'claude-code/testing'

import { asCounts, asPins, band, countsKey, fit, listText, MAX_KEPT, normalize, normalizePin, pinsKey, projectName, record, removeAt, type Counts } from '../hooks/deck'

tier('user')

const uses = (list: [string, number][]): Counts => Object.fromEntries(list.map(([t, n], i) => [t, { n, last: i }]))

describe('deck', () => {

  test('keeps only a short one-line prompt that is not a slash command', async () => {
    expect(normalize('  commitle  ')).toBe('commitle')
    for (const t of ['', '   ', '/prompt-deck', 'a\nb', 'x'.repeat(81)]) expect(normalize(t), JSON.stringify(t)).toBe(undefined)
  })

  test('draws the five most used prompts that reached three uses, the latest first on a tie', async () => {
    const c = uses([['a', 2], ['b', 3], ['c', 9], ['d', 3], ['e', 4], ['f', 5], ['g', 3]])
    expect(band(c)).toEqual(['c', 'f', 'e', 'g', 'd'])
    expect(band(uses([['a', 2]]))).toEqual([])
  })

  test('counts a use and drops the least used prompt past the limit', async () => {
    let c: Counts = {}
    for (let i = 0; i < MAX_KEPT; i++) c = record(c, `p${i}`, i)
    c = record(c, 'p5', 500)
    expect(c['p5']).toEqual({ n: 2, last: 500 })
    c = record(c, 'new', 600)
    expect(Object.keys(c)).toHaveLength(MAX_KEPT)
    expect(c['new']).toEqual({ n: 1, last: 600 })
    expect(c['p0']).toBe(undefined)
  })

  test('lists, removes by place and cuts a label to its share of the band', async () => {
    const c = uses([['commitle', 4], ['devam et', 7]])
    expect(listText(c)).toBe('1. devam et (7)\n2. commitle (4)')
    expect(Object.keys(removeAt(c, [], 1)?.counts ?? {})).toEqual(['commitle'])
    expect(removeAt(c, [], 3)).toBe(undefined)
    expect(fit('run the tests for the area I changed', 5, 100)).toBe('run the tests…')
    expect(fit('short', 5, 100)).toBe('short')
    // One button on 13 cells keeps 8 characters as the screen draws them: a flag, a joined emoji or an accented letter is one.
    expect(fit('abcdef🇹🇷xyz', 1, 13)).toBe('abcdef🇹🇷…')
    expect(fit('abcdef👨‍👩‍👧xyz', 1, 13)).toBe('abcdef👨‍👩‍👧…')
    expect(fit('abcdeféxyz', 1, 13)).toBe('abcdefé…')
    expect(fit('abcdef🇹🇷x', 1, 13)).toBe('abcdef🇹🇷x')
    expect(listText({})).toBe('no prompt counted yet; a prompt reaches the band after 3 uses, or add one with /prompt-deck add <text>')
  })

  test('keeps a pinned prompt of any length, on one line and without a leading slash', async () => {
    expect(normalizePin('  commitle  ')).toBe('commitle')
    expect(normalizePin('x'.repeat(200))).toBe('x'.repeat(200))
    for (const t of ['', '   ', '/prompt-deck', 'a\nb']) expect(normalizePin(t), JSON.stringify(t)).toBe(undefined)
  })

  // The engine draws no tree that holds one of these, so a single prompt would hide the whole band.
  test('keeps no prompt that holds a control character the band cannot draw', async () => {
    for (const c of ['\u0000', '\u0007', '\u000b', '\u001b[31m', '\u007f', '\u0080', '\u009b']) {
      const text = `a${c}b`
      expect(normalize(text), JSON.stringify(text)).toBe(undefined)
      expect(normalizePin(text), JSON.stringify(text)).toBe(undefined)
      expect(asPins([text, 'ok']), JSON.stringify(text)).toEqual(['ok'])
      expect(asCounts({ [text]: { n: 9, last: 1 }, ok: { n: 3, last: 1 } }), JSON.stringify(text)).toEqual({ ok: { n: 3, last: 1 } })
    }
    expect(normalize('a\tb')).toBe('a\tb')
    expect(normalizePin('a\tb')).toBe('a\tb')
  })

  test('draws the pinned prompts first, and a pinned prompt is listed and removed by its place', async () => {
    const c = uses([['a', 9], ['b', 8], ['c', 7], ['d', 6], ['e', 5]])
    expect(band(c, ['pin1', 'a'])).toEqual(['pin1', 'a', 'b', 'c', 'd'])
    expect(listText(c, ['pin1'])).toBe('1. pin1 (pinned)\n2. a (9)\n3. b (8)\n4. c (7)\n5. d (6)\n6. e (5)')
    const rest = removeAt(c, ['pin1'], 1)
    expect(rest?.pins).toEqual([])
    expect(Object.keys(rest?.counts ?? {})).toHaveLength(5)
    expect(removeAt(c, ['pin1'], 2)?.pins).toEqual(['pin1'])
  })

  test('reads a corrupt stored deck as empty, dropping every bad entry', async () => {
    // counts: keep only {n: number, last: number}; drop null, a non-object, and a bad shape.
    expect(asCounts({ good: { n: 5, last: 1 }, bad: null, worse: { n: 'x' }, odd: 3 })).toEqual({ good: { n: 5, last: 1 } })
    // A count of a slash command, of several lines or of a long text never reaches the band.
    expect(asCounts({ '/clear': { n: 9, last: 1 }, 'a\nb': { n: 9, last: 1 }, [`${'x'.repeat(81)}`]: { n: 9, last: 1 }, '': { n: 9, last: 1 } })).toEqual({})
    expect(Object.keys(asCounts(JSON.parse('{"__proto__":{"n":4,"last":1}}')))).toEqual(['__proto__'])
    expect(asCounts(7)).toEqual({})
    expect(asCounts([])).toEqual({})
    expect(asCounts(null)).toEqual({})
    // pins: keep only what normalizePin accepts; drop non-strings, a slash command, a multi-line value; trim.
    expect(asPins(['  ok  ', '/clear', 'a\nb', 7, ''])).toEqual(['ok'])
    expect(asPins(7)).toEqual([])
    expect(asPins(null)).toEqual([])
    // A corrupt deck never crashes the band draw.
    expect(band(asCounts({ a: null }), asPins(['/x', 9]))).toEqual([])
  })

  test('the store key of the pinned prompts names the project', async () => {
    expect(pinsKey('app')).toBe('pins:app')
  })

  test('names one project store key and takes the project from a path', async () => {
    expect(countsKey('app')).toBe('counts:app')
    expect(projectName('/Users/u/app')).toBe('app')
    expect(projectName('/Users/u/app/')).toBe('app')
    expect(projectName('app')).toBe('app')
  })
})
