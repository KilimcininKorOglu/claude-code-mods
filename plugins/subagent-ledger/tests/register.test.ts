import { describe, expect, mock, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { AgentSpawnInput, CommandRunInput, On, TurnCompleteInput, TurnUsage } from 'claude-code'

import { addSplit, fmtDuration, fmtTok, limitOf, modelTone, NO_SPLIT, rowText, shortModel, sidebarLines, statusAfter, totalOf, totalText, type Run } from '../hooks/ledger'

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

/** `onSet` runs while a `$.sidebar.set` is being answered; `isDrawn` says whether the pane holds the section. */
type Bar = { open: boolean; sections: { lines: Drawn[] }[]; cleared: number; onSet?: () => Promise<unknown>; isDrawn?: boolean }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', async (_, e) => {
    const s = e as unknown as { lines: Drawn[] }
    const during = bar.onSet
    bar.onSet = undefined
    await during?.()
    if (bar.open) bar.sections.push({ lines: s.lines })
    if (bar.open) bar.isDrawn = true
    return { value: bar.open }
  })
  on('sidebar.clear', () => { bar.cleared += 1; bar.isDrawn = false; return { value: undefined } })
}

const run = (args: string): CommandRunInput => ({
  command: 'subagent-ledger', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const usage = (over: Partial<TurnUsage> = {}): TurnUsage => ({
  input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 8000, cache_creation_input_tokens: 500, model: 'claude-fable-5-1', ...over,
})

let turns = 0
const turn = (over: { agentId?: string; usage?: TurnUsage; durationMs?: number } = {}): TurnCompleteInput => ({
  answer: 'done', durationMs: 1000, isAborted: false, turnId: `t${++turns}`, reason: 'answer', usage: usage(), ...over,
})

/** A subagent turn the person interrupted: no answer, `reason: 'aborted'`. */
const aborted = (agentId: string): TurnCompleteInput => ({
  answer: '', durationMs: 1000, isAborted: true, turnId: `t${++turns}`, reason: 'aborted', usage: usage(), agentId,
})

/** One model request of a subagent's loop, read to its end. */
async function step($: Engine, agentId: string): Promise<void> {
  const stream = $.turn.step({ turnId: `s${++turns}`, index: 0, model: 'claude-fable-5-1', messageCount: 1, agentId })
  for await (const chunk of stream) void chunk
}

const runAt = (tokens: number, status: Run['status']): Run => ({ type: 'Explore', description: '', model: '', turns: 1, ms: 1000, tokens, split: NO_SPLIT, status })

type Drawn = { text: string; kind?: string; parts?: { text: string; kind?: string }[] }

/** The colour of a row's `T <total>` part. */
const totalKind = (line: Drawn | undefined): string | undefined => line?.parts?.find(p => p.text.startsWith('T '))?.kind

/** The text of the first row as the sidebar last took it. */
const firstRow = (bar: Bar): string => bar.sections.at(-1)?.lines[0]?.text ?? ''

/** A row's status word, the last part. */
const statusWord = (line: Drawn | undefined): { text: string; kind?: string } | undefined => line?.parts?.at(-1)

/**
 * The status lines and transcript lines the mod wrote, newest last, the store every window shares, which a
 * test writes as another window, the clock, the usage the next model requests answer with, the commands
 * the mod registered, and whether a read of the store fails.
 */
type World = { statuses: (string | undefined)[]; logs: string[]; store: Map<string, unknown>; clock: ReturnType<typeof mock.clock>; stepUsage: TurnUsage | null; commands: string[]; isStoreDown: boolean }

function world(on: On): World {
  const w: World = { statuses: [], logs: [], store: new Map(), clock: mock.clock(on, { now: Date.UTC(2026, 0, 1) }), stepUsage: null, commands: [], isStoreDown: false }
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('store.get', (_, e) => {
    if (w.isStoreDown) throw new Error('the store is down')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'first' }))
  on('command.register', (_, e) => { w.commands.push(e.name); return { value: { command: e.name } } })
  on('ui.status', (_, e) => { w.statuses.push(e.text); return { value: undefined } })
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
  on('classic.SessionStart', () => ({}))
  on('agent.spawn', (_, e) => ({ model: 'claude-fable-5-1', agentId: `a-${e.subagentType}` }))
  // A step with no chunks: the ledger reads only that the request was made and what it cost.
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: w.stepUsage }
  })
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: '/work' })
}

/**
 * One spawn of a named agent type, which answers with the agent id the test then raises turns for. The
 * engine fills the pinned fields of a real spawn; a test raises the event, so it sends them itself.
 */
async function spawn($: Engine, subagentType: string, description: string, over: Partial<AgentSpawnInput> = {}): Promise<void> {
  await $.agent.spawn({
    tool_use_id: `u-${subagentType}`,
    prompt: 'do it',
    description,
    subagentType,
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-fable-5-1',
    background: false,
    fork: false,
    ...over,
  })
}

describe('subagent-ledger', () => {
  test('reads the tokens, the texts and the limit', () => {
    // The split keeps each kind apart, and its parts add up to the total.
    const split = addSplit(addSplit(NO_SPLIT, usage()), {})
    expect(split).toEqual({ input: 1000, output: 500, cacheRead: 8000, cacheWrite: 500 })
    expect(totalOf(split)).toBe(10_000)
    expect(fmtTok(81_000)).toBe('81k')
    expect([fmtTok(1_500_000), fmtTok(999_600), fmtTok(999_400)]).toEqual(['1.5M', '1.0M', '999k'])
    expect(fmtDuration(42_000)).toBe('42s')
    expect(fmtDuration(130_000)).toBe('2m 10s')
    const parser: Run = { type: 'Explore', description: 'find the parser', model: 'claude-haiku-4-5-20251001', turns: 3, ms: 42_000, tokens: 81_000, split: { input: 2000, output: 1000, cacheRead: 70_000, cacheWrite: 8000 }, status: 'done' }
    expect(rowText(parser)).toBe('find the parser · haiku-4-5 · 3 turn · 42s · T 81k · I 2k · O 1k · CR 70k · CW 8k')
    // A spawn that named no task shows its agent type, and a long task is cut at 40 characters.
    expect(rowText({ ...runAt(81_000, 'stopped') })).toBe('Explore · 1 turn · 1s · T 81k · I 0 · O 0 · CR 0 · CW 0 · stopped')
    expect(rowText({ ...runAt(1000, 'done'), description: 'port the config loader to the new schema version' }))
      .toBe('port the config loader to the new schem… · 1 turn · 1s · T 1k · I 0 · O 0 · CR 0 · CW 0')
    expect([statusAfter('answer'), statusAfter('aborted'), statusAfter('error'), statusAfter('refusal')]).toEqual(['done', 'stopped', 'stopped', 'stopped'])
    expect(shortModel('claude-fable-5-1')).toBe('fable-5-1')
    expect(shortModel('gpt-x')).toBe('gpt-x')
    expect(totalText([])).toBe(undefined)
    for (const bad of ['0', '10001', 'lots', '']) expect(limitOf(bad), bad).toBe(undefined)
    expect(limitOf('200')).toBe(200)
  })

  test('a long task is cut by what the screen draws as one character, never inside one', () => {
    // The label keeps 40; a flag is two code points, a family emoji five joined ones.
    const pad = 'a'.repeat(38)
    const labelOf = (description: string): string => rowText({ ...runAt(1000, 'done'), description }).split(' · ')[0] ?? ''
    expect(labelOf(`${pad}🇹🇷xyz`)).toBe(`${pad}🇹🇷…`)
    expect(labelOf(`${pad}👨‍👩‍👧xyz`)).toBe(`${pad}👨‍👩‍👧…`)
    expect(labelOf(`${pad}éxyz`)).toBe(`${pad}é…`)
    expect(labelOf(`${pad}🇹🇷x`)).toBe(`${pad}🇹🇷x`)
  })

  test('the pane draws three rows and counts the rest, the total red at the limit and yellow from 80% of it', () => {
    const runs = Array.from({ length: 7 }, (_, i): Run => ({ type: 'Explore', description: `${i}`, model: '', turns: 1, ms: 1000, tokens: (i + 1) * 50_000, split: NO_SPLIT, status: 'done' }))
    const lines = sidebarLines(runs, 300)
    expect(lines).toHaveLength(4)
    expect(totalKind(lines[0])).toBe('error')
    // The second row spent exactly the limit, so its total is red too; the third is past 80%, yellow.
    expect(totalKind(lines[1])).toBe('error')
    expect(totalKind(lines[2])).toBe('warn')
    expect(totalKind(sidebarLines([runAt(150_000, 'done')], 200)[0])).toBe(undefined)
    expect(lines[3]).toEqual({ text: '4 more · 500k', kind: 'dim' })
  })

  test('a row colours its status word, its model by family and nothing else', () => {
    const words = (['running', 'done', 'stopped'] as const).map(s => sidebarLines([runAt(10_000, s)], 200)[0]?.parts?.at(-1))
    expect(words).toEqual([{ text: 'running', kind: 'warn' }, { text: 'done', kind: 'ok' }, { text: 'stopped', kind: 'dim' }])
    const row: Run = { type: 'Explore', description: 'find the parser', model: 'claude-opus-5', turns: 3, ms: 42_000, tokens: 81_000, split: { input: 2000, output: 1000, cacheRead: 70_000, cacheWrite: 8000 }, status: 'done' }
    expect(sidebarLines([row], 200)[0]).toEqual({
      text: 'find the parser · opus-5 · 3 turn · 42s · T 81k · I 2k · O 1k · CR 70k · CW 8k · done',
      parts: [
        { text: 'find the parser · ' },
        { text: 'opus-5', kind: 'error' },
        { text: ' · ' },
        { text: '3 turn · 42s · ' },
        { text: 'T 81k' },
        { text: ' · I 2k · O 1k · CR 70k · CW 8k' },
        { text: ' · ' },
        { text: 'done', kind: 'ok' },
      ],
    })
    expect([modelTone('claude-fable-5-1'), modelTone('claude-sonnet-5'), modelTone('claude-haiku-4-5'), modelTone('gpt-x')]).toEqual(['warn', 'ok', 'dim', undefined])
  })

  // AGENTS.md rule 2: with no sidebar a transcript line comes only when a subagent starts, answers, stops,
  // resumes or passes the limit, with the clock time; totals that drift write none, and the status line stays clear.
  test('a subagent turn is counted, a main-loop turn is not, and only a new state is a transcript line', async ($, on) => {
    const w = world(on)
    await started($)
    await $.command.run(run('limit 25'))
    await spawn($, 'Explore', 'find the parser')
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    // A second answer only adds to the totals, and a main-loop turn is not the subagent's.
    await $.turn.complete(turn({ agentId: 'a-Explore', durationMs: 2000 }))
    await $.turn.complete(turn())
    await step($, 'a-Explore')
    await $.turn.complete(aborted('a-Explore'))
    expect(w.logs.every(l => / · \d\d:\d\d$/.test(l))).toBe(true)
    expect(w.logs.map(l => l.replace(/ · \d\d:\d\d$/, ''))).toEqual([
      '1 subagent · 0 turn · 0s · 0 · 1 running',
      '1 subagent · 1 turn · 1s · 10k',
      '1 subagent · 2 turn · 3s · 20k · 1 running',
      '1 subagent · 3 turn · 4s · 30k · 1 stopped · 1 over 25k',
    ])
    expect(w.statuses).toEqual([])
    const text = (await $.command.run(run(''))).text
    expect(text).toContain('on · limit 25k · 1 subagent · 3 turn · 4s · 30k')
    expect(text).toContain('find the parser · fable-5-1 · 3 turn · 4s · T 30k · I 3k · O 2k · CR 24k · CW 2k · stopped')
  })

  test('the limit the person sets holds, and off counts nothing', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('limit x'))).text).toBe('limit expects a whole number of thousands of tokens from 1 to 10000')
    expect((await $.command.run(run('limit 10'))).text).toBe('limit 10k: a subagent over 10k tokens is drawn red')
    await spawn($, 'Explore', 'x')
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    expect((await $.command.run(run('off'))).text).toBe('off: subagents are not counted; the counts stay')
    const written = w.logs.length
    await spawn($, 'Plan', 'y')
    await $.turn.complete(turn({ agentId: 'a-Plan' }))
    // AGENTS.md rule 1: a limit set while off is stored, and draws nothing.
    expect((await $.command.run(run('limit 20'))).text).toBe('limit 20k: a subagent over 20k tokens is drawn red')
    expect(w.store.get('limit')).toBe(20)
    expect((await $.command.run(run(''))).text).toContain('off · limit 20k · 1 subagent')
    expect(w.logs.length).toBe(written)
    expect(w.statuses).toEqual([])
    for (const bad of ['what', 'limit30', 'limits 30', 'on now']) {
      expect((await $.command.run(run(bad))).text, bad).toBe('expects nothing (the status), on, off or limit <k>')
    }
    expect([w.store.get('limit'), w.store.get('enabled')]).toEqual([20, false])
  })

  withSidebar('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    await spawn($, 'Explore', 'x')
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    expect(bar.sections).toEqual([])
    // Turned on again there with a 10k limit, the next subagent is counted and its 10k total drawn red.
    w.store.set('enabled', true)
    w.store.set('limit', 10)
    await spawn($, 'Plan', 'y')
    await $.turn.complete(turn({ agentId: 'a-Plan' }))
    expect(totalKind(bar.sections.at(-1)?.lines[0])).toBe('error')
    const cleared = bar.cleared
    // Off there again: the next subagent turn reads it and takes the ledger down, as off does here.
    w.store.set('enabled', false)
    await $.turn.complete(turn({ agentId: 'a-Plan' }))
    expect(bar.cleared).toBe(cleared + 1)
    expect((await $.command.run(run(''))).text).toContain('off · limit 10k · 1 subagent')
  })

  withSidebar('an open sidebar takes the ledger, and the transcript and the status line stay clear', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    await spawn($, 'Explore', 'find the parser')
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    expect(bar.sections.at(-1)?.lines.map(l => l.text)).toEqual(['find the parser · fable-5-1 · 1 turn · 1s · T 10k · I 1k · O 500 · CR 8k · CW 500 · done'])
    expect(statusWord(bar.sections.at(-1)?.lines[0])).toEqual({ text: 'done', kind: 'ok' })
    expect(w.logs).toEqual([])
    expect(w.statuses).toEqual([])
    const cleared = bar.cleared
    await $.command.run(run('off'))
    expect(bar.cleared).toBe(cleared + 1)
  })

  withSidebar('a spawned subagent is drawn yellow at once, and green when it answers', async ($, on) => {
    world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    await spawn($, 'Explore', 'find the parser')
    expect(bar.sections.at(-1)?.lines.map(l => l.text)).toEqual(['find the parser · fable-5-1 · 0 turn · 0s · T 0 · I 0 · O 0 · CR 0 · CW 0 · running'])
    expect(statusWord(bar.sections.at(-1)?.lines[0])).toEqual({ text: 'running', kind: 'warn' })
    await step($, 'a-Explore')
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    expect(statusWord(bar.sections.at(-1)?.lines[0])?.kind).toBe('ok')
  })

  withSidebar('an interrupted subagent is drawn faint and stopped, and a resumed one yellow again', async ($, on) => {
    world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    await spawn($, 'Explore', 'x')
    await $.turn.complete(aborted('a-Explore'))
    expect(bar.sections.at(-1)?.lines.map(l => l.text)).toEqual(['x · fable-5-1 · 1 turn · 1s · T 10k · I 1k · O 500 · CR 8k · CW 500 · stopped'])
    expect(statusWord(bar.sections.at(-1)?.lines[0])).toEqual({ text: 'stopped', kind: 'dim' })
    const drawn = bar.sections.length
    await step($, 'a-Explore')
    expect(statusWord(bar.sections.at(-1)?.lines[0])?.kind).toBe('warn')
    // A second step of the same run draws nothing new, because the row already reads running.
    await step($, 'a-Explore')
    expect(bar.sections.length).toBe(drawn + 1)
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    expect(bar.sections.at(-1)?.lines[0]?.text).toBe('x · fable-5-1 · 2 turn · 2s · T 20k · I 2k · O 1k · CR 16k · CW 1k · done')
    expect(statusWord(bar.sections.at(-1)?.lines[0])?.kind).toBe('ok')
  })

  // AGENTS.md rule 13: /clear, a resume and a fork begin a new conversation, so its ledger starts empty;
  // a compaction keeps the conversation, so it keeps the ledger.
  test('clear, resume and fork start an empty ledger that a late turn of an old subagent does not fill', async ($, on) => {
    world(on)
    await started($)
    for (const source of ['clear', 'resume', 'fork']) {
      const id = `a-${source}`
      await spawn($, source, 'x')
      await $.turn.complete(turn({ agentId: id }))
      expect((await $.command.run(run(''))).text).toContain('on · limit 200k · 1 subagent · 1 turn')
      await $.classic.SessionStart({ source, session_id: `after-${source}` } as never)
      await step($, id)
      await $.turn.complete(turn({ agentId: id }))
      expect((await $.command.run(run(''))).text).toBe('on · limit 200k · no subagent ran yet')
    }
    // Two conversations later, a late turn of the first one's subagent is still not counted.
    await spawn($, 'again', 'z')
    await $.turn.complete(turn({ agentId: 'a-again' }))
    await $.turn.complete(turn({ agentId: 'a-clear' }))
    expect((await $.command.run(run(''))).text).toContain('on · limit 200k · 1 subagent · 1 turn')
    // A compaction keeps the conversation and its ledger; a subagent's own session start drops nothing.
    await $.classic.SessionStart({ source: 'compact', session_id: 'after-fork' } as never)
    await $.classic.SessionStart({ source: 'clear', session_id: 'after-fork', agent_id: 'a-again' } as never)
    await $.turn.complete(turn({ agentId: 'a-clear' }))
    expect((await $.command.run(run(''))).text).toContain('on · limit 200k · 1 subagent · 1 turn')
  })

  // The person's decision: a resume back into a conversation counts its own subagents again, and no other's.
  test('a resume back into a conversation counts the subagents of that one alone', async ($, on) => {
    world(on)
    await started($)
    await spawn($, 'first', 'x')
    await $.classic.SessionStart({ source: 'clear', session_id: 'second' } as never)
    await spawn($, 'second', 'y')
    await $.classic.SessionStart({ source: 'resume', session_id: 'first' } as never)
    await $.turn.complete(turn({ agentId: 'a-second' }))
    expect((await $.command.run(run(''))).text).toBe('on · limit 200k · no subagent ran yet')
    await step($, 'a-first')
    await $.turn.complete(turn({ agentId: 'a-first' }))
    expect((await $.command.run(run(''))).text).toContain('on · limit 200k · 1 subagent · 1 turn')
    // Left again, it is not counted again.
    await $.classic.SessionStart({ source: 'resume', session_id: 'second' } as never)
    await $.turn.complete(turn({ agentId: 'a-first' }))
    expect((await $.command.run(run(''))).text).toBe('on · limit 200k · no subagent ran yet')
  })

  // Measured live: a SendMessage after /branch raises agent.spawn again with the subagent's old id.
  test('a subagent continued from a fork is counted in the fork', async ($, on) => {
    world(on)
    await started($)
    await spawn($, 'first', 'x')
    await $.turn.complete(turn({ agentId: 'a-first' }))
    await $.classic.SessionStart({ source: 'fork', session_id: 'forked' } as never)
    await spawn($, 'first', 'x')
    await $.turn.complete(turn({ agentId: 'a-first' }))
    expect((await $.command.run(run(''))).text).toContain('on · limit 200k · 1 subagent · 1 turn')
  })

  withSidebar('a clear takes the pane section down while on, and drops the counts without a word while off', async ($, on) => {
    world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    await spawn($, 'Explore', 'x')
    const before = bar.cleared
    await $.classic.SessionStart({ source: 'clear' } as never)
    expect(bar.cleared).toBe(before + 1)
    await spawn($, 'Plan', 'y')
    await $.command.run(run('off'))
    const cleared = bar.cleared
    const drawn = bar.sections.length
    await $.classic.SessionStart({ source: 'clear' } as never)
    expect([bar.cleared, bar.sections.length]).toEqual([cleared, drawn])
    expect((await $.command.run(run(''))).text).toBe('off · limit 200k · no subagent ran yet')
  })

  withSidebar('a main-loop step draws nothing', async ($, on) => {
    world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    for await (const chunk of $.turn.step({ turnId: 'm', index: 0, model: 'claude-fable-5-1', messageCount: 1 })) void chunk
    expect(bar.sections).toEqual([])
  })

  // The mod's own contract: a session with no subagent has nothing to show, so on and a limit change draw no section.
  withSidebar('with no subagent, on and a limit change draw no section', async ($, on) => {
    world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    await $.command.run(run('on'))
    await $.command.run(run('limit 10'))
    expect(bar.sections).toEqual([])
  })

  // AGENTS.md rule 2: a pane that opens then closes with the same state adds no second transcript line.
  withSidebar('a pane that opens and closes with the same state adds no second transcript line', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: false, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    await spawn($, 'Explore', 'x')
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    bar.open = true
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    const before = w.logs.length
    bar.open = false
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    expect(w.logs.length).toBe(before)
  })

  // Measured live: a SendMessage to a finished subagent raises agent.spawn again with its old id.
  test('a subagent continued with a message keeps what it spent before', async ($, on) => {
    world(on)
    await started($)
    await spawn($, 'Explore', 'find the parser')
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    await spawn($, 'Explore', 'find the parser')
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    expect((await $.command.run(run(''))).text).toContain('on · limit 200k · 1 subagent · 2 turn · 2s · 20k')
  })

  // Measured live: a workflow outlives /clear, and its next agent's spawn is raised in the new conversation.
  test('what a left conversation\'s workflow or subagent starts later is not counted here', async ($, on) => {
    world(on)
    await started($)
    const agentOf = (agentIndex: number): Partial<AgentSpawnInput> => ({ tool_use_id: 'wf-call', workflow: { runId: 'wf_1', agentIndex } })
    await spawn($, 'one', 'x', agentOf(1))
    await $.classic.SessionStart({ source: 'clear', session_id: 'second' } as never)
    await spawn($, 'two', 'y', agentOf(2))
    await $.turn.complete(turn({ agentId: 'a-two' }))
    await spawn($, 'child', 'z', { parentAgentId: 'a-one' })
    await $.turn.complete(turn({ agentId: 'a-child' }))
    expect((await $.command.run(run(''))).text).toBe('on · limit 200k · no subagent ran yet')
    // Back in the first conversation, the same workflow's next agent is counted.
    await $.classic.SessionStart({ source: 'resume', session_id: 'first' } as never)
    await spawn($, 'three', 'w', agentOf(3))
    expect((await $.command.run(run(''))).text).toContain('on · limit 200k · 1 subagent')
  })

  // AGENTS.md rule 3: a late result belongs to the conversation it was started in, however often that one was left.
  test('a subagent of a conversation left twice is not counted in the other', async ($, on) => {
    world(on)
    await started($)
    await spawn($, 'first', 'x')
    for (const session_id of ['second', 'first', 'second']) await $.classic.SessionStart({ source: 'resume', session_id } as never)
    await $.turn.complete(turn({ agentId: 'a-first' }))
    expect((await $.command.run(run(''))).text).toBe('on · limit 200k · no subagent ran yet')
  })

  // The README's purpose: while a subagent runs, its row says what it has spent so far, and it is marked at the limit.
  // Measured live: a turn's usage is the sum of its requests' usages.
  withSidebar('a running subagent shows its tokens and time at each request, and its turn\'s end adds nothing twice', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    await $.command.run(run('limit 20'))
    await spawn($, 'Explore', 'x')
    w.stepUsage = usage()
    await w.clock.advance(3000)
    await step($, 'a-Explore')
    expect(firstRow(bar)).toBe('x · fable-5-1 · 0 turn · 3s · T 10k · I 1k · O 500 · CR 8k · CW 500 · running')
    await w.clock.advance(4000)
    await step($, 'a-Explore')
    expect(firstRow(bar)).toContain('0 turn · 7s · T 20k')
    expect(totalKind(bar.sections.at(-1)?.lines[0])).toBe('error')
    await w.clock.advance(2000)
    expect((await $.command.run(run(''))).text).toMatch(/1 subagent · 0 turn · 9s · 20k\nx · .* · running$/)
    const whole = usage({ input_tokens: 2000, output_tokens: 1000, cache_read_input_tokens: 16_000, cache_creation_input_tokens: 1000 })
    await $.turn.complete(turn({ agentId: 'a-Explore', durationMs: 9000, usage: whole }))
    expect(firstRow(bar)).toBe('x · fable-5-1 · 1 turn · 9s · T 20k · I 2k · O 1k · CR 16k · CW 1k · done')
    // Continued, its next turn adds to what the first one cost; a turn cut with no usage keeps what its requests cost.
    await step($, 'a-Explore')
    expect(firstRow(bar)).toContain('1 turn · 9s · T 30k')
    await $.turn.complete({ ...aborted('a-Explore'), usage: undefined })
    expect(firstRow(bar)).toContain('2 turn · 10s · T 30k')
  })

  test('a request of a left conversation\'s subagent is not counted here, and off counts no request', async ($, on) => {
    const w = world(on)
    await started($)
    await spawn($, 'Explore', 'x')
    w.stepUsage = usage()
    await $.classic.SessionStart({ source: 'clear', session_id: 'second' } as never)
    await step($, 'a-Explore')
    expect((await $.command.run(run(''))).text).toBe('on · limit 200k · no subagent ran yet')
    await spawn($, 'Plan', 'y')
    await $.command.run(run('off'))
    const written = w.logs.length
    await step($, 'a-Plan')
    expect((await $.command.run(run(''))).text).toContain('off · limit 200k · 1 subagent · 0 turn · 0s · 0')
    expect(w.logs.length).toBe(written)
  })

  withSidebar('a subagent that ended while the mod was off is not drawn running once it is on', async ($, on) => {
    world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    await spawn($, 'Explore', 'x')
    await $.command.run(run('off'))
    await $.turn.complete(turn({ agentId: 'a-Explore' }))
    await $.command.run(run('on'))
    // Its turn was not counted, because the mod was off when it ended.
    expect(bar.sections.at(-1)?.lines[0]?.text).toBe('x · fable-5-1 · 0 turn · 0s · T 0 · I 0 · O 0 · CR 0 · CW 0 · done')
  })

  test('the command is registered when the store cannot be read', async ($, on) => {
    const w = world(on)
    w.isStoreDown = true
    await started($)
    expect(w.commands).toEqual(['subagent-ledger'])
  })

  withSidebar('a module that starts with no counts takes down the ledger its old code left', async ($, on) => {
    world(on)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    expect(bar.cleared).toBe(1)
    // The same code started again keeps its counts and its section.
    await spawn($, 'Explore', 'x')
    await started($)
    expect(bar.cleared).toBe(1)
  })

  // AGENTS.md rules 1 and 3: an off mod writes nothing, and a late result writes nothing into another conversation.
  for (const [name, during] of [
    ['off', ($: Engine) => $.command.run(run('off'))],
    ['a clear', ($: Engine) => $.classic.SessionStart({ source: 'clear', session_id: 'second' } as never)],
  ] as const) {
    withSidebar(`${name} while the closed sidebar answers leaves no transcript line`, async ($, on) => {
      const w = world(on)
      const bar: Bar = { open: false, sections: [], cleared: 0, onSet: () => during($) }
      seatSidebar(on, bar)
      await started($)
      await spawn($, 'Explore', 'x')
      expect(bar.onSet).toBe(undefined)
      expect(w.logs).toEqual([])
    })

    withSidebar(`${name} while the open sidebar answers leaves no section`, async ($, on) => {
      world(on)
      const bar: Bar = { open: true, sections: [], cleared: 0, onSet: () => during($) }
      seatSidebar(on, bar)
      await started($)
      await spawn($, 'Explore', 'x')
      expect(bar.onSet).toBe(undefined)
      expect(bar.isDrawn).toBe(false)
    })
  }

  test('a newline in a description or model cannot forge a row in the answer', async ($, on) => {
    world(on)
    await started($)
    await spawn($, 'Explore', 'line1\nline2')
    await $.turn.complete(turn({ agentId: 'a-Explore', usage: usage({ model: 'claude-fable-5-1\nforged' }) }))
    const text = (await $.command.run(run(''))).text ?? ''
    // The head line and one row; a newline in the description or model forges no third line.
    expect(text.split('\n')).toHaveLength(2)
    expect(text).toContain('line1 line2 · fable-5-1 forged')
  })

  test('a control character in a description or model is stripped from a pane row', () => {
    const run: Run = { type: 'Explore', description: 'a\u001b[31mred\nnext\u009b2J', model: 'claude-fable-5-1\nX', turns: 1, ms: 1000, tokens: 1000, split: NO_SPLIT, status: 'done' }
    const line = sidebarLines([run], 200)[0]
    for (const text of [rowText(run), line?.text, ...(line?.parts ?? []).map(p => p.text)]) expect(text).not.toMatch(/\p{Cc}/u)
  })
})
