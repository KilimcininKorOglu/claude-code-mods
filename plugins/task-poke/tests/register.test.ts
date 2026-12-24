import { describe, expect, mock, test, tier, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type {
  CommandRunInput,
  On,
  PromptSubmitInput,
  SessionMessage,
  SessionStartInput,
  ToolUseSummary,
  TurnCompleteInput,
  TurnCompleteReason,
} from 'claude-code'

import { DEFAULT_MAX_POKES, limitOf } from '../hooks/register'
import { countLine, isPersonOrigin, streamLine, tasksOfList } from '../hooks/tasks'

test('an empty TaskList answer is the empty list, so a task the engine deleted leaves the count', () => {
  expect(tasksOfList('No tasks found')).toEqual(new Map())
  expect(tasksOfList({ text: 'No tasks found' })).toEqual(new Map())
  expect(tasksOfList({ tasks: [{ id: '1', status: 'in_progress' }] })).toEqual(new Map([['1', 'in_progress']]))
  expect(tasksOfList('1 task: #1 [in_progress] rewrite the readmes')).toBe(null)
  expect(tasksOfList(undefined)).toBe(null)
})

tier('user')

const session: SessionStartInput = { surface: 'terminal', isInteractive: true, cwd: '/work' }
// Every reason but 'refusal', which needs a refusal payload. No test drives a refused turn.
type TurnOver = { reason?: Exclude<TurnCompleteReason, 'refusal'>; isAborted?: boolean; agentId?: string }
const turn = (over: TurnOver = {}): TurnCompleteInput => ({
  answer: 'done',
  durationMs: 10,
  isAborted: false,
  turnId: 't1',
  reason: 'answer',
  ...over,
})
const typed = (): PromptSubmitInput => ({ text: 'go on', wait: false, origin: { kind: 'composer' } })
/** The classic SessionStart input for a source the engine names: the main loop's, or a subagent's with its id. */
const sessionSwitch = (source: 'startup' | 'clear' | 'resume' | 'fork' | 'compact', agentId?: string) =>
  ({ session_id: 'S2', transcript_path: '/t', cwd: '/work', hook_event_name: 'SessionStart', source, agent_id: agentId }) as never
const run = (args: string): CommandRunInput => ({
  command: 'task-poke',
  args,
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
})

const use = (tool: string, input: Record<string, unknown>, result?: unknown): ToolUseSummary => ({
  tool_use_id: `${tool}-${JSON.stringify(input)}`,
  tool,
  input,
  result,
})
const assistant = (...toolUses: ToolUseSummary[]): SessionMessage => ({ role: 'assistant', text: '', toolUses })
const prompted = (text = 'go on'): SessionMessage => ({ role: 'user', text, toolUses: [] })

/** A turn that moved something: a prompt, then an edited file. */
const working = (...before: SessionMessage[]): SessionMessage[] => [...before, prompted(), assistant(use('Edit', { file_path: '/x' }))]

const todoWrite = (...statuses: string[]): SessionMessage =>
  assistant(use('TodoWrite', { todos: statuses.map((status, i) => ({ content: `t${i}`, status, activeForm: `t${i}` })) }))
const created = (id: string): ToolUseSummary => use('TaskCreate', { subject: id, description: id }, { task: { id, subject: id } })
const updated = (taskId: string, status: string): ToolUseSummary => use('TaskUpdate', { taskId, status })
const listed = (...rows: { id: string; status: string }[]): ToolUseSummary =>
  use('TaskList', {}, { tasks: rows.map(r => ({ ...r, subject: r.id, blockedBy: [] })) })

type Row = { id: string; status: string }
type World = {
  /** Every prompt submitted to the engine: the mod's pokes and the prompts a test sends. */
  submitted: string[]
  /** The submitted prompts that went out as the person's own words (`asUser`). */
  asUser: number
  /** `drop` makes the engine drop a submitted prompt with that reason; `submitFails` makes it throw. */
  drop?: string
  submitFails?: true
  /** When set, the engine answers a submitted prompt only once this settles. */
  held?: Promise<void>
  /** When set, the engine answers its task list only once this settles. */
  listHeld?: Promise<void>
  /** The mod sends its poke from a timer, so a test settles this clock before it reads what was sent. */
  clock: MockClock
  logs: string[]
  envSets: string[]
  listCalls: number
  /** The engine's own task list, which the mod reads with $.tool.call; none in a session that uses TodoWrite. */
  taskRows?: Row[]
  /** What the engine refuses that call with, when it has no list to answer. */
  listDeny: string
  setMessages: (m: SessionMessage[]) => void
  /** The store every window shares, which a test writes as another window; `setFails` makes it refuse a write, `getFails` a read. */
  store: Map<string, unknown>
  setFails?: true
  getFails?: true
  /** The commands registered. */
  commands: string[]
}

function world(on: On, env: Record<string, string> = {}, store: Record<string, unknown> = {}): World {
  const w: World = { submitted: [], asUser: 0, clock: mock.clock(on), logs: [], envSets: [], listCalls: 0, listDeny: 'no tool named "TaskList" in this session', setMessages: () => undefined, store: new Map(Object.entries(store)), commands: [] }
  let messages: SessionMessage[] = []
  w.setMessages = m => {
    messages = m
  }
  on('store.get', (_, e) => {
    if (w.getFails === true) throw new Error('the store cannot be read')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    if (w.setFails === true) throw new Error('the store is not writable')
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  mock.env(on, env)
  on('env.set', (_, e) => {
    w.envSets.push(`${e.name}=${e.value}`)
    return { value: {} }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => { w.commands.push(e.name); return { value: { command: e.name } } })
  on('session.messages', () => ({ value: messages }))
  on('tool.call', async (_, e) => {
    if (e.tool !== 'TaskList') throw new Error(`the world answers TaskList only, not ${e.tool}`)
    w.listCalls += 1
    const rows = w.taskRows
    await w.listHeld
    if (rows === undefined) return { deny: w.listDeny }
    return { result: { tasks: rows.map(r => ({ ...r, subject: r.id, blockedBy: [] })) }, text: '' }
  })
  on('ui.log', (_, e) => {
    w.logs.push(e.text)
    return { value: undefined }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('prompt.submit', async (_, e) => {
    if (w.submitFails === true) throw new Error('the engine refused the prompt')
    w.submitted.push(e.text)
    if (e.origin.kind === 'plugin' && e.origin.name === 'task-poke' && e.origin.asUser === true) w.asUser += 1
    await w.held
    return w.drop === undefined ? { text: e.text } : { drop: w.drop }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  return w
}

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the hooks of `seatSidebar` answer. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

type Drawn = { text: string; kind?: string; parts?: { text: string; kind?: string }[] }
type Section = { key: string; title: string; lines: Drawn[]; until: string }
type Bar = { open: boolean; sections: Section[]; cleared: string[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; title: string; lines: Drawn[]; until: string }
    if (bar.open) bar.sections.push({ key: s.key, title: s.title, lines: s.lines, until: s.until })
    return { value: bar.open }
  })
  on('sidebar.clear', (_, e) => {
    bar.cleared.push((e as unknown as { key: string }).key)
    return { value: undefined }
  })
  on('sidebar.isOpen', () => ({ value: bar.open }))
}

describe('task-poke', () => {
  // Measured: a store file that is no JSON makes every read of it throw.
  test('the command is registered when the store cannot be read', async ($, on) => {
    const w = world(on)
    w.getFails = true
    await $.session.start(session)
    expect(w.commands).toEqual(['task-poke'])
  })

  test('pokes while a TodoWrite list has unfinished tasks', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('completed', 'in_progress', 'pending')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
    // The poke goes out as the person's own words, so the model reads it without the plugin frame.
    expect(w.asUser).toBe(1)
    expect(w.submitted[0]).toContain('Continue with the next pending or in-progress task.')
    expect(w.logs.at(-1)).toContain('2 unfinished tasks, poke 1/99')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(0)
    // Off measures nothing, the engine's list included.
    expect(w.listCalls).toBe(0)
    // Turned on again there with a limit of 1: one poke goes out, and the next turn stops at the limit.
    w.store.set('enabled', true)
    w.store.set('limit', 1)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.logs.at(-1)).toContain('1 unfinished task, poke 1/1')
    w.setMessages(working(todoWrite('pending')))
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
    // Off there again: the count starts again here, as off starts it.
    w.store.set('enabled', false)
    expect((await $.command.run(run(''))).text).toBe('off · 0/1 pokes since your last prompt')
  })

  test('an off the store refuses fails, and leaves the mod on with its count', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    w.setFails = true
    await expect($.command.run(run('off'))).rejects.toThrow(/no implementation for command\.run/)
    expect(w.store.has('enabled')).toBe(false)
    expect((await $.command.run(run(''))).text).toBe('on · 1/99 pokes since your last prompt')
  })

  test('a poke the engine drops or refuses is reported, and nothing is sent again', async ($, on) => {
    const w = world(on)
    w.drop = 'a turn is running'
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
    expect(w.logs.at(-1)).toBe('the poke was dropped: a turn is running')
    w.drop = undefined
    w.submitFails = true
    w.setMessages(working(todoWrite('pending')))
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
    expect(w.logs.at(-1)).toMatch(/^the poke was not submitted: /)
  })

  test('a poke that still waits is not sent once the mod is off, the person spoke, another turn runs or the conversation changed', async ($, on) => {
    const w = world(on)
    on('classic.SessionStart', () => ({}))
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    const meanwhile: [string, () => Promise<unknown>][] = [
      ['off', () => $.command.run(run('off'))],
      ['a prompt', () => $.prompt.submit(typed())],
      ['a turn', () => $.turn.start({ text: '', turnId: 't2' })],
      ['a /clear', () => $.classic.SessionStart(sessionSwitch('clear'))],
    ]
    for (const [name, happens] of meanwhile) {
      await $.command.run(run('on'))
      await $.turn.complete(turn())
      await happens()
      await w.clock.settle()
      expect(w.submitted.filter(t => t !== 'go on'), name).toEqual([])
      expect((await $.command.run(run(''))).text, name).toContain('0/99 pokes')
    }
  })

  test('a list still read when the conversation changes is not the list of the new one', async ($, on) => {
    const w = world(on)
    on('classic.SessionStart', () => ({}))
    let release = (): void => undefined
    w.listHeld = new Promise<void>(resolve => {
      release = resolve
    })
    w.taskRows = [{ id: '1', status: 'pending' }]
    await $.session.start(session)
    const ended = $.turn.complete(turn())
    await w.clock.settle()
    expect(w.listCalls).toBe(1)
    await $.classic.SessionStart(sessionSwitch('clear'))
    await $.prompt.submit(typed())
    release()
    await ended
    await w.clock.settle()
    expect(w.submitted).toEqual(['go on'])
    // The new conversation has no task and its list cannot be read: nothing of the old one answers for it.
    w.taskRows = undefined
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toEqual(['go on'])
  })

  test('a poke dropped after the mod was turned off leaves no line', async ($, on) => {
    const w = world(on)
    let release = (): void => undefined
    w.held = new Promise<void>(resolve => {
      release = resolve
    })
    w.drop = 'a turn is running'
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
    await $.command.run(run('off'))
    release()
    await w.clock.settle()
    expect(w.logs.filter(l => l.includes('dropped'))).toEqual([])
  })

  test('stays idle when every TodoWrite task is completed', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('pending'), todoWrite('completed', 'completed')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(0)
  })

  test('tracks Task tools by the id in the TaskCreate result', async ($, on) => {
    const w = world(on)
    w.setMessages([assistant(created('1'), created('2')), assistant(updated('1', 'completed'))])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.logs.at(-1)).toContain('1 unfinished task, poke 1/99')

    w.setMessages([assistant(created('1'), created('2')), assistant(updated('1', 'completed'), updated('2', 'deleted'))])
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
  })

  test('counts a task the transcript window no longer holds', async ($, on) => {
    const w = world(on)
    w.setMessages([assistant(created('1'))])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.logs.at(-1)).toContain('1 unfinished task, poke 1/99')

    // The window moved past the TaskCreate: only the list of the last reading holds that task. The turn
    // did work, so the poke it got is no stall.
    w.setMessages(working())
    await $.turn.complete(turn())
    await w.clock.settle()
    expect((await $.command.run(run(''))).text).toContain('2/99 pokes')
    expect(w.submitted).toHaveLength(2)
  })

  test('without the sidebar the transcript gets the count when its colour changes, not at every poke', async ($, on) => {
    const w = world(on, {}, { limit: 4 })
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    for (let i = 0; i < 6; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    await $.prompt.submit(typed())
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.logs).toEqual([
      '1 unfinished task, poke 1/4',
      '1 unfinished task, poke 4/4',
      '1 unfinished task, poke 4/4, stopped',
      'stopped after 4 pokes with unfinished tasks. Send a prompt to reset the count.',
      '1 unfinished task, poke 1/4',
    ])
  })

  // Measured: a subagent's TaskUpdate stands in the engine's list and in no row of the main transcript.
  test("a task a subagent finished counts as done, as the engine's list says", async ($, on) => {
    const w = world(on)
    w.taskRows = [{ id: '1', status: 'completed' }]
    w.setMessages(working(assistant(created('1'))))
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toEqual([])
    expect(w.logs).toEqual([])
  })

  test("the engine's own list counts a task the transcript no longer holds", async ($, on) => {
    const w = world(on)
    // A resumed session: the engine still knows the tasks, and the transcript window reaches none of them.
    w.taskRows = [{ id: '1', status: 'in_progress' }, { id: '2', status: 'pending' }, { id: '3', status: 'completed' }]
    w.setMessages([])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.listCalls).toBe(1)
    expect(w.logs.at(-1)).toContain('2 unfinished tasks, poke 1/99')
    expect(w.submitted).toHaveLength(1)
  })

  test('a failed reading of the engine list says so once and leaves the transcript to answer', async ($, on) => {
    const w = world(on)
    w.listDeny = 'a permission rule refuses TaskList'
    w.setMessages(working(assistant(created('1'))))
    await $.session.start(session)
    for (let i = 0; i < 2; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    const said = w.logs.filter(l => l.includes("cannot read the engine's task list"))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('a permission rule refuses TaskList')
    expect(w.submitted).toHaveLength(2)
  })

  test('a session that uses TodoWrite has no TaskList, which is no finding', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.logs.filter(l => l.includes('cannot read'))).toEqual([])
    expect(w.submitted).toHaveLength(1)
  })

  test('a TaskList result replaces the list the replay built', async ($, on) => {
    const w = world(on)
    w.setMessages([assistant(created('1'), created('2'))])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)

    w.setMessages([assistant(listed({ id: '1', status: 'completed' }, { id: '2', status: 'completed' }))])
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
  })

  test('reads the raw id key that Claude Code repairs to taskId', async ($, on) => {
    const w = world(on)
    w.setMessages([assistant(created('7')), assistant(use('TaskUpdate', { id: '7', status: 'completed' }))])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(0)
  })

  test('ignores a TaskUpdate that failed on an unknown taskId', async ($, on) => {
    const w = world(on)
    const failed = use(
      'TaskUpdate',
      { taskId: '99', status: 'in_progress' },
      { success: false, taskId: '99', updatedFields: [], error: 'Task not found' },
    )
    w.setMessages([assistant(created('1')), assistant(updated('1', 'completed'), failed)])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(0)
  })

  test('a later TodoWrite replaces the Task tools state', async ($, on) => {
    const w = world(on)
    w.setMessages([assistant(created('1')), todoWrite('completed')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(0)
  })

  test('stops after the last poke and a user prompt resets the count', async ($, on) => {
    const w = world(on)
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    for (let i = 0; i < DEFAULT_MAX_POKES + 2; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.submitted).toHaveLength(DEFAULT_MAX_POKES)
    expect(w.logs.filter(l => l.includes('stopped after 99 pokes'))).toHaveLength(1)

    await $.prompt.submit(typed())
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted.filter(t => t !== 'go on')).toHaveLength(DEFAULT_MAX_POKES + 1)
  })

  test('only a prompt of the person counts: typed, bridge, SDK, Slack ping, UI follow-up or a prompt-deck press', () => {
    for (const kind of ['composer', 'bridge', 'sdk', 'slack-ping', 'auto-continuation']) expect(isPersonOrigin({ kind }), kind).toBe(true)
    expect(isPersonOrigin({ kind: 'plugin', name: 'prompt-deck' })).toBe(true)
    for (const name of ['cache-warm', 'self-command', 'task-poke', 'prompt-deckx', 'Prompt-Deck', '']) expect(isPersonOrigin({ kind: 'plugin', name }), name).toBe(false)
    expect(isPersonOrigin({ kind: 'plugin' })).toBe(false)
    for (const kind of ['peer', 'peer-send-message', 'task-notification', 'scheduled-trigger', 'coordinator', 'observer', 'channel', 'unclassified', '']) expect(isPersonOrigin({ kind }), kind).toBe(false)
    expect(isPersonOrigin({})).toBe(false)
    expect(isPersonOrigin(undefined)).toBe(false)
  })

  test('a prompt-deck press starts the count again, a prompt another plugin sent does not', async ($, on) => {
    const w = world(on, {}, { limit: 1 })
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    const stretch = async (): Promise<void> => {
      for (let i = 0; i < 2; i += 1) {
        await $.turn.complete(turn())
        await w.clock.settle()
      }
    }
    await stretch()
    expect(w.submitted).toHaveLength(1)
    await $.prompt.submit({ text: 'warm', wait: false, origin: { kind: 'plugin', name: 'cache-warm' } })
    await stretch()
    expect(w.submitted.filter(t => t !== 'warm')).toHaveLength(1)
    await $.prompt.submit({ text: 'devam et', wait: false, origin: { kind: 'plugin', name: 'prompt-deck' } })
    await stretch()
    expect(w.submitted.filter(t => t !== 'warm' && t !== 'devam et')).toHaveLength(2)
  })

  test('the limit the person sets holds, and an argument it cannot read changes nothing', async ($, on) => {
    const w = world(on)
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    for (const bad of ['0', '1000', 'many', '']) expect(limitOf(bad), bad).toBe(undefined)
    expect(limitOf('2')).toBe(2)
    expect((await $.command.run(run('limit x'))).text).toBe('limit expects a whole number from 1 to 999')
    expect((await $.command.run(run('limit 2'))).text).toBe('limit 2: at most 2 pokes for one stretch of unfinished tasks')
    for (let i = 0; i < 4; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.submitted).toHaveLength(2)
    expect(w.logs.filter(l => l.includes('stopped after 2 pokes'))).toHaveLength(1)
    expect((await $.command.run(run(''))).text).toContain('2/2 pokes')
  })

  test('does not poke after an interrupted turn, a subagent turn or a question to the user', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    await $.turn.complete(turn({ reason: 'aborted', isAborted: true }))
    await $.turn.complete(turn({ agentId: 'a1' }))
    w.setMessages([todoWrite('pending'), assistant(use('AskUserQuestion', { questions: [] }))])
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(0)
  })

  test('turns the task tools on when the user did not set the variable', async ($, on) => {
    const w = world(on)
    await $.session.start(session)
    expect(w.envSets).toEqual(['CLAUDE_CODE_ENABLE_TODO_TOOLS=1'])
  })

  test('keeps the value the user set for the task tools', async ($, on) => {
    const w = world(on, { CLAUDE_CODE_ENABLE_TODO_TOOLS: '0' })
    await $.session.start(session)
    expect(w.envSets).toEqual([])
  })

  test('does not turn the task tools on while task-poke is off', async ($, on) => {
    const w = world(on, {}, { enabled: false })
    await $.session.start(session)
    expect(w.envSets).toEqual([])
  })

  test('/task-poke off stops the pokes', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    const { text } = await $.command.run(run('off'))
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(text).toBe('off · 0/99 pokes since your last prompt')
    expect(w.submitted).toHaveLength(0)
  })

  withSidebar('an open sidebar takes the count and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    w.setMessages([todoWrite('completed', 'in_progress', 'pending')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(bar.sections).toEqual([{
      key: 'pokes',
      title: 'task list',
      lines: [{ text: '2 unfinished tasks, poke 1/99', parts: [{ text: '2 unfinished tasks, ' }, { text: 'poke 1/99', kind: 'ok' }] }],
      until: 'session',
    }])
    expect(w.logs).toEqual([])
  })

  withSidebar('the last poke is yellow, the limit red, and one entry says the pokes stopped', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    for (let i = 0; i < DEFAULT_MAX_POKES + 2; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    // One line per turn, plus the limit entry: green below the last poke, yellow at it, red once the pokes stopped.
    const kinds = bar.sections.map(s => s.lines[0]?.parts?.at(-1)?.kind ?? s.lines[0]?.kind)
    expect(kinds.slice(0, DEFAULT_MAX_POKES - 1)).toEqual(Array.from({ length: DEFAULT_MAX_POKES - 1 }, () => 'ok'))
    expect(kinds.slice(DEFAULT_MAX_POKES - 1)).toEqual(['warn', 'error', 'error', 'error'])
    const stopped = bar.sections.filter(s => s.key === 'limit')
    expect(stopped).toHaveLength(1)
    expect(stopped[0]?.until).toBe('stream')
    expect(stopped[0]?.lines[0]).toEqual({ text: 'stopped after 99 pokes with unfinished tasks. Send a prompt to reset the count.', kind: 'error' })
    expect(w.logs).toEqual([])
  })

  test('a stream entry colours its head phrase and keeps the detail after it in the default colour', () => {
    expect(streamLine('cannot read the task list, no poke is sent: bad record')).toEqual({
      text: 'cannot read the task list, no poke is sent: bad record',
      parts: [{ text: 'cannot read the task list, no poke is sent:', kind: 'error' }, { text: ' bad record' }],
    })
    expect(streamLine('stopped after 99 pokes with unfinished tasks.')).toEqual({ text: 'stopped after 99 pokes with unfinished tasks.', kind: 'error' })
    expect(countLine(1, { pokes: 99, max: 99, stopped: false }).text).toBe('1 unfinished task, poke 99/99')
  })

  withSidebar('a stop before the limit is red too, and every stop gets its own entry', async ($, on) => {
    const w = world(on, {}, { limit: 1 })
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    const turns = async (n: number): Promise<void> => {
      for (let i = 0; i < n; i += 1) {
        await $.turn.complete(turn())
        await w.clock.settle()
      }
    }
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    await turns(3)
    // A higher limit lets one more poke out, and the second stop is said as the first one was.
    await $.command.run(run('limit 2'))
    await turns(3)
    expect(bar.sections.filter(s => s.key === 'limit').map(s => s.lines[0]?.text)).toEqual([
      'stopped after 1 poke with unfinished tasks. Send a prompt to reset the count.',
      'stopped after 2 pokes with unfinished tasks. Send a prompt to reset the count.',
    ])
    await $.command.run(run('limit 99'))
    await $.prompt.submit(typed())
    w.setMessages([todoWrite('pending'), prompted()])
    await turns(2)
    expect(bar.sections.filter(s => s.key === 'stall')).toHaveLength(1)
    expect(bar.sections.filter(s => s.key === 'pokes').at(-1)?.lines[0]?.parts?.at(-1)).toEqual({ text: 'poke 1/99, stopped', kind: 'error' })
  })

  withSidebar('a finished list takes the count down', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    w.setMessages([todoWrite('pending')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    w.setMessages([todoWrite('completed')])
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(bar.cleared).toEqual(['pokes'])
  })

  test('stops after one poke that moved nothing, and a prompt starts it again', async ($, on) => {
    const w = world(on)
    // The same list, and no tool after the prompt: every poke buys the same answer again.
    w.setMessages([todoWrite('pending'), prompted()])
    await $.session.start(session)
    for (let i = 0; i < 6; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.submitted).toHaveLength(1)
    expect(w.logs.filter(l => l.includes('moved nothing'))).toEqual([
      'stopped after a poke that moved nothing: no task changed status and no tool ran. Send a prompt to start again.',
    ])

    await $.prompt.submit(typed())
    w.setMessages(working(todoWrite('pending')))
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted.filter(t => t !== 'go on')).toHaveLength(2)
  })

  test('sends no poke and counts no stall while background work runs, and pokes once it ended', async ($, on) => {
    const w = world(on)
    on('classic.Stop', () => ({}))
    // The same list and no tool after the prompt: without the wait, the stall count would stop the pokes.
    w.setMessages([todoWrite('pending'), prompted()])
    await $.session.start(session)
    const running = [{ id: 'a1', type: 'subagent', status: 'running', description: 'Explore the runtime' }]
    for (let i = 0; i < 3; i += 1) {
      await $.classic.Stop({ stop_hook_active: false, background_tasks: running })
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.submitted).toEqual([])
    expect(w.logs.some(l => l.includes('moved nothing'))).toBe(false)
    await $.classic.Stop({ stop_hook_active: false, background_tasks: [] })
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
  })

  // The person's rule: no poke goes out while a background shell or any other background task runs.
  test('sends no poke while a background shell runs, however long it takes', async ($, on) => {
    const w = world(on)
    on('classic.Stop', () => ({}))
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    const turnWith = async (...background_tasks: { id: string; type: string; status: string; description: string }[]): Promise<void> => {
      await $.classic.Stop({ stop_hook_active: false, background_tasks })
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    const pokes = (): number => w.submitted.filter(t => t !== 'go on').length
    const shell = { id: 'b1', type: 'shell', status: 'running', description: 'npm test' }
    await turnWith(shell)
    await w.clock.advance(60 * 60_000)
    await turnWith(shell)
    await $.prompt.submit(typed())
    await turnWith(shell)
    await w.clock.advance(60 * 60_000)
    expect(pokes()).toBe(0)
    await turnWith()
    expect(pokes()).toBe(1)
    // The hold is visible: a dev server left open would otherwise look like a mod that does nothing.
    expect(w.logs).toEqual([
      '1 unfinished task, poke 0/99, waiting for background work',
      '1 unfinished task, poke 1/99',
    ])
  })

  test('a reload keeps the stop: only a prompt starts the pokes again', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('pending'), prompted()])
    await $.session.start(session)
    for (let i = 0; i < 2; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.submitted).toHaveLength(1)
    // A reload runs session.start again over the same conversation.
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
  })

  test('a reload keeps the count, so the limit still stands', async ($, on) => {
    const w = world(on, {}, { limit: 2 })
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    for (let i = 0; i < 3; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.submitted).toHaveLength(2)
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(2)
    expect((await $.command.run(run(''))).text).toBe('on · 2/2 pokes since your last prompt')
  })

  test('a /clear drops the old conversation, so an empty new one gets no poke', async ($, on) => {
    const w = world(on)
    on('classic.SessionStart', () => ({}))
    w.setMessages([assistant(created('1'))])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
    // The new conversation: its transcript is empty and the engine's list for it holds nothing.
    w.taskRows = []
    w.setMessages([prompted('merhaba')])
    await $.classic.SessionStart(sessionSwitch('clear'))
    await $.prompt.submit(typed())
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted.filter(t => t !== 'go on')).toHaveLength(1)
  })

  // Measured: a branch's transcript holds the TaskCreate rows of the conversation it left, and its own list is empty.
  test('a /branch counts the list of the branch, not the tasks its transcript brings along', async ($, on) => {
    const w = world(on)
    on('classic.SessionStart', () => ({}))
    w.taskRows = [{ id: '1', status: 'pending' }]
    w.setMessages(working(assistant(created('1'))))
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
    await $.classic.SessionStart(sessionSwitch('fork'))
    w.taskRows = []
    await $.prompt.submit(typed())
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted.filter(t => t !== 'go on')).toHaveLength(1)
    expect((await $.command.run(run(''))).text).toBe('on · 0/99 pokes since your last prompt')
  })

  withSidebar('a /clear while off writes nothing, the count taken down included', async ($, on) => {
    world(on, {}, { enabled: false })
    on('classic.SessionStart', () => ({}))
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await $.session.start(session)
    bar.cleared = []
    await $.classic.SessionStart(sessionSwitch('clear'))
    expect([bar.sections, bar.cleared]).toEqual([[], []])
  })

  test('a /clear drops the old list also when the engine list of the new conversation cannot be read', async ($, on) => {
    const w = world(on)
    on('classic.SessionStart', () => ({}))
    w.setMessages([assistant(created('1'))])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(1)
    w.setMessages([prompted('merhaba')])
    await $.classic.SessionStart(sessionSwitch('clear'))
    await $.prompt.submit(typed())
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted.filter(t => t !== 'go on')).toHaveLength(1)
  })

  test('a resume reads the resumed conversation from the engine, and its count starts again', async ($, on) => {
    const w = world(on)
    on('classic.SessionStart', () => ({}))
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    await $.command.run(run('limit 1'))
    await $.turn.complete(turn())
    await w.clock.settle()
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.logs.filter(l => l.includes('stopped after 1 poke '))).toHaveLength(1)
    // Measured: while the resume starts, the engine still answers the list of the conversation left behind.
    w.taskRows = [{ id: '1', status: 'pending' }]
    await $.classic.SessionStart(sessionSwitch('resume'))
    // The resumed conversation: two open tasks the engine knows, none of them in the window.
    w.taskRows = [{ id: '1', status: 'pending' }, { id: '2', status: 'in_progress' }]
    w.setMessages([])
    await $.prompt.submit(typed())
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted.filter(t => t !== 'go on')).toHaveLength(2)
    expect(w.logs.at(-1)).toContain('2 unfinished tasks, poke 1/1')
  })

  // The person's choice: open tasks of a conversation wait for the first prompt the person sends into it.
  test('no poke goes out before the first prompt of the person, whatever started the turn', async ($, on) => {
    const w = world(on)
    on('classic.SessionStart', () => ({}))
    w.setMessages(working(todoWrite('pending')))
    await $.session.start(session)
    const warm: PromptSubmitInput = { text: 'warm', wait: false, origin: { kind: 'plugin', name: 'cache-warm', asUser: true } }
    const pokes = (): number => w.submitted.filter(t => t !== 'warm' && t !== 'go on').length
    for (const source of ['startup', 'clear', 'resume', 'fork'] as const) {
      const before = pokes()
      await $.classic.SessionStart(sessionSwitch(source))
      await $.prompt.submit(warm)
      await $.turn.complete(turn())
      await w.clock.settle()
      expect(pokes() - before, `${source}, before the prompt`).toBe(0)
      await $.prompt.submit(typed())
      await $.turn.complete(turn())
      await w.clock.settle()
      expect(pokes() - before, `${source}, after the prompt`).toBe(1)
    }
  })

  test('a compaction and a subagent start keep the conversation and its list', async ($, on) => {
    const w = world(on)
    on('classic.SessionStart', () => ({}))
    w.setMessages([assistant(created('1'))])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    // A compaction leaves a window that no longer holds the TaskCreate; the list of the last reading does.
    w.setMessages(working())
    await $.classic.SessionStart(sessionSwitch('compact'))
    await $.classic.SessionStart(sessionSwitch('clear', 'a1'))
    await $.turn.complete(turn())
    await w.clock.settle()
    expect((await $.command.run(run(''))).text).toContain('2/99 pokes')
  })

  test('a turn whose tool results follow its tool calls counts as work', async ($, on) => {
    const w = world(on)
    // The shape $.session.messages() answers (measured): each tool result is a user row of its own,
    // and the turn ends with an assistant row of text alone.
    const result: SessionMessage = { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'Edit-1', text: 'x', isError: false, result: undefined }] }
    const answered: SessionMessage = { role: 'assistant', text: 'done', toolUses: [] }
    w.setMessages([todoWrite('pending'), prompted(), assistant(use('Edit', { file_path: '/x' })), result, answered])
    await $.session.start(session)
    for (let i = 0; i < 6; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.logs.filter(l => l.includes('moved nothing'))).toHaveLength(0)
    expect(w.submitted).toHaveLength(6)
  })

  // The person's choice: three pokes with no status change and no edited file, then the mod waits for a prompt.
  test('stops after three pokes that ran tools but edited no file and finished no task', async ($, on) => {
    const w = world(on)
    const turns = async (n: number, ...uses: ToolUseSummary[]): Promise<void> => {
      w.setMessages([todoWrite('pending'), prompted(), assistant(...uses)])
      for (let i = 0; i < n; i += 1) {
        await $.turn.complete(turn())
        await w.clock.settle()
      }
    }
    const read = use('Read', { file_path: '/x' })
    const failedEdit: ToolUseSummary = { ...use('Edit', { file_path: '/x' }), isError: true }
    await $.session.start(session)
    // Two pokes that moved nothing, then an edit: the count of such pokes starts again.
    await turns(3, read)
    await turns(1, use('Edit', { file_path: '/x' }))
    expect(w.submitted).toHaveLength(4)
    await turns(6, read, use('Bash', { command: 'ls' }), failedEdit)
    expect(w.submitted).toHaveLength(6)
    expect(w.logs.filter(l => l.includes('moved nothing'))).toEqual([
      'stopped after 3 pokes that moved nothing: no task changed status and no file was edited. Send a prompt to start again.',
    ])
    await $.prompt.submit(typed())
    await turns(6, read)
    expect(w.submitted.filter(t => t !== 'go on')).toHaveLength(9)
  })

  test('a turn that only read the task list, or only loaded a tool, moved nothing', async ($, on) => {
    const w = world(on)
    const readers: ToolUseSummary[] = [listed({ id: '1', status: 'pending' }), use('TaskGet', { taskId: '1' }), use('ToolSearch', { query: 'select:TaskList' })]
    await $.session.start(session)
    for (const reader of readers) {
      await $.prompt.submit(typed())
      w.setMessages([assistant(created('1')), prompted(), assistant(reader)])
      const before = w.submitted.length
      for (let i = 0; i < 3; i += 1) {
        await $.turn.complete(turn())
        await w.clock.settle()
      }
      // The first turn after the prompt gets its poke; the turn after it read and moved nothing.
      expect(w.submitted.length - before, reader.tool).toBe(1)
    }
  })

  test('a task read beside a tool that works counts as work', async ($, on) => {
    const w = world(on)
    w.setMessages([assistant(created('1')), prompted(), assistant(listed({ id: '1', status: 'pending' }), use('Edit', { file_path: '/x' }))])
    await $.session.start(session)
    for (let i = 0; i < 3; i += 1) {
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.submitted).toHaveLength(3)
    expect(w.logs.some(l => l.includes('moved nothing'))).toBe(false)
  })

  test('a task that changed status counts as progress, with no tool in the turn', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('pending', 'pending'), prompted()])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    for (let i = 0; i < 4; i += 1) {
      // One task finishes at each turn's end, so no poke moved nothing.
      w.setMessages([todoWrite(i % 2 === 0 ? 'completed' : 'pending', 'pending'), prompted()])
      await $.turn.complete(turn())
      await w.clock.settle()
    }
    expect(w.logs.filter(l => l.includes('moved nothing'))).toHaveLength(0)
    expect(w.submitted).toHaveLength(5)
  })

  test('an unknown status fails loudly instead of counting as done', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite('weird')])
    await $.session.start(session)
    await $.turn.complete(turn())
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(0)
    const errors = w.logs.filter(l => l.includes('cannot read the task list'))
    // The engine prints the mod's name in front of the line, so the line does not repeat it.
    expect(errors).toEqual(['cannot read the task list, no poke is sent: unknown task status "weird"'])
  })

  test('an oversized status with control characters becomes one short line', async ($, on) => {
    const w = world(on)
    w.setMessages([todoWrite(`\u009b31m\n${'x'.repeat(5000)}`)])
    await $.session.start(session)
    await $.turn.complete(turn())
    await w.clock.settle()
    expect(w.submitted).toHaveLength(0)
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]?.length).toBeLessThan(160)
    expect([...(w.logs[0] ?? '')].some(c => c < ' ' || (c >= '\u007f' && c <= '\u009f'))).toBe(false)
  })
})
