import { describe, expect, test, tier } from 'claude-code/testing'

import { clip } from '../hooks/transcript'

tier('user')

/** Whether a text holds half of a surrogate pair. */
const hasLoneHalf = (text: string): boolean => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)

describe('transcript', () => {
  test('a clipped text keeps its head and tail whole and counts what it left out', () => {
    const text = `${'a'.repeat(9)}🇹🇷${'b'.repeat(20)}🇹🇷${'c'.repeat(9)}`
    const out = clip(text, 20)
    expect(hasLoneHalf(out)).toBe(false)
    const [head, note, tail] = out.split('\n')
    expect(text.startsWith(head ?? '')).toBe(true)
    expect(text.endsWith(tail ?? '')).toBe(true)
    // Each side stays within its half of the budget.
    expect((head ?? '').length).toBeLessThanOrEqual(10)
    expect((tail ?? '').length).toBeLessThanOrEqual(10)
    expect(note).toBe(`[… ${text.length - (head ?? '').length - (tail ?? '').length} chars omitted …]`)
  })

  test('a text within the budget is kept as it is', () => {
    expect(clip('a🇹🇷b', 20)).toBe('a🇹🇷b')
  })
})
