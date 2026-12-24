import { describe, expect, mock, test, tier, type Engine, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On, RenderPropsOf, UiPane } from 'claude-code'

import { bareError, doneLine, doneTitle, durationText, endedTasks, labelOf, logKey, logLine } from '../hooks/tasks'

tier('user')

const ROOT = '/Users/u/app'
const MINUTE = 60_000

/** A clock time as the transcript line writes it: today's `10:00`, another day's `Sat 10:00`. */
const CLOCK = '(?:\\w{3} )?\\d\\d:\\d\\d'

const EMPTY = 'no background shell task is running'

/** The transcript line of `count` tasks whose oldest runs `label`. */
const listed = (count: number, label: string, long = false): RegExp =>
  new RegExp(`^${count} running · oldest started ${CLOCK}${long ? ', running over an hour' : ''} \\(${label}\\)$`)

/** A transcript line about the task list, which the world keeps apart from failure lines. */
const STATE_LINE = /^(\d+ running · |no background shell task is running$)/

const run = (args: string): CommandRunInput => ({
  command: 'bg-tasks', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 },
})

const PANE = { title: 'Background tasks', isFocused: true, bodyColumns: 80, placement: 'inline', scroll: { offset: 0 }, view: {} } as unknown as RenderPropsOf['Pane']

const TURN = { answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' }

/** The engine's notification; `toolUseId` is the id of the Bash call that started the task, null for a block without one. */
const notification = (id: string, status: string, toolUseId: string | null = 'toolu_1'): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n${toolUseId === null ? '' : `<tool-use-id>${toolUseId}</tool-use-id>\n`}<status>${status}</status>\n<summary>done</summary>\n</task-notification>`

/** `stopped` are the ids TaskStop was called with; `stopFails` is the error TaskStop answers with. */
type World = {
  clock: MockClock
  /** The transcript lines about the task list. */
  lines: string[]
  panes: UiPane[]
  stopped: string[]
  consents: string[]
  stopFails?: string
  /** The list the host keeps for the session, as a module loaded before this one left it. */
  kept?: unknown
  next: number
  /** Whether a background Bash call reads as one the engine ends with its subagent's final answer. */
  endsWithAgent: boolean
  /** What `$.session.messages({ agentId })` answers. */
  agentMessages: { role: string; text: string }[]
  /** The store every window shares, which a test writes as another window. */
  store: Map<string, unknown>
  /** Why the engine places no pane, as a surface that draws none answers `$.ui.open`; undefined places it. */
  paneRefused?: string
  /** Whether a foreground Bash call hits its timeout and the engine moves it to the background. */
  timesOut: boolean
  /** Whether the engine moves a foreground Bash call because the job it waited for ended. */
  afterJob?: true
  /** The other lines the mod wrote to the log. */
  logs: string[]
  /** How many prompts reached the engine beneath the mod. */
  submits: number
  /** Whether `$.clock.now` fails, which fails a step of the mod's own. */
  clockFails?: true
  /** Whether the session start, the Bash tool, the TaskStop tool or a prompt fails on its own, beneath the mod. */
  failsBeneath?: true
  /** Whether the engine refuses the mod's command. */
  registerFails?: true
  /** Why the engine reads no message of a subagent, when it reads none. */
  messagesDeny?: string
  /** Whether the store refuses a read or a write, as one that cannot be reached does. */
  storeGetFails?: true
  storeSetFails?: true
  /** A call held at `at` until the test releases it. */
  park?: { at: string; arrive: () => void; gate: Promise<void> }
}

/** Keeps the next call at `at` waiting until the test releases it; `reached` settles once a hook is held there. */
function park(w: World, at: string): { reached: Promise<void>; release: () => void } {
  let arrive = (): void => undefined
  let release = (): void => undefined
  const reached = new Promise<void>(r => { arrive = r })
  const gate = new Promise<void>(r => { release = r })
  w.park = { at, arrive, gate }
  return { reached, release }
}

/** Holds a call at the parked point once; every other call passes at once. */
async function passPark(w: World, at: string): Promise<void> {
  const p = w.park
  if (p === undefined || p.at !== at) return
  w.park = undefined
  p.arrive()
  await p.gate
}

/**
 * The test's `on`, with the `clock.now` hook `mock.clock` registers made to wait while `held` waits, and
 * to fail while `fails` answers true.
 */
function failingClock(on: On, fails: () => boolean, held: () => Promise<void>): On {
  const register = on as unknown as (...args: unknown[]) => unknown
  return ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.now') return register(event, ...rest)
    const answer = rest.at(-1) as (...args: unknown[]) => unknown
    const guarded = async (...args: unknown[]): Promise<unknown> => {
      await held()
      if (fails()) throw new Error('the clock is not readable')
      return answer(...args)
    }
    return register(event, ...rest.slice(0, -1), guarded)
  }) as unknown as On
}

/** The Bash result a call gets: a task id when it runs in the background, by the model's ask or on a timeout. */
function bashResult(w: World, e: { run_in_background?: boolean }): Record<string, unknown> {
  const bg = e.run_in_background === true
  const result: Record<string, unknown> = { stdout: '', stderr: '', interrupted: false }
  if (bg || w.timesOut || w.afterJob) result.backgroundTaskId = `b${++w.next}`
  if (!bg && w.timesOut) result.timedOutAfterMs = 120_000
  if (!bg && w.afterJob) result.backgroundedAfterJob = true
  if (bg && w.endsWithAgent) result.backgroundEndsWithFinalResponse = true
  return result
}

function world(on: On): World {
  const clock = failingClock(on, () => w.clockFails === true, () => passPark(w, 'clock.now'))
  const w: World = { clock: mock.clock(clock, { now: Date.parse('2026-09-19T10:00:00Z') }), lines: [], panes: [], stopped: [], consents: [], next: 0, endsWithAgent: false, agentMessages: [], store: new Map(), timesOut: false, logs: [], submits: 0 }
  on('ui.log', (_, e) => { (STATE_LINE.test(e.text) ? w.lines : w.logs).push(e.text); return { value: undefined } })
  on('classic.SessionStart', () => ({}))
  on('session.messages', () => ({ value: w.messagesDeny === undefined ? w.agentMessages : { deny: w.messagesDeny } }) as never)
  on('store.get', (_, e) => {
    if (w.storeGetFails === true) throw new Error('the store is not readable')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    if (w.storeSetFails === true) throw new Error('the store is not writable')
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('state.get', () => ({ value: { value: w.kept, version: 1 } }) as never)
  on('state.set', (_, e) => { w.kept = (e as { value: unknown }).value; return { value: { isSet: true, version: 1 } } as never })
  on('session.start', (_, e) => {
    if (w.failsBeneath === true) throw new Error('the session failed to start beneath')
    return { cwd: e.cwd }
  })
  on('command.register', (_, e) => {
    if (w.registerFails === true) throw new Error('the command is refused')
    return { value: { command: e.name } }
  })
  on('ui.panes', () => ({ value: w.panes }))
  on('ui.open', (_, e) => {
    const placed = w.paneRefused === undefined
    w.panes.push({ id: e.id, title: e.title ?? e.id, isShown: placed, isFocused: placed, isPlaced: placed })
    return { value: placed ? { isPlaced: true as const } : { isPlaced: false as const, reason: w.paneRefused ?? '' } }
  })
  on('ui.close', (_, e) => { w.panes = w.panes.filter(p => p.id !== e.id); return { value: undefined } })
  on('prompt.submit', (_, e) => {
    w.submits += 1
    if (w.failsBeneath === true) throw new Error('the prompt failed beneath')
    return { text: e.text } as never
  })
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    const result = bashResult(w, e as { run_in_background?: boolean })
    if (w.failsBeneath === true) throw new Error('the command failed beneath')
    return { result, text: 'ok' } as never
  })
  on('tool.call', { tool: 'TaskStop' }, (_, e) => {
    if (w.stopFails !== undefined) return { result: 'Error', text: `<tool_use_error>${w.stopFails}</tool_use_error>`, isError: true } as never
    w.stopped.push(e.task_id ?? '')
    if (w.failsBeneath === true) throw new Error('the stop failed beneath')
    w.consents.push(String((e as { consent?: string }).consent ?? ''))
    return { result: { message: 'Successfully stopped task', task_id: e.task_id ?? '', task_type: 'local_bash' }, text: 'ok' } as never
  })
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

/** A test with the sidebar mod loaded beneath this one. */
const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

/** The sections the sidebar took, and the clears it saw; `open` says whether it takes them at all. */
type Line = { text: string; kind?: string; parts?: { text: string; kind?: string }[]; button?: { label: string; command: string; args: string } }
type Bar = { open: boolean; sections: { title: string; lines: Line[]; buttons: string[] }[]; clears: number }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const section = e as unknown as { title: string; lines: Line[]; buttons?: { args: string }[] }
    if (bar.open) bar.sections.push({ title: section.title, lines: section.lines, buttons: (section.buttons ?? []).map(b => b.args) })
    return { value: bar.open }
  })
  on('sidebar.clear', () => { bar.clears += 1; return { value: undefined } })
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
}

/** A background Bash call; `extra` carries the call's `tool_use_id` or the subagent's `agentId`. */
const background = ($: Engine, command: string, extra: { tool_use_id?: string; agentId?: string } = {}) =>
  $.tool.call({ tool: 'Bash', command, run_in_background: true, ...extra } as never)

const pane = ($: Engine) => $.ui.mount({ plugin: 'bg-tasks', surface: 'terminal', component: 'Pane', requestId: 'bg-tasks', props: PANE })

describe('tasks', () => {
  test('labels, durations and notifications', () => {
    expect(labelOf('  npm run dev\n  --port 3000')).toBe('npm run dev')
    expect(labelOf('x'.repeat(100))).toHaveLength(80)
    // A label is cut between characters, never inside one: an emoji is two UTF-16 units, and half of one
    // draws as a broken glyph in the transcript and in the pane.
    expect(labelOf(`${'x'.repeat(78)}😀yy`)).toBe(`${'x'.repeat(78)}😀…`)
    expect(labelOf(`${'x'.repeat(78)}😀y`)).toBe(`${'x'.repeat(78)}😀y`)
    // A flag, a joined family and a letter with a separate accent are one character each on screen.
    expect(labelOf(`${'x'.repeat(78)}🇹🇷yy`)).toBe(`${'x'.repeat(78)}🇹🇷…`)
    expect(labelOf(`${'x'.repeat(78)}👨‍👩‍👧yy`)).toBe(`${'x'.repeat(78)}👨‍👩‍👧…`)
    expect(labelOf(`${'x'.repeat(78)}şyy`)).toBe(`${'x'.repeat(78)}ş…`)
    expect([durationText(30_000), durationText(12 * MINUTE), durationText(65 * MINUTE), durationText(49 * 60 * MINUTE)]).toEqual(['<1m', '12m', '1h 5m', '2d 1h'])
    expect(endedTasks(`${notification('a1', 'completed')}\n${notification('a2', 'running')}\n${notification('a3', 'killed')}`)).toEqual([{ id: 'a1', status: 'completed', toolUseId: 'toolu_1' }, { id: 'a3', status: 'killed', toolUseId: 'toolu_1' }])
  })

  // A command is the model's text, and its label is drawn in a list row: a carriage return would start a row
  // of its own, an escape would colour the rest, and a letter with endless accents counts as one character.
  test('a label holds no character that moves the cursor or turns the text, and has an end', () => {
    expect(labelOf('npm run dev\rb9  1h  you  rm -rf build')).toBe('npm run dev b9  1h  you  rm -rf build')
    expect(labelOf('echo \u001b[31mred\u0007\tend \u202etxt.exe\u2066')).toBe('echo  [31mred  end  txt.exe ')
    const endless = labelOf(`e${'\u0301'.repeat(100_000)}`)
    expect(endless.length).toBeLessThan(2000)
    expect(endless.endsWith('…')).toBe(true)
  })

  // Guards the split at the closing tags: the block starts at the first opening in front of one, as the
  // engine writes it, and a command the summary quotes may hold an opening of its own.
  test('a notification is read by its own tags, also when its summary quotes one', () => {
    const quoted = notification('b1', 'completed').replace('done', 'Background command "echo <task-notification>" completed')
    expect(endedTasks(`text </task-notification> ${quoted}<task-notification>`)).toEqual([{ id: 'b1', status: 'completed', toolUseId: 'toolu_1' }])
  })

  // A line stays in the transcript, so it names when the oldest task started, never a countdown, and a new
  // line is due only when what it says changes.
  test('the transcript line names the oldest start as a clock time, and its key changes only with what it says', () => {
    const now = Date.parse('2026-09-19T10:30:00Z')
    const dev = { id: 'a', label: 'npm run dev', startedAt: now - 12 * MINUTE, by: 'you' as const }
    const sleep = { id: 'b', label: 'sleep 9', startedAt: now - 5 * MINUTE, by: 'model' as const }
    const other = { ...sleep, id: 'c', label: 'sleep 8' }
    expect(logLine([sleep, dev], now)).toMatch(listed(2, 'npm run dev'))
    expect(logLine([], now)).toBe(EMPTY)
    expect(logLine([dev], now + 49 * MINUTE)).toMatch(listed(1, 'npm run dev', true))
    // Another young task in place of the first writes the same line, so it is not a new state.
    expect(logKey([dev, sleep], now + 10 * MINUTE)).toBe(logKey([dev, other], now))
    expect(logKey([dev], now)).not.toBe(logKey([dev, sleep], now))
    expect(logKey([dev], now)).not.toBe(logKey([dev], now + 49 * MINUTE))
    expect(logKey([], now)).toBe('')
  })

  test('an ended task is named and coloured by its status, only the status word coloured', () => {
    const task = { id: 'a', label: 'npm test', startedAt: 0, by: 'model' as const }
    expect(['completed', 'failed', 'killed'].map(doneTitle)).toEqual(['task finished', 'task failed', 'task killed'])
    expect(doneLine(task, 'failed', 3 * MINUTE)).toEqual({
      text: 'npm test · failed after 3m',
      parts: [{ text: 'npm test · ' }, { text: 'failed', kind: 'error' }, { text: ' after 3m' }],
    })
    expect(doneLine(task, 'completed', 3 * MINUTE).parts?.[1]).toEqual({ text: 'finished', kind: 'ok' })
    expect(doneLine(task, 'killed', 3 * MINUTE).parts?.[1]).toEqual({ text: 'killed', kind: 'warn' })
  })

  // The engine prints the mod's name in front of every line the mod writes, so the name in the engine's
  // own failure text would show twice.
  test('an engine failure loses the prefixes the engine puts in front of it, and keeps the rest as it came', () => {
    expect(bareError('bg-tasks: $.clock.now failed: EPERM')).toBe('$.clock.now failed: EPERM')
    expect(bareError('HooksError: no implementation for clock.now')).toBe('no implementation for clock.now')
    expect(bareError('HooksError: bg-tasks: $.store.get(enabled) failed: EACCES')).toBe('$.store.get(enabled) failed: EACCES')
    expect(bareError('$.fs.read(/Users/u/bg-tasks: x) failed')).toBe('$.fs.read(/Users/u/bg-tasks: x) failed')
    expect(bareError('it took too long')).toBe('it took too long')
  })
})

describe('bg-tasks', () => {
  // With no sidebar the transcript holds the list, so each change writes one line and a drifting age none.
  test('with no sidebar, a task that starts, passes the hour or ends writes one transcript line, a drifting age none', async ($, on) => {
    const w = world(on)
    await started($)
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    expect(w.lines).toEqual([])
    await background($, 'npm run dev')
    await w.clock.advance(12 * MINUTE)
    await background($, 'sleep 600')
    await w.clock.advance(30 * MINUTE)
    expect(w.lines).toHaveLength(2)
    expect(w.lines[0]).toMatch(listed(1, 'npm run dev'))
    expect(w.lines[1]).toMatch(listed(2, 'npm run dev'))
    await w.clock.advance(20 * MINUTE)
    expect(w.lines.at(-1)).toMatch(listed(2, 'npm run dev', true))
    await $.prompt.submit({ text: notification('b1', 'completed'), origin: { kind: 'task-notification' } } as never)
    expect(w.lines.at(-1)).toMatch(listed(1, 'sleep 600'))
    await $.tool.call({ tool: 'TaskStop', task_id: 'b2' } as never)
    expect(w.lines.at(-1)).toBe(EMPTY)
    await w.clock.advance(30 * MINUTE)
    expect(w.lines).toHaveLength(5)
    // The task that ended by itself says how it ended; the one the model stopped does not.
    expect(w.logs).toEqual(['npm run dev · finished after 1h 2m'])
  })

  // The background shells outlive a clear, so the new transcript must read the list again; a compaction keeps
  // the transcript, and a subagent's start opens none. A resume and a fork in the same window put the new
  // transcript on the screen after the start hooks and drop what was written before it, so the line waits.
  test('a clear, a resume and a fork write the list into the new transcript, a compaction and a subagent do not', async ($, on) => {
    const w = world(on)
    await started($)
    await $.classic.SessionStart({ source: 'clear' } as never)
    await w.clock.advance(1000)
    expect(w.lines).toEqual([])
    await background($, 'npm run dev')
    for (const [i, source] of ['clear', 'resume', 'fork'].entries()) {
      await $.classic.SessionStart({ source } as never)
      await w.clock.advance(50)
      expect(w.lines).toHaveLength(i + 1)
      await w.clock.advance(950)
      expect(w.lines).toHaveLength(i + 2)
    }
    expect(w.lines.every(l => listed(1, 'npm run dev').test(l))).toBe(true)
    await $.classic.SessionStart({ source: 'compact' } as never)
    await $.classic.SessionStart({ source: 'clear', agent_id: 'a1' } as never)
    await w.clock.advance(1000)
    expect(w.lines).toHaveLength(4)
    await $.command.run(run('off'))
    await $.classic.SessionStart({ source: 'clear' } as never)
    await w.clock.advance(1000)
    expect(w.lines).toHaveLength(4)
  })

  test('the pane stops a task on a press, with the person as the consent', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'npm run dev')
    expect((await $.command.run(run(''))).text).toBe('pane open: Enter on a row stops it, Esc closes')
    const ui = await pane($)
    expect((await ui.find({ type: 'Button', key: 'stop:b1' }))?.props.label).toBe('[ stop ]    <1m  model  npm run dev')
    await ui.press({ key: 'stop:b1' })
    await w.clock.settle()
    expect(w.stopped).toEqual(['b1'])
    expect(w.consents).toEqual(['The user pressed "stop" for "npm run dev"'])
    expect(await ui.find({ type: 'Button', key: 'stop:b1' })).toBe(undefined)
    expect(w.lines.at(-1)).toBe(EMPTY)
    expect((await $.command.run(run(''))).text).toBe('pane closed')
  })

  test('a failed stop keeps the task and says why', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    w.stopFails = 'the shell does not answer'
    await $.command.run(run(''))
    const ui = await pane($)
    await ui.press({ key: 'stop:b1' })
    await w.clock.settle()
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     <1m  model  sleep 600')
    expect((await ui.find({ type: 'Button', key: 'stop:b1' }))?.props.label).toContain('sleep 600')
    // The tag around a tool's error is for the model, not for the person.
    expect((await $.command.run(run('stop b1'))).text).toBe('not stopped: sleep 600: the shell does not answer')
  })

  // A task stopped in the engine's own task view runs no longer, and its notification waits for the next
  // turn, so a stop of it must take it off the list. Both answers are the engine's own words.
  test('a stop of a task the engine says runs no longer takes it off the list', async ($, on) => {
    const w = world(on)
    await started($)
    for (const [i, reason] of ['Task b1 is not running (status: killed)', 'No task found with ID: b2'].entries()) {
      w.stopFails = undefined
      await background($, 'sleep 600')
      w.stopFails = reason
      expect((await $.command.run(run(`stop b${i + 1}`))).text).toBe('already ended: sleep 600')
      expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
    }
    expect(w.stopped).toEqual([])
  })

  // A plugin update or /reload-plugins loads the module anew while the shells run on; the README promises
  // that a task stays in sight until it ends.
  test('a reload of the module takes the running tasks back with their start, and writes no line again', async ($, on) => {
    const w = world(on)
    const startedAt = Date.parse('2026-09-19T09:48:00Z')
    w.kept = [{ id: 'b7', label: 'npm run dev', startedAt, by: 'you', toolUseId: 'toolu_7' }, { id: 'b8', label: 'sleep 600', startedAt: startedAt + 5 * MINUTE, by: 'model' }]
    await started($)
    expect((await $.command.run(run('list'))).text).toBe('on\nb7     12m  you    npm run dev\nb8      7m  model  sleep 600')
    await w.clock.advance(30_000)
    expect([w.lines, w.logs]).toEqual([[], []])
    expect((await $.command.run(run('stop b8'))).text).toBe('stopped: sleep 600')
    await $.prompt.submit({ text: notification('b7', 'completed', 'toolu_7'), origin: { kind: 'task-notification' } } as never)
    expect(w.kept).toEqual([])
    await background($, 'sleep 700')
    expect((w.kept as { label: string }[]).map(t => t.label)).toEqual(['sleep 700'])
  })

  test('a reload while the mod is off takes no task back', async ($, on) => {
    const w = world(on)
    w.kept = [{ id: 'b7', label: 'npm run dev', startedAt: Date.parse('2026-09-19T09:48:00Z'), by: 'you' }]
    w.store.set('enabled', false)
    await started($)
    w.store.set('enabled', true)
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
    expect([w.kept, w.lines]).toEqual([[], []])
  })

  test('off lists nothing and writes no line', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    expect((await $.command.run(run('off'))).text).toBe('off: background tasks are not listed')
    await background($, 'sleep 700')
    await w.clock.advance(61 * MINUTE)
    expect(w.lines).toHaveLength(1)
    expect((await $.command.run(run('list'))).text).toBe('off\nno background shell task is running')
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the pane), list, stop <id>, on or off')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    expect((await $.command.run(run('stop b1'))).text).toBe('no running task with id b1')
    expect(w.stopped).toEqual([])
    await w.clock.advance(30_000)
    await background($, 'sleep 700')
    expect((await $.command.run(run('list'))).text).toBe('off\nno background shell task is running')
    expect(w.lines).toHaveLength(1)
    w.store.set('enabled', true)
    await background($, 'npm run dev')
    expect(w.lines.at(-1)).toMatch(listed(1, 'npm run dev'))
    expect((await $.command.run(run('list'))).text).toBe('on\nb3     <1m  model  npm run dev')
  })

  // Every command reads the setting first, so a store that cannot answer must leave the person a failure
  // and no stop, pane or change behind.
  test('a command whose setting cannot be read fails, and stops, opens and stores nothing', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    const shown = w.lines.length
    w.storeGetFails = true
    for (const args of ['list', 'stop b1', 'on', 'off', '']) await expect($.command.run(run(args))).rejects.toThrow(/no implementation for /)
    w.storeGetFails = undefined
    expect({ stopped: w.stopped, panes: w.panes, lines: w.lines.length, store: [...w.store.entries()] }).toEqual({ stopped: [], panes: [], lines: shown, store: [] })
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     <1m  model  sleep 600')
  })

  test('an off the store refuses fails, and the tasks stay listed and shown', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    await background($, 'sleep 700')
    w.storeSetFails = true
    await expect($.command.run(run('off'))).rejects.toThrow(/no implementation for /)
    w.storeSetFails = undefined
    expect(w.store.has('enabled')).toBe(false)
    // A notification redraws from what this window holds, with no store read in between.
    await $.prompt.submit({ text: notification('b1', 'completed'), origin: { kind: 'task-notification' } } as never)
    expect(w.lines.at(-1)).toMatch(listed(1, 'sleep 700'))
    expect((await $.command.run(run('list'))).text).toBe('on\nb2     <1m  model  sleep 700')
  })

  // A Bash call already past its setting read acts on what the store said, so an on the store refused
  // must not reach it while it redraws.
  test('an on the store refuses while a Bash call redraws leaves that call unlisted', async ($, on) => {
    const w = world(on)
    await started($)
    w.store.set('enabled', false)
    const redraw = park(w, 'clock.now')
    const call = background($, 'sleep 600')
    await redraw.reached
    w.storeSetFails = true
    await expect($.command.run(run('on'))).rejects.toThrow(/no implementation for /)
    w.storeSetFails = undefined
    redraw.release()
    await call
    expect({ stored: w.store.get('enabled'), lines: w.lines }).toEqual({ stored: false, lines: [] })
    expect((await $.command.run(run('list'))).text).toBe('off\nno background shell task is running')
  })

  withSidebar('an open sidebar takes the task list and the transcript gets no line', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    await started($)
    await background($, 'npm run dev')
    expect(bar.sections.at(-1)).toEqual({
      title: '1 running',
      lines: [{
        text: '   <1m  model  npm run dev',
        parts: [{ text: '   <1m', kind: 'dim' }, { text: '  ' }, { text: 'model', kind: 'dim' }, { text: '  npm run dev' }],
        button: { label: 'stop', command: 'bg-tasks', args: 'stop b1' },
      }],
      buttons: [],
    })
    // Past an hour the age turns yellow, so a runaway task stands out.
    await w.clock.advance(61 * MINUTE)
    expect(bar.sections.at(-1)?.lines[0]?.parts?.[0]).toEqual({ text: ' 1h 1m', kind: 'warn' })
    await $.tool.call({ tool: 'TaskStop', task_id: 'b1' } as never)
    expect(bar.clears).toBe(1)
    expect(w.lines).toEqual([])
  })

  // The sidebar caps a section at 5 buttons, so a list-level button list lost the stop of every task past the fifth.
  withSidebar('every running task has its own short stop button on its line, past the section button limit', async ($, on) => {
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    world(on)
    await started($)
    for (let i = 1; i <= 7; i++) await background($, `sleep ${i}00`)
    const section = bar.sections.at(-1)
    expect(section?.lines).toHaveLength(7)
    expect(section?.lines.map(l => l.button)).toEqual(Array.from({ length: 7 }, (_, i) => ({ label: 'stop', command: 'bg-tasks', args: `stop b${i + 1}` })))
    expect(section?.buttons).toEqual([])
  })

  withSidebar('a task that ends by itself writes an entry into the stream, named by how it ended', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    await started($)
    await background($, 'sleep 600')
    await background($, 'npm test')
    await w.clock.advance(12 * MINUTE)
    await $.prompt.submit({ text: notification('b1', 'completed'), origin: { kind: 'task-notification' } } as never)
    // The running list is written again after the entry, so the entry is found by its title.
    expect(bar.sections.find(s => s.title.startsWith('task '))).toEqual({
      title: 'task finished',
      lines: [{ text: 'sleep 600 · finished after 12m', parts: [{ text: 'sleep 600 · ' }, { text: 'finished', kind: 'ok' }, { text: ' after 12m' }] }],
      buttons: [],
    })
    // A failed task is not a finished one.
    await $.prompt.submit({ text: notification('b2', 'failed'), origin: { kind: 'task-notification' } } as never)
    const failed = bar.sections.filter(s => s.title.startsWith('task ')).at(-1)
    expect(failed?.title).toBe('task failed')
    expect(failed?.lines[0]?.text).toBe('npm test · failed after 12m')
  })

  withSidebar('a subagent task closes on the notification its own loop reads, once', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    on('prompt.attachment', (_, e) => ({ text: e.text }) as never)
    await started($)
    await background($, 'make check', { tool_use_id: 'toolu_1' })
    await w.clock.advance(3 * MINUTE)
    await $.prompt.attachment({ type: 'queued_command', text: notification('b1', 'completed'), origin: { kind: 'engine' }, agentId: 'a1' } as never)
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
    expect(bar.sections.filter(s => s.title.startsWith('task ')).map(s => s.lines[0]?.text)).toEqual(['make check · finished after 3m'])
    // The same notification read again writes no second entry.
    await $.prompt.submit({ text: notification('b1', 'completed'), origin: { kind: 'task-notification' } } as never)
    expect(bar.sections.filter(s => s.title.startsWith('task '))).toHaveLength(1)
  })

  withSidebar('a subagent resumed with its task notification closes the task at the end of its turn', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer }))
    await started($)
    await background($, 'sleep 15', { tool_use_id: 'toolu_1', agentId: 'a1' })
    await background($, 'npm run dev')
    await w.clock.advance(MINUTE)
    // Another agent's turn reads nothing of this one.
    await $.turn.complete({ ...TURN, agentId: 'a2' } as never)
    w.agentMessages = [{ role: 'user', text: 'start it' }, { role: 'assistant', text: 'started' }, { role: 'user', text: notification('b1', 'completed') }]
    await $.turn.complete({ ...TURN, agentId: 'a1' } as never)
    expect((await $.command.run(run('list'))).text).toBe('on\nb2      1m  model  npm run dev')
    expect(bar.sections.filter(s => s.title.startsWith('task ')).map(s => s.lines[0]?.text)).toEqual(['sleep 15 · finished after 1m'])
  })

  withSidebar('a task the engine ends with its subagent closes as killed when the agent answers', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer }))
    await started($)
    w.endsWithAgent = true
    await $.tool.call({ tool: 'Bash', command: 'sleep 120', run_in_background: true, agentId: 'a1' } as never)
    await w.clock.advance(MINUTE)
    await $.turn.complete({ ...TURN, agentId: 'a1' } as never)
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
    const killed = bar.sections.filter(s => s.title.startsWith('task '))
    expect(killed.map(s => [s.title, s.lines[0]?.text])).toEqual([['task killed', 'sleep 120 · killed after 1m']])
  })

  withSidebar('a closed sidebar sends the list to the transcript', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: false, sections: [], clears: 0 }
    seatSidebar(on, bar)
    await started($)
    await background($, 'npm run dev')
    expect(bar.sections).toEqual([])
    expect(w.lines).toHaveLength(1)
    expect(w.lines[0]).toMatch(listed(1, 'npm run dev'))
    // Rule 2: a line the closed pane does not take goes to the transcript, so a failure is not lost.
    await $.prompt.submit({ text: notification('b1', 'failed'), origin: { kind: 'task-notification' } } as never)
    expect(w.logs).toEqual(['npm run dev · failed after <1m'])
  })

  test('stop <id> stops the task a sidebar button names', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    expect((await $.command.run(run('stop b9'))).text).toBe('no running task with id b9')
    expect((await $.command.run(run('stop b1'))).text).toBe('stopped: sleep 600')
    expect(w.stopped).toEqual(['b1'])
    expect(w.lines.at(-1)).toBe(EMPTY)
  })

  // A command the engine moved to the background on its own (here at its timeout) was neither the person's Ctrl+B nor the model's ask.
  test('a command the engine moved to the background on its own reads as auto', async ($, on) => {
    const w = world(on)
    await started($)
    w.timesOut = true
    await $.tool.call({ tool: 'Bash', command: 'make test' } as never)
    w.timesOut = false
    await background($, 'npm run dev')
    w.afterJob = true
    await $.tool.call({ tool: 'Bash', command: 'sleep 30; tail out.log' } as never)
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     <1m  auto   make test\nb2     <1m  model  npm run dev\nb3     <1m  auto   sleep 30; tail out.log')
  })

  // `$.ui.open` answers `isPlaced: false` where no surface draws panes; the person must not read "pane open" there.
  test('a pane the engine does not place says why, and names the commands that work without it', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'npm run dev')
    w.paneRefused = 'no-surface: no attached surface places panes'
    expect((await $.command.run(run(''))).text).toBe('pane not shown: no-surface: no attached surface places panes; list and stop <id> work without it')
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     <1m  model  npm run dev')
  })

  // The pane shows each task's age, so the 30-second redraw must age the pane too.
  test('an open pane ages its rows on the tick', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'npm run dev')
    await $.command.run(run(''))
    const ui = await pane($)
    expect((await ui.find({ type: 'Button', key: 'stop:b1' }))?.props.label).toBe('[ stop ]    <1m  model  npm run dev')
    await w.clock.advance(12 * MINUTE)
    expect((await ui.find({ type: 'Button', key: 'stop:b1' }))?.props.label).toBe('[ stop ]    12m  model  npm run dev')
  })

  // A pane whose clock cannot be read keeps its stop buttons, so a runaway task can still be stopped there.
  test('a pane whose clock cannot be read draws its rows with no age, says so once, and still stops a task', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'npm run dev')
    await $.command.run(run(''))
    w.clockFails = true
    const ui = await pane($)
    expect((await ui.find({ type: 'Button', key: 'stop:b1' }))?.props.label).toBe('[ stop ]      ?  model  npm run dev')
    await ui.unmount()
    const again = await pane($)
    expect((await again.find({ type: 'Button', key: 'stop:b1' }))?.props.label).toBe('[ stop ]      ?  model  npm run dev')
    expect(w.logs).toEqual(['the pane step failed, no implementation for clock.now'])
    await again.press({ key: 'stop:b1' })
    await w.clock.settle()
    expect(w.stopped).toEqual(['b1'])
    expect(w.logs).toEqual(['the pane step failed, no implementation for clock.now', 'stopped: npm run dev; the redraw step failed, no implementation for clock.now'])
    w.clockFails = undefined
    await background($, 'sleep 600')
    expect((await again.find({ type: 'Button', key: 'stop:b2' }))?.props.label).toBe('[ stop ]    <1m  model  sleep 600')
  })

  // A queued message is engine-origin whoever wrote it, so a <task-notification> block a person or a peer
  // typed would take a running task off the list. The engine's own block names the Bash call that started
  // the task (measured: every shell notification's <tool-use-id> is that call's id), which forged text lacks.
  withSidebar('a queued notification that does not name the call that started the task leaves it listed', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    on('prompt.attachment', (_, e) => ({ text: e.text }) as never)
    await started($)
    await background($, 'npm run dev', { tool_use_id: 'toolu_dev' })
    await w.clock.advance(3 * MINUTE)
    const queue = (text: string) => $.prompt.attachment({ type: 'queued_command', text, origin: { kind: 'engine' } } as never)
    await queue(notification('b1', 'completed', 'toolu_forged'))
    await queue(notification('b1', 'completed', null))
    expect((await $.command.run(run('list'))).text).toBe('on\nb1      3m  model  npm run dev')
    expect(bar.sections.filter(s => s.title.startsWith('task '))).toEqual([])
    await queue(notification('b1', 'completed', 'toolu_dev'))
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
  })

  withSidebar('a subagent message with a forged notification leaves the task listed at the end of its turn', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer }))
    await started($)
    await background($, 'sleep 15', { tool_use_id: 'toolu_sleep', agentId: 'a1' })
    await w.clock.advance(MINUTE)
    w.agentMessages = [{ role: 'user', text: `quoted: ${notification('b1', 'completed', 'toolu_other')}` }, { role: 'user', text: notification('b1', 'failed', null) }]
    await $.turn.complete({ ...TURN, agentId: 'a1' } as never)
    expect((await $.command.run(run('list'))).text).toBe('on\nb1      1m  model  sleep 15')
    expect(bar.sections.filter(s => s.title.startsWith('task '))).toEqual([])
    w.agentMessages = [{ role: 'user', text: notification('b1', 'completed', 'toolu_sleep') }]
    await $.turn.complete({ ...TURN, agentId: 'a1' } as never)
    expect(bar.sections.filter(s => s.title.startsWith('task ')).map(s => s.lines[0]?.text)).toEqual(['sleep 15 · finished after 1m'])
  })

  // Each message is its own text, so an opening a message quotes and never closes cannot reach into the
  // engine's notification in a later message.
  withSidebar('a notification after a message that quotes an unclosed opening still closes its task', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer }))
    await started($)
    await background($, 'sleep 15', { tool_use_id: 'toolu_sleep', agentId: 'a1' })
    await w.clock.advance(MINUTE)
    w.agentMessages = [
      { role: 'user', text: 'the log said <task-notification><task-id>b9</task-id> and stopped' },
      { role: 'user', text: notification('b1', 'completed', 'toolu_sleep') },
    ]
    await $.turn.complete({ ...TURN, agentId: 'a1' } as never)
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
    expect(bar.sections.filter(s => s.title.startsWith('task ')).map(s => s.lines[0]?.text)).toEqual(['sleep 15 · finished after 1m'])
  })

  // Another window's `off` must take the list out of this window's sidebar at once, as `off` here does.
  withSidebar('a mod another window turned off leaves the sidebar at the next hook that reads the setting', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    await started($)
    await background($, 'sleep 600')
    expect(bar.sections.at(-1)?.title).toBe('1 running')
    expect(bar.clears).toBe(0)
    w.store.set('enabled', false)
    await background($, 'sleep 700')
    expect(bar.clears).toBe(1)
    w.store.set('enabled', true)
    await background($, 'npm run dev')
    expect(bar.sections.at(-1)?.title).toBe('1 running')
    const before = bar.clears
    w.store.set('enabled', false)
    expect((await $.command.run(run('list'))).text).toBe('off\nno background shell task is running')
    expect(bar.clears).toBe(before + 1)
  })

  // A task that ends acts on the setting, so another window's off must silence its finished entry: rule 1
  // says an off mod writes no stream entry, and rule 6 says a hook that acts reads the setting.
  withSidebar('a task that ends after another window turned the mod off writes no finished entry', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    await started($)
    await background($, 'sleep 600')
    expect(bar.sections.at(-1)?.title).toBe('1 running')
    w.store.set('enabled', false)
    await $.prompt.submit({ text: notification('b1', 'completed'), origin: { kind: 'task-notification' } } as never)
    expect(bar.sections.filter(s => s.title.startsWith('task '))).toEqual([])
    expect((await $.command.run(run('list'))).text).toBe('off\nno background shell task is running')
  })

  // A stop reached while another window has turned the mod off must leave nothing drawn, not redraw the rest.
  withSidebar('a stop after another window turned the mod off clears the section, it does not redraw the rest', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    await started($)
    await background($, 'sleep 600')
    await background($, 'sleep 700')
    expect(bar.sections.at(-1)?.title).toBe('2 running')
    w.store.set('enabled', false)
    await $.tool.call({ tool: 'TaskStop', task_id: 'b1' } as never)
    // Off clears the section; it does not draw the one remaining task as '1 running'.
    expect(bar.sections.at(-1)?.title).toBe('2 running')
    expect(bar.clears).toBe(1)
    expect((await $.command.run(run('list'))).text).toBe('off\nno background shell task is running')
  })

  test('a new task step that fails after the command hands the result over as it came, with one line until the failure changes', async ($, on) => {
    const w = world(on)
    await started($)
    w.clockFails = true
    const first = await background($, 'npm run dev') as { result?: { backgroundTaskId?: string } }
    const second = await background($, 'sleep 600') as { result?: { backgroundTaskId?: string } }
    expect([first.result?.backgroundTaskId, second.result?.backgroundTaskId]).toEqual(['b1', 'b2'])
    // Each command ran once: the failure ran nothing again.
    expect(w.next).toBe(2)
    expect(w.logs).toEqual(['the new task step failed, no implementation for clock.now'])
    w.clockFails = undefined
    // A task whose step failed was never listed.
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
  })

  test('a task stop step that fails after the stop hands the result over as it came, with one line', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    w.clockFails = true
    const r = await $.tool.call({ tool: 'TaskStop', task_id: 'b1' } as never) as { isError?: boolean; text?: string }
    expect([r.isError, r.text]).toEqual([undefined, 'ok'])
    // The task was stopped once: the failure stopped nothing again.
    expect(w.stopped).toEqual(['b1'])
    expect(w.logs).toEqual(['the task stop step failed, no implementation for clock.now'])
    w.clockFails = undefined
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
  })

  test('a task notification step that fails lets the notification reach the model, with one line', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    w.clockFails = true
    const text = notification('b1', 'completed')
    const r = await $.prompt.submit({ text, origin: { kind: 'task-notification' } } as never) as { text?: string }
    expect(r.text).toBe(text)
    expect(w.submits).toBe(1)
    expect(w.logs).toEqual(['the task notification step failed, no implementation for clock.now'])
  })

  // The engine sends one notification per task, so a task the failed step left listed would read as running for good.
  test('a task whose notification step fails is still taken off the list', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    await background($, 'npm run dev')
    w.clockFails = true
    await $.prompt.submit({ text: notification('b1', 'completed'), origin: { kind: 'task-notification' } } as never)
    w.clockFails = undefined
    expect((await $.command.run(run('list'))).text).toBe('on\nb2     <1m  model  npm run dev')
  })

  // A subagent's message and its turn's answer belong to the subagent, so a failed step of the mod's own
  // hands each over and still takes the ended task off the list, since no second notice comes for it.
  test('a queued message step that fails lets the message through, with one line, and its task leaves the list', async ($, on) => {
    const w = world(on)
    let passed = 0
    on('prompt.attachment', (_, e) => { passed += 1; return { text: e.text } as never })
    await started($)
    await background($, 'make check', { tool_use_id: 'toolu_1' })
    await background($, 'npm run dev')
    w.clockFails = true
    const text = notification('b1', 'completed')
    const r = await $.prompt.attachment({ type: 'queued_command', text, origin: { kind: 'engine' }, agentId: 'a1' } as never) as { text?: string }
    expect([r.text, passed]).toEqual([text, 1])
    expect(w.logs).toEqual(['the queued message step failed, no implementation for clock.now'])
    w.clockFails = undefined
    expect((await $.command.run(run('list'))).text).toBe('on\nb2     <1m  model  npm run dev')
  })

  test('a subagent turn end step that fails keeps its answer, with one line, and its task leaves the list', async ($, on) => {
    const w = world(on)
    let ran = 0
    on('turn.complete', (_, e) => { ran += 1; return { text: e.answer } })
    await started($)
    await background($, 'sleep 15', { tool_use_id: 'toolu_1', agentId: 'a1' })
    await background($, 'npm run dev')
    w.agentMessages = [{ role: 'user', text: notification('b1', 'completed') }]
    w.clockFails = true
    const r = await $.turn.complete({ ...TURN, agentId: 'a1' } as never) as { text?: string }
    expect([r.text, ran]).toEqual(['done', 1])
    expect(w.logs).toEqual(['the subagent turn end step failed, no implementation for clock.now'])
    w.clockFails = undefined
    expect((await $.command.run(run('list'))).text).toBe('on\nb2     <1m  model  npm run dev')
  })

  // A subagent whose messages the engine does not hand over leaves its ended task listed, so the person
  // reads why once, and a task the agent's answer ended still closes.
  withSidebar('a subagent whose messages cannot be read says so once, and its tasks the answer ended still close', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer }))
    await started($)
    await background($, 'sleep 15', { tool_use_id: 'toolu_1', agentId: 'a1' })
    w.endsWithAgent = true
    await $.tool.call({ tool: 'Bash', command: 'sleep 120', run_in_background: true, agentId: 'a1' } as never)
    w.agentMessages = [{ role: 'user', text: notification('b1', 'completed') }]
    w.messagesDeny = 'agent a1 runs in another process'
    await $.turn.complete({ ...TURN, agentId: 'a1' } as never)
    await $.turn.complete({ ...TURN, agentId: 'a1' } as never)
    expect(w.logs).toEqual([])
    expect(bar.sections.filter(s => s.title === 'a step failed').map(s => s.lines)).toEqual([[{ text: 'the messages of a subagent were not read, so a task that ended there stays listed: agent a1 runs in another process', kind: 'warn' }]])
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     <1m  model  sleep 15')
    expect(bar.sections.filter(s => s.title.startsWith('task ')).map(s => s.lines[0]?.text)).toEqual(['sleep 120 · killed after <1m'])
  })

  // Each subagent is its own source of the failure, so two agents whose turns alternate say so once each.
  test('two subagents whose messages cannot be read say so once each while their turns alternate', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer }))
    await started($)
    await background($, 'sleep 15', { tool_use_id: 'toolu_1', agentId: 'a1' })
    await background($, 'sleep 25', { tool_use_id: 'toolu_2', agentId: 'a2' })
    for (const agentId of ['a1', 'a2', 'a1', 'a2']) {
      w.messagesDeny = `agent ${agentId} runs in another process`
      await $.turn.complete({ ...TURN, agentId } as never)
    }
    expect(w.logs).toEqual([
      'the messages of a subagent were not read, so a task that ended there stays listed: agent a1 runs in another process',
      'the messages of a subagent were not read, so a task that ended there stays listed: agent a2 runs in another process',
    ])
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     <1m  model  sleep 15\nb2     <1m  model  sleep 25')
  })

  test('a queued message or a turn end that fails beneath the mod reaches the caller as it came, with no line', async ($, on) => {
    const w = world(on)
    let ran = 0
    on('prompt.attachment', () => { ran += 1; throw new Error('the message failed beneath') })
    on('turn.complete', () => { ran += 1; throw new Error('the turn failed beneath') })
    await started($)
    await background($, 'sleep 15', { tool_use_id: 'toolu_1', agentId: 'a1' })
    w.agentMessages = [{ role: 'user', text: notification('b1', 'completed') }]
    await expect($.prompt.attachment({ type: 'queued_command', text: notification('b9', 'completed'), origin: { kind: 'engine' } } as never)).rejects.toThrow(/^no implementation for prompt\.attachment/)
    await expect($.turn.complete({ ...TURN, agentId: 'a1' } as never)).rejects.toThrow(/^no implementation for turn\.complete/)
    // Each ran once: the failure ran nothing again.
    expect(ran).toBe(2)
    expect(w.logs).toEqual([])
  })

  // Each step keeps its own last line, so a new task and the tick that fail in turn do not write each
  // other's line again.
  test('two steps that fail in turn write one line each', async ($, on) => {
    const w = world(on)
    await started($)
    w.clockFails = true
    await background($, 'npm run dev')
    await w.clock.advance(30_000)
    await background($, 'sleep 600')
    await w.clock.advance(30_000)
    expect(w.logs).toEqual([
      'the new task step failed, no implementation for clock.now',
      'the redraw step failed, no implementation for clock.now',
    ])
  })

  // AGENTS.md rule 2: a line goes to the sidebar while it takes one, and to the transcript only when it does not.
  withSidebar('a failed step and a failed redraw after a press are yellow entries of an open sidebar, with no transcript line', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], clears: 0 }
    seatSidebar(on, bar)
    await started($)
    await background($, 'sleep 600')
    await $.command.run(run(''))
    const ui = await pane($)
    w.clockFails = true
    await w.clock.advance(30_000)
    await ui.press({ key: 'stop:b1' })
    await w.clock.settle()
    expect(w.logs).toEqual([])
    expect(bar.sections.filter(s => s.title === 'a step failed').map(s => s.lines)).toEqual([
      [{ text: 'the redraw step failed, no implementation for clock.now', kind: 'warn' }],
      [{ text: 'stopped: sleep 600; the redraw step failed, no implementation for clock.now', kind: 'warn' }],
    ])
  })

  // AGENTS.md rule 1: a mod that is off writes nothing.
  test('a step that fails while the mod is off writes no line', async ($, on) => {
    const w = world(on)
    await started($)
    await $.command.run(run('off'))
    w.storeGetFails = true
    await background($, 'sleep 600')
    await w.clock.advance(30_000)
    expect([w.lines, w.logs]).toEqual([[], []])
  })

  // AGENTS.md rules 1 and 3: a press whose redraw fails after an off writes nothing.
  test('a pane stop whose redraw fails after the mod was turned off writes no line', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    await $.command.run(run(''))
    const ui = await pane($)
    const redraw = park(w, 'clock.now')
    await ui.press({ key: 'stop:b1' })
    await redraw.reached
    await $.command.run(run('off'))
    w.clockFails = true
    redraw.release()
    await w.clock.settle()
    expect(w.stopped).toEqual(['b1'])
    expect(w.logs).toEqual([])
  })

  // A step says a failure once, so a new one must still reach the person, also one it said before another.
  test('a step that fails another way says so again, and the same way again stays quiet', async ($, on) => {
    const w = world(on)
    await started($)
    const fail = async (how: 'store' | 'clock') => {
      w.storeGetFails = how === 'store' ? true : undefined
      w.clockFails = how === 'clock' ? true : undefined
      await background($, 'sleep 600')
    }
    for (const how of ['store', 'store', 'clock', 'clock', 'store'] as const) await fail(how)
    w.storeGetFails = undefined
    w.clockFails = undefined
    expect(w.logs).toEqual([
      'the new task step failed, no implementation for store.get',
      'the new task step failed, no implementation for clock.now',
      'the new task step failed, no implementation for store.get',
    ])
  })

  // Every hook that acts on the setting reads it itself, so the start reads none, and a store that cannot
  // answer then must not keep the ages from running.
  test('a session start whose store cannot be read leaves the ages running, with no line', async ($, on) => {
    const w = world(on)
    w.storeGetFails = true
    await started($)
    w.storeGetFails = undefined
    await background($, 'npm run dev')
    await w.clock.advance(61 * MINUTE)
    expect(w.lines.at(-1)).toMatch(listed(1, 'npm run dev', true))
    expect(w.logs).toEqual([])
  })

  // The ages are what the person reads, so the tick is set before the step that can fail on its own.
  test('a session start whose command the engine refuses goes on with one line, and the ages still run', async ($, on) => {
    const w = world(on)
    w.registerFails = true
    await started($)
    await background($, 'npm run dev')
    await w.clock.advance(61 * MINUTE)
    expect(w.lines.at(-1)).toMatch(listed(1, 'npm run dev', true))
    expect(w.logs).toEqual(['the session start step failed, no implementation for command.register'])
  })

  test('a session start that fails beneath the mod reaches the caller as it came, with no line', async ($, on) => {
    const w = world(on)
    w.failsBeneath = true
    await expect(started($)).rejects.toThrow(/^no implementation for session\.start/)
    expect(w.logs).toEqual([])
  })

  // The first hook that reads a setting another window stored before this one started acts on it as `off` does.
  test('a window that starts with the mod off lists nothing and shows nothing', async ($, on) => {
    const w = world(on)
    w.store.set('enabled', false)
    await started($)
    await background($, 'npm run dev')
    await w.clock.advance(30_000)
    expect(w.lines).toEqual([])
    expect((await $.command.run(run('list'))).text).toBe('off\nno background shell task is running')
  })

  // A -p run or the SDK draws no pane or sidebar, so a tick there only reads the store and the clock, and a
  // failed one sends the host a log line about a redraw nobody sees.
  test('a session that is not interactive sets no tick, and its list still ages', async ($, on) => {
    const w = world(on)
    await $.session.start({ surface: null, isInteractive: false, cwd: ROOT })
    await background($, 'npm run dev')
    const shown = w.lines.length
    w.clockFails = true
    await w.clock.advance(12 * MINUTE)
    w.clockFails = undefined
    expect({ lines: w.lines.length, logs: w.logs }).toEqual({ lines: shown, logs: [] })
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     12m  model  npm run dev')
  })

  // A failure nobody awaits ends as an unhandled rejection and stops nothing from failing the same way again.
  test('a redraw that fails on the tick writes one line, and the next tick redraws again', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'npm run dev')
    w.clockFails = true
    await w.clock.advance(30_000)
    await w.clock.advance(30_000)
    expect(w.logs).toEqual(['the redraw step failed, no implementation for clock.now'])
    w.clockFails = undefined
    await w.clock.advance(61 * MINUTE)
    expect(w.lines.at(-1)).toMatch(listed(1, 'npm run dev', true))
  })

  // The person reads a press's result in the pane, which a failed redraw leaves as it was, so each press
  // writes its own line with the stop's result, also when the next press writes the very same line.
  test('a pane stop whose redraw fails keeps the stop and writes its result at every press', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    await background($, 'sleep 600')
    await $.command.run(run(''))
    const ui = await pane($)
    w.clockFails = true
    await ui.press({ key: 'stop:b1' })
    await w.clock.settle()
    await ui.press({ key: 'stop:b2' })
    await w.clock.settle()
    expect(w.stopped).toEqual(['b1', 'b2'])
    expect(w.logs).toHaveLength(2)
    expect(w.logs[0]).toBe('stopped: sleep 600; the redraw step failed, no implementation for clock.now')
    expect(w.logs[1]).toBe(w.logs[0])
    w.clockFails = undefined
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
  })

  // A sidebar stop button runs `/bg-tasks stop <id>`; the stop is done before the redraw, so its answer
  // says what was done and why the screen did not follow.
  test('a stop command whose redraw fails says it stopped the task and why the redraw failed', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    w.clockFails = true
    expect((await $.command.run(run('stop b1'))).text).toBe('stopped: sleep 600; the redraw step failed, no implementation for clock.now')
    expect(w.stopped).toEqual(['b1'])
    w.clockFails = undefined
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
  })

  // The setting is stored before the redraw, so an on or an off whose redraw fails says the setting took.
  test('an on or an off whose redraw fails says the setting is stored and why the redraw failed', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    w.clockFails = true
    expect((await $.command.run(run('off'))).text).toBe('off: background tasks are not listed; the redraw step failed, no implementation for clock.now')
    expect(w.store.get('enabled')).toBe(false)
    expect((await $.command.run(run('on'))).text).toBe('on: background shell tasks started from now on are listed; the redraw step failed, no implementation for clock.now')
    expect(w.store.get('enabled')).toBe(true)
    w.clockFails = undefined
    expect((await $.command.run(run('list'))).text).toBe('on\nno background shell task is running')
  })

  // The engine puts its own error class and the mod's name in front of a failure's text, and the engine
  // already prints the mod's name in front of every answer, so the reason reads without them.
  test('a stop the engine fails says why in the words the engine gave, and keeps the task', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    w.failsBeneath = true
    expect((await $.command.run(run('stop b1'))).text).toBe('not stopped: sleep 600: no implementation for tool.call')
    w.failsBeneath = undefined
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     <1m  model  sleep 600')
  })

  test('a command, a stop or a notification that fails beneath the mod reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = world(on)
    await started($)
    await background($, 'sleep 600')
    w.failsBeneath = true
    await expect(background($, 'npm run dev')).rejects.toThrow(/^no implementation for tool\.call/)
    await expect($.tool.call({ tool: 'TaskStop', task_id: 'b1' } as never)).rejects.toThrow(/^no implementation for tool\.call/)
    await expect($.prompt.submit({ text: notification('b9', 'completed'), origin: { kind: 'task-notification' } } as never)).rejects.toThrow(/^no implementation for prompt\.submit/)
    // Each ran once: the failure ran nothing again.
    expect([w.next, w.stopped, w.submits]).toEqual([2, ['b1'], 1])
    expect(w.logs).toEqual([])
    w.failsBeneath = undefined
    // The stop that failed beneath leaves its task listed, and the failed command added none.
    expect((await $.command.run(run('list'))).text).toBe('on\nb1     <1m  model  sleep 600')
  })
})
