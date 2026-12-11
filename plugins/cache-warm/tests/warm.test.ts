import { describe, expect, test, tier } from 'claude-code/testing'

import {
  DEFAULT_WINDOW_MS,
  PING_AFTER_MS,
  bareError,
  card,
  clockText,
  eventShort,
  fmtDuration,
  fmtTok,
  freshState,
  isAhead,
  isColdWrite,
  isDroppedRecord,
  isWarmPing,
  parseDuration,
  parseWarmArgs,
  pingRecordOf,
  resetForClear,
  seedFromResume,
  coldWriteShort,
  statusText,
  statusTone,
  windowLine,
} from '../hooks/warm'

tier('user')

const MIN = 60 * 1000
const HOUR = 60 * MIN
const NOW = 1_000_000_000

const usage = (read: number, write: number) => ({ input_tokens: 2, output_tokens: 1, cache_read_input_tokens: read, cache_creation_input_tokens: write })

describe('engine failures', () => {
  // The engine prints the mod's name in front of every line the mod writes, so the name in the engine's
  // own failure text would show twice.
  test('an engine failure loses the prefixes the engine puts in front of it, and keeps the rest as it came', () => {
    expect(bareError('cache-warm: $.clock.now failed: EPERM')).toBe('$.clock.now failed: EPERM')
    expect(bareError('HooksError: no implementation for clock.now')).toBe('no implementation for clock.now')
    expect(bareError('HooksError: cache-warm: $.store.get(always) failed: EACCES')).toBe('$.store.get(always) failed: EACCES')
    expect(bareError('$.fs.stat(/Users/u/cache-warm: x) failed')).toBe('$.fs.stat(/Users/u/cache-warm: x) failed')
    expect(bareError('it took too long')).toBe('it took too long')
  })
})

describe('durations', () => {
  test('parse hours, minutes and both', async () => {
    expect(parseDuration('6h')).toBe(6 * HOUR)
    expect(parseDuration('90m')).toBe(90 * MIN)
    expect(parseDuration('2h30m')).toBe(150 * MIN)
    expect(parseDuration('soon')).toBe(null)
    expect(parseDuration('')).toBe(null)
  })

  // A count past the safe integers cannot be added to a clock or stored exactly; one past Number's range is Infinity.
  test('refuse a duration whose milliseconds are no safe integer', () => {
    expect(parseDuration('2000000000h')).toBe(2_000_000_000 * HOUR)
    expect(parseDuration('3000000000h')).toBe(null)
    expect(parseDuration(`${'9'.repeat(400)}h`)).toBe(null)
    expect(parseWarmArgs(`${'9'.repeat(400)}m`).kind).toBe('error')
  })

  test('format minutes, hours and days', async () => {
    expect(fmtDuration(7 * MIN)).toBe('7m')
    expect(fmtDuration(150 * MIN)).toBe('2h 30m')
    expect(fmtDuration(305 * MIN)).toBe('5h 5m')
    expect(fmtDuration(360 * MIN)).toBe('6h')
    expect(fmtDuration((15 * 24 + 9) * HOUR)).toBe('15d 9h')
    expect(fmtDuration(-MIN)).toBe('0m')
  })
})

describe('parseWarmArgs', () => {
  test('a bare command arms the default window', async () => {
    expect(parseWarmArgs('')).toEqual({ kind: 'arm', window: DEFAULT_WINDOW_MS, every: PING_AFTER_MS })
  })

  test('a window, with or without an every period', async () => {
    expect(parseWarmArgs('90m')).toEqual({ kind: 'arm', window: 90 * MIN, every: PING_AFTER_MS })
    expect(parseWarmArgs(' 6h every 2m ')).toEqual({ kind: 'arm', window: 6 * HOUR, every: 2 * MIN })
  })

  test('the keywords', async () => {
    expect(parseWarmArgs('always')).toEqual({ kind: 'always' })
    expect(parseWarmArgs('off')).toEqual({ kind: 'off' })
    expect(parseWarmArgs('status')).toEqual({ kind: 'status' })
  })

  test('refuses what it cannot read instead of guessing', async () => {
    expect(parseWarmArgs('soon').kind).toBe('error')
    expect(parseWarmArgs('0m').kind).toBe('error')
    expect(parseWarmArgs('off now').kind).toBe('error')
    expect(parseWarmArgs('6h every 0m').kind).toBe('error')
    expect(parseWarmArgs('6h every').kind).toBe('error')
    expect(parseWarmArgs('6h sometimes 2m').kind).toBe('error')
  })

  // The ping has to land while the one-hour cache holds; the period is a test setting of 1m to 55m.
  test('every takes a period from 1m to 55m', () => {
    expect(parseWarmArgs('6h every 55m')).toEqual({ kind: 'arm', window: 6 * HOUR, every: 55 * MIN })
    expect(parseWarmArgs('6h every 56m')).toEqual({ kind: 'error', text: 'every takes a period from 1m to 55m, as in 6h every 2m' })
    expect(parseWarmArgs('6h every 1h').kind).toBe('error')
    expect(parseWarmArgs('6h every 0m')).toEqual({ kind: 'error', text: 'every takes a period from 1m to 55m, as in 6h every 2m' })
  })
})

describe('cache checks', () => {
  test('a ping is warm when it read and wrote less than a tenth of the read', async () => {
    expect(isWarmPing(usage(200_000, 500))).toBe(true)
    expect(isWarmPing(usage(75_000, 70_000))).toBe(false)
    expect(isWarmPing(usage(0, 0))).toBe(false)
    expect(isWarmPing(usage(0, 180_000))).toBe(false)
  })

  test('a cold write is a request that read less than half of a sizeable context and wrote at least half of it', async () => {
    expect(isColdWrite(200_000, usage(0, 200_502))).toBe(true)
    expect(isColdWrite(200_000, usage(20_000, 180_000))).toBe(true)
    expect(isColdWrite(200_000, usage(200_000, 2_000))).toBe(false)
    expect(isColdWrite(10_000, usage(0, 10_000))).toBe(false)
  })

  // A request that read the cache wrote only what the turn added, however much that is: no cold write.
  test('a request that read the cache is no cold write, however much it wrote', async () => {
    expect(isColdWrite(30_000, usage(30_000, 20_000))).toBe(false)
    expect(isColdWrite(200_000, usage(199_000, 150_000))).toBe(false)
  })
})

describe('times ahead of the clock', () => {
  // A clock set back leaves times the mod wrote ahead of it; the mod never writes a time past its own clock.
  test('a time at the clock is one the mod wrote, and one past it is not', () => {
    expect([NOW - 1, NOW, NOW + 1].map(at => isAhead(at, NOW))).toEqual([false, false, true])
  })

  test('a start drops a record of any session ahead of the clock, and of another session one of no time or older than the cache', () => {
    expect(isDroppedRecord(NOW + 1, NOW, true)).toBe(true)
    expect(isDroppedRecord(NOW + 1, NOW, false)).toBe(true)
    expect(isDroppedRecord(NOW, NOW, true)).toBe(false)
    expect(isDroppedRecord(NOW, NOW, false)).toBe(false)
    // This session's own record stays while it is not ahead: its age tells the seed the cache is gone.
    expect(isDroppedRecord(NOW - 2 * HOUR, NOW, true)).toBe(false)
    expect(isDroppedRecord(undefined, NOW, true)).toBe(false)
    expect(isDroppedRecord(undefined, NOW, false)).toBe(true)
    expect(isDroppedRecord(NOW - HOUR, NOW, false)).toBe(true)
    expect(isDroppedRecord(NOW - HOUR + 1, NOW, false)).toBe(false)
  })
})

describe('stored records', () => {
  const record = { kind: 'ping', read: 200_000, write: 0, usd: 0.05, at: NOW }

  test('a ping or turn record the mod wrote reads back as it was, also with no price', () => {
    expect(pingRecordOf(record)).toEqual(record)
    expect(pingRecordOf({ ...record, kind: 'turn', usd: null })).toEqual({ ...record, kind: 'turn', usd: null })
  })

  test('a record the mod never writes reads as none', () => {
    const hostile: unknown[] = [
      null,
      'ping',
      NOW,
      { ...record, kind: 'other' },
      { ...record, read: '200000' },
      { ...record, write: -1 },
      { ...record, at: String(NOW) },
      { ...record, usd: '0.05' },
      { kind: 'ping', read: 200_000, write: 0, at: NOW },
    ]
    expect(hostile.map(pingRecordOf)).toEqual(hostile.map(() => null))
  })
})

describe('resume and clear', () => {
  test('a cold resume seeds the state and returns the estimate line', async () => {
    const s = freshState()
    const line = seedFromResume(s, {
      source: 'resume', model: 'claude-fable-5-1', context_tokens: 396_113,
      seconds_since_last_response: 3 * 3600, prompt_cache_likely_expired: true, estimated_cache_write_usd: 7.92,
    }, NOW)
    expect(line).toBe('the cache expired while the session was closed. The first message will re-write 396,113 tokens, about $7.92.')
    expect(s.ctx).toBe(396_113)
    expect(s.lastRequestAt).toBe(NOW - 3 * HOUR)
    expect(s.model).toBe('claude-fable-5-1')
  })

  test('prices the resume from the table when the estimate is missing', async () => {
    const line = seedFromResume(freshState(), { source: 'fork', model: 'claude-opus-5', context_tokens: 100_000, prompt_cache_likely_expired: true }, NOW)
    expect(line).toMatch(/about \$1\.00\.$/)
  })

  test('a ping this mod kept within the hour overrides the transcript: no expiry line, and the clock starts at the ping', async () => {
    const s = freshState()
    s.lastRead = { kind: 'ping', read: 430_023, write: 1280, usd: 0.23, at: NOW - 40 * 60 * 1000 }
    const line = seedFromResume(s, { source: 'resume', context_tokens: 431_305, seconds_since_last_response: 13 * 3600, prompt_cache_likely_expired: true, estimated_cache_write_usd: 4.31 }, NOW)
    expect(line).toBe(null)
    expect(s.lastRequestAt).toBe(NOW - 40 * 60 * 1000)
    s.lastRead = { ...s.lastRead, at: NOW - 2 * HOUR }
    expect(seedFromResume(s, { source: 'resume', context_tokens: 431_305, seconds_since_last_response: 13 * 3600, prompt_cache_likely_expired: true }, NOW)).toMatch(/^the cache expired/)
  })

  test('stays quiet on a start, a warm resume and a small context', async () => {
    expect(seedFromResume(freshState(), { source: 'startup' }, NOW)).toBe(null)
    expect(seedFromResume(freshState(), { source: 'resume', context_tokens: 300_000, prompt_cache_likely_expired: false }, NOW)).toBe(null)
    expect(seedFromResume(freshState(), { source: 'resume', context_tokens: 20_000, prompt_cache_likely_expired: true }, NOW)).toBe(null)
  })

  test('/clear forgets the context, the clock, the tally and the timer', async () => {
    const s = freshState()
    s.ctx = 200_000
    s.lastRequestAt = NOW - 2 * HOUR
    s.coldWrites = [{ tokens: 200_000, usd: 4 }]
    s.lastRead = { kind: 'ping', read: 1, write: 0, usd: 0, at: 0 }
    s.stopped = 'x'
    let cancelled = false
    s.pending = { cancel: () => { cancelled = true } }
    resetForClear(s)
    expect([s.ctx, s.lastRequestAt, s.coldWrites, s.lastRead, s.stopped, s.pending]).toEqual([0, 0, [], null, null, null])
    expect(cancelled).toBe(true)
  })
})

describe('text', () => {
  test('the status line is empty while off', async () => {
    expect(statusText(freshState(), NOW)).toBe(undefined)
  })

  test('the sidebar colour follows the window: red stopped, yellow near its end, green while it holds', async () => {
    const s = freshState()
    s.deadline = NOW + 6 * HOUR
    s.every = 5 * MIN
    expect(statusTone(s, NOW)).toBe('dim')
    s.lastRequestAt = NOW - MIN
    expect(statusTone(s, NOW)).toBe('ok')
    s.deadline = NOW + 3 * MIN
    expect(statusTone(s, NOW)).toBe('warn')
    s.stopped = 'the cache was already gone'
    expect(statusTone(s, NOW)).toBe('error')
  })

  test('the sidebar line colours only the time left, the stop front and a paid cold write', async () => {
    const s = freshState()
    expect(windowLine(s, NOW)).toEqual({ text: 'no window · no cold write', parts: [{ text: 'no window · ', kind: 'dim' }, { text: 'no cold write', kind: 'dim' }] })
    s.coldWrites = [{ tokens: 200_000, usd: 4 }]
    s.ctx = 315_000
    expect(windowLine(s, NOW).parts).toEqual([
      { text: 'no window · ', kind: 'dim' },
      { text: '1 cold write paid $4.00', kind: 'warn' },
      { text: ' · context 315k tokens', kind: 'dim' },
    ])
    s.deadline = NOW + 6 * HOUR
    s.lastRequestAt = NOW
    expect(windowLine(s, NOW)).toEqual({ text: '6h left · ping in 50m', parts: [{ text: '6h left', kind: 'ok' }, { text: ' · ping in 50m', kind: 'dim' }] })
    s.stopped = 'the cache was already gone'
    expect(windowLine(s, NOW).parts).toEqual([{ text: 'stopped:', kind: 'error' }, { text: ' the cache was already gone' }])
    expect(coldWriteShort(200_502, 4.01).parts).toEqual([{ text: 'cold write 201k tokens paid ', kind: 'dim' }, { text: '($4.01)', kind: 'warn' }])
  })

  test('the card names the always switch while no window runs', async () => {
    const s = freshState()
    s.always = true
    expect(card(s, NOW)).toMatch(/keep warm   no window until the next session start or \/clear, which start the endless loop again \(always\)/)
  })

  test('the card of a cold session', async () => {
    const s = freshState()
    s.model = 'claude-fable-5-1'
    s.ctx = 200_000
    s.lastRequestAt = NOW - 2 * HOUR
    const text = card(s, NOW)
    expect(text).toMatch(/state       COLD, last request 2h ago/)
    expect(text).toMatch(/cold cost   \$4\.00 to re-write it \(warm turn \$0\.05\)/)
    expect(text).toMatch(/session     0 cold writes paid, \$0\.00/)
  })
})

describe('fmtTok', () => {
  // A count that rounds to a thousand thousands is a million, never `1000k`.
  test('writes thousands as k and millions as M with one decimal, at the boundary too', () => {
    expect([830, 1_000, 245_400, 999_499].map(fmtTok)).toEqual(['830', '1k', '245k', '999k'])
    expect([999_500, 999_999, 1_000_000, 1_240_000].map(fmtTok)).toEqual(['1.0M', '1.0M', '1.0M', '1.2M'])
  })
})

describe('clockText', () => {
  test('writes the time alone for today, and the day and month in front for an earlier day', () => {
    const now = new Date(2026, 8, 23, 9, 0).getTime()
    expect(clockText(new Date(2026, 8, 23, 5, 42).getTime(), now)).toBe('05:42')
    expect(clockText(new Date(2026, 8, 22, 23, 10).getTime(), now)).toBe('22 Sep 23:10')
  })
})

describe('eventShort', () => {
  test('a long event line counts what the screen draws as one character and never splits one', () => {
    // 119 characters and a flag fill the 120 the line holds; a flag is two code points.
    const head = 'a'.repeat(119)
    expect(eventShort(`${head}🇹🇷xyz`).text).toBe(`${head}…`)
    expect(eventShort(`${'a'.repeat(118)}👨‍👩‍👧xyz`).text).toBe(`${'a'.repeat(118)}👨‍👩‍👧…`)
    expect(eventShort(`${'a'.repeat(118)}éxyz`).text).toBe(`${'a'.repeat(118)}é…`)
    // 120 characters fit, however many code units they take.
    expect(eventShort(`${head}🇹🇷`).text).toBe(`${head}🇹🇷`)
  })
})
