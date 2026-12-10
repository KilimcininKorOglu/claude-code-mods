import { describe, expect, test, tier } from 'claude-code/testing'

import { cut } from '../hooks/board'

tier('user')

describe('board', () => {
  test('a cut line counts what the screen draws as one character and never splits one', () => {
    // A flag is two code points, a family emoji five joined ones, `é` here a letter and a separate accent.
    expect(cut('abcdef🇹🇷xyz', 8)).toBe('abcdef🇹🇷…')
    expect(cut('abcdef👨‍👩‍👧xyz', 8)).toBe('abcdef👨‍👩‍👧…')
    expect(cut('abcdeféxyz', 8)).toBe('abcdefé…')
    // Eight characters fit a limit of eight, however many code units they take.
    expect(cut('abcdef🇹🇷x', 8)).toBe('abcdef🇹🇷x')
  })
})
