import { describe, expect, mock, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { PLAN_NOTE, parseModel, planTriggerText, resolved, routeFor, sectionLines, startsWithPlanla, storedModel, type Route } from '../hooks/split'

tier('user')

const run = (args: string): CommandRunInput => ({
  command: 'plan-split', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const USAGE = { input_tokens: 90, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

/** The ids Claude Code's aliases stand for in the measured environment. */
const ENV = { ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5-1[1m]', ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5[1m]' }

/**
 * `sent` holds the model each request went out with, `logs` the transcript lines, `store` the store every
 * window shares, which a test writes as another window; `toolFails` makes the next plan-mode tool fail.
 */
type World = {
  sent: string[]
  logs: string[]
  store: Map<string, unknown>
  toolFails: boolean
  /** The tools called, in order. */
  calls: string[]
  /** What each prompt that reached the engine carried: its text and the context blocks beside it. */
  submits: { text: string; context?: readonly string[] }[]
  /** The permission mode the engine holds now, as `$.state.get` reads it; undefined where the host serves none. */
  engineMode: string | undefined
  /** `deny` answers a tool call with a refusal; `hang` never answers it. */
  toolBehavior: 'answer' | 'deny' | 'hang'
  clock: ReturnType<typeof mock.clock>
}

/** What the engine does with an accepted EnterPlanMode, and with one that is refused, fails or hangs. */
function answerTool(w: World, tool: string): unknown {
  w.calls.push(tool)
  if (w.toolBehavior === 'hang') return new Promise<never>(() => undefined)
  if (w.toolBehavior === 'deny') return { deny: 'refused by the test world' }
  if (w.toolFails) return { result: 'The user rejected the plan', isError: true }
  if (tool === 'EnterPlanMode') w.engineMode = 'plan'
  return { result: 'ok' }
}

function world(on: On, store: Record<string, unknown> = { enabled: true }): World {
  const w: World = {
    sent: [], logs: [], store: new Map(Object.entries(store)), toolFails: false, calls: [], submits: [],
    engineMode: 'default', toolBehavior: 'answer', clock: mock.clock(on, { now: 0 }),
  }
  mock.env(on, ENV)
  on('state.get', () => ({ value: { value: w.engineMode, version: 1 } }) as never)
  on('store.get', (_, e) => ({ value: w.store.get(e.key) }))
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('prompt.submit', (_, e) => {
    w.submits.push({ text: e.text, context: e.context })
    return { text: e.text }
  })
  on('tool.call', (_, e) => answerTool(w, String(e.tool)) as never)
  on('turn.step', async function* (_, e) {
    w.sent.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: { ...USAGE, model: e.model } }
  })
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: '/w' })
}

/** One model request on the session's model, from the main loop or from the subagent `agentId`. */
async function step($: Engine, agentId?: string): Promise<void> {
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1, ...(agentId === undefined ? {} : { agentId }) })
  for await (const chunk of stream) void chunk
}

const submit = ($: Engine, text: string, extra: Record<string, unknown> = {}) =>
  $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, ...extra } as never)

/** A new conversation, or the same one after a compaction. */
const restart = ($: Engine, source: 'clear' | 'resume' | 'fork' | 'compact') => $.classic.SessionStart({ source, session_id: 's2' } as never)

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the world hooks of the test answer. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}
const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

/** The pane: the lines of each section it took, the keys cleared, and whether it is open. */
type Pane = { sections: string[][]; cleared: string[]; isOpen: boolean; onSet?: () => Promise<void> }

function pane(on: On): Pane {
  const p: Pane = { sections: [], cleared: [], isOpen: true }
  on('sidebar.set', async (_, e) => {
    if (!p.isOpen) return { value: false }
    await p.onSet?.()
    p.sections.push((e as unknown as { lines: { text: string }[] }).lines.map(l => l.text))
    return { value: true }
  })
  on('sidebar.clear', (_, e) => {
    p.cleared.push((e as unknown as { key: string }).key)
    return { value: undefined }
  })
  return p
}

describe('split', () => {
  const route: Route = { plan: 'fable', code: 'opus', env: ENV }

  test('plan mode routes to the plan model, every other mode to the code model, and no known mode to none', () => {
    expect(routeFor('plan', route)).toBe('claude-fable-5-1[1m]')
    expect(routeFor('default', route)).toBe('claude-opus-5-5[1m]')
    expect(routeFor('acceptEdits', route)).toBe('claude-opus-5-5[1m]')
    expect(routeFor('auto', route)).toBe('claude-opus-5-5[1m]')
    expect(routeFor(undefined, route)).toBe(undefined)
  })

  test('an alias reads as its environment variable, a bare alias goes as written, and a model id stays', () => {
    expect(resolved('Fable', ENV)).toBe('claude-fable-5-1[1m]')
    // The engine takes a bare alias and answers on the newest model of it.
    expect(resolved('sonnet', ENV)).toBe('sonnet')
    expect(resolved('claude-sonnet-5-5', ENV)).toBe('claude-sonnet-5-5')
  })

  test('an empty, oversized or malformed alias env var is treated as unset, so the bare alias is used', () => {
    // An alias variable the environment holds is hostile input: empty, 5000 chars, or multiline would
    // otherwise be sent as the model of every request and fill the section and the log.
    expect(resolved('opus', { ANTHROPIC_DEFAULT_OPUS_MODEL: '' })).toBe('opus')
    expect(resolved('opus', { ANTHROPIC_DEFAULT_OPUS_MODEL: 'x'.repeat(5000) })).toBe('opus')
    expect(resolved('opus', { ANTHROPIC_DEFAULT_OPUS_MODEL: 'a\nb' })).toBe('opus')
    expect(routeFor('default', { plan: 'fable', code: 'opus', env: { ANTHROPIC_DEFAULT_OPUS_MODEL: '' } })).toBe('opus')
    // A Bedrock id carries a colon, which MODEL_NAME would reject, so a usable pinned id must still pass.
    expect(resolved('opus', { ANTHROPIC_DEFAULT_OPUS_MODEL: 'anthropic.claude-opus-4-v1:0' })).toBe('anthropic.claude-opus-4-v1:0')
  })

  test('a model setting takes an alias or an id and refuses anything else', () => {
    expect(parseModel(' claude-fable-5-2[1m] ')).toEqual({ model: 'claude-fable-5-2[1m]' })
    expect(parseModel('')).toEqual({ error: 'expects a model: an alias (fable, opus, sonnet, haiku) or a model id' })
    expect(parseModel('rm -rf')).toEqual({ error: '"rm -rf" is not a model name' })
    expect(storedModel(42, 'opus')).toBe('opus')
    expect(storedModel('sonnet', 'opus')).toBe('sonnet')
  })

  test('the section names the side and model in use, and both settings under it', () => {
    expect(sectionLines(route, undefined, undefined)).toEqual([
      { text: 'waiting for the first prompt', kind: 'dim' },
      { text: 'plan fable · code opus', kind: 'dim' },
    ])
    expect(sectionLines(route, 'plan', 'claude-fable-5-1[1m]')[0]).toEqual({
      text: 'plan · claude-fable-5-1[1m]',
      parts: [{ text: 'plan · ' }, { text: 'claude-fable-5-1[1m]', kind: 'ok' }],
    })
  })
})

describe('plan-split', () => {
  test('is off after an install, and leaves every request on the session model in every mode', async ($, on) => {
    const w = world(on, {})
    w.engineMode = 'plan'
    await started($)
    await step($)
    expect(w.sent).toEqual(['claude-opus-5-5'])
    expect((await $.command.run(run(''))).text).toBe('off: plan mode on claude-fable-5-1[1m], every other mode on claude-opus-5-5[1m]')
  })

  test('the status names the mode the main loop is in now, at once after a switch', async ($, on) => {
    const w = world(on, {})
    w.engineMode = 'plan'
    await started($)
    expect((await $.command.run(run('on'))).text).toBe('on: plan mode on claude-fable-5-1[1m], every other mode on claude-opus-5-5[1m]')
    expect((await $.command.run(run(''))).text).toBe('on: plan mode on claude-fable-5-1[1m], every other mode on claude-opus-5-5[1m] · mode now plan')
    w.engineMode = 'acceptEdits'
    expect((await $.command.run(run(''))).text).toBe('on: plan mode on claude-fable-5-1[1m], every other mode on claude-opus-5-5[1m] · mode now acceptEdits')
  })

  test('a window that learns on from the store names the mode in its status at once', async ($, on) => {
    const w = world(on, {})
    w.engineMode = 'plan'
    await started($)
    w.store.set('enabled', true)
    expect((await $.command.run(run(''))).text).toBe('on: plan mode on claude-fable-5-1[1m], every other mode on claude-opus-5-5[1m] · mode now plan')
  })

  test('each request goes to the model of the mode it is sent in, however the mode changed', async ($, on) => {
    const w = world(on)
    await started($)
    await submit($, 'go')
    await step($)
    // Shift+Tab while a command runs that then fails: no tool hook names the new mode, the engine holds it.
    w.engineMode = 'plan'
    await step($)
    // An approved plan can land in auto, acceptEdits or default; all of them are the code side.
    w.engineMode = 'auto'
    await step($)
    expect(w.sent).toEqual(['claude-opus-5-5[1m]', 'claude-fable-5-1[1m]', 'claude-opus-5-5[1m]'])
    expect(w.logs).toEqual([
      'default mode: the main loop runs on claude-opus-5-5[1m]',
      'plan mode: the main loop runs on claude-fable-5-1[1m]',
      'auto mode: the main loop runs on claude-opus-5-5[1m]',
    ])
  })

  test('a /clear drops the old conversation model, so the next request announces its model again', async ($, on) => {
    const w = world(on)
    w.engineMode = 'plan'
    await started($)
    await step($)
    expect(w.logs).toEqual(['plan mode: the main loop runs on claude-fable-5-1[1m]'])
    await restart($, 'clear')
    await step($)
    // Without the reset the stale model would equal the route and suppress the second announcement.
    expect(w.logs).toEqual([
      'plan mode: the main loop runs on claude-fable-5-1[1m]',
      'plan mode: the main loop runs on claude-fable-5-1[1m]',
    ])
  })

  test('a compaction keeps the route and announces nothing again', async ($, on) => {
    const w = world(on)
    w.engineMode = 'plan'
    await started($)
    await step($)
    await restart($, 'compact')
    await step($)
    expect(w.sent).toEqual(['claude-fable-5-1[1m]', 'claude-fable-5-1[1m]'])
    expect(w.logs).toEqual(['plan mode: the main loop runs on claude-fable-5-1[1m]'])
  })

  test('a request with no known mode keeps the session model', async ($, on) => {
    const w = world(on)
    w.engineMode = undefined
    await started($)
    await step($)
    expect(w.sent).toEqual(['claude-opus-5-5'])
  })

  test('a subagent keeps its own model', async ($, on) => {
    const w = world(on)
    w.engineMode = 'plan'
    await started($)
    await step($)
    await step($, 'a1')
    expect(w.sent).toEqual(['claude-fable-5-1[1m]', 'claude-opus-5-5'])
  })

  test('the commands set each side, refuse a wrong word, and turn the mod off and on', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('code sonnet'))).text).toBe('code: sonnet')
    expect(w.store.get('code')).toBe('sonnet')
    await step($)
    expect(w.sent).toEqual(['sonnet'])
    expect((await $.command.run(run('plan'))).text).toBe('expects a model: an alias (fable, opus, sonnet, haiku) or a model id')
    expect((await $.command.run(run('maybe'))).text).toBe('expects nothing (the status), on, off, plan <model> or code <model>')
    expect(Object.fromEntries(w.store)).toEqual({ enabled: true, code: 'sonnet' })
    expect((await $.command.run(run('off'))).text).toBe('off: the main loop keeps the session model')
    await step($)
    expect(w.sent).toEqual(['sonnet', 'claude-opus-5-5'])
    expect((await $.command.run(run('on'))).text).toBe('on: plan mode on claude-fable-5-1[1m], every other mode on sonnet')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    w.engineMode = 'plan'
    await started($)
    w.store.set('plan', 'haiku')
    await submit($, 'go')
    await step($)
    w.store.set('enabled', false)
    await submit($, 'go')
    await step($)
    expect(w.sent).toEqual(['haiku', 'claude-opus-5-5'])
  })

  withSidebar('an open sidebar takes the section, and off drops it', async ($, on) => {
    const w = world(on)
    const p = pane(on)
    w.engineMode = 'plan'
    await started($)
    await step($)
    expect(p.sections.at(-1)).toEqual(['plan · claude-fable-5-1[1m]', 'plan fable · code opus'])
    expect(w.logs).toEqual([])
    await $.command.run(run('off'))
    expect(p.cleared).toEqual(['models'])
  })

  withSidebar('a plan model another window changed redraws the open section at the next read', async ($, on) => {
    const w = world(on)
    const p = pane(on)
    w.engineMode = 'plan'
    await started($)
    await step($)
    expect(p.sections.at(-1)).toEqual(['plan · claude-fable-5-1[1m]', 'plan fable · code opus'])
    // Another window changes the plan model; this window reads it at its next command.
    w.store.set('plan', 'haiku')
    await $.command.run(run(''))
    expect(p.sections.at(-1)).toEqual(['plan · claude-fable-5-1[1m]', 'plan haiku · code opus'])
  })

  withSidebar('off drops a section drawn before a hooks reload', async ($, on) => {
    world(on)
    const p = pane(on)
    // A reloaded module starts with a fresh state, while the pane still holds the section the old one drew.
    await started($)
    await $.command.run(run('off'))
    expect(p.cleared).toEqual(['models'])
  })

  withSidebar('a hooks reload that finds the mod off drops the section drawn before it', async ($, on) => {
    world(on, { enabled: false })
    const p = pane(on)
    await started($)
    expect(p.cleared).toEqual(['models'])
    expect(p.sections).toEqual([])
  })

  withSidebar('a pane opened after the model was announced gets the section at the next prompt', async ($, on) => {
    const w = world(on)
    const p = pane(on)
    p.isOpen = false
    await started($)
    await submit($, 'go')
    await step($)
    expect(w.logs).toEqual(['default mode: the main loop runs on claude-opus-5-5[1m]'])
    p.isOpen = true
    await submit($, 'go on')
    expect(p.sections).toEqual([['code · claude-opus-5-5[1m]', 'plan fable · code opus']])
    expect(w.logs.length).toBe(1)
  })

  withSidebar('an off that lands while the section is drawn leaves no section behind and no routed request', async ($, on) => {
    const w = world(on)
    const p = pane(on)
    let isTurnedOff = false
    p.onSet = async () => {
      if (isTurnedOff) return
      isTurnedOff = true
      await $.command.run(run('off'))
    }
    await started($)
    await step($)
    // The pane took the section after the off cleared it, so it is cleared once more.
    expect(p.sections.length).toBe(1)
    expect(p.cleared).toEqual(['models', 'models'])
    expect(w.sent).toEqual(['claude-opus-5-5'])
  })
})

describe('the planla trigger (a prompt that starts with the word planla enters plan mode)', () => {
  const ENTER = ['EnterPlanMode']

  test('start of a prompt, any case, with or without a colon, enters plan mode once and hands the model the note', async ($, on) => {
    const w = world(on)
    await started($)
    for (const text of ['planla: README.md başlığı ekle', 'Planla bunu', '  PLANLA', 'planla']) {
      w.engineMode = 'default'
      await submit($, text)
    }
    expect(w.calls).toEqual([...ENTER, ...ENTER, ...ENTER, ...ENTER])
    expect(w.submits.map(s => s.context)).toEqual([[PLAN_NOTE], [PLAN_NOTE], [PLAN_NOTE], [PLAN_NOTE]])
    await step($)
    expect(w.sent).toEqual(['claude-fable-5-1[1m]'])
  })

  test('a note the prompt already carried stays, and the plan note comes after it', async ($, on) => {
    const w = world(on)
    await started($)
    await submit($, 'planla x', { context: ['kept'] })
    expect(w.submits[0]?.context).toEqual(['kept', PLAN_NOTE])
  })

  test('a word that only begins like planla, or a planla inside the prompt, enters nothing and adds no note', async ($, on) => {
    const w = world(on)
    await started($)
    const texts = ['bunu planla', 'planlama yap', 'planlaş', 'planla_x', 'planla2', '', ' ', `x${'planla '.repeat(5000)}`]
    for (const text of texts) await submit($, text)
    expect(w.calls).toEqual([])
    expect(w.submits.map(s => s.context)).toEqual(texts.map(() => undefined))
    await step($)
    expect(w.sent).toEqual(['claude-opus-5-5[1m]'])
  })

  test('a very long prompt that starts with planla still enters plan mode once', async ($, on) => {
    const w = world(on)
    await started($)
    await submit($, `planla ${'a'.repeat(200_000)}`)
    expect(w.calls).toEqual(ENTER)
  })

  test('a deck press plans as a typed prompt does, and no slash command plans, whatever its argument says', async ($, on) => {
    const w = world(on)
    await started($)
    await submit($, '/council planla x', { command: { name: 'council', args: 'planla x' } })
    await submit($, '/prompt-deck:send planla x', { command: { name: 'prompt-deck:send', args: 'planla x' } })
    expect(w.calls).toEqual([])
    // prompt-deck sends a press as the person's own words: plain text, no command.
    await submit($, 'planla x', { origin: { kind: 'plugin', name: 'prompt-deck', asUser: true } })
    expect(w.calls).toEqual(ENTER)
  })

  test('plan-split off: a planla prompt enters nothing, and the store stays off', async ($, on) => {
    const w = world(on, {})
    await started($)
    await submit($, 'planla x')
    expect(w.calls).toEqual([])
    expect(w.submits.map(s => s.context)).toEqual([undefined])
    expect(w.store.get('enabled')).toBe(undefined)
  })

  test('a message delivered into a running turn enters nothing', async ($, on) => {
    const w = world(on)
    await started($)
    await submit($, 'planla x', { turnId: 'turn-1' })
    expect(w.calls).toEqual([])
    expect(w.submits.map(s => s.context)).toEqual([undefined])
  })

  test('plan mode on already: no second entry and no note', async ($, on) => {
    const w = world(on)
    w.engineMode = 'plan'
    await started($)
    await submit($, 'planla x')
    expect(w.calls).toEqual([])
    expect(w.submits.map(s => s.context)).toEqual([undefined])
  })

  test('a switch another window turned on applies at the next planla prompt', async ($, on) => {
    const w = world(on, {})
    await started($)
    await submit($, 'planla x')
    w.store.set('enabled', true)
    await submit($, 'planla x')
    expect(w.calls).toEqual(ENTER)
  })

  /** A failed entry stops the prompt and leaves the mode; the engine prints the drop text, so the mod writes no line. */
  async function expectStopped($: Engine, w: World, reason: string): Promise<void> {
    const r = await submit($, 'planla x')
    expect(r).toEqual({ drop: `plan mode could not be entered: ${reason}` })
    expect(w.logs).toEqual([])
    expect(w.submits).toEqual([])
    await step($)
    expect(w.sent).toEqual(['claude-opus-5-5[1m]'])
  }

  test('an error result on entry stops the prompt', async ($, on) => {
    const w = world(on)
    w.toolFails = true
    await started($)
    await expectStopped($, w, 'the tool answered with an error')
  })

  test('a refusal on entry stops the prompt', async ($, on) => {
    const w = world(on)
    w.toolBehavior = 'deny'
    await started($)
    await expectStopped($, w, 'refused by the test world')
  })

  test('an entry nobody answers fails after ten seconds and stops the prompt', async ($, on) => {
    const w = world(on)
    w.toolBehavior = 'hang'
    await started($)
    const pending = submit($, 'planla x')
    await w.clock.advance(10_000)
    expect(await pending).toEqual({ drop: 'plan mode could not be entered: no answer within 10 s' })
    expect(w.logs).toEqual([])
    expect(w.submits).toEqual([])
  })
})

describe('the planla trigger text', () => {
  test('starts with the word planla: any case, after leading space, before a colon or the end', () => {
    for (const text of ['planla', 'Planla: x', ' \t\nPLANLA x', 'planla,x', 'planla.']) expect(startsWithPlanla(text)).toBe(true)
  })

  test('a longer word, a word inside the text and an empty text do not start with it', () => {
    for (const text of ['', 'planlama', 'planlaş', 'planlaçok', 'planla_', 'planla1', 'a planla', 'plan la']) expect(startsWithPlanla(text)).toBe(false)
  })

  test('a plain prompt reads as typed, and a slash command reads none', () => {
    expect(planTriggerText('planla x', undefined)).toBe('planla x')
    expect(planTriggerText('/prompt-deck:send planla x', { name: 'prompt-deck:send', args: 'planla x' })).toBe(undefined)
    expect(planTriggerText('/council planla x', { name: 'council', args: 'planla x' })).toBe(undefined)
  })
})
