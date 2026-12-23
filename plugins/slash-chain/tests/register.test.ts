import { describe, expect, mock, test, tier, type Engine, type Plugin } from 'claude-code/testing'
import type { CommandRunInput, On, PromptOrigin, PromptSubmitInput, SkillPromptInput, TurnCompleteInput } from 'claude-code'

tier('user')

/**
 * The engine's commands: `tiny` hands the model a prompt as a prompt command does (its line is submitted, then
 * its text is computed), `boom` throws, every other one answers at once as a local command does. `store` is
 * the store every window shares, which a test writes as another window. `drop` is what a hook beneath the mod
 * answers a submission with, and `queued` what runs before the engine takes the next prompt command from its
 * queue. `forked` is a skill that runs as a fork: its text is computed and no line is submitted.
 * `switched` is a command that changes the conversation before it returns.
 */
type World = { ran: string[]; logs: string[]; prompts: string[]; tools: string[]; store: Map<string, unknown>; drop?: string; queued?: () => Promise<void>; switched?: string; commands: string[]; isStoreDown?: boolean }

/** What the engine does with a prompt command: it submits the typed line, and computes the text when no hook dropped it. */
async function handPrompt($: Engine, w: World, e: CommandRunInput): Promise<void> {
  await w.queued?.()
  const sent = await $.prompt.submit({ text: `/${e.command} ${e.args}`, command: { name: e.command, args: e.args }, origin: e.origin, wait: false })
  if (sent.drop === undefined) w.prompts.push((await $.skill.prompt(skill('tiny'))).text)
}

function world($: Engine, on: On): { w: World; clock: ReturnType<typeof mock.clock> } {
  const w: World = { ran: [], logs: [], prompts: [], tools: [], store: new Map(), commands: [] }
  on('tool.register', (_, e) => { w.tools.push(e.name); return { value: { tool: `mcp__slash-chain__${e.name}` } } })
  on('store.get', (_, e) => {
    if (w.isStoreDown === true) throw new Error('the store is locked')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  const clock = mock.clock(on, { now: 1_000_000 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('classic.Stop', () => ({}))
  on('tool.call', { tool: 'Bash' }, (_, e) => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: e.command } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('command.register', (_, e) => { w.commands.push(e.name); return { value: { command: e.name } } })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
  on('prompt.submit', (_, e) => (w.drop === undefined ? { text: e.text } : { drop: w.drop }))
  on('skill.prompt', (_, e) => ({ text: e.text }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('command.run', async (_, e) => {
    w.ran.push(e.args === '' ? e.command : `${e.command} ${e.args}`)
    if (e.command === 'boom') throw new Error('no such command')
    if (e.command === 'tiny') await handPrompt($, w, e)
    if (e.command === w.switched) await $.classic.SessionStart({ source: 'resume' } as never)
    if (e.command === 'forked') w.prompts.push((await $.skill.prompt(skill('forked', { context: 'fork' }))).text)
    return {}
  })
  return { w, clock }
}

/** Another plugin's commands: `pane` opens a focused pane, `shut <id>` closes one, as the person's Esc does. */
const OPENER: Plugin = {
  name: 'opener',
  register(on) {
    on('command.run', { command: 'pane' }, async ($) => { await $.ui.open({ id: 'picker', focus: true, closeOnEscape: true }); return {} })
    on('command.run', { command: 'shut' }, async ($, e) => { await $.ui.close({ id: e.args }); return {} })
  },
}

const typed = (command: string, args: string, kind = 'composer'): CommandRunInput => ({ command, args, origin: { kind } as PromptOrigin, presentation: { isFullscreen: false, columns: 80 } })

const skill = (name: string, frontmatter: SkillPromptInput['frontmatter'] = {}): SkillPromptInput => ({ skill: name, text: 'answer in one word', frontmatter, source: 'userSettings' })

const said = (text: string): PromptSubmitInput => ({ text, origin: { kind: 'composer' } as PromptOrigin, wait: false })

let turns = 0
const turn = (reason: 'answer' | 'aborted' | 'error', agentId?: string): TurnCompleteInput => ({ answer: 'ok', durationMs: 1, isAborted: reason === 'aborted', turnId: `t${++turns}`, reason, ...(agentId === undefined ? {} : { agentId }) })

/** The main loop's turn ends while the named background tasks run, as the engine tells it. */
async function turnWith($: Engine, tasks: string[], reason: 'answer' | 'aborted' = 'answer'): Promise<void> {
  await $.classic.Stop({ background_tasks: tasks.map(id => ({ id, type: 'shell', status: 'running', description: `run ${id}` })) } as never)
  await $.turn.complete(turn(reason))
}

/** The model, or the subagent `agentId`, starts a shell in the background, which the engine names by `id`. */
async function inBackground($: Engine, id: string, agentId?: string): Promise<void> {
  await $.tool.call({ tool: 'Bash', command: id, run_in_background: true, ...(agentId === undefined ? {} : { agentId }) })
}

const started = ($: Engine) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })

/** Lets the step timers run and the commands they start finish. */
async function settle(clock: ReturnType<typeof mock.clock>): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await clock.advance(400)
    for (let j = 0; j < 50; j += 1) await Promise.resolve()
  }
}

describe('slash-chain', () => {
  test('local commands run one after another, each with its own arguments', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('context', '&& /cost && /review src'))
    await settle(clock)
    expect(w.ran).toEqual(['context', 'cost', 'review src'])
    expect(w.logs).toEqual(['1/3: /context', '2/3: /cost', '3/3: /review src', 'all 3 command(s) ran'])
  })

  test('a command that throws stops the chain and names what did not run', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('context', '&& /boom && /cost'))
    await settle(clock)
    expect(w.ran).toEqual(['context', 'boom'])
    // The test engine reports a world hook's throw as `no implementation`; a live one carries the command's own message.
    expect(w.logs.at(-1)).toMatch(/^stopped after \/boom: it failed: .+; not run: \/cost$/)
  })

  test('a prompt command waits for its turn: an answer runs the next one, a subagent\'s end does not', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('tiny', 'x && /context'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny x'])
    expect((await $.command.run(typed('slash-chain', ''))).text).toBe('on · 1/2 /tiny x, waiting for its turn')
    await $.turn.complete(turn('answer', 'agent-1'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny x'])
    await $.turn.complete(turn('answer'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny x', 'context'])
    expect(w.logs.at(-1)).toBe('all 2 command(s) ran')
  })

  test('a turn that ends without an answer stops the chain', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('context', '&& /tiny && /cost'))
    await settle(clock)
    expect(w.ran).toEqual(['context', 'tiny'])
    await $.turn.complete(turn('aborted'))
    await settle(clock)
    expect(w.ran).toEqual(['context', 'tiny'])
    expect(w.logs.at(-1)).toBe('stopped after /tiny: its turn ended with aborted; not run: /cost')
  })

  test('a command that opens a focused pane waits for that pane to close', { plugins: [OPENER] }, async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('pane', '&& /context'))
    await settle(clock)
    expect(w.ran).toEqual([])
    await $.command.run(typed('shut', 'other', 'plugin'))
    await settle(clock)
    expect(w.ran).toEqual([])
    await $.command.run(typed('shut', 'picker', 'plugin'))
    await settle(clock)
    expect(w.ran).toEqual(['context'])
    expect(w.logs.at(-1)).toBe('all 2 command(s) ran')
  })

  test('the person\'s own prompt cancels a waiting chain, and the step\'s own submit does not', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('tiny', '&& /context'))
    expect(w.logs).toEqual(['1/2: /tiny'])
    await $.prompt.submit({ text: 'something else', origin: { kind: 'composer' } as PromptOrigin, wait: false })
    expect(w.logs.at(-1)).toBe('cancelled after /tiny; not run: /context')
    await $.turn.complete(turn('answer'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny'])
  })

  test('a single command the person types does not reach the mod, so a waiting chain goes on', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('tiny', '&& /context'))
    await $.command.run(typed('cost', ''))
    expect(w.logs).toEqual(['1/2: /tiny'])
    await $.turn.complete(turn('answer'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny', 'cost', 'context'])
    expect(w.logs.at(-1)).toBe('all 2 command(s) ran')
  })

  test('a new chain the person types ends the waiting one and runs its own', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('tiny', '&& /context'))
    await $.command.run(typed('cost', '&& /review'))
    await settle(clock)
    expect(w.logs.slice(0, 3)).toEqual(['1/2: /tiny', 'cancelled after /tiny; not run: /context', '1/2: /cost'])
    expect(w.ran).toEqual(['tiny', 'cost', 'review'])
    expect(w.logs.at(-1)).toBe('all 2 command(s) ran')
  })

  test('a step the model reports failed stops the chain before the next step', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    expect(w.tools).toEqual(['fail'])
    await $.command.run(typed('tiny', '&& /exit'))
    await settle(clock)
    expect(w.prompts).toEqual(['answer in one word\n\n[slash-chain] This is step 1/2 of a chain; after it: /exit. The next step runs by itself once this one is done and the background work it left has ended. Only if you could not do what this step asks, call the mcp__slash-chain__fail tool with the reason before you end your turn, and the steps after it do not run; never call it for a step that succeeded.'])
    const r = await $.tool.call({ tool: 'mcp__slash-chain__fail', reason: 'I could not write CLAUDE.md' })
    expect(r.result).toBe('The chain stopped; the steps after this one do not run.')
    expect(w.logs.at(-1)).toBe('stopped after /tiny: the model reported it failed: I could not write CLAUDE.md; not run: /exit')
    await $.turn.complete(turn('answer'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny'])
  })

  test('a fail call with no step waiting on the turn, from a subagent, or with no reason is refused', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    expect((await $.tool.call({ tool: 'mcp__slash-chain__fail', reason: 'x' })).deny).toBe('no chained step waits on this turn, so there is nothing to stop')
    await $.command.run(typed('tiny', '&& /context'))
    await settle(clock)
    expect((await $.tool.call({ tool: 'mcp__slash-chain__fail', reason: 'x', agentId: 'a1' })).deny).toBe('no chained step waits on this turn, so there is nothing to stop')
    expect((await $.tool.call({ tool: 'mcp__slash-chain__fail', reason: '  ' })).deny).toBe('reason is required: say in one sentence why the step failed')
    await $.turn.complete(turn('answer'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny', 'context'])
  })

  test('the last step of a chain and a command outside a chain get no note', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('context', '&& /tiny'))
    await settle(clock)
    await $.command.run(typed('tiny', ''))
    expect(w.prompts).toEqual(['answer in one word', 'answer in one word'])
  })

  test('a step whose prompt a hook dropped stops the chain, as the first step and as a later one', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    w.drop = 'not in plan mode'
    await $.command.run(typed('tiny', '&& /context'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny'])
    expect(w.logs.at(-1)).toBe('stopped after /tiny: its prompt was dropped: not in plan mode; not run: /context')
    await $.command.run(typed('cost', '&& /tiny && /context'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny', 'cost', 'tiny'])
    expect(w.logs.at(-1)).toBe('stopped after /tiny: its prompt was dropped: not in plan mode; not run: /context')
  })

  test('a command whose name only begins with the step\'s name is the person\'s own prompt', async ($, on) => {
    const { w } = world($, on)
    await started($)
    await $.command.run(typed('tiny', '&& /context'))
    await $.prompt.submit({ text: '/tinyextra', command: { name: 'tinyextra', args: '' }, origin: { kind: 'composer' } as PromptOrigin, wait: false })
    expect(w.logs.at(-1)).toMatch(/^cancelled/)
  })

  test('a skill and a turn that run while the step waits in the queue are not the step\'s own', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    w.queued = async () => {
      expect((await $.skill.prompt(skill('other'))).text).toBe('answer in one word')
      await $.turn.complete(turn('answer'))
    }
    await $.command.run(typed('context', '&& /tiny && /cost'))
    await settle(clock)
    expect(w.ran).toEqual(['context', 'tiny'])
    await $.turn.complete(turn('error'))
    await settle(clock)
    expect(w.ran).toEqual(['context', 'tiny'])
    expect(w.logs.at(-1)).toBe('stopped after /tiny: its turn ended with error; not run: /cost')
  })

  test('a skill that runs as a fork is waited for, and its agent gets no line about the tool', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('forked', '&& /context'))
    await settle(clock)
    expect(w.prompts).toEqual(['answer in one word'])
    expect(w.ran).toEqual(['forked'])
    await $.turn.complete(turn('answer'))
    await settle(clock)
    expect(w.ran).toEqual(['forked', 'context'])
  })

  test('what the person typed during the turn goes before the next step, which a cancel then keeps from running', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('tiny', '&& /context'))
    await $.turn.complete(turn('answer'))
    await clock.advance(100)
    await $.prompt.submit(said('something else'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny'])
    expect(w.logs).toEqual(['1/2: /tiny', 'cancelled; not run: /context'])
  })

  test('a prompt typed while the last step runs cancels nothing, because nothing is left to cancel', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('context', '&& /tiny'))
    await settle(clock)
    await $.prompt.submit(said('and one more thing'))
    await $.turn.complete(turn('answer'))
    expect(w.logs).toEqual(['1/2: /context', '2/2: /tiny', 'all 2 command(s) ran'])
  })

  test('stop and off answer with what they ended, once', async ($, on) => {
    const { w } = world($, on)
    await started($)
    await $.command.run(typed('tiny', '&& /context'))
    expect((await $.command.run(typed('slash-chain', 'stop'))).text).toBe('cancelled after /tiny; not run: /context')
    await $.command.run(typed('tiny', '&& /cost'))
    expect((await $.command.run(typed('slash-chain', 'off'))).text).toBe('off: the engine runs the first command alone, as it does without the mod; cancelled after /tiny; not run: /cost')
    expect(w.logs).toEqual(['1/2: /tiny', '1/2: /tiny'])
  })

  test('a conversation the person leaves takes its chain along, and a compaction does not', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    for (const source of ['clear', 'resume', 'fork']) {
      await $.command.run(typed('tiny', '&& /context'))
      await $.classic.SessionStart({ source } as never)
      await $.turn.complete(turn('answer'))
      await settle(clock)
      expect(w.logs.at(-1)).toBe('cancelled after /tiny; not run: /context')
    }
    expect(w.ran).toEqual(['tiny', 'tiny', 'tiny'])
    await $.command.run(typed('tiny', '&& /context'))
    await $.classic.SessionStart({ source: 'compact' } as never)
    await $.turn.complete(turn('answer'))
    await settle(clock)
    expect(w.ran.at(-1)).toBe('context')
  })

  test('a chain that changes the conversation itself goes on in the new one', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    // `/clear` tells the change after its command returned, `/resume` before.
    await $.command.run(typed('clear', '&& /context'))
    await $.classic.SessionStart({ source: 'clear' } as never)
    await settle(clock)
    expect(w.ran).toEqual(['clear', 'context'])
    w.switched = 'resume'
    await $.command.run(typed('cost', '&& /resume && /context'))
    await settle(clock)
    expect(w.ran.slice(2)).toEqual(['cost', 'resume', 'context'])
  })

  test('a step that left background work running is done once that work ended', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    // A dev server from before the chain is not the step's work, also when no Stop told it: Esc ended its turn.
    await inBackground($, 'server')
    await $.turn.complete(turn('aborted'))
    await $.command.run(typed('tiny', '&& /exit'))
    await inBackground($, 'tests')
    await inBackground($, 'lint')
    await turnWith($, ['server', 'tests', 'lint'])
    await settle(clock)
    expect(w.ran).toEqual(['tiny'])
    expect(w.logs.at(-1)).toBe('1/2: /tiny left background work, the next step waits for it: run tests, run lint (/slash-chain stop ends the chain)')
    expect((await $.command.run(typed('slash-chain', ''))).text).toBe('on · 1/2 /tiny, waiting for its background work')
    await turnWith($, ['server', 'lint'])
    await settle(clock)
    expect(w.ran).toEqual(['tiny'])
    expect(w.logs.length).toBe(2)
    await turnWith($, ['server'])
    await settle(clock)
    expect(w.ran).toEqual(['tiny', 'exit'])
  })

  test('a forked skill the model starts during a step holds the chain until it ended', async ($, on) => {
    const { w, clock } = world($, on)
    on('tool.call', { tool: 'Skill' }, () => ({ result: { success: true, commandName: 'review', status: 'forked', agentId: 'fork-1', result: '', background: true } }))
    await started($)
    await $.command.run(typed('tiny', '&& /exit'))
    await $.tool.call({ tool: 'Skill', skill: 'review' })
    await turnWith($, ['fork-1'])
    await settle(clock)
    expect(w.ran).toEqual(['tiny'])
    await turnWith($, [])
    await settle(clock)
    expect(w.ran).toEqual(['tiny', 'exit'])
  })

  test('a shell that a subagent from before the chain starts during a step does not hold the chain', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('tiny', '&& /exit'))
    await inBackground($, 'watch', 'older')
    await turnWith($, ['older', 'watch'])
    await settle(clock)
    expect(w.ran).toEqual(['tiny', 'exit'])
  })

  test('background work holds nothing after the last step, and a stopped turn ends the wait', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('context', '&& /tiny'))
    await settle(clock)
    await inBackground($, 'server')
    await turnWith($, ['server'])
    expect(w.logs.at(-1)).toBe('all 2 command(s) ran')
    await $.command.run(typed('tiny', '&& /cost'))
    await inBackground($, 'tests')
    await turnWith($, ['server', 'tests'])
    await turnWith($, ['server', 'tests'], 'aborted')
    await settle(clock)
    expect(w.logs.at(-1)).toBe('stopped after /tiny: its turn ended with aborted; not run: /cost')
    expect(w.ran).toEqual(['context', 'tiny', 'tiny'])
  })

  test('a headless run hands the next step over before the turn\'s end is through, because the process ends with it', async ($, on) => {
    const { w, clock } = world($, on)
    await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
    await $.command.run(typed('tiny', '&& /context && /cost', 'sdk'))
    let atEnd: string[] = []
    const end = $.turn.complete(turn('answer')).then(() => { atEnd = [...w.ran] })
    await settle(clock)
    await end
    expect(atEnd).toEqual(['tiny', 'context', 'cost'])
    expect(w.logs.at(-1)).toBe('all 3 command(s) ran')
    // A local first command returns at once: the engine refuses the next step while its hook runs.
    await $.command.run(typed('context', '&& /cost', 'sdk'))
    expect(w.ran.length).toBe(4)
    await settle(clock)
    expect(w.ran.slice(3)).toEqual(['context', 'cost'])
  })

  test('the fail tool is declared only while the mod is on, once, and a call while off says so', async ($, on) => {
    const { w } = world($, on)
    w.store.set('enabled', false)
    await started($)
    await $.turn.start({ text: 'x', turnId: 't1' })
    expect(w.tools).toEqual([])
    // Another window turned it on; a subagent's turn does not change the tool list.
    w.store.set('enabled', true)
    await $.turn.start({ text: 'x', turnId: 't2', agentId: 'a1' })
    expect(w.tools).toEqual([])
    await $.turn.start({ text: 'x', turnId: 't3' })
    await $.turn.start({ text: 'x', turnId: 't4' })
    expect(w.tools).toEqual(['fail'])
    w.store.set('enabled', false)
    expect((await $.tool.call({ tool: 'mcp__slash-chain__fail', reason: 'x' })).deny).toBe('off, so no chain runs and there is nothing to stop')
  })

  test('a chain another plugin starts while one runs is refused, and the running one goes on', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    await $.command.run(typed('tiny', '&& /context'))
    expect((await $.command.run(typed('cost', '&& /exit', 'plugin'))).text).toBe('a chain already runs (1/2 /tiny), so nothing of this one ran')
    await $.turn.complete(turn('answer'))
    await settle(clock)
    expect(w.ran).toEqual(['tiny', 'context'])
  })

  test('a store that cannot be read at the start leaves the command, and the tool follows with the next turn', async ($, on) => {
    const { w } = world($, on)
    w.isStoreDown = true
    await started($)
    expect(w.commands).toEqual(['slash-chain'])
    expect(w.tools).toEqual([])
    w.isStoreDown = false
    await $.turn.start({ text: 'x', turnId: 't1' })
    expect(w.tools).toEqual(['fail'])
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    await $.command.run(typed('context', '&& /cost'))
    await settle(clock)
    expect(w.ran).toEqual(['context && /cost'])
    expect((await $.command.run(typed('slash-chain', ''))).text).toMatch(/^off/)
    w.store.set('enabled', true)
    await $.command.run(typed('context', '&& /cost'))
    await settle(clock)
    expect(w.ran).toEqual(['context && /cost', 'context', 'cost'])
  })

  test('off leaves the command as the engine handed it', async ($, on) => {
    const { w, clock } = world($, on)
    await started($)
    expect((await $.command.run(typed('slash-chain', 'off'))).text).toBe('off: the engine runs the first command alone, as it does without the mod')
    await $.command.run(typed('context', '&& /cost'))
    await settle(clock)
    expect(w.ran).toEqual(['context && /cost'])
    expect(w.logs).toEqual([])
    expect((await $.command.run(typed('slash-chain', 'x'))).text).toBe('expects nothing (the status), stop, on or off')
    expect((await $.command.run(typed('slash-chain', 'stop'))).text).toBe('no chain runs')
  })
})
