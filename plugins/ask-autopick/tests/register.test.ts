import { describe, expect, mock, test, tier, type Engine, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { bareError, isNewFailure, minutesOf, pickedLine, picksOf, waitsLine, waitsLog } from '../hooks/pick'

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

type Bar = { open: boolean; entries: { key: string; lines: string[] }[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; lines: { text: string }[] }
    if (bar.open) bar.entries.push({ key: s.key, lines: s.lines.map(l => l.text) })
    return { value: bar.open }
  })
}

const run = (args: string): CommandRunInput => ({
  command: 'ask-autopick', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const COLOR = { question: 'Renk?', options: [{ label: 'Mavi (Recommended)' }, { label: 'Kırmızı' }] }

/**
 * Another mod that asks the person with `$.ui.ask`, which raises an AskUserQuestion `tool.call`: `/asker`
 * writes the label it got. Its hook runs apart from this file, so the question is spelled out here again.
 */
const ASKER: Plugin = {
  name: 'asker',
  register(on) {
    on('command.run', { command: 'asker' }, async $ => {
      return { text: await $.ui.ask('Renk?', ['Mavi (Recommended)', 'Kırmızı']) }
    })
  },
}
/** Like ASKER, but `/asker` writes why the ask rejected, so a dismissed dialog reaches the test as text. */
const DISMISSED_ASKER: Plugin = {
  name: 'asker',
  register(on) {
    on('command.run', { command: 'asker' }, async $ => {
      try {
        return { text: await $.ui.ask('Renk?', ['Mavi (Recommended)', 'Kırmızı']) }
      } catch (err) {
        return { text: `rejected: ${(err as Error).message}` }
      }
    })
  },
}
const SIZE = { question: 'Boyut?', options: [{ label: 'Büyük (Önerilen)' }, { label: 'Küçük' }] }

/**
 * The dialog beneath the mod: it stays open until the test answers it with `answer`, and records whether
 * it was left open when the call returned. `logs` holds the lines the mod wrote; `store` is the store
 * every window shares, which a test writes as another window.
 */
type World = {
  clock: MockClock
  logs: string[]
  store: Map<string, unknown>
  /** How many dialogs the engine raised. */
  asked: number
  answer?: (label: string) => void
  /**
   * The person closes the dialog without an answer, which the engine settles as rejected. The test engine
   * reports a rejecting world hook as `no implementation for tool.call`, not with its own message.
   */
  dismiss?: () => void
  answerOnRead?: string
  /** The person closes the dialog while the mod reads its settings once the wait ran out. */
  dismissOnRead?: boolean
  /** The store cannot be read. */
  failStore?: boolean
  /** The store refuses every write. */
  failSet?: boolean
  /** The next read of the wait waits for this promise, so a test can step in between the two reads. */
  holdMinutes?: Promise<void>
  /** The engine refuses the mod's command. */
  failRegister?: boolean
  /** The session start fails beneath the mod. */
  failStart?: boolean
  /** `$.clock.after` cannot set a timer. */
  failTimer?: boolean
  /**
   * The engine refuses the call at once as outside the tool's schema: no dialog opens and the call
   * resolves with the error result (measured live with options given as a string).
   */
  refuse?: boolean
}

/** The test's `on`, with the `clock.after` hook `mock.clock` registers made to fail while `fails` answers true. */
function failingTimer(on: On, fails: () => boolean): On {
  const register = on as unknown as (...args: unknown[]) => unknown
  return ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.after') return register(event, ...rest)
    const answer = rest.at(-1) as (...args: unknown[]) => unknown
    const guarded = (...args: unknown[]): unknown => {
      if (fails()) throw new Error('the timer cannot be set')
      return answer(...args)
    }
    return register(event, ...rest.slice(0, -1), guarded)
  }) as unknown as On
}

function world(on: On, store: Record<string, unknown> = {}): World {
  const w: World = { clock: mock.clock(failingTimer(on, () => w.failTimer === true)), logs: [], store: new Map(Object.entries(store)), asked: 0 }
  on('store.get', async (_, e) => {
    if (w.failStore === true) throw new Error('the store cannot be read')
    // The person answers while the mod reads its settings once the wait ran out.
    if (w.answerOnRead !== undefined) w.answer?.(w.answerOnRead)
    if (w.dismissOnRead === true) w.dismiss?.()
    const hold = e.key === 'minutes' ? w.holdMinutes : undefined
    w.holdMinutes = e.key === 'minutes' ? undefined : w.holdMinutes
    await hold
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    if (w.failSet === true) throw new Error('the store refuses the write')
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => {
    if (w.failStart === true) throw new Error('the session cannot start')
    return { cwd: e.cwd }
  })
  on('command.register', (_, e) => {
    if (w.failRegister === true) throw new Error('the command cannot be registered')
    return { value: { command: e.name } }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('tool.call', { tool: /^AskUserQuestion$/ }, (_, e) => new Promise((resolve, reject) => {
    if (w.refuse === true) {
      resolve({ result: 'InputValidationError: options: expected array' } as never)
      return
    }
    w.asked++
    // A call outside the tool's schema reaches the dialog too, so its questions may be no list.
    const questions = (e as unknown as { questions?: unknown }).questions
    const q = Array.isArray(questions) ? (questions[0] as { question?: string } | undefined)?.question ?? '' : ''
    w.answer = label => resolve({ result: { answers: { [q]: label } } } as never)
    w.dismiss = () => reject(new Error('the dialog was dismissed'))
  }))
  return w
}

/** Makes the next read of the wait stop until the returned function is called. */
function holdNextWaitRead(w: World): () => void {
  let release = (): void => undefined
  w.holdMinutes = new Promise<void>(resolve => { release = resolve })
  return () => release()
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
}

const ask = ($: Engine, questions: unknown[]) => $.tool.call({ tool: 'AskUserQuestion', questions } as never)

type Answered = { result?: { answers?: Record<string, string> }; context?: string[] }

describe('ask-autopick', () => {
  test('is off after an install, so a question waits for the person however long it takes', async ($, on) => {
    const w = world(on)
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(60 * 60_000)
    w.answer?.('Kırmızı')
    expect(((await call) as Answered).result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    expect(w.logs).toEqual([])
  })

  test('once on, a question unanswered for 10 minutes gets its recommended option, and the model is told', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('on'))).text).toBe('on · a question unanswered for 10 min gets its recommended option')
    const call = ask($, [COLOR, SIZE])
    await w.clock.advance(10 * 60_000 - 1)
    await w.clock.advance(1)
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Mavi (Recommended)', 'Boyut?': 'Büyük (Önerilen)' })
    expect(r.context?.[0]).toContain('did not answer within 10 minutes')
    expect(w.logs).toEqual(['no answer in 10 min, picked the recommended option: Renk? → Mavi (Recommended); Boyut? → Büyük (Önerilen)'])
  })

  withSidebar('an open sidebar takes the pick, and the transcript stays clean', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    const bar: Bar = { open: true, entries: [] }
    seatSidebar(on, bar)
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(60_000)
    await call
    await w.clock.settle()
    expect(bar.entries).toEqual([{ key: 'picked', lines: ['no answer in 1 min, picked the recommended option: Renk? → Mavi (Recommended)'] }])
    expect(w.logs).toEqual([])
  })

  withSidebar('a closed sidebar leaves the pick to the transcript line', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    const bar: Bar = { open: false, entries: [] }
    seatSidebar(on, bar)
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(60_000)
    await call
    await w.clock.settle()
    expect(bar.entries).toEqual([])
    expect(w.logs).toEqual(['no answer in 1 min, picked the recommended option: Renk? → Mavi (Recommended)'])
  })

  test('an answer before the wait ends is the person\'s, and nothing is picked later', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 2 })
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(60_000)
    w.answer?.('Kırmızı')
    expect(((await call) as Answered).result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    await w.clock.advance(5 * 60_000)
    expect(w.logs).toEqual([])
  })

  test('an answer that lands as the wait runs out is the person\'s, not the pick', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 2 })
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(60_000)
    w.answerOnRead = 'Kırmızı'
    await w.clock.advance(60_000)
    const r = (await call) as Answered
    await w.clock.settle()
    expect(r.result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    expect(r.context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  test('a dialog the person closes as the wait runs out reaches the caller as closed, with no pick and no line', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 2 })
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(60_000)
    w.dismissOnRead = true
    const settled = call.then(() => 'answered', () => 'rejected')
    await w.clock.advance(60_000)
    expect(await settled).toBe('rejected')
    await w.clock.settle()
    expect(w.logs).toEqual([])
  })

  test('a question another mod asks waits for the person, also while on', { plugins: [ASKER] }, async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const call = $.command.run({ ...run(''), command: 'asker' })
    await w.clock.advance(30 * 60_000)
    w.answer?.('Kırmızı')
    expect((await call).text).toBe('Kırmızı')
    expect(w.logs).toEqual([])
  })

  test('a call with no question is never answered with an empty pick', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const call = ask($, [])
    await w.clock.advance(30 * 60_000)
    w.answer?.('Kırmızı')
    expect(((await call) as Answered).context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  test('a call whose questions are no list is the engine\'s to refuse, with no entry from the mod', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    for (const questions of ['Renk?', { 0: COLOR }, null, undefined]) {
      const call = $.tool.call({ tool: 'AskUserQuestion', questions } as never)
      await w.clock.advance(30 * 60_000)
      w.answer?.('Kırmızı')
      const r = (await call) as Answered
      expect(r.result?.answers, JSON.stringify(questions)).toEqual({ '': 'Kırmızı' })
      expect(r.context, JSON.stringify(questions)).toBe(undefined)
    }
    expect(w.asked).toBe(4)
    expect(w.logs).toEqual([])
  })

  // The model writes the call: an option or a question text outside the tool's schema gets no pick and no failure line.
  test('a question whose options or text are outside the schema waits for the person, with no failure line', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const odd = [
      { question: 'Renk?', options: [null, { label: 'Mavi (Recommended)' }] },
      { question: 'Renk?', options: [{ label: 'Mavi (Recommended)' }, null] },
      { question: 'Renk?', options: [{ label: 'Mavi (Recommended)' }, { label: 3 }] },
      { question: 7, options: [{ label: 'Mavi (Recommended)' }, { label: 'Kırmızı' }] },
    ]
    for (const q of odd) {
      w.logs.length = 0
      const call = ask($, [q])
      await w.clock.advance(60_000)
      expect(w.logs, JSON.stringify(q)).toEqual([waitsLog(1)])
      w.answer?.('Kırmızı')
      expect(((await call) as Answered).context, JSON.stringify(q)).toBe(undefined)
    }
    expect(w.asked).toBe(4)
  })

  test('a stored setting the mod never writes reads as off and as the 10-minute wait, and stays stored', async ($, on) => {
    const w = world(on)
    await started($)
    for (const enabled of ['true', 1, {}]) {
      w.store.set('enabled', enabled)
      expect((await $.command.run(run(''))).text, JSON.stringify(enabled)).toBe('off · questions wait for you; /ask-autopick on picks the recommended option after 10 min')
      expect(w.store.get('enabled')).toBe(enabled)
    }
    w.store.set('enabled', true)
    for (const minutes of ['5', 0, 121, 1.5, -3, Number.NaN, 1e3, null]) {
      w.store.set('minutes', minutes)
      expect((await $.command.run(run(''))).text, String(minutes)).toBe('on · a question unanswered for 10 min gets its recommended option')
      expect(w.store.get('minutes')).toBe(minutes)
    }
    // The question waits the default too: a '5' read as 5 minutes would pick halfway.
    w.store.set('minutes', '5')
    const call = ask($, [COLOR])
    await w.clock.advance(5 * 60_000)
    expect(w.logs).toEqual([])
    await w.clock.advance(5 * 60_000)
    expect(((await call) as Answered).context?.[0]).toContain('did not answer within 10 minutes')
    expect(w.logs).toEqual(['no answer in 10 min, picked the recommended option: Renk? → Mavi (Recommended)'])
  })

  test('a question with no single recommended option says it waits once the wait ran out, and not before', async ($, on) => {
    const w = world(on, { enabled: true })
    await started($)
    const call = ask($, [COLOR, { question: 'Ad?', options: [{ label: 'a' }, { label: 'b' }] }])
    await w.clock.advance(10 * 60_000 - 1)
    expect(w.logs).toEqual([])
    await w.clock.advance(1)
    expect(w.logs).toEqual(['a question has no recommended first option or takes several answers, so it waits for you past 10 min'])
    await w.clock.advance(30 * 60_000)
    w.answer?.('Mavi (Recommended)')
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Mavi (Recommended)' })
    expect(r.context).toBe(undefined)
    expect(w.logs).toEqual(['a question has no recommended first option or takes several answers, so it waits for you past 10 min'])
  })

  test('a question with no single recommended option that is answered within the wait gets no entry', async ($, on) => {
    const w = world(on, { enabled: true })
    await started($)
    const call = ask($, [{ question: 'Ad?', options: [{ label: 'a' }, { label: 'b' }] }])
    await w.clock.advance(5 * 60_000)
    w.answer?.('b')
    expect(((await call) as Answered).result?.answers).toEqual({ 'Ad?': 'b' })
    await w.clock.advance(30 * 60_000)
    expect(w.logs).toEqual([])
  })

  test('a question the engine refuses at once as outside the schema gets no entry', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    w.refuse = true
    const r = await ask($, [{ question: 'Renk?', options: 'Mavi (Recommended)' }])
    expect(r).toEqual({ result: 'InputValidationError: options: expected array' })
    await w.clock.advance(30 * 60_000)
    expect(w.asked).toBe(0)
    expect(w.logs).toEqual([])
  })

  test('a question with no single recommended option gets no entry once another window turned the mod off', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const call = ask($, [{ question: 'Ad?', options: [{ label: 'a' }, { label: 'b' }] }])
    await w.clock.advance(30_000)
    w.store.set('enabled', false)
    await w.clock.advance(30 * 60_000)
    expect(w.logs).toEqual([])
    w.answer?.('a')
    expect(((await call) as Answered).result?.answers).toEqual({ 'Ad?': 'a' })
    expect(w.logs).toEqual([])
  })

  test('a question answered within the wait takes no further step, so a store that fails afterwards writes no line', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const cases: [typeof COLOR, string][] = [[COLOR, 'Kırmızı'], [{ question: 'Ad?', options: [{ label: 'a' }, { label: 'b' }] }, 'b']]
    for (const [q, label] of cases) {
      w.failStore = false
      const call = ask($, [q])
      await w.clock.advance(30_000)
      w.failStore = true
      w.answer?.(label)
      expect(((await call) as Answered).result?.answers, q.question).toEqual({ [q.question]: label })
      await w.clock.advance(30 * 60_000)
    }
    expect(w.logs).toEqual([])
  })

  test('a question with no single recommended option that is closed reaches the caller as closed, within the wait or past it', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const NAME = { question: 'Ad?', options: [{ label: 'a' }, { label: 'b' }] }
    const early = ask($, [NAME])
    await w.clock.advance(30_000)
    w.dismiss?.()
    await expect(early).rejects.toThrow(/^no implementation for tool\.call/)
    await w.clock.advance(30 * 60_000)
    expect(w.logs).toEqual([])
    const late = ask($, [NAME])
    await w.clock.advance(60_000)
    w.dismiss?.()
    await expect(late).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.asked).toBe(2)
    expect(w.logs).toEqual([waitsLog(1)])
  })

  test('a question with no single recommended option whose last settings read fails says why, not that it waits, and stays for the person', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const call = ask($, [{ question: 'Ad?', options: [{ label: 'a' }, { label: 'b' }] }])
    await w.clock.advance(30_000)
    w.failStore = true
    await w.clock.advance(30_000)
    expect(w.logs).toEqual(['the question step failed, no implementation for store.get'])
    await w.clock.advance(30 * 60_000)
    w.answer?.('b')
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Ad?': 'b' })
    expect(r.context).toBe(undefined)
    expect(w.asked).toBe(1)
    expect(w.logs).toEqual(['the question step failed, no implementation for store.get'])
  })

  test('a question with no single recommended option answered as the wait runs out gets no entry', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 2 })
    await started($)
    const call = ask($, [{ question: 'Ad?', options: [{ label: 'a' }, { label: 'b' }] }])
    await w.clock.advance(60_000)
    w.answerOnRead = 'a'
    await w.clock.advance(60_000)
    const r = (await call) as Answered
    await w.clock.settle()
    expect(r.result?.answers).toEqual({ 'Ad?': 'a' })
    expect(r.context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  test('a question whose settings cannot be read waits for the person, asked once, and says why', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    w.failStore = true
    const call = ask($, [COLOR])
    await w.clock.advance(30 * 60_000)
    w.answer?.('Kırmızı')
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    expect(r.context).toBe(undefined)
    expect(w.asked).toBe(1)
    expect(w.logs).toEqual(['the question step failed, no implementation for store.get'])
  })

  test('each question a failure leaves unpicked gets its own line', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    w.failStore = true
    for (const label of ['Kırmızı', 'Mavi (Recommended)']) {
      const call = ask($, [COLOR])
      await w.clock.advance(60_000)
      w.answer?.(label)
      expect(((await call) as Answered).result?.answers).toEqual({ 'Renk?': label })
    }
    expect(w.logs).toEqual(['the question step failed, no implementation for store.get', 'the question step failed, no implementation for store.get'])
  })

  test('a wait whose last settings read fails says why while the question still waits, and leaves it to the person', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(30_000)
    w.failStore = true
    await w.clock.advance(30_000)
    // The line comes when the wait runs out, not once the person answers.
    expect(w.logs).toEqual(['the question step failed, no implementation for store.get'])
    await w.clock.advance(30 * 60_000)
    w.answer?.('Kırmızı')
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    expect(r.context).toBe(undefined)
    expect(w.asked).toBe(1)
    expect(w.logs).toEqual(['the question step failed, no implementation for store.get'])
  })

  test('a wait whose timer the engine refuses never runs out, so the question stays for the person', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    // The engine reports the refused timer itself (`$.clock.after refused`); the mod never sees it.
    w.failTimer = true
    const call = ask($, [COLOR])
    await w.clock.advance(30 * 60_000)
    w.answer?.('Kırmızı')
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    expect(r.context).toBe(undefined)
    expect(w.asked).toBe(1)
  })

  test('a dismissed question reaches the caller as dismissed, with no line from the mod, on or off', async ($, on) => {
    const w = world(on)
    await started($)
    const off = ask($, [COLOR])
    await w.clock.advance(60_000)
    w.dismiss?.()
    await expect(off).rejects.toThrow(/^no implementation for tool\.call/)
    w.store.set('enabled', true)
    const waiting = ask($, [COLOR])
    await w.clock.advance(60_000)
    w.dismiss?.()
    await expect(waiting).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.asked).toBe(2)
    expect(w.logs).toEqual([])
  })

  test('a dismissed question another mod asked reaches that mod as dismissed, with no line', { plugins: [DISMISSED_ASKER] }, async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const call = $.command.run({ ...run(''), command: 'asker' })
    await w.clock.advance(60_000)
    w.dismiss?.()
    expect((await call).text).toMatch(/^rejected: /)
    expect(w.asked).toBe(1)
    expect(w.logs).toEqual([])
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    // Every window shares the store: another one turned the mod on with a 3-minute wait.
    w.store.set('enabled', true)
    w.store.set('minutes', 3)
    const call = ask($, [COLOR])
    await w.clock.advance(3 * 60_000)
    expect(((await call) as Answered).result?.answers).toEqual({ 'Renk?': 'Mavi (Recommended)' })
    expect((await $.command.run(run(''))).text).toBe('on · a question unanswered for 3 min gets its recommended option')
    w.store.set('enabled', false)
    const waiting = ask($, [COLOR])
    await w.clock.advance(60 * 60_000)
    w.answer?.('Kırmızı')
    expect(((await waiting) as Answered).result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    expect((await $.command.run(run(''))).text).toBe('off · questions wait for you; /ask-autopick on picks the recommended option after 3 min')
    // Turned off in another window while a question waits: the wait runs out and the question stays.
    w.store.set('enabled', true)
    const logged = w.logs.length
    const left = ask($, [COLOR])
    await w.clock.advance(60_000)
    w.store.set('enabled', false)
    await w.clock.advance(3 * 60_000)
    w.answer?.('Kırmızı')
    expect(((await left) as Answered).result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    expect(w.logs.length).toBe(logged)
  })

  test('a change the store refuses fails, and the store and the status keep what they held', async ($, on) => {
    const w = world(on, { enabled: false, minutes: 4 })
    await started($)
    w.failSet = true
    for (const arg of ['on', 'off', '7']) {
      await expect($.command.run(run(arg)), arg).rejects.toThrow(/no implementation for/)
    }
    expect(w.store.get('enabled')).toBe(false)
    expect(w.store.get('minutes')).toBe(4)
    w.failSet = false
    expect((await $.command.run(run(''))).text).toBe('off · questions wait for you; /ask-autopick on picks the recommended option after 4 min')
    w.failStore = true
    await expect($.command.run(run(''))).rejects.toThrow(/no implementation for/)
    expect(w.store.get('enabled')).toBe(false)
    expect(w.store.get('minutes')).toBe(4)
  })

  test('an off the store refuses while the wait\'s last look reads the settings leaves the pick the store asks for', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(30_000)
    const release = holdNextWaitRead(w)
    // The wait runs out, and its last look at the settings stops between the two reads.
    await w.clock.advance(30_000)
    expect(w.holdMinutes).toBe(undefined)
    w.failSet = true
    await expect($.command.run(run('off'))).rejects.toThrow(/no implementation for/)
    expect(w.store.get('enabled')).toBe(true)
    release()
    await w.clock.settle()
    w.answer?.('Kırmızı')
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Mavi (Recommended)' })
    expect(r.context?.[0]).toContain('did not answer within 1 minutes')
  })

  test('an off the store refuses while a new question reads the settings leaves the pick the store asks for', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const release = holdNextWaitRead(w)
    // The question's first look at the settings stops between the two reads.
    const call = ask($, [COLOR])
    await w.clock.settle()
    expect(w.holdMinutes).toBe(undefined)
    w.failSet = true
    await expect($.command.run(run('off'))).rejects.toThrow(/no implementation for/)
    release()
    await w.clock.advance(60_000)
    w.answer?.('Kırmızı')
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Mavi (Recommended)' })
    expect(r.context?.[0]).toContain('did not answer within 1 minutes')
  })

  test('an on the store refuses while the wait\'s last look reads the settings leaves the question to the person', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    await started($)
    const call = ask($, [COLOR])
    await w.clock.advance(30_000)
    // Turned off in another window during the wait; then an on here that the store refuses.
    w.store.set('enabled', false)
    const release = holdNextWaitRead(w)
    await w.clock.advance(30_000)
    expect(w.holdMinutes).toBe(undefined)
    w.failSet = true
    await expect($.command.run(run('on'))).rejects.toThrow(/no implementation for/)
    expect(w.store.get('enabled')).toBe(false)
    release()
    await w.clock.settle()
    w.answer?.('Kırmızı')
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Kırmızı' })
    expect(r.context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  // AGENTS.md: the engine prints the mod's name in front of each line, so no line says it again.
  test('an engine failure loses the prefixes the engine put in front of it, and keeps the rest', async () => {
    // A `$` call fails behind the mod's own name, in the form measured live on config-parse
    // (`config-parse: $.process.run(python3) failed to start: ENOENT: ...`); the call here is a stand-in.
    expect(bareError('ask-autopick: $.store.get(enabled) failed: EACCES: permission denied'))
      .toBe('$.store.get(enabled) failed: EACCES: permission denied')
    // Measured in claude plugin test on config-parse: a failure in a tool hook can come behind `HooksError: `.
    expect(bareError('HooksError: no implementation for store.get')).toBe('no implementation for store.get')
    // A failure with no prefix, and the mod's name later in the text, stay as they are.
    expect(bareError('it took too long')).toBe('it took too long')
    expect(bareError('the step ask-autopick: picked was not written')).toBe('the step ask-autopick: picked was not written')
  })

  // AGENTS.md K2 (the goOn form): a failed step of the mod's own says why once, and the session goes on.
  test('a session start whose command cannot be registered goes on, says so once, and questions are still picked', async ($, on) => {
    const w = world(on, { enabled: true, minutes: 1 })
    w.failRegister = true
    await started($)
    await started($)
    expect(w.logs).toEqual(['the session start step failed, no implementation for command.register'])
    const call = ask($, [COLOR])
    await w.clock.advance(60_000)
    const r = (await call) as Answered
    expect(r.result?.answers).toEqual({ 'Renk?': 'Mavi (Recommended)' })
  })

  // AGENTS.md K2: a failure beneath the mod is the caller's as it came, and it is not the mod's to report.
  test('a session start that fails beneath the mod reaches the caller as it came, with no line', async ($, on) => {
    const w = world(on)
    w.failStart = true
    await expect(started($)).rejects.toThrow(/^no implementation for session\.start/)
    expect(w.logs).toEqual([])
  })

  // The line goes once per step until that step fails another way (the logOnce convention).
  test('a failure is said again only when its text differs from the last one', async () => {
    expect(isNewFailure(undefined, 'a')).toBe(true)
    expect(isNewFailure('a', 'a')).toBe(false)
    expect(isNewFailure('a', 'b')).toBe(true)
  })

  test('the wait is set in minutes, kept, and a value out of range is refused', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('5'))).text).toBe('off · questions wait for you; /ask-autopick on picks the recommended option after 5 min')
    expect((await $.command.run(run('0'))).text).toBe('expects nothing (the status), on, off, or a number of minutes from 1 to 120')
    expect((await $.command.run(run('soon'))).text).toBe('expects nothing (the status), on, off, or a number of minutes from 1 to 120')
    expect(w.logs).toEqual([])
    for (const bad of ['0', '121', '1.5', '']) expect(minutesOf(bad), bad).toBe(undefined)
    expect(minutesOf('120')).toBe(120)
  })
})

describe('picks', () => {
  test('pick one recommended label per question, and none for a multi-select or an unmarked or twice-marked one', () => {
    expect(picksOf([COLOR])).toEqual({ 'Renk?': 'Mavi (Recommended)' })
    expect(picksOf([{ ...COLOR, multiSelect: true }])).toBe(undefined)
    expect(picksOf([{ question: 'x', options: [{ label: 'a (Recommended)' }, { label: 'b (Önerilen)' }] }])).toBe(undefined)
    expect(picksOf([{ question: 'x' }])).toBe(undefined)
  })

  test('a call outside the tool\'s schema gets no pick: no question, or options that are no list', () => {
    expect(picksOf([])).toBe(undefined)
    for (const options of ['Mavi (Recommended)', { 0: { label: 'Mavi (Recommended)' } }, null]) {
      expect(picksOf([{ question: 'q', options } as never]), JSON.stringify(options)).toBe(undefined)
    }
    // A question that is no object at all.
    expect(picksOf([null as never])).toBe(undefined)
    // An option that is no object or has no text label, and a question text that is no string.
    for (const options of [[null, { label: 'b' }], [{ label: 'a (Recommended)' }, null], [{ label: 'a (Recommended)' }, 'b'], [{ label: 'a (Recommended)' }, { label: 3 }]]) {
      expect(picksOf([{ question: 'q', options } as never]), JSON.stringify(options)).toBe(undefined)
    }
    expect(picksOf([{ question: 7, options: [{ label: 'a (Recommended)' }, { label: 'b' }] } as never])).toBe(undefined)
  })

  test('the recommended option is the first one, marked at its end in any known language', () => {
    for (const label of ['Blau (Empfohlen)', 'Azul (recomendado)', 'Bleu (Recommandé)', '青（推荐）', 'Синий (Рекомендуется)', 'Mavi ( Önerilen ) ']) {
      expect(picksOf([{ question: 'q', options: [{ label }, { label: 'b' }] }]), label).toEqual({ q: label })
    }
    // A marked option that is not the first, a mark inside the label, and a parenthesis of another word are not picked.
    for (const options of [[{ label: 'a' }, { label: 'b (Recommended)' }], [{ label: '(Recommended) a' }, { label: 'b' }], [{ label: 'Mavi (koyu)' }, { label: 'b' }]]) {
      expect(picksOf([{ question: 'q', options }]), JSON.stringify(options)).toBe(undefined)
    }
  })

  test('the sidebar draws each picked answer yellow and the rest faint, and a waiting question yellow', () => {
    const answers = { 'Renk?': 'Mavi (Recommended)', 'Boyut?': 'Büyük (Önerilen)' }
    expect(pickedLine(10, answers)).toEqual({
      text: 'no answer in 10 min, picked the recommended option: Renk? → Mavi (Recommended); Boyut? → Büyük (Önerilen)',
      kind: 'warn',
      parts: [
        { text: 'no answer in 10 min, picked the recommended option: ', kind: 'dim' },
        { text: 'Renk? → ', kind: 'dim' },
        { text: 'Mavi (Recommended)', kind: 'warn' },
        { text: '; ', kind: 'dim' },
        { text: 'Boyut? → ', kind: 'dim' },
        { text: 'Büyük (Önerilen)', kind: 'warn' },
      ],
    })
    expect(waitsLine(10)).toEqual({ text: waitsLog(10), kind: 'warn' })
  })
})
