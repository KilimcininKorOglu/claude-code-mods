import { describe, expect, mock, test, tier, type Engine, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On, SessionRateLimit } from 'claude-code'

import { DEFAULT_MAX_POKES, RESET_MARGIN_MS, decide, isPersonOrigin, limitWait, limitWaitLines, eventLines, limitLines, limitLog, limitOf, MAX_DELAY_MS, POKE_TEXT, pokeDelay, pokeLines, pokeLog, statusText } from '../hooks/poke'

tier('user')

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the hooks of `seatSidebar` answer. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

type Bar = { open: boolean; sections: { key: string; title: string; lines: string[] }[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; title: string; lines: { text: string }[] }
    if (bar.open) bar.sections.push({ key: s.key, title: s.title, lines: s.lines.map(l => l.text) })
    return { value: bar.open }
  })
}

const run = (args: string): CommandRunInput => ({
  command: 'error-poke', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/**
 * The prompts submitted to the engine, how many the mod sent as the person's own words (`asUser`), the
 * logged lines, `drop` to make the engine drop a submitted prompt, `submitFails` to make it throw,
 * `hold` to make its answer wait, `storeFails` to make a settings read throw, the clock, the store every window shares, which a test writes as another window, and the commands registered.
 */
type World = { sent: string[]; asUser: number; logs: string[]; drop?: string; submitFails?: true; hold?: Promise<void>; storeFails?: true; clock: MockClock; limits: SessionRateLimit[]; store: Map<string, unknown>; commands: string[] }

function world(on: On): World {
  const w: World = { sent: [], asUser: 0, logs: [], clock: mock.clock(on), limits: [], store: new Map(), commands: [] }
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: w.limits } }))
  on('store.get', (_, e) => {
    if (w.storeFails === true) throw new Error('the store cannot be read')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => { w.commands.push(e.name); return { value: { command: e.name } } })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
  on('classic.SessionStart', () => ({}) as never)
  on('classic.StopFailure', () => ({}) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('prompt.submit', async (_, e) => {
    if (w.submitFails === true) throw new Error('the engine refused the prompt')
    w.sent.push(e.text)
    if (e.origin.kind === 'plugin' && e.origin.name === 'error-poke' && e.origin.asUser === true) w.asUser += 1
    await w.hold
    return w.drop === undefined ? { text: e.text } : { drop: w.drop }
  })
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u/app' })
}

/**
 * One main-loop turn that ended with `reason`. A refused turn needs a refusal payload and no test drives
 * one; `decide` covers that case.
 */
async function ended($: Engine, w: World, reason: 'answer' | 'aborted' | 'error', turnId = 't1'): Promise<void> {
  await $.turn.complete({ answer: 'done', durationMs: 10, isAborted: reason === 'aborted', turnId, reason })
  // The continue prompt waits on a timer, and is submitted without awaiting it; moving the clock past
  // the longest wait lets it and its answer run.
  await w.clock.advance(MAX_DELAY_MS)
}

/** The engine's own word on the error, which comes just before the end of the turn it killed. */
async function stopFailure($: Engine, error = 'server_error', text = 'API Error: 529 Overloaded.'): Promise<void> {
  await $.classic.StopFailure({ hook_event_name: 'StopFailure', error, last_assistant_message: text, session_id: 's1', transcript_path: '/Users/u/s1.jsonl', cwd: '/Users/u/app' } as never)
}

/**
 * One main-loop turn an API error of kind `error` ended, as the engine raises it: `StopFailure`, then the
 * turn's end. The continue prompt still waits.
 */
async function fails($: Engine, error = 'server_error', text = 'API Error: 529 Overloaded.'): Promise<void> {
  await stopFailure($, error, text)
  await $.turn.complete({ answer: '', durationMs: 10, isAborted: false, turnId: 't1', reason: 'error' })
}

describe('usage limits', () => {
  const NOW = Date.parse('2026-09-26T12:00:00Z')
  const at = (h: number): string => new Date(NOW + h * 3_600_000).toISOString()

  test('a full limit holds the prompt until its reset, the latest of several full ones', () => {
    const limits = [{ kind: 'five_hour', percentUsed: 100, resetsAt: at(2) }, { kind: 'seven_day', percentUsed: 100, resetsAt: at(30) }, { kind: 'spend_limit', percentUsed: 40, resetsAt: at(1) }]
    expect(limitWait(limits, 'API Error: Request rejected (429)', NOW)).toEqual({ kind: 'seven_day', until: Date.parse(at(30)) + RESET_MARGIN_MS })
  })

  test('the limit the error names is waited for, not another full one that resets days later', () => {
    const limits = [{ kind: 'five_hour', percentUsed: 100, resetsAt: at(3) }, { kind: 'seven_day:Fable', percentUsed: 100, resetsAt: at(96) }]
    expect(limitWait(limits, "You've hit your 5-hour limit · resets 6:00pm (Europe/Istanbul)", NOW)).toEqual({ kind: 'five_hour', until: Date.parse(at(3)) + RESET_MARGIN_MS })
  })

  test('a named limit the session has no reading of takes the usual wait, not another full limit\'s days', () => {
    const limits = [{ kind: 'seven_day:Fable', percentUsed: 100, resetsAt: at(96) }]
    expect(limitWait(limits, "You've hit your 5-hour limit · resets 6:00pm (Europe/Istanbul)", NOW)).toBe(undefined)
  })

  test("Claude Code's own limit text waits for the limit it names when none reads 100%", () => {
    const week = { kind: 'seven_day', percentUsed: 60, resetsAt: at(30) }
    const limits = [{ kind: 'five_hour', percentUsed: 40, resetsAt: at(2) }, week]
    for (const name of ['session', '5-hour']) {
      expect(limitWait(limits, `You've hit your ${name} limit · resets 2:00pm (Europe/Istanbul)`, NOW), name).toEqual({ kind: 'five_hour', until: Date.parse(at(2)) + RESET_MARGIN_MS })
    }
    expect(limitWait(limits, "You've hit your weekly limit · resets 7am (Europe/Istanbul)", NOW)).toEqual({ kind: 'seven_day', until: Date.parse(at(30)) + RESET_MARGIN_MS })
    // A reset just past leaves no reading of the limit, and the weekly one would hold the prompt for days.
    expect(limitWait([week], "You've hit your 5-hour limit · resets 12:00pm (Europe/Istanbul)", NOW)).toBe(undefined)
  })

  test('a wait of a day or more names the day', () => {
    const until = new Date(2026, 8, 30, 7, 5).getTime()
    expect(limitWaitLines({ kind: 'seven_day', until }, until - 100 * 3_600_000, 1, 99)[0]?.text).toBe('the turn hit the 7d usage limit, continuing at Sep 30, 07:05 (in 100 h 0 min) (1/99)')
    expect(limitWaitLines({ kind: 'five_hour', until }, until - 3 * 3_600_000, 1, 99)[0]?.text).toBe('the turn hit the 5h usage limit, continuing at 07:05 (in 3 h 0 min) (1/99)')
  })

  test('another error, or a reset already past, keeps the usual backoff', () => {
    expect(limitWait([{ kind: 'five_hour', percentUsed: 80, resetsAt: at(2) }], 'API Error: 529 Overloaded.', NOW)).toBe(undefined)
    expect(limitWait([{ kind: 'five_hour', percentUsed: 100, resetsAt: at(-1) }], "You've hit your session limit", NOW)).toBe(undefined)
    expect(limitWait([], "You've hit your weekly limit", NOW)).toBe(undefined)
  })
})

describe('error-poke', () => {
  test('a turn a usage limit stopped sends one prompt after the reset, not the backoff before it', async ($, on) => {
    const w = world(on)
    await started($)
    const now = w.clock.now()
    w.limits = [{ kind: 'five_hour', percentUsed: 100, resetsAt: new Date(now + 2 * 3_600_000).toISOString() }]
    await fails($, 'rate_limit', "You've hit your session limit · resets 2:00pm (Europe/Istanbul)")
    expect(w.logs.at(-1)).toMatch(/^the turn hit the 5h usage limit, continuing at \d\d:\d\d \(in 2 h 5 min\) \(1\/99\)$/)
    await w.clock.advance(2 * 3_600_000)
    expect(w.sent).toEqual([])
    await w.clock.advance(RESET_MARGIN_MS)
    expect(w.sent).toEqual([POKE_TEXT])
  })

  test("Claude Code's own continue after the reset takes the place of the mod's", async ($, on) => {
    const w = world(on)
    await started($)
    w.limits = [{ kind: 'five_hour', percentUsed: 100, resetsAt: new Date(w.clock.now() + 3_600_000).toISOString() }]
    await fails($, 'rate_limit', "You've hit your 5-hour limit · resets 2:00pm (Europe/Istanbul)")
    // Two minutes after the reset is later than any of the nine sessions measured (35 to 110 s).
    await w.clock.advance(3_600_000 + 120_000)
    await $.prompt.submit({ text: 'Your usage limit has reset.', wait: false, origin: { kind: 'auto-continuation' } })
    await w.clock.advance(3_600_000)
    expect(w.sent).toEqual(['Your usage limit has reset.'])
  })

  test('a lost connection while a limit is full, as with usage credits, takes the usual wait', async ($, on) => {
    const w = world(on)
    await started($)
    w.limits = [{ kind: 'five_hour', percentUsed: 100, resetsAt: new Date(w.clock.now() + 2 * 3_600_000).toISOString() }]
    await fails($, 'server_error', 'API Error: Connection lost mid-response. The response above may be incomplete.')
    await w.clock.advance(5_000)
    expect(w.sent).toEqual([POKE_TEXT])
  })

  test("a gateway's usage limit is tried every half hour, also while a limit of the session reads full", async ($, on) => {
    const w = world(on)
    await started($)
    // The session's own limit says nothing of the other provider's, so its reset is not waited for.
    w.limits = [{ kind: 'seven_day', percentUsed: 100, resetsAt: new Date(w.clock.now() + 90 * 3_600_000).toISOString() }]
    const text = 'API Error: Request rejected (429) · [1308][Usage limit reached for 5 hour. Your limit will reset at 2026-10-16 13:58:19][20261016095819]'
    for (const n of [1, 2, 3]) {
      await fails($, 'rate_limit', text)
      expect(w.logs.at(-1)).toBe(`the turn died on an API error, continuing in 30 min (${n}/99)`)
      await w.clock.advance(1_799_999)
      expect(w.sent, String(n)).toHaveLength(n - 1)
      await w.clock.advance(1)
      expect(w.sent, String(n)).toHaveLength(n)
    }
    // Another failure in the same stretch goes back to the usual waits.
    await fails($)
    expect(w.logs.at(-1)).toBe('the turn died on an API error, continuing in 2 min (4/99)')
  })

  test('an error another try does not fix gets one line and no prompt, a lost login is tried again', async ($, on) => {
    const w = world(on)
    await started($)
    // The kinds the engine's own documentation says will not clear, and the ones an account has to settle.
    for (const error of ['invalid_request', 'model_not_found', 'billing_error', 'account_on_hold', 'verification_required', 'oauth_org_not_allowed']) {
      await fails($, error, 'API Error: 400')
      await w.clock.advance(MAX_DELAY_MS)
      expect(w.sent, error).toEqual([])
      expect(w.logs.at(-1), error).toBe(`the turn died on an API error another try does not fix (${error.replaceAll('_', ' ')}), so no continue prompt goes out. Send a prompt once it is fixed.`)
    }
    await fails($, 'authentication_failed', 'Login expired · Please run /login')
    await w.clock.advance(5_000)
    expect(w.sent).toEqual([POKE_TEXT])
  })

  test('only an API error asks for a continue prompt', () => {
    expect(decide('error', undefined, 0, DEFAULT_MAX_POKES)).toBe('poke')
    expect(decide('error', 'server_error', DEFAULT_MAX_POKES, DEFAULT_MAX_POKES)).toBe('limit')
    for (const reason of ['answer', 'aborted', 'refusal']) expect(decide(reason, undefined, 0, DEFAULT_MAX_POKES), reason).toBe('idle')
    expect(statusText(true, 2, DEFAULT_MAX_POKES, 'error')).toBe('on · 2/99 continue prompts in a row · last turn: error')
    expect(statusText(false, 0, DEFAULT_MAX_POKES, undefined)).toBe('off · 0/99 continue prompts in a row · no turn has ended yet')
  })

  test('a turn killed by an API error gets one continue prompt, and the person reads one line', async ($, on) => {
    const w = world(on)
    await started($)
    await ended($, w, 'error')
    expect(w.sent).toEqual([POKE_TEXT])
    // The prompt goes out as the person's own words, so the model reads it without the plugin frame.
    expect(w.asUser).toBe(1)
    expect(w.logs).toEqual(['the turn died on an API error, continuing in 5 s (1/99)'])
    expect((await $.command.run(run(''))).text).toBe('on · 1/99 continue prompts in a row · last turn: error')
  })

  test('each continue prompt waits longer than the last, and a prompt of the person cancels the wait', async ($, on) => {
    expect([1, 2, 3, 4, 5, 6].map(n => pokeDelay(n))).toEqual([5_000, 15_000, 45_000, 135_000, 300_000, 300_000])
    expect(pokeLog(4, 99)).toBe('the turn died on an API error, continuing in 2 min (4/99)')
    const w = world(on)
    await started($)
    await $.turn.complete({ answer: 'done', durationMs: 10, isAborted: false, turnId: 't1', reason: 'error' })
    await w.clock.advance(4_999)
    expect(w.sent).toEqual([])
    await w.clock.advance(1)
    expect(w.sent).toEqual([POKE_TEXT])
    await $.turn.complete({ answer: 'done', durationMs: 10, isAborted: false, turnId: 't2', reason: 'error' })
    await w.clock.advance(5_000)
    expect(w.sent).toHaveLength(1)
    // The person speaks during the second wait: the count resets and the waiting prompt never goes out.
    await $.prompt.submit({ text: 'I will take it from here', wait: false, origin: { kind: 'composer' } })
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual([POKE_TEXT, 'I will take it from here'])
  })

  test('a prompt waiting at a /clear, a resume or a branch does not reach the new conversation', async ($, on) => {
    const w = world(on)
    await started($)
    const change = (source: string) => $.classic.SessionStart({ hook_event_name: 'SessionStart', source, session_id: 's2', transcript_path: '/Users/u/s2.jsonl', cwd: '/Users/u/app' } as never)
    for (const source of ['clear', 'resume', 'fork']) {
      await fails($)
      await change(source)
      await w.clock.advance(MAX_DELAY_MS)
      expect(w.sent, source).toEqual([])
      expect((await $.command.run(run(''))).text, source).toMatch(/^on · 0\/99 .* no turn has ended yet$/)
    }
    // A compaction keeps the conversation, so the work that died still waits to be continued.
    await fails($)
    await change('compact')
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual([POKE_TEXT])
  })

  test('a prompt the person queued behind the turn that died replaces the continue prompt', async ($, on) => {
    const w = world(on)
    await started($)
    const queue = (text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, turnId: 't1' })
    await queue('do the other thing')
    await fails($)
    await $.turn.start({ text: 'do the other thing', turnId: 't2' })
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual(['do the other thing'])
    // The model read this one inside the turn that died, so no turn of its own starts, and the work is still cut off.
    await queue('use the blue one')
    await fails($)
    await $.turn.start({ text: 'a background task ended', turnId: 't3' })
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual(['do the other thing', 'use the blue one', POKE_TEXT])
  })

  test('an answered or interrupted turn sends nothing', async ($, on) => {
    const w = world(on)
    await started($)
    await ended($, w, 'answer')
    await ended($, w, 'aborted', 't2')
    expect(w.sent).toEqual([])
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toContain('last turn: aborted')
  })

  test('a queued prompt whose turn starts before the dead turn has ended here replaces it too', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.submit({ text: 'do the other thing', wait: false, origin: { kind: 'composer' }, turnId: 't1' })
    await stopFailure($)
    // The hooks beneath hold the end of the turn, so the next one starts first.
    await $.turn.start({ text: 'do the other thing', turnId: 't2' })
    await $.turn.complete({ answer: '', durationMs: 10, isAborted: false, turnId: 't1', reason: 'error' })
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual(['do the other thing'])
  })

  test('a slash command submitted while the turn is still ending replaces the continue prompt', async ($, on) => {
    const w = world(on)
    await started($)
    await stopFailure($)
    await $.prompt.submit({ text: '/init', wait: false, origin: { kind: 'composer' } })
    await $.turn.complete({ answer: '', durationMs: 10, isAborted: false, turnId: 't1', reason: 'error' })
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual(['/init'])
  })

  test("a keep-warm turn of cache-warm that dies is not continued, a turn after it is", async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.submit({ text: 'Answer with one word.', wait: false, origin: { kind: 'plugin', name: 'cache-warm' } })
    await $.turn.start({ text: 'Answer with one word.', turnId: 't1' })
    await fails($)
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual(['Answer with one word.'])
    await $.turn.start({ text: 'a background task ended', turnId: 't2' })
    await fails($)
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual(['Answer with one word.', POKE_TEXT])
  })

  test('a turn the person interrupts cancels the waiting continue prompt', async ($, on) => {
    const w = world(on)
    await started($)
    await fails($)
    // A background task's turn ran during the wait, and the person pressed Esc on it.
    await ended($, w, 'aborted', 't2')
    expect(w.sent).toEqual([])
  })

  test('the prompts stop at the limit, say so once, and a prompt of the person resets the count', async ($, on) => {
    const w = world(on)
    await started($)
    for (let i = 0; i < DEFAULT_MAX_POKES + 2; i++) await ended($, w, 'error', `t${i}`)
    expect(w.sent).toHaveLength(DEFAULT_MAX_POKES)
    expect(w.logs.filter(l => l.startsWith('stopped after'))).toEqual([
      'stopped after 99 continue prompts; the API keeps failing. Send a prompt to reset the count.',
    ])
    await $.prompt.submit({ text: 'go on then', wait: false, origin: { kind: 'composer' } })
    expect((await $.command.run(run(''))).text).toContain('0/99 continue prompts')
    await ended($, w, 'error', 'again')
    expect(w.sent).toHaveLength(DEFAULT_MAX_POKES + 2)
  })

  test('a turn the API answered ends the row, so the next failure waits seconds again', async ($, on) => {
    const w = world(on)
    await started($)
    for (let i = 0; i < 5; i++) await ended($, w, 'error', `t${i}`)
    await ended($, w, 'answer', 'answered')
    await fails($)
    expect(w.logs.at(-1)).toBe('the turn died on an API error, continuing in 5 s (1/99)')
  })

  test('only a prompt of the person counts: typed, bridge, SDK, Slack ping, UI follow-up or a prompt-deck press', () => {
    for (const kind of ['composer', 'bridge', 'sdk', 'slack-ping', 'auto-continuation']) expect(isPersonOrigin({ kind }), kind).toBe(true)
    expect(isPersonOrigin({ kind: 'plugin', name: 'prompt-deck' })).toBe(true)
    for (const name of ['cache-warm', 'self-command', 'error-poke', 'prompt-deckx', 'Prompt-Deck', '']) expect(isPersonOrigin({ kind: 'plugin', name }), name).toBe(false)
    expect(isPersonOrigin({ kind: 'plugin' })).toBe(false)
    for (const kind of ['peer', 'peer-send-message', 'task-notification', 'scheduled-trigger', 'coordinator', 'observer', 'channel', 'unclassified', '']) expect(isPersonOrigin({ kind }), kind).toBe(false)
    expect(isPersonOrigin({})).toBe(false)
    expect(isPersonOrigin(undefined)).toBe(false)
  })

  test('a prompt-deck press resets the count, a prompt another plugin sent does not', async ($, on) => {
    const w = world(on)
    await started($)
    await $.command.run(run('limit 1'))
    await ended($, w, 'error', 't1')
    await ended($, w, 'error', 't2')
    const pokes = (): number => w.sent.filter(t => t === POKE_TEXT).length
    expect(pokes()).toBe(1)
    await $.prompt.submit({ text: 'warm', wait: false, origin: { kind: 'plugin', name: 'cache-warm' } })
    await ended($, w, 'error', 't3')
    expect(pokes()).toBe(1)
    await $.prompt.submit({ text: 'devam et', wait: false, origin: { kind: 'plugin', name: 'prompt-deck' } })
    await ended($, w, 'error', 't4')
    expect(pokes()).toBe(2)
  })

  test('a reload keeps the count, so the limit still stands until the person speaks', async ($, on) => {
    const w = world(on)
    await started($)
    await $.command.run(run('limit 2'))
    for (let i = 0; i < 3; i++) await ended($, w, 'error', `t${i}`)
    expect(w.sent).toHaveLength(2)
    // A reload runs session.start again over the same conversation.
    await started($)
    await ended($, w, 'error', 'after-reload')
    expect(w.sent).toHaveLength(2)
    expect((await $.command.run(run(''))).text).toContain('2/2 continue prompts')
  })

  test('off sends nothing, and on sends again', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('off'))).text).toContain('off · 0/99')
    await ended($, w, 'error')
    expect(w.sent).toEqual([])
    await $.command.run(run('on'))
    await ended($, w, 'error', 't2')
    expect(w.sent).toEqual([POKE_TEXT])
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    await ended($, w, 'error')
    expect(w.sent).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off · 0/99 continue prompts in a row · last turn: error')
    // On again with a limit of 1: one prompt goes out, and the next failure stops at the limit.
    w.store.set('enabled', true)
    w.store.set('limit', 1)
    await ended($, w, 'error', 't2')
    await ended($, w, 'error', 't3')
    expect(w.sent).toEqual([POKE_TEXT])
    expect(w.logs.at(-1)).toBe('stopped after 1 continue prompts; the API keeps failing. Send a prompt to reset the count.')
    expect((await $.command.run(run(''))).text).toBe('on · 1/1 continue prompts in a row · last turn: error')
    // A prompt waiting on its timer is not sent once another window turned the mod off.
    await $.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' } })
    await $.turn.complete({ answer: 'done', durationMs: 10, isAborted: false, turnId: 't4', reason: 'error' })
    w.store.set('enabled', false)
    await w.clock.advance(MAX_DELAY_MS)
    expect(w.sent).toEqual([POKE_TEXT, 'go'])
    // The off read there starts the count again, as /error-poke off does.
    expect((await $.command.run(run(''))).text).toBe('off · 0/1 continue prompts in a row · last turn: error')
  })

  test('the limit the person sets holds, and an argument it cannot read changes nothing', async ($, on) => {
    const w = world(on)
    await started($)
    for (const bad of ['0', '1000', 'many', '']) expect(limitOf(bad), bad).toBe(undefined)
    expect(limitOf('2')).toBe(2)
    expect((await $.command.run(run('limit x'))).text).toBe('limit expects a whole number from 1 to 999')
    expect((await $.command.run(run('limit 2'))).text).toBe('limit 2: at most 2 continue prompt(s) go out for one stretch of failures')
    for (let i = 0; i < 4; i++) await ended($, w, 'error', `t${i}`)
    expect(w.sent).toHaveLength(2)
    expect(w.logs.at(-1)).toBe('stopped after 2 continue prompts; the API keeps failing. Send a prompt to reset the count.')
    expect((await $.command.run(run(''))).text).toContain('2/2 continue prompts')
  })

  test('a continue prompt the engine drops or refuses is reported, and nothing is sent again', async ($, on) => {
    const w = world(on)
    w.drop = 'the session is busy'
    await started($)
    await ended($, w, 'error')
    expect(w.sent).toEqual([POKE_TEXT])
    expect(w.logs.at(-1)).toBe('the continue prompt was dropped: the session is busy')
    w.drop = undefined
    w.submitFails = true
    await ended($, w, 'error', 't2')
    expect(w.sent).toEqual([POKE_TEXT])
    expect(w.logs.at(-1)).toMatch(/^the continue prompt was not submitted: /)
  })

  test('a prompt whose answer comes after off is not reported', async ($, on) => {
    const w = world(on)
    w.drop = 'the session is busy'
    let release = (): void => undefined
    w.hold = new Promise<void>(resolve => { release = resolve })
    await started($)
    await fails($)
    await w.clock.advance(5_000)
    expect(w.sent).toEqual([POKE_TEXT])
    await $.command.run(run('off'))
    const before = [...w.logs]
    release()
    await w.clock.settle()
    expect(w.logs).toEqual(before)
  })

  // Measured: a store file that is no JSON makes every read of it throw.
  test('the command is registered when the store cannot be read', async ($, on) => {
    const w = world(on)
    w.storeFails = true
    await started($)
    expect(w.commands).toEqual(['error-poke'])
  })

  test('settings that cannot be read when the wait ends are reported, and nothing is sent', async ($, on) => {
    const w = world(on)
    await started($)
    await fails($)
    w.storeFails = true
    await w.clock.advance(5_000)
    expect(w.sent).toEqual([])
    expect(w.logs.at(-1)).toMatch(/^the continue prompt was not submitted: /)
  })

  withSidebar('an open sidebar takes the lines and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    await started($)
    await ended($, w, 'error')
    expect(bar.sections).toEqual([{ key: 'poke-1', title: 'turn continued after an API error', lines: ['the turn died on an API error, continuing in 5 s (1/99)'] }])
    expect(w.logs).toEqual([])
  })

  test('the sidebar lines colour the API error red and the count faint, yellow near the limit', () => {
    expect(pokeLines(1, 99)).toEqual([{
      text: pokeLog(1, 99),
      parts: [{ text: 'the turn died on an ' }, { text: 'API error', kind: 'error' }, { text: ', continuing in 5 s ' }, { text: '(1/99)', kind: 'dim' }],
    }])
    expect(pokeLines(90, 99)[0]?.parts?.at(-1)).toEqual({ text: '(90/99)', kind: 'warn' })
    expect(pokeLines(89, 99)[0]?.parts?.at(-1)).toEqual({ text: '(89/99)', kind: 'dim' })
    expect(limitLines(2)).toEqual([{
      text: limitLog(2),
      parts: [{ text: 'stopped after 2 continue prompts', kind: 'error' }, { text: '; the API keeps failing. ' }, { text: 'Send a prompt to reset the count.', kind: 'dim' }],
    }])
    expect(eventLines('the continue prompt was dropped', 'busy')).toEqual([
      { text: 'the continue prompt was dropped: busy', parts: [{ text: 'the continue prompt was dropped', kind: 'error' }, { text: ': busy' }] },
    ])
  })
})
