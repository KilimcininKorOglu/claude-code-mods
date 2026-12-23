import { describe, expect, test, tier } from 'claude-code/testing'

import {
  addSplit, bareError, cacheHit, gonePids, otherSessionOf, sessionsLines, cacheHitTone, contextTone, effortTone, endFile, failedGit, fmtTok, gitLine, modelTone, NO_SPLIT, parseStatus, scanUsage, sentEffort, settingsEffort, lastEffortOf, lastSplitOf, sidebarLines, statusText, storedSplits, usageScannerOf, usageTotal, withSplit,
  type Reading,
} from '../hooks/watch'

tier('user')

// Captured from git 2.51 in a scratch repository: `a` added and then changed again, `b` new.
const DIRTY = '# branch.oid cab7e3abdaf86aa8883f5fcd0c2f885039ea8ebc\n# branch.head main\n1 AM N... 000000 100644 100644 0000000000000000000000000000000000000000 78981922613b2afb6025042ff6bd878ac1994e85 a\n? b\n'
const DETACHED = '# branch.oid cab7e3abdaf86aa8883f5fcd0c2f885039ea8ebc\n# branch.head (detached)\n'
// Captured in this repository: a branch with an upstream and nothing changed.
const CLEAN = '# branch.oid fe4b552c3f34ec65700b7e65fa605c89f136e825\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n'

const reading = (over: Partial<Reading> = {}): Reading => ({
  context: { tokens: 245_000, window: 1_000_000, percent: 25 },
  costUsd: 1.234,
  split: { input: 3000, output: 45_000, cacheRead: 1_100_000, cacheWrite: 80_000, thinking: 0 },
  seeding: false,
  model: 'claude-opus-5-5',
  effort: 'high',
  version: '2.1.282',
  git: parseStatus(CLEAN),
  ...over,
})

describe('git status', () => {
  test('counts the staged, changed and new files, and reads the branch and its upstream', () => {
    expect(parseStatus(DIRTY)).toEqual({ kind: 'repo', head: 'main', staged: 1, modified: 1, untracked: 1, conflicted: 0 })
    expect(parseStatus(CLEAN)).toEqual({ kind: 'repo', head: 'main', ab: { ahead: 2, behind: 1 }, staged: 0, modified: 0, untracked: 0, conflicted: 0 })
    expect(parseStatus(DETACHED).head).toBe('detached at cab7e3a')
    expect(parseStatus('# branch.head x\nu UU N... 100644 100644 100644 100644 a b c f\n').conflicted).toBe(1)
  })

  test('only the state is coloured: each count of changed files yellow, a conflict red, clean green, a commit count yellow above zero; a directory outside git says so', () => {
    expect(gitLine(parseStatus(DIRTY))).toEqual({
      text: 'main · 1 staged, 1 modified, 1 untracked · no upstream',
      parts: [{ text: 'main · ' }, { text: '1 staged', kind: 'warn' }, { text: ', ' }, { text: '1 modified', kind: 'warn' }, { text: ', ' }, { text: '1 untracked', kind: 'warn' }, { text: ' · ' }, { text: 'no upstream', kind: 'dim' }],
    })
    expect(gitLine(parseStatus(CLEAN))).toEqual({
      text: 'main · clean · ↑2 ↓1',
      parts: [{ text: 'main · ' }, { text: 'clean', kind: 'ok' }, { text: ' · ' }, { text: '↑2', kind: 'warn' }, { text: ' ' }, { text: '↓1', kind: 'warn' }],
    })
    expect(gitLine({ kind: 'repo', head: 'main', ab: { ahead: 0, behind: 3 }, staged: 0, modified: 2, untracked: 0, conflicted: 1 })).toEqual({
      text: 'main · 2 modified, 1 conflicted · ↑0 ↓3',
      parts: [{ text: 'main · ' }, { text: '2 modified', kind: 'warn' }, { text: ', ' }, { text: '1 conflicted', kind: 'error' }, { text: ' · ' }, { text: '↑0', kind: 'dim' }, { text: ' ' }, { text: '↓3', kind: 'warn' }],
    })
    expect(failedGit('fatal: not a git repository (or any of the parent directories): .git\n')).toEqual({ kind: 'none' })
    expect(gitLine(failedGit('fatal: not a git repository (or any of the parent directories): .git\n'))).toEqual({ text: 'git: this folder is not a git repository', kind: 'dim' })
    expect(gitLine(failedGit('\nfatal: detected dubious ownership\n'))).toEqual({ text: 'git: fatal: detected dubious ownership', kind: 'dim' })
  })
})

describe('reading', () => {
  test('the context is green under 50%, yellow up to 80%, red above', () => {
    expect([49, 50, 80, 81].map(contextTone)).toEqual(['ok', 'warn', 'warn', 'error'])
  })

  test('the section reads context, tokens, cost, model with thinking, version and git, in that order', () => {
    expect(sidebarLines(reading())).toEqual([
      { text: 'ctx 25% · 245k / 1.0M', parts: [{ text: 'ctx ' }, { text: '25%', kind: 'ok' }, { text: ' · 245k / 1.0M' }] },
      { text: 'tokens T 1.2M · I 3k · O 45k · TH 0 · CR 1.1M · CW 80k · CH 92%', parts: [{ text: 'tokens T 1.2M · I 3k · O 45k · TH 0 · CR 1.1M · CW 80k' }, { text: ' · CH ' }, { text: '92%', kind: 'ok' }] },
      { text: 'cost $1.23' },
      {
        text: 'model opus-5-5 · effort high',
        parts: [{ text: 'model ' }, { text: 'opus-5-5', kind: 'error' }, { text: ' · ' }, { text: 'effort ' }, { text: 'high', kind: 'warn' }],
      },
      { text: 'Claude Code 2.1.282' },
      { text: 'main · clean · ↑2 ↓1', parts: [{ text: 'main · ' }, { text: 'clean', kind: 'ok' }, { text: ' · ' }, { text: '↑2', kind: 'warn' }, { text: ' ' }, { text: '↓1', kind: 'warn' }] },
    ])
  })

  test('the model is coloured by family, the dearest the warmest, and a model of no known family has no colour', () => {
    expect(['claude-opus-5-5', 'claude-fable-5-1', 'claude-sonnet-5', 'claude-haiku-4-5-20251001', 'gpt-x'].map(modelTone)).toEqual(['error', 'warn', 'ok', 'dim', undefined])
  })

  test('the thinking level is coloured by how hard it asks, and only the level itself', () => {
    expect(['low', 'medium', 'high', 'xhigh', 'max', 'turbo', 'constructor', 12_000, null, undefined].map(effortTone)).toEqual(['dim', 'ok', 'warn', 'error', 'error', undefined, undefined, undefined, undefined, undefined])
    expect(sidebarLines(reading({ effort: 'low' }))[3]?.parts?.at(-1)).toEqual({ text: 'low', kind: 'dim' })
    expect(sidebarLines(reading({ effort: null }))[3]?.parts?.at(-1)).toEqual({ text: 'no effort setting', kind: 'dim' })
  })

  test('while the transcripts are read, the tokens line says so instead of a partial count', () => {
    expect(sidebarLines(reading({ seeding: true }))[1]).toEqual({ text: 'tokens: reading the transcripts', kind: 'dim' })
  })

  test('what is not known yet is said, not zeroed', () => {
    const lines = sidebarLines(reading({ context: { window: 200_000 }, costUsd: undefined, effort: undefined, git: undefined }))
    expect(lines.map(l => l.text)).toEqual(['ctx: no reply yet', 'tokens T 1.2M · I 3k · O 45k · TH 0 · CR 1.1M · CW 80k · CH 92%', 'cost: no ledger in this host', 'model opus-5-5 · effort: not read yet', 'Claude Code 2.1.282', 'git: not read yet'])
    expect(sidebarLines(reading({ effort: null }))[3]?.text).toBe('model opus-5-5 · no effort setting')
    expect(sidebarLines(reading({ seeding: true }))[1]?.text).toBe('tokens: reading the transcripts')
    expect(sidebarLines(reading({ effort: 12_000 }))[3]?.text).toBe('model opus-5-5 · effort budget 12000')
  })

  test('the effort shown is the one the deepest link beneath received, so a rewrite beneath is read', () => {
    const link = (index: number, effort?: string) => ({ index, received: effort === undefined ? {} : { effort } })
    expect(sentEffort([link(2, 'max'), link(3, 'max')], 'low')).toBe('max')
    expect(sentEffort([link(3, 'medium'), link(2, 'max')], 'low')).toBe('medium')
    expect(sentEffort([], 'low')).toBe('low')
    expect(sentEffort([link(2)], 'low')).toBe(null)
    expect(sentEffort([], undefined)).toBe(null)
  })

  test('the last assistant line of a tail names the effort, and a cut first line is skipped', () => {
    const a = (effort: unknown) => JSON.stringify({ type: 'assistant', effort })
    expect(lastEffortOf(['ffort":"max"}', a('low'), a('high'), JSON.stringify({ type: 'user', effort: 'max' })].join('\n'))).toBe('high')
    expect(lastEffortOf(['{"type":"assistant","effort":"max', a('')].join('\n'))).toBe(undefined)
    expect(lastEffortOf('')).toBe(undefined)
    expect(settingsEffort({ effortLevel: 'medium' })).toBe('medium')
    expect(settingsEffort({})).toBe(undefined)
  })

  test('an effort a hook beneath changed shows first, with the session\'s setting beside it, faint', () => {
    expect(sidebarLines(reading({ effort: 'medium', sent: 'low' }))[3]).toEqual({
      text: 'model opus-5-5 · effort low (session medium)',
      parts: [{ text: 'model ' }, { text: 'opus-5-5', kind: 'error' }, { text: ' · ' }, { text: 'effort ' }, { text: 'low', kind: 'dim' }, { text: ' (session medium)', kind: 'dim' }],
    })
    expect(sidebarLines(reading({ effort: 'medium', sent: 'medium' }))[3]?.text).toBe('model opus-5-5 · effort medium')
    expect(sidebarLines(reading({ effort: 'medium', sent: undefined }))[3]?.text).toBe('model opus-5-5 · effort medium')
    expect(sidebarLines(reading({ effort: null, sent: null }))[3]?.text).toBe('model opus-5-5 · no effort setting')
  })

  test('the last assistant line of a tail with a usage gives the context split', () => {
    const row = (usage?: object) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', ...(usage === undefined ? {} : { usage }) } })
    const tail = ['ge":{"input_tokens":9}}}', row({ input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 300, cache_creation_input_tokens: 4 }), row(), JSON.stringify({ type: 'user' })].join('\n')
    expect(lastSplitOf(tail)).toEqual({ input: 1, output: 2, cacheRead: 300, cacheWrite: 4, thinking: 0 })
    expect(lastSplitOf('')).toBe(undefined)
  })

  test('the status line holds the fill, the cost, the last request\'s cache split and the branch, and marks a changed tree with a star', () => {
    const last = { input: 3, output: 40, cacheRead: 557_000, cacheWrite: 502, thinking: 0 }
    expect(statusText(reading({ context: { tokens: 557_000, window: 1_000_000, percent: 56 }, costUsd: 0.11, last, git: undefined }))).toBe('ctx 56% · 557k / 1.0M · $0.11 · CR 557k · CW 502 · CH 99%')
    expect(statusText(reading({ last }))).toBe('ctx 25% · 245k / 1.0M · $1.23 · CR 557k · CW 502 · CH 99% · main')
    expect(statusText(reading())).toBe('ctx 25% · 245k / 1.0M · $1.23 · main')
    expect(statusText(reading({ git: parseStatus(DIRTY), costUsd: undefined }))).toBe('ctx 25% · 245k / 1.0M · main*')
    expect(statusText(reading({ context: { window: 1_000_000 }, last }))).toBe('ctx - · $1.23 · main')
  })
})

test('a failure line does not carry the name the engine prints in front of it', () => {
  expect(bareError('session-watch: $.process.run(ps) aborted: still running after 10000ms')).toBe('$.process.run(ps) aborted: still running after 10000ms')
})

describe('other sessions', () => {
  test('a registry file names another session; this one, another shape or no pid names none', () => {
    expect(otherSessionOf(JSON.stringify({ pid: 7, sessionId: 'b', status: 'idle', cwd: '/x/app/' }), 'a')).toEqual({ pid: 7, sessionId: 'b', busy: false, place: 'app' })
    expect(otherSessionOf(JSON.stringify({ pid: 7, sessionId: 'a', status: 'busy' }), 'a')).toBe(undefined)
    expect(otherSessionOf('not json', 'a')).toBe(undefined)
    expect(otherSessionOf(JSON.stringify({ sessionId: 'b' }), 'a')).toBe(undefined)
    // A registry file's pid is hostile: a command is run on it, so a float, zero or negative one names no session.
    expect(otherSessionOf(JSON.stringify({ pid: 7.5, sessionId: 'b', status: 'busy', cwd: '/x/app' }), 'a')).toBe(undefined)
    expect(otherSessionOf(JSON.stringify({ pid: 0, sessionId: 'b', status: 'busy', cwd: '/x/app' }), 'a')).toBe(undefined)
    expect(otherSessionOf(JSON.stringify({ pid: -5, sessionId: 'b', status: 'busy', cwd: '/x/app' }), 'a')).toBe(undefined)
    expect(otherSessionOf(JSON.stringify({ pid: 99_999_999_999, sessionId: 'b', status: 'busy', cwd: '/x/app' }), 'a')).toBe(undefined)
  })

  test('another session\'s name stays on one line, without control characters', () => {
    const place = (name: string) => otherSessionOf(JSON.stringify({ pid: 7, sessionId: 'b', status: 'busy', name, cwd: '/x/app' }), 'a')?.place
    expect(place('fix\n\u001b[31mred')).toBe('fix [31mred')
    expect(place('x'.repeat(500))).toBe(`${'x'.repeat(59)}…`)
  })

  test('kill -0 names a pid that is gone on macOS and on Linux; one it may not signal still runs', () => {
    expect([...gonePids('kill: 999999: No such process\nkill: 1: Operation not permitted\n')]).toEqual([999_999])
    // Captured on Ubuntu 24.04 and on Alpine 3.22.
    expect([...gonePids('/bin/kill: (999999): No such process\n')]).toEqual([999_999])
    expect([...gonePids("kill: can't kill pid 999999: No such process\n")]).toEqual([999_999])
    expect(gonePids('').size).toBe(0)
  })

  test('no other session writes no line; each busy one gets its own line, and past three the rest are counted', () => {
    expect(sessionsLines([])).toEqual([])
    const busy = (place: string) => ({ pid: 1, sessionId: place, busy: true, place })
    expect(sessionsLines(['a', 'b', 'c', 'd', 'e'].map(busy)).map(l => l.text)).toEqual(['sessions: 5 others · 5 busy', '  a', '  b', '  c', '  +2 more'])
    expect(sessionsLines([{ pid: 1, sessionId: 'x', busy: false, place: 'x' }]).map(l => l.text)).toEqual(['sessions: 1 other · 1 idle'])
  })
})

describe('token totals', () => {
  test('the cache hit is the share of the input read from the cache, rounded down, and absent before any input', () => {
    expect(cacheHit({ input: 0, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 })).toBe(undefined)
    expect(cacheHit({ input: 1, output: 0, cacheRead: 999, cacheWrite: 0, thinking: 0 })).toBe(99)
    expect(cacheHit({ input: 0, output: 0, cacheRead: 3_300_000_000, cacheWrite: 27_500_000, thinking: 0 })).toBe(99)
    expect(cacheHit({ input: 0, output: 0, cacheRead: 0, cacheWrite: 100, thinking: 0 })).toBe(0)
    expect([100, 90, 89, 70, 69, 0].map(cacheHitTone)).toEqual(['ok', 'ok', 'warn', 'warn', 'error', 'error'])
  })

  test('each turn adds its tokens by kind', () => {
    const one = addSplit(NO_SPLIT, { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 })
    expect(addSplit(one, { output_tokens: 5 })).toEqual({ input: 10, output: 10, cacheRead: 100, cacheWrite: 20, thinking: 0 })
    expect(addSplit(one, undefined)).toBe(one)
    expect([830, 245_400, 1_234_567, 3_240_000_000].map(fmtTok)).toEqual(['830', '245k', '1.2M', '3.2B'])
    // A count of another type from a transcript adds nothing.
    expect(addSplit(NO_SPLIT, { input_tokens: '5' as unknown as number, output_tokens: -1 })).toEqual(NO_SPLIT)
  })

  test('a transcript read in pieces counts each response once, its last row, and a line cut between files alone', () => {
    const row = (id: string, output: number) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: 1, output_tokens: output } } })
    const s = usageScannerOf()
    const text = `${row('a', 5)}\n${row('a', 9)}\n{"type":"user","message":{"usage":"assistant"}}\nnot json "usage" "assistant"\n${row('b', 1)}`
    scanUsage(s, text.slice(0, 30))
    scanUsage(s, text.slice(30))
    endFile(s)
    // The second file starts with a row of its own, not the first file's unfinished line.
    scanUsage(s, `${row('c', 100)}\n`)
    expect(usageTotal(s)).toEqual({ input: 3, output: 110, cacheRead: 0, cacheWrite: 0, thinking: 0 })
  })

  test('the store keeps the last 20 sessions, this one last, and drops a value of another shape', () => {
    const stored = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`s${i}`, NO_SPLIT]))
    const kept = withSplit(storedSplits({ ...stored, bad: { input: 'x' } }), 's0', { ...NO_SPLIT, input: 1 })
    expect(Object.keys(kept)).toHaveLength(20)
    expect(Object.keys(kept).at(-1)).toBe('s0')
    expect(kept.s0?.input).toBe(1)
    expect(storedSplits('nope')).toEqual({})
  })
})
