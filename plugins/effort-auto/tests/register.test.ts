import { describe, expect, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { keepsCacheAcrossEffort, LEVELS, levelFor, levelsOf, parseLevels, raterPrompt, RATER_SYSTEM, ratingOf } from '../hooks/effort'

tier('user')

const run = (args: string): CommandRunInput => ({
  command: 'effort-auto', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const USAGE = { input_tokens: 90, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

/**
 * `reply` is the rater's answer, or null for a rater that fails; `asked` holds each rating request;
 * `sent` holds the effort each model request went out with; `logs` holds the transcript lines; `store`
 * is the store every window shares, which a test writes as another window; `model` is the session's model
 * and `modelAsked` how often the mod asked for it; `whileRating` runs while the rater works.
 */
type World = { model: string; modelAsked: number; whileRating?: () => Promise<unknown>; reply: string | null; refused: boolean; drop?: string; storeFails: boolean; asked: { model: string; effort?: string; system?: string; prompt: string }[]; sent: (string | number | undefined)[]; logs: string[]; store: Map<string, unknown> }

function world(on: On): World {
  const w: World = { model: 'claude-opus-5-5', modelAsked: 0, reply: 'max', refused: false, storeFails: false, asked: [], sent: [], logs: [], store: new Map() }
  on('session.model', () => { w.modelAsked += 1; return { value: w.model } })
  on('store.get', (_, e) => (w.storeFails ? { deny: 'the store cannot be read' } as never : { value: w.store.get(e.key) }))
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('prompt.submit', (_, e) => (w.drop === undefined ? { text: e.text } : { drop: w.drop }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('model.complete', async (_, e) => {
    w.asked.push({ model: e.model, effort: e.effort, system: e.system, prompt: e.prompt })
    await w.whileRating?.()
    if (w.refused) return { deny: 'the model is blocked' } as never
    return { value: w.reply === null ? { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: USAGE } : { isAnswered: true, text: w.reply, usage: USAGE } } as never
  })
  on('turn.step', async function* (_, e) {
    w.sent.push(e.effort)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: { ...USAGE, model: e.model } }
  })
  // A started subagent's id is the description the test gives it.
  on('agent.spawn', (_, e) => ({ model: 'claude-opus-5-5', agentId: e.description }))
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: '/w' })
}

const prompt = ($: Engine, text: string, kind: 'composer' | 'task-notification' = 'composer', turnId?: string) =>
  $.prompt.submit({ text, wait: false, origin: { kind }, ...(turnId === undefined ? {} : { turnId }) } as never)

/** One model request: the session's effort is `high` unless a subagent carries its own. */
async function step($: Engine, model = 'claude-opus-5-5', agentId?: string, effort: 'low' | 'high' = 'high'): Promise<void> {
  const stream = $.turn.step({ turnId: 't', index: 0, model, messageCount: 1, effort, ...(agentId === undefined ? {} : { agentId }) })
  for await (const chunk of stream) void chunk
}

const turnEnds = ($: Engine, agentId?: string) => $.turn.complete({ turnId: 't', answer: '', reason: 'answer', ...(agentId === undefined ? {} : { agentId }) } as never)

/** Starts a subagent named `id`, from the main loop or from the subagent `parent`. */
const spawn = ($: Engine, id: string, parent?: string) =>
  $.agent.spawn({ tool_use_id: `u-${id}`, prompt: 'p', description: id, subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-5', background: false, fork: false, ...(parent === undefined ? {} : { parentAgentId: parent }) })

describe('effort', () => {
  test('a rating is read from the rater\'s first word, or from "named" and the word after it', () => {
    expect(ratingOf('xhigh', 'fix it')).toEqual({ level: 'xhigh', named: false })
    expect(ratingOf(' Max.\n', 'fix it')).toEqual({ level: 'max', named: false })
    expect(ratingOf('named max', 'bunu max ile çöz')).toEqual({ level: 'max', named: true })
    expect(ratingOf('Named: XHIGH', 'use XHigh effort')).toEqual({ level: 'xhigh', named: true })
    expect(ratingOf('very high', 'fix it')).toBe(undefined)
    expect(ratingOf('named', 'fix it')).toBe(undefined)
    expect(ratingOf('', 'fix it')).toBe(undefined)
  })

  test('a rating after the rater\'s reasons is read from the last line, whatever levels the reasons name', () => {
    // Measured on Haiku 5.5 for "maximum effort ile bu testi düzelt".
    const reasons = 'The request says "maximum effort", which is not one of the level words (low, medium, high, xhigh, max). A failing test needs investigation, so high.'
    expect(ratingOf(`${reasons}\n\nhigh`, 'maximum effort ile bu testi düzelt')).toEqual({ level: 'high', named: false })
    expect(ratingOf(`${reasons}\n\nnamed max\n`, 'bunu max ile çöz')).toEqual({ level: 'max', named: true })
    expect(ratingOf(reasons, 'maximum effort ile bu testi düzelt')).toBe(undefined)
    // Reasons may follow the level too.
    expect(ratingOf('high\n\nThe place of the bug is known.', 'fix it')).toEqual({ level: 'high', named: false })
  })

  test('a request that only sends the work on comes back as same, also after the rater\'s reasons', () => {
    expect(ratingOf('same', 'devam et')).toBe('same')
    expect(ratingOf('Same.\n', 'go on')).toBe('same')
    expect(ratingOf('The request only agrees to the work under way.\n\nsame', 'evet yap')).toBe('same')
    expect(ratingOf('The same high load again.\n\nxhigh', 'why does it fail')).toEqual({ level: 'xhigh', named: false })
  })

  test('a level the rater calls named that the request does not hold as a word is read as a rating', () => {
    // Measured on haiku: "zor bir iş" (hard work) came back as "named max" or "named high".
    expect(ratingOf('named max', 'zor bir iş: dosyaları say')).toEqual({ level: 'max', named: false })
    expect(ratingOf('named high', 'yüksek effort ile çöz')).toEqual({ level: 'high', named: false })
    expect(ratingOf('named high', 'use xhigh here')).toEqual({ level: 'high', named: false })
    expect(ratingOf('named max', 'use maximum effort')).toEqual({ level: 'max', named: false })
  })

  test('a rated level the person does not allow moves to the nearest allowed one, the higher on a tie; a named one stays', () => {
    const allowed = levelsOf(['low', 'medium', 'max'])
    expect(levelFor({ level: 'high', named: false }, allowed)).toBe('medium')
    expect(levelFor({ level: 'xhigh', named: false }, allowed)).toBe('max')
    expect(levelFor({ level: 'high', named: false }, levelsOf(['low', 'max']))).toBe('max')
    expect(levelFor({ level: 'medium', named: false }, levelsOf(['low', 'max']))).toBe('low')
    expect(levelFor({ level: 'high', named: true }, allowed)).toBe('high')
    expect(levelFor({ level: 'max', named: false }, allowed)).toBe('max')
  })

  test('the levels command takes all or known levels in any order; the store\'s list is read in scale order', () => {
    expect(parseLevels('max, low medium')).toEqual(['low', 'medium', 'max'])
    expect(parseLevels('ALL')).toEqual([...LEVELS])
    expect(parseLevels('low hi')).toBe('levels takes all, or one or more of low, medium, high, xhigh, max; "hi" is none of them')
    expect(parseLevels('')).toBe('levels takes all, or one or more of low, medium, high, xhigh, max')
    expect(levelsOf(['max', 'low', 'x'])).toEqual(['low', 'max'])
    expect(levelsOf(undefined)).toEqual([...LEVELS])
    expect(levelsOf([])).toEqual([...LEVELS])
  })

  test('the rater rates on the whole scale, a named level comes back as its word, and calling the work hard names none', () => {
    expect(RATER_SYSTEM).toContain('Otherwise answer one word: low, medium, high, xhigh or max.')
    expect(RATER_SYSTEM).toContain('A request names a level only when it holds one of the words low, medium, high, xhigh or max')
    expect(RATER_SYSTEM).toContain('Calling the work hard, easy, simple or important, or asking to think carefully, to take time or to be thorough, names no level')
    expect(RATER_SYSTEM).toContain('answer "named" and that word, for example "named high".')
    expect(RATER_SYSTEM).not.toContain('allowed')
    expect(raterPrompt('fix it')).toBe('The request:\n<request>\nfix it\n</request>\nWhen the request names a level, answer "named" and that word.\nOtherwise answer low, medium, high, xhigh or max.\nThe level:')
  })

  test('only the models whose cache survives an effort change are changed', () => {
    expect(keepsCacheAcrossEffort('claude-opus-5-5')).toBe(true)
    expect(keepsCacheAcrossEffort('claude-opus-5-5[1m]')).toBe(true)
    expect(keepsCacheAcrossEffort('claude-opus-5-6')).toBe(true)
    expect(keepsCacheAcrossEffort('claude-sonnet-5-6')).toBe(true)
    expect(keepsCacheAcrossEffort('claude-fable-5-1')).toBe(true)
    expect(keepsCacheAcrossEffort('claude-fable-5-2[1m]')).toBe(true)
    expect(keepsCacheAcrossEffort('claude-haiku-5-5')).toBe(true)
    expect(keepsCacheAcrossEffort('claude-haiku-4-5-20251001')).toBe(false)
    expect(keepsCacheAcrossEffort('claude-sonnet-5-5')).toBe(true)
    expect(keepsCacheAcrossEffort('claude-sonnet-5')).toBe(false)
    expect(keepsCacheAcrossEffort('claude-opus-5')).toBe(false)
  })

  test('a long prompt reaches the rater cut in its middle, so a request after a pasted log still reaches it', () => {
    const request = 'bunu max ile çöz'
    const log = 'x'.repeat(5000)
    expect(raterPrompt(`${log}${request}`)).toContain(`<request>\n${'x'.repeat(2000)}\n[cut]\n${'x'.repeat(2000 - request.length)}${request}\n</request>`)
  })
})

describe('effort-auto', () => {
  test('the person\'s prompt is rated by haiku at low effort, and each main-loop request of its turn goes out at that level', async ($, on) => {
    const w = world(on)
    await started($)
    await prompt($, 'redesign the cache layer')
    expect(w.asked).toEqual([{ model: 'haiku', effort: 'low', system: RATER_SYSTEM, prompt: raterPrompt('redesign the cache layer') }])
    await step($)
    await step($)
    expect(w.sent).toEqual(['max', 'max'])
    expect(w.logs).toEqual(['this turn max · session high'])
  })

  test('the next turn starts from the session\'s effort, and a subagent no rated turn started keeps its own', async ($, on) => {
    const w = world(on)
    await started($)
    await prompt($, 'hard work')
    await step($, 'claude-opus-5-5', 'agent-1')
    await turnEnds($, 'agent-1')
    await step($)
    await turnEnds($)
    await step($)
    expect(w.sent).toEqual(['high', 'max', 'high'])
  })

  test('a subagent a rated turn starts runs at that level for its whole run, and so does one it starts', async ($, on) => {
    const w = world(on)
    await started($)
    await prompt($, 'hard work')
    await step($)
    await spawn($, 'sub-1')
    await step($, 'claude-opus-5-5', 'sub-1')
    await spawn($, 'sub-2', 'sub-1')
    await step($, 'claude-opus-5-5', 'sub-2')
    // The main turn ends while the subagent still runs in the background: it keeps the level.
    await turnEnds($)
    await step($, 'claude-opus-5-5', 'sub-1')
    await turnEnds($, 'sub-1')
    await step($, 'claude-opus-5-5', 'sub-1')
    expect(w.sent).toEqual(['max', 'max', 'max', 'max', 'high'])
  })

  test('a subagent with its own effort keeps it, one on a model that would lose its cache is left alone, and an unrated turn\'s subagent keeps the session\'s', async ($, on) => {
    const w = world(on)
    await started($)
    await prompt($, 'hard work')
    await step($)
    await spawn($, 'own')
    await spawn($, 'sonnet')
    await step($, 'claude-opus-5-5', 'own', 'low')
    await step($, 'claude-opus-5-5', 'own', 'low')
    await step($, 'claude-sonnet-5', 'sonnet')
    await turnEnds($)
    await prompt($, 'task done', 'task-notification')
    await step($)
    await spawn($, 'unrated')
    await step($, 'claude-opus-5-5', 'unrated')
    expect(w.sent).toEqual(['max', 'low', 'low', 'high', 'high', 'high'])
  })

  test('a rating outside the allowed levels moves to the nearest, the rater is not told them, and a level the prompt names stays', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('levels max low medium'))).text).toBe('allowed low, medium, max: a rated turn runs at the nearest of these, and a level a prompt names still applies')
    expect(w.store.get('levels')).toEqual(['low', 'medium', 'max'])
    w.reply = 'high'
    await prompt($, 'rename across files')
    expect(w.asked[0]?.system).toBe(RATER_SYSTEM)
    expect(w.asked[0]?.prompt).toBe(raterPrompt('rename across files'))
    await step($)
    await turnEnds($)
    w.reply = 'named high'
    await prompt($, 'solve this at high effort')
    await step($)
    await turnEnds($)
    // A prompt that only calls the work hard names no level, whatever the rater answered.
    w.reply = 'named high'
    await prompt($, 'zor bir iş: oturum neden düşüyor?')
    await step($)
    await turnEnds($)
    expect(w.sent).toEqual(['medium', 'high', 'medium'])
    expect(w.logs).toEqual(['this turn medium · session high', 'this turn high (named) · session high', 'this turn medium · session high'])
    expect((await $.command.run(run(''))).text).toBe('on · allowed low, medium, max')
    expect((await $.command.run(run('levels'))).text).toBe('allowed low, medium, max')
    expect((await $.command.run(run('levels low hi'))).text).toContain('"hi" is none of them')
    await $.command.run(run('levels all'))
    expect((await $.command.run(run(''))).text).toBe('on · allowed low, medium, high, xhigh, max')
  })

  test('a prompt that only sends the work on runs at the last rated turn\'s level, within the levels allowed now', async ($, on) => {
    const w = world(on)
    const turn = async (text: string, reply: string) => {
      w.reply = reply
      await prompt($, text)
      await step($)
      await turnEnds($)
    }
    await started($)
    // Nothing was rated yet, so there is no level to go on from, and no line says so.
    await turn('devam et', 'same')
    expect(w.logs).toEqual([])
    await turn('oturum neden düşüyor?', 'xhigh')
    // A turn that is not rated in between, and a prompt that a hook drops, leave the level to go on from.
    await prompt($, 'task done', 'task-notification')
    await step($)
    await turnEnds($)
    w.drop = 'held by a hook beneath'
    w.reply = 'low'
    await prompt($, 'thanks')
    w.drop = undefined
    await turn('devam et', 'same')
    await turn('go on', 'same')
    await $.command.run(run('levels low medium'))
    await turn('devam et', 'same')
    await turn('bunu max ile çöz', 'named max')
    await turn('devam et', 'same')
    expect(w.sent).toEqual(['high', 'xhigh', 'high', 'xhigh', 'xhigh', 'medium', 'max', 'max'])
    expect(w.logs.at(-2)).toBe('this turn max (named) · session high')
    expect(w.logs.at(-1)).toBe('this turn max (same) · session high')
  })

  test('a new conversation and an off leave no level to go on from', async ($, on) => {
    const w = world(on)
    const rated = async () => {
      w.reply = 'max'
      await prompt($, 'hard work')
      await step($)
      await turnEnds($)
      w.reply = 'same'
    }
    await started($)
    for (const source of ['clear', 'resume', 'fork']) {
      await rated()
      await $.classic.SessionStart({ source, session_id: source } as never)
      await prompt($, 'devam et')
      await step($)
      await turnEnds($)
    }
    await rated()
    await $.command.run(run('off'))
    await $.command.run(run('on'))
    await prompt($, 'devam et')
    await step($)
    await turnEnds($)
    // A compaction goes on with the same work.
    await rated()
    await $.classic.SessionStart({ source: 'compact', session_id: 'fork' } as never)
    await prompt($, 'devam et')
    await step($)
    expect(w.sent).toEqual(['max', 'high', 'max', 'high', 'max', 'high', 'max', 'high', 'max', 'max'])
  })

  test('a notification, a prompt typed over a running turn, and a rater that fails or answers no level keep the session\'s effort', async ($, on) => {
    const w = world(on)
    await started($)
    await prompt($, 'task done', 'task-notification')
    await prompt($, 'also this', 'composer', 'running-turn')
    expect(w.asked).toEqual([])
    w.reply = null
    await prompt($, 'hard work')
    await step($)
    w.reply = 'it depends'
    await prompt($, 'hard work')
    await step($)
    expect(w.sent).toEqual(['high', 'high'])
    expect(w.logs).toEqual([
      "the rater did not answer (api-error), so this turn keeps the session's effort",
      'the rater answered "it depends", so this turn keeps the session\'s effort',
    ])
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    await prompt($, 'hard work')
    await step($)
    await turnEnds($)
    expect(w.asked).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('off')
    w.store.set('enabled', true)
    // Another window allowed only low and medium: the next prompt's turn runs within them.
    w.store.set('levels', ['low', 'medium'])
    await prompt($, 'hard work')
    await step($)
    expect(w.asked).toHaveLength(1)
    expect(w.sent).toEqual(['high', 'medium'])
    expect((await $.command.run(run(''))).text).toBe('on · allowed low, medium')
  })

  test('off rates nothing, and the command answers its state', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('off'))).text).toBe("off: every turn runs at the session's effort")
    await prompt($, 'hard work')
    await step($)
    expect(w.asked).toEqual([])
    expect(w.sent).toEqual(['high'])
    expect((await $.command.run(run(''))).text).toBe('off')
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on, off, or levels all | <level ...>')
  })

  test('a rater call the engine refuses keeps the prompt and runs the turn at the session\'s effort', async ($, on) => {
    const w = world(on)
    await started($)
    w.refused = true
    expect((await prompt($, 'hard work')).text).toBe('hard work')
    await step($)
    expect(w.sent).toEqual(['high'])
    expect(w.logs).toEqual(["the rater did not answer (api-error), so this turn keeps the session's effort"])
  })

  test('a rated prompt a hook beneath drops does not carry its level into a later notification', async ($, on) => {
    const w = world(on)
    await started($)
    // The prompt is rated max, but a hook beneath drops it, so its turn never runs.
    w.drop = 'held by a hook beneath'
    await prompt($, 'redesign the cache layer')
    w.drop = undefined
    // A task notification is not rated and must run at the session's effort, not the dropped prompt's.
    await prompt($, 'task done', 'task-notification')
    await step($)
    expect(w.sent).toEqual(['high'])
  })

  test('the first prompt on a model that would lose its cache is not rated, and the first one after /model names a safe model is', async ($, on) => {
    const w = world(on)
    w.model = 'claude-sonnet-5'
    await started($)
    await prompt($, 'hard work')
    await step($, 'claude-sonnet-5')
    await turnEnds($)
    expect(w.asked).toEqual([])
    w.model = 'claude-opus-5-6'
    await prompt($, 'hard work')
    await step($, 'claude-opus-5-6')
    expect(w.asked).toHaveLength(1)
    expect(w.sent).toEqual(['high', 'max'])
  })

  test('a slash command and an ultrathink prompt are not rated, so the effort the engine set for the turn goes out', async ($, on) => {
    const w = world(on)
    w.reply = 'low'
    await started($)
    await $.prompt.submit({ text: '/deploy staging', wait: false, origin: { kind: 'composer' }, command: { name: 'deploy', args: 'staging' } })
    await step($)
    await turnEnds($)
    await prompt($, 'Ultrathink: neden kilitleniyor?')
    await step($)
    expect(w.asked).toEqual([])
    expect(w.sent).toEqual(['high', 'high'])
  })

  test('a turn no prompt started does not run at the level of a dropped prompt', async ($, on) => {
    const w = world(on)
    await started($)
    w.drop = 'held by a hook beneath'
    await prompt($, 'redesign the cache layer')
    // A `!` command starts its turn with no prompt.submit.
    await step($)
    expect(w.sent).toEqual(['high'])
  })

  test('a rating that fails after the mod was turned off writes no line', async ($, on) => {
    const w = world(on)
    await started($)
    w.reply = null
    w.whileRating = () => $.command.run(run('off'))
    await prompt($, 'hard work')
    await step($)
    expect(w.store.get('enabled')).toBe(false)
    expect(w.logs).toEqual([])
    expect(w.sent).toEqual(['high'])
  })
})

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the world answers. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

withSidebar('an open sidebar holds this turn\'s effort while it runs and the last turn\'s after it for the whole session, with the allowed levels under it', async ($, on) => {
  const w = world(on)
  const sections: { lines: { text: string }[] }[] = []
  const cleared: unknown[] = []
  on('sidebar.set', (_, e) => { sections.push(e as never); return { value: true } })
  on('sidebar.clear', (_, e) => { cleared.push(e); return { value: undefined } })
  await started($)
  await prompt($, 'hard work')
  await step($)
  await step($)
  expect(sections[0]).toEqual({
    consumer: 'effort-auto', key: 'effort', title: 'effort', until: 'session', order: 6,
    lines: [
      { text: 'this turn max · session high', parts: [{ text: 'this turn ' }, { text: 'max', kind: 'error' }, { text: ' · ' }, { text: 'session ' }, { text: 'high', kind: 'warn' }] },
      { text: 'allowed low · medium · high · xhigh · max', parts: [{ text: 'allowed ' }, { text: 'low', kind: 'dim' }, { text: ' · ' }, { text: 'medium', kind: 'ok' }, { text: ' · ' }, { text: 'high', kind: 'warn' }, { text: ' · ' }, { text: 'xhigh', kind: 'error' }, { text: ' · ' }, { text: 'max', kind: 'error' }] },
    ],
  })
  // The turn's end keeps its level as the last turn's, and a turn that was not rated shows the session's.
  await turnEnds($)
  await prompt($, 'task done', 'task-notification')
  await step($)
  await turnEnds($)
  // New allowed levels redraw the section at once.
  await $.command.run(run('levels low max'))
  expect(sections.map(s => s.lines.map(l => l.text).join(' | '))).toEqual([
    'this turn max · session high | allowed low · medium · high · xhigh · max',
    'last turn max · session high | allowed low · medium · high · xhigh · max',
    'this turn high (session) · session high | allowed low · medium · high · xhigh · max',
    'last turn high (session) · session high | allowed low · medium · high · xhigh · max',
    'last turn high (session) · session high | allowed low · max',
  ])
  expect(cleared).toEqual([])
  expect(w.logs).toEqual([])
  // Off takes the section down.
  await $.command.run(run('off'))
  expect(cleared).toEqual([{ consumer: 'effort-auto', key: 'effort' }])
})

withSidebar('a turn that ends after another window turned the mod off clears the section instead of drawing it', async ($, on) => {
  const w = world(on)
  const sections: { lines: { text: string }[] }[] = []
  const cleared: unknown[] = []
  on('sidebar.set', (_, e) => { sections.push(e as never); return { value: true } })
  on('sidebar.clear', (_, e) => { cleared.push(e); return { value: undefined } })
  await started($)
  await prompt($, 'hard work')
  await step($)
  // Another window turns the mod off while the turn runs; the store is shared.
  w.store.set('enabled', false)
  await turnEnds($)
  // Rule 1: an off mod writes no section. The turn's end reads the store, finds it off and clears.
  expect(sections.map(s => s.lines.map(l => l.text).join(' | '))).toEqual([
    'this turn max · session high | allowed low · medium · high · xhigh · max',
  ])
  expect(cleared).toEqual([{ consumer: 'effort-auto', key: 'effort' }])
})

withSidebar('a new conversation takes the last turn of the one before off the section, a compaction does not', async ($, on) => {
  world(on)
  const sections: { lines: { text: string }[] }[] = []
  on('sidebar.set', (_, e) => { sections.push(e as never); return { value: true } })
  await started($)
  await prompt($, 'hard work')
  await step($)
  await turnEnds($)
  await $.classic.SessionStart({ source: 'compact', session_id: 's1' } as never)
  expect(sections.at(-1)?.lines[0]?.text).toBe('last turn max · session high')
  await $.classic.SessionStart({ source: 'clear', session_id: 's2' } as never)
  expect(sections.at(-1)?.lines[0]?.text).toBe('session high')
})

withSidebar('off takes down a section drawn before a hooks reload', async ($, on) => {
  world(on)
  const cleared: unknown[] = []
  on('sidebar.clear', (_, e) => { cleared.push(e); return { value: undefined } })
  // A reload starts the module again: it drew nothing itself, and the pane still holds the section.
  await started($)
  await $.command.run(run('off'))
  expect(cleared).toEqual([{ consumer: 'effort-auto', key: 'effort' }])
})

withSidebar('an off mod clears its section once and asks for no model, and an on one asks only for a prompt to rate', async ($, on) => {
  const w = world(on)
  const cleared: unknown[] = []
  on('sidebar.clear', (_, e) => { cleared.push(e); return { value: undefined } })
  on('sidebar.set', () => ({ value: true }))
  w.store.set('enabled', false)
  await started($)
  await prompt($, 'hard work')
  await prompt($, 'more hard work')
  await step($)
  await turnEnds($)
  expect(cleared).toHaveLength(1)
  w.store.set('enabled', true)
  await prompt($, 'task done', 'task-notification')
  await $.prompt.submit({ text: '/deploy', wait: false, origin: { kind: 'composer' }, command: { name: 'deploy', args: '' } })
  expect(w.modelAsked).toBe(0)
  await prompt($, 'hard work')
  expect(w.modelAsked).toBe(1)
})

withSidebar('a skill the model runs in a rated turn keeps its own effort, which is not read as the session\'s', async ($, on) => {
  const w = world(on)
  const sections: { lines: { text: string }[] }[] = []
  on('sidebar.set', (_, e) => { sections.push(e as never); return { value: true } })
  await started($)
  await prompt($, 'hard work')
  await step($)
  // The skill's definition says `effort: low`: the engine sends the rest of the turn at that effort.
  await step($, 'claude-opus-5-5', undefined, 'low')
  await turnEnds($)
  expect(w.sent).toEqual(['max', 'low'])
  expect(sections.at(-1)?.lines[0]?.text).toBe('last turn max · session high')
})

// AGENTS.md rule 2: a line goes to the sidebar while it takes one, and to the transcript only when it does not.
withSidebar('a rater that gives no level is a yellow entry of an open sidebar, and a transcript line beside a closed one', async ($, on) => {
  const w = world(on)
  const sections: { key: string }[] = []
  let open = true
  on('sidebar.set', (_, e) => {
    if (open) sections.push(e as never)
    return { value: open }
  })
  on('sidebar.clear', () => ({ value: undefined }))
  await started($)
  w.reply = null
  await prompt($, 'hard work')
  expect(sections.filter(s => s.key === 'failed')).toEqual([{
    consumer: 'effort-auto', key: 'failed', title: 'a step failed', until: 'stream',
    lines: [{ text: "the rater did not answer (api-error), so this turn keeps the session's effort", kind: 'warn' }],
  }] as never)
  expect(w.logs).toEqual([])
  open = false
  w.reply = 'it depends'
  await prompt($, 'hard work')
  expect(w.logs).toEqual(['the rater answered "it depends", so this turn keeps the session\'s effort'])
})

withSidebar("a store read that fails at a turn's end still frees the section for the next turn", async ($, on) => {
  const w = world(on)
  const sections: { lines: { text: string }[] }[] = []
  on('sidebar.set', (_, e) => { sections.push(e as never); return { value: true } })
  on('sidebar.clear', () => ({ value: undefined }))
  await started($)
  await prompt($, 'hard work')
  await step($)
  // The store read at the turn's end fails (a locked or unreadable store).
  w.storeFails = true
  await turnEnds($)
  w.storeFails = false
  // The next turn must still redraw, so the turn's end must have freed this turn's section even though
  // the store read failed.
  await prompt($, 'hard work')
  await step($)
  expect(sections.length).toBe(2)
})
