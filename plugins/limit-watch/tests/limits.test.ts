import { describe, expect, test, tier } from 'claude-code/testing'
import type { SessionRateLimit } from 'claude-code'
import {
  barCells,
  clockText,
  durationText,
  forecast,
  joinTracks,
  markWarned,
  limitPace,
  logLine,
  newestReading,
  newThresholds,
  noteLevels,
  pace,
  profile,
  record,
  scopedLimits,
  sidebarLines,
  toolText,
  type Track,
  type Tracks,
} from '../hooks/limits'

tier('user')

/** The sidebar section as one line of text. */
const shown = (limits: SessionRateLimit[], tracks: Tracks, now: number): string =>
  sidebarLines(limits, tracks, now)
    .map(l => l.text)
    .join(' · ')

/** A local clock time, with the weekday in front when it is another day in the test machine's zone. */
const CLOCK = '(?:\\w{3} )?\\d\\d:\\d\\d'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const T0 = Date.parse('2026-09-18T12:00:00Z')
const RESET = '2026-09-18T15:00:00Z'

const fiveHour = (percentUsed: number, resetsAt: string | undefined = RESET): SessionRateLimit => ({
  kind: 'five_hour',
  percentUsed,
  resetsAt,
})

/** Records one reading of the 5-hour limit per entry, `[minutes after T0, percent]`. */
function readings(points: readonly [number, number][], resetsAt: string | undefined = RESET): Tracks {
  let tracks: Tracks = {}
  for (const [minutes, percent] of points) tracks = record(tracks, [fiveHour(percent, resetsAt)], T0 + minutes * MINUTE)
  return tracks
}

describe('scopedLimits', () => {
  const fable = { kind: 'weekly_scoped', percent: 25, resets_at: RESET, scope: { model: { id: null, display_name: 'Fable' }, surface: null } }

  test('reads each model-scoped weekly limit and skips the limits $.session.usage() already reports', async () => {
    const body = { limits: [{ kind: 'session', percent: 52, scope: null }, { kind: 'weekly_all', percent: 33, scope: null }, fable] }
    expect(scopedLimits(body)).toEqual([{ kind: 'seven_day:Fable', percentUsed: 25, resetsAt: RESET }])
  })

  test('skips a scoped entry with no model name or no percentage, and keeps one with no reset time', async () => {
    const noModel = { ...fable, scope: { model: null, surface: 'cowork' } }
    const noPercent = { ...fable, percent: null }
    const noReset = { ...fable, resets_at: null }
    expect(scopedLimits({ limits: [noModel, noPercent, noReset] })).toEqual([{ kind: 'seven_day:Fable', percentUsed: 25 }])
  })

  test('skips a percentage the store cannot keep', async () => {
    const endless = JSON.parse(JSON.stringify({ limits: [fable] }).replace('"percent":25', '"percent":1e999')) as unknown
    expect(scopedLimits(endless)).toEqual([])
  })

  test('a model name is one short line without control characters', async () => {
    const named = (display_name: string) => scopedLimits({ limits: [{ ...fable, scope: { model: { display_name } } }] })?.map(l => l.kind)
    expect(named('Fa\u001b\nble')).toEqual(['seven_day:Fa ble'])
    expect(named('x'.repeat(500))).toEqual([`seven_day:${'x'.repeat(40)}`])
    expect(named('\u0000 ')).toEqual([])
  })

  test('a reset time that is no date tells the model a passed level once, not with each sample', async () => {
    const limit = scopedLimits({ limits: [{ ...fable, percent: 85, resets_at: 'garbage' }] })?.at(0) ?? fiveHour(0)
    const first = noteLevels(undefined, limit)
    expect([first.levels, noteLevels(first.noted, limit).levels]).toEqual([[80], []])
  })

  test('an answer without a limits list has an unknown shape', async () => {
    expect(scopedLimits({ five_hour: null })).toBe(undefined)
    expect(scopedLimits(null)).toBe(undefined)
    expect(scopedLimits({ limits: [] })).toEqual([])
  })

  test('a per-model limit is named after its model and paced over its 7-day cycle', async () => {
    expect(profile('seven_day:Fable')).toEqual({ short: '7d Fable', name: 'Fable 7-day limit', lookback: DAY, minSpan: DAY, cycle: 7 * DAY })
    expect(profile('seven_day').short).toBe('7d')
  })
})

describe('pace', () => {
  test('measures until the samples span 10 minutes of the 5-hour limit', async () => {
    const tracks = readings([
      [0, 10],
      [5, 11],
    ])
    expect(pace(tracks.five_hour, 'five_hour', T0 + 5 * MINUTE)).toEqual({ missing: 5 * MINUTE })
  })

  test('reads percent per hour from the first and last sample of the lookback', async () => {
    const tracks = readings([
      [0, 10],
      [30, 15],
    ])
    expect(pace(tracks.five_hour, 'five_hour', T0 + 30 * MINUTE)).toEqual({ perHour: 10, span: 30 * MINUTE })
  })

  test('fits a line through every sample, so a late jump of the percentage does not set the pace alone', async () => {
    const tracks = readings([
      [0, 10],
      [10, 10],
      [20, 10],
      [30, 16],
    ])
    // The first and last sample alone would read 12%/h.
    const p = pace(tracks.five_hour, 'five_hour', T0 + 30 * MINUTE)
    expect('perHour' in p ? Math.round(p.perHour * 1000) / 1000 : NaN).toBe(10.8)
  })

  test('ignores samples older than the one hour lookback', async () => {
    const tracks = readings([
      [0, 0],
      [60, 20],
      [120, 22],
    ])
    const p = pace(tracks.five_hour, 'five_hour', T0 + 120 * MINUTE)
    expect('perHour' in p && p.span).toBe(HOUR)
    expect('perHour' in p ? Math.round(p.perHour * 1000) / 1000 : NaN).toBe(2)
  })
})

describe('7-day pace', () => {
  const DAY = 24 * HOUR
  const sevenDay = (percentUsed: number, resetsAt: number): SessionRateLimit => ({
    kind: 'seven_day',
    percentUsed,
    resetsAt: new Date(resetsAt).toISOString(),
  })
  /** 0% to 4% over 2.4 busy hours, the samples of the measured session. */
  const busy = (now: number): Tracks => {
    let tracks: Tracks = {}
    const reset = now + 6 * DAY + 18 * HOUR
    for (const [minutes, percent] of [[0, 0], [72, 2], [144, 4]] as const) {
      tracks = record(tracks, [sevenDay(percent, reset)], now - 144 * MINUTE + minutes * MINUTE)
    }
    return tracks
  }

  test('measures through the first day of the cycle, whatever the samples say', async () => {
    const now = T0
    const limit = sevenDay(4, now + 6 * DAY + 18 * HOUR)
    expect(limitPace(limit, busy(now).seven_day, now)).toEqual({ missing: 18 * HOUR })
    expect(shown([limit], busy(now), now)).toBe('7d 4%, reset in 6d 18h · measuring the pace')
  })

  test('averages over the whole cycle, so busy hours do not read as a full limit days early', async () => {
    const now = T0
    const limit = sevenDay(30, now + 5 * DAY)
    const p = limitPace(limit, busy(now).seven_day, now)
    expect(p).toEqual({ perHour: 30 / 48, span: 2 * DAY })
    expect(forecast(limit, p, now)).toEqual({ kind: 'full-at', at: now + (70 / (30 / 48)) * HOUR })
    expect(forecast(sevenDay(10, now + 5 * DAY), limitPace(sevenDay(10, now + 5 * DAY), undefined, now), now)).toEqual({
      kind: 'reset-first',
    })
  })

  test('a 7-day limit without a reset time reads its pace from the samples', async () => {
    const limit: SessionRateLimit = { kind: 'seven_day', percentUsed: 4 }
    expect(limitPace(limit, undefined, T0)).toEqual({ missing: DAY })
  })
})

describe('cycles', () => {
  test('a new reset time starts a new cycle and clears the warnings', async () => {
    let tracks = readings([[0, 90]])
    tracks = markWarned(tracks, 'five_hour', [80])
    tracks = record(tracks, [fiveHour(2, '2026-09-18T20:00:00Z')], T0 + MINUTE)
    expect(tracks.five_hour?.samples).toEqual([{ at: T0 + MINUTE, percent: 2 }])
    expect(tracks.five_hour?.warned).toEqual([])
  })

  test('a reset time that moves by seconds keeps the cycle', async () => {
    let tracks = readings([[0, 40]])
    tracks = record(tracks, [fiveHour(41, '2026-09-18T15:00:30Z')], T0 + MINUTE)
    expect(tracks.five_hour?.samples).toHaveLength(2)
  })

  // Measured: another window's answer lagged one point behind, 92% and then 91% a minute later.
  test('a reading that comes a point late keeps the samples and the warnings', async () => {
    let tracks = markWarned(readings([[0, 40], [30, 81]]), 'five_hour', [80])
    tracks = record(tracks, [fiveHour(79)], T0 + 31 * MINUTE)
    expect(tracks.five_hour?.samples).toHaveLength(3)
    expect(tracks.five_hour?.warned).toEqual([80])
  })

  test('without a reset time a falling percentage starts a new cycle', async () => {
    const tracks = readings(
      [
        [0, 60],
        [1, 3],
      ],
      undefined,
    )
    expect(tracks.five_hour?.samples).toEqual([{ at: T0 + MINUTE, percent: 3 }])
  })
})

describe('forecast', () => {
  const now = T0 + 30 * MINUTE

  test('names the time the limit fills when that is before the reset', async () => {
    expect(forecast(fiveHour(50), { perHour: 25, span: HOUR }, now)).toEqual({ kind: 'full-at', at: now + 2 * HOUR })
  })

  test('says the limit resets first when the pace is too slow', async () => {
    expect(forecast(fiveHour(50), { perHour: 5, span: HOUR }, now)).toEqual({ kind: 'reset-first' })
  })

  test('separates a flat pace, a missing pace and a reached limit', async () => {
    expect(forecast(fiveHour(50), { perHour: 0, span: HOUR }, now)).toEqual({ kind: 'flat' })
    expect(forecast(fiveHour(50), { missing: MINUTE }, now)).toEqual({ kind: 'measuring' })
    expect(forecast(fiveHour(100), { missing: MINUTE }, now)).toEqual({ kind: 'reached' })
  })
})

describe('thresholds', () => {
  test('a jump past both thresholds reports both, highest first, and only once', async () => {
    let tracks = readings([[0, 97]])
    const first = newThresholds(tracks.five_hour ?? { samples: [], warned: [] }, 97)
    expect(first).toEqual([95, 80])
    tracks = markWarned(tracks, 'five_hour', first)
    expect(newThresholds(tracks.five_hour ?? { samples: [], warned: [] }, 98)).toEqual([])
  })

  test('the model is told about 80, 90 and 95% once each per cycle, highest new level first', async () => {
    const first = noteLevels(undefined, fiveHour(91))
    expect(first.levels).toEqual([90, 80])
    const again = noteLevels(first.noted, fiveHour(94, '2026-09-18T15:03:00Z'))
    expect(again.levels).toEqual([])
    expect(noteLevels(again.noted, fiveHour(95)).levels).toEqual([95])
    expect(noteLevels(again.noted, fiveHour(82, '2026-09-18T20:00:00Z')).levels).toEqual([80])
    // Without a reset time, a percentage that fell under a told level is a new cycle.
    const noReset = noteLevels(undefined, fiveHour(85, undefined))
    expect(noteLevels(noReset.noted, fiveHour(10, undefined)).levels).toEqual([])
    expect(noteLevels(noteLevels(noReset.noted, fiveHour(10, undefined)).noted, fiveHour(81, undefined)).levels).toEqual([80])
  })

  test("another session's warnings join only within one cycle", async () => {
    const mine: Tracks = { five_hour: { resetsAt: '2026-09-18T15:00:00Z', samples: [], warned: [80] } }
    const sameCycle: Tracks = { five_hour: { resetsAt: '2026-09-18T15:02:00Z', samples: [], warned: [80, 95] } }
    const oldCycle: Tracks = { five_hour: { resetsAt: '2026-09-18T10:00:00Z', samples: [], warned: [95] } }
    const warned = (stored: Tracks): number[] | undefined => joinTracks([fiveHour(96)], mine, stored).five_hour?.warned
    expect(warned(sameCycle)?.toSorted((a, b) => a - b)).toEqual([80, 95])
    expect(warned(oldCycle)).toEqual([80])
    expect(warned({})).toEqual([80])
    // Another window saw the limit restart, so the warnings of the time before it do not come back.
    expect(warned({ five_hour: { resetsAt: RESET, since: T0, samples: [], warned: [] } })).toEqual([])
  })
})

describe('sharing a reading between windows', () => {
  const at = (percent: number, since?: number): Track => ({ resetsAt: RESET, since, samples: [{ at: T0, percent }], warned: [] })

  test('a reload takes the higher of its own old value and the stored one, but never one from before a restart', async () => {
    const shown = (own: number, track: Track, now: number): number => newestReading(fiveHour(own), undefined, track, now).percentUsed
    expect(shown(18, at(25), T0 + MINUTE)).toBe(25)
    expect(shown(30, at(25), T0 + MINUTE)).toBe(30)
    expect(shown(98, at(3, T0 - HOUR), T0 + MINUTE)).toBe(3)
    // With no window sampling, the stored value is the older one.
    expect(shown(18, at(25), T0 + HOUR)).toBe(18)
  })

  test('the first answer of a new session counts, also when a window sampled lately', async () => {
    expect(newestReading(fiveHour(4), {}, at(3, T0 - HOUR), T0 + MINUTE).percentUsed).toBe(4)
    expect(newestReading(fiveHour(0), {}, at(98), T0 + MINUTE).percentUsed).toBe(0)
  })

  test('a limit without a reset time is never shared, because another account could own it', async () => {
    const mine: SessionRateLimit = { kind: 'spend_limit', percentUsed: 18 }
    expect(newestReading(mine, undefined, { samples: [{ at: T0, percent: 60 }], warned: [] }, T0 + MINUTE)).toEqual(mine)
  })
})

describe('text', () => {
  test('formats durations', async () => {
    expect(durationText(20_000)).toBe('<1m')
    expect(durationText(46 * MINUTE)).toBe('46m')
    expect(durationText(125 * MINUTE)).toBe('2h 5m')
    expect(durationText(180 * MINUTE)).toBe('3h')
    expect(durationText(5 * 24 * HOUR + 11 * HOUR + 59 * MINUTE)).toBe('5d 11h')
  })

  test('a time a week away or more carries its date, because its weekday names a nearer day', async () => {
    expect(clockText(T0 + 2 * DAY, T0)).toMatch(/^Sun \d\d:\d\d$/)
    expect(clockText(T0 + 7 * DAY, T0)).toMatch(/^25 Sep \d\d:\d\d$/)
    expect(clockText(T0 + 26 * DAY, T0)).toMatch(/^14 Oct \d\d:\d\d$/)
  })

  test('the sidebar names the limit that fills first with a countdown, the transcript line with a clock time', async () => {
    const tracks = readings([
      [0, 40],
      [30, 60],
    ])
    const now = T0 + 30 * MINUTE
    expect(shown([fiveHour(60)], tracks, now)).toBe('5h 60%, reset in 2h 30m · 5h hits 100% in ~1h')
    expect(logLine([fiveHour(60)], tracks, now)).toMatch(new RegExp(`^5h 60%, resets ${CLOCK} · 5h hits 100% at ~${CLOCK}$`))
  })

  test('the tool text gives each limit its use, reset, pace and forecast on one line', async () => {
    const tracks = readings([
      [0, 40],
      [30, 60],
    ])
    const now = T0 + 30 * MINUTE
    const text = toolText([fiveHour(60)], tracks, now)
    expect(text.split('\n')).toHaveLength(2)
    expect(text).toContain('5-hour limit: 60% used, resets ')
    expect(text).toContain('(in 2h 30m), pace +40.0%/h over the last 30m, reaches 100% at ')
    expect(text).toContain('(in ~1h) at this pace')
    expect(toolText([fiveHour(10)], {}, T0)).toContain('pace still measured')
    expect(toolText([], {}, T0)).toBe('No usage limits reported. A session on an API key reports none.')
  })

  test('the sidebar and the transcript line say so when no limit is reported', async () => {
    expect(shown([], {}, T0)).toBe('no usage limits reported yet')
    expect(logLine([], {}, T0)).toBe('no usage limits reported yet')
  })

  test('an ended limit takes no part in the forecast of the others', async () => {
    const now = T0 + 4 * HOUR
    const weekly: SessionRateLimit = { kind: 'seven_day', percentUsed: 8, resetsAt: '2026-09-20T00:00:00Z' }
    expect(logLine([fiveHour(100), weekly], {}, now)).toMatch(
      new RegExp(`^5h reset at ${CLOCK}, not read since · 7d 8%, resets ${CLOCK} · no limit fills before its reset$`),
    )
    expect(logLine([fiveHour(100)], {}, now)).toMatch(new RegExp(`^5h reset at ${CLOCK}, not read since$`))
  })

  test('a bar over 100% fills every cell and never overflows', async () => {
    expect(barCells(130, 10)).toEqual({ filled: '██████████', empty: '' })
    expect(barCells(25, 8)).toEqual({ filled: '██', empty: '░░░░░░' })
  })
})
