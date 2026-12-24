import { describe, expect, mock, test, tier, type Engine, type Plugin } from 'claude-code/testing'
import type { CommandRunInput, On, RenderPropsOf, UiPane } from 'claude-code'

import { EMPTY_TEXT } from '../hooks/board'

tier('user')

const ROOT = '/Users/u/app'

const PANE_ID = 'sidebar'

const PANE_TITLE = 'Sidebar'

const run = (args: string): CommandRunInput => ({
  command: 'sidebar', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 },
})

const PANE = { title: 'Sidebar', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0 }, view: {} } as unknown as RenderPropsOf['Pane']

/** Where the logs live for the home this world answers with. */
const LOG_DIR = '/Users/u/.claude/sidebar'

/** Two local times, one per day, so a restored entry's own stamp is readable. */
const OLD = new Date(2026, 8, 19, 13, 0).getTime()
const NOW = new Date(2026, 8, 20, 13, 0).getTime()

/** One line of a log file, as the mod writes it. */
const LINE = (consumer: string, title: string, at: number) =>
  JSON.stringify({ at, consumer, key: 'note', title, lines: [{ text: 'a finding', kind: 'error' }] })

/** The store as a record the test can read back, the panes the plugin opened, the open arguments, the commands the mod ran, and the log files. */
type World = { store: Record<string, unknown>; panes: UiPane[]; opens: unknown[]; commands: string[]; registered: string[]; files: Map<string, string>; tools: string[]; cwd: string; heard: string[]; locked: Set<string>; clock: ReturnType<typeof mock.clock>; hasRoom: boolean; settings: Record<string, unknown> }

function world(on: On, store: Record<string, unknown> = {}, files: Map<string, string> = new Map()): World {
  const now = Date.parse('2026-09-20T10:00:00Z')
  const w: World = { store, panes: [], opens: [], commands: [], registered: [], files, tools: [], cwd: ROOT, heard: [], locked: new Set(), clock: mock.clock(on, { now }), hasRoom: true, settings: {} }
  on('command.run', async (_, e, next) => {
    if (e.command !== 'tui') return next(e)
    w.commands.push(`${e.command}${e.args === undefined ? '' : ` ${e.args}`}`)
    return { text: 'Already using the fullscreen renderer.' }
  })
  on('tool.register', (_, e) => { w.tools.push(e.name); return { value: { tool: `mcp__sidebar__${e.name}` } } })
  mock.env(on, { HOME: '/Users/u' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: w.cwd }))
  // The directory the session started in, which a Bash cd does not move.
  on('session.root', () => ({ value: ROOT }))
  on('ui.log', (_, e) => { w.heard.push(e.text); return { value: undefined } })
  on('fs.exists', (_, e) => ({ value: [...w.files.keys()].some(p => p === e.path || p.startsWith(`${e.path}/`)) }))
  on('fs.read', (_, e) => {
    const text = w.locked.has(e.path) ? undefined : w.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_, e) => { w.files.set(e.path, e.text); return { value: undefined } })
  on('fs.list', (_, e) => ({
    value: [...w.files.keys()]
      .filter(p => p.startsWith(`${e.path}/`))
      .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file' as const, size: 0, isLink: false, mtimeMs: 0 })),
  }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('command.register', (_, e) => { w.registered.push(e.name); return { value: { command: e.name } } })
  on('store.get', (_, e) => {
    if (w.locked.has('store')) throw new Error('EACCES')
    return { value: w.store[e.key] }
  })
  on('store.set', (_, e) => { w.store[e.key] = e.value; return { value: undefined } })
  on('store.delete', (_, e) => { delete w.store[e.key]; return { value: undefined } })
  on('settings.read', () => ({ value: w.settings }))
  on('ui.panes', () => ({ value: w.panes }))
  on('ui.open', (_, e) => {
    w.opens.push(e)
    // A pane opens under one id: an open of the same id refits it rather than adding a second.
    const pane: UiPane = { id: e.id, title: e.title ?? e.id, isShown: true, isFocused: false, isPlaced: w.hasRoom }
    w.panes = [...w.panes.filter(p => p.id !== e.id), pane]
    return { value: w.hasRoom ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'below 144 columns' } }
  })
  on('ui.close', (_, e) => { w.panes = w.panes.filter(p => p.id !== e.id); return { value: undefined } })
  return w
}

const turn = ($: Engine) => $.turn.start({ text: '', turnId: 't1' })

const started = ($: Engine) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })

describe('sidebar', () => {
  test('the command opens and closes the pane and keeps the choice', async ($, on) => {
    const w = world(on)
    await started($)
    expect(w.panes).toEqual([])
    expect((await $.command.run(run(''))).text).toContain('on:')
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
    expect(w.store.open).toBe(true)
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 0 in the stream')
    expect((await $.command.run(run('off'))).text).toContain('off:')
    expect(w.panes).toEqual([])
    expect(w.store.open).toBe(false)
    expect((await $.command.run(run('what'))).text).toContain('expects nothing')
  })

  // Measured: a store file that is no JSON makes every read of it throw.
  test('the command is registered when the store cannot be read', async ($, on) => {
    const w = world(on)
    w.locked.add('store')
    await started($)
    expect(w.registered).toEqual(['sidebar'])
  })

  test('a session with the choice stored opens the pane by itself', async ($, on) => {
    const w = world(on, { open: true })
    await started($)
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
    expect(w.tools).toEqual(['read'])
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 0 in the stream')
  })

  /**
   * A plugin loaded after the sidebar: it logs what the sidebar says at the end of its own session start.
   * An inline plugin runs apart from the test file, so it answers through a log line.
   */
  const LATER: Plugin = {
    name: 'later',
    register(on) {
      on('session.start', async ($, e, next) => {
        const r = await next(e)
        $.ui.log(String((await $.command.run({ command: 'sidebar', args: 'status' })).text))
        return r
      })
    },
  }

  test('a plugin loaded after the sidebar finds it open during its own session start', { plugins: [LATER] }, async ($, on) => {
    const w = world(on, { open: true })
    await started($)
    expect(w.heard).toEqual(['on, 0 section(s), 0 in the stream'])
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
  })

  test('a session that runs past midnight reads the new day\'s log', async ($, on) => {
    const w = world(on, {}, new Map([[`${LOG_DIR}/app-2026-09-21.log`, `${LINE('env-sync', 'after midnight', NOW)}\n`]]))
    await started($)
    expect((await $.command.run(run('log'))).text).toBe(`${LOG_DIR}/app-2026-09-20.log: no entry yet`)
    await w.clock.advance(new Date(2026, 8, 21, 0, 30).getTime() - Date.parse('2026-09-20T10:00:00Z'))
    expect((await $.command.run(run('log'))).text).toContain(`${LOG_DIR}/app-2026-09-21.log`)
  })

  test("a reload after a cd keeps writing the log named after the directory the session started in", async ($, on) => {
    const w = world(on)
    w.cwd = `${ROOT}/sub`
    // A Bash cd moved the shell, then the module loaded again: the engine starts the session in the shell's directory.
    await $.session.start({ surface: null, isInteractive: true, cwd: `${ROOT}/sub` })
    expect((await $.command.run(run('log'))).text).toBe(`${LOG_DIR}/app-2026-09-20.log: no entry yet`)
  })

  test("an open pane takes this project's newest log entries back into the stream", async ($, on) => {
    // Two days of this project's log, and another project's file the restore must leave alone.
    const files = new Map([
      [`${LOG_DIR}/app-2026-09-19.log`, `${LINE('edit-loop', 'yesterday', OLD)}\n`],
      [`${LOG_DIR}/app-2026-09-20.log`, `${LINE('env-sync', 'today', NOW)}\n`],
      [`${LOG_DIR}/other-2026-09-20.log`, `${LINE('env-sync', 'another project', NOW)}\n`],
    ])
    world(on, { open: true }, files)
    await started($)
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 2 in the stream')
    const log = (await $.command.run(run('log'))).text ?? ''
    expect(log).toContain(`${LOG_DIR}/app-2026-09-20.log`)
    expect(log).toContain('20.09 13:00 env-sync: today')
    expect(log).not.toContain('another project')
    const pane = await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: PANE })
    // The restored entry keeps the day and time it was first written, not this session's.
    expect(await pane.find({ text: 'edit-loop: yesterday (19.09 13:00)' })).toBeDefined()
  })

  test('a log that cannot be read is told once, the pane opens without it, and the log command says why', async ($, on) => {
    const w = world(on, { open: true }, new Map([[`${LOG_DIR}/app-2026-09-20.log`, `${LINE('env-sync', 'today', NOW)}\n`]]))
    w.locked.add(`${LOG_DIR}/app-2026-09-20.log`)
    await started($)
    expect(w.heard).toEqual([expect.stringContaining('the log was not read back: ')])
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 0 in the stream')
    expect((await $.command.run(run('log'))).text).toContain(`${LOG_DIR}/app-2026-09-20.log was not read: `)
    await $.command.run(run('off'))
    await $.command.run(run('on'))
    expect(w.heard).toHaveLength(1)
  })

  test("a restore leaves alone the log of a project whose name starts with this one's", async ($, on) => {
    const files = new Map([
      [`${LOG_DIR}/app-2026-09-20.log`, `${LINE('env-sync', 'this project', NOW)}\n`],
      [`${LOG_DIR}/app-server-2026-09-20.log`, `${LINE('edit-loop', 'the neighbour', NOW)}\n`],
    ])
    world(on, { open: true }, files)
    await started($)
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 1 in the stream')
    const pane = await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: PANE })
    expect(await pane.find({ text: 'env-sync: this project (20.09 13:00)' })).toBeDefined()
  })

  test('/sidebar on while the pane is open takes no entry back a second time', async ($, on) => {
    world(on, { open: true }, new Map([[`${LOG_DIR}/app-2026-09-20.log`, `${LINE('env-sync', 'today', NOW)}\n`]]))
    await started($)
    await $.command.run(run('on'))
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 1 in the stream')
  })

  test("yesterday's finding comes back beside a mod that wrote all day, and ten entries come back in all", async ($, on) => {
    const files = new Map([
      [`${LOG_DIR}/app-2026-09-19.log`, `${LINE('env-sync', 'missing variable', OLD)}\n`],
      [`${LOG_DIR}/app-2026-09-20.log`, Array.from({ length: 30 }, (_, i) => `${LINE('sage-memory', `reminder ${i}.`, NOW)}\n`).join('')],
    ])
    world(on, { open: true }, files)
    await started($)
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 10 in the stream')
    const text = (await $.command.run(run('snapshot'))).text ?? ''
    expect(text).toContain('env-sync: missing variable (19.09 13:00)')
    expect(text).toContain('reminder 29.')
    expect(text).not.toContain('reminder 20.')
  })

  test('two directories of one name share a log file and keep their findings and their clears apart', async ($, on) => {
    const of = (root: string, line: string) => JSON.stringify({ ...JSON.parse(line), root })
    const clearOf = (root: string) => JSON.stringify({ at: NOW, root, cleared: { consumer: 'env-sync', key: 'note' } })
    const lines = [of(ROOT, LINE('env-sync', 'mine', NOW)), of('/Users/u/other/app', LINE('edit-loop', 'not mine', NOW)), clearOf('/Users/u/other/app'), LINE('dep-sentinel', 'older version', NOW)]
    world(on, { open: true }, new Map([[`${LOG_DIR}/app-2026-09-20.log`, `${lines.join('\n')}\n`]]))
    await started($)
    const text = (await $.command.run(run('snapshot'))).text ?? ''
    expect(text).toContain('env-sync: mine')
    expect(text).toContain('dep-sentinel: older version')
    expect(text).not.toContain('not mine')
    expect((await $.command.run(run('log'))).text).not.toContain('not mine')
  })

  test('a restore leaves out an entry a later clear took down, also one a newer day cleared', async ($, on) => {
    // Yesterday's finding closed today: the clear line sits in the newer file, the finding in the older.
    const cleared = JSON.stringify({ at: NOW, cleared: { consumer: 'i18n-watch', key: 'note' } })
    const files = new Map([
      [`${LOG_DIR}/app-2026-09-19.log`, `${LINE('i18n-watch', 'missing translation keys', OLD)}\n`],
      [`${LOG_DIR}/app-2026-09-20.log`, `${cleared}\n${LINE('i18n-watch', 'translation keys added', NOW)}\n`],
    ])
    world(on, { open: true }, files)
    await started($)
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 1 in the stream')
    const pane = await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: PANE })
    expect(await pane.find({ text: 'i18n-watch: translation keys added (20.09 13:00)' })).toBeDefined()
    // The log command still reads the whole history.
    expect((await $.command.run(run('log'))).text).toContain('20.09 13:00 i18n-watch: translation keys added')
  })

  test('the model reads the pane through a listed tool, and the person copies it with /sidebar snapshot', async ($, on) => {
    const w = world(on, {}, new Map([[`${LOG_DIR}/app-2026-09-20.log`, `${LINE('env-sync', 'today', NOW)}\n`]]))
    await started($)
    await turn($)
    // A sidebar that is off lists no tool; one turned on lists it from the next turn on.
    expect(w.tools).toEqual([])
    await $.command.run(run('on'))
    await turn($)
    await turn($)
    expect(w.tools).toEqual(['read'])
    await $.command.run(run('off'))
    expect((await $.tool.call({ tool: 'mcp__sidebar__read' })).result).toBe('the sidebar is closed, so it holds nothing; /sidebar on opens it')
    await $.command.run(run('on'))
    const text = 'env-sync: today (20.09 13:00)\n  a finding'
    expect((await $.tool.call({ tool: 'mcp__sidebar__read' })).result).toBe(text)
    expect((await $.command.run(run('snapshot'))).text).toBe(text)
  })

  // The test engine raises no `ui.close`, so the person's close is measured in a live session.
  test('an empty pane says so', async ($, on) => {
    world(on, { open: true })
    await started($)
    const pane = await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: PANE })
    expect(await pane.find({ text: EMPTY_TEXT })).toBeDefined()
  })

  test('a pane the surface seats above the prompt stands down, and the choice stands', async ($, on) => {
    const w = world(on, { open: true })
    // The stand-down hands the render back to the surface, which is closing the pane anyway.
    on('ui.render', ($, e) => { const { Box } = $.ui.resolve(e); return <Box /> })
    await started($)
    // With the choice on, the session starts by asking the engine for the fullscreen layout.
    expect(w.commands).toEqual(['tui fullscreen'])
    expect(w.opens[0]).toEqual({ id: PANE_ID, title: PANE_TITLE })
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
    // The surface seated it above the prompt: the pane closes, every mod keeps its own
    // line, and the stored choice is untouched.
    await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: { ...PANE, placement: 'inline' } })
    await w.clock.settle()
    expect(w.panes).toEqual([])
    expect(w.store.open).toBe(true)
    expect((await $.command.run(run('status'))).text).toBe('off')
  })

  const NARROW = { columns: 100, rows: 40, isFullscreen: true }

  test('a fullscreen terminal made narrow keeps the pane waiting, and its entries are back once it is wide', async ($, on) => {
    const w = world(on, { open: true }, new Map([[`${LOG_DIR}/app-2026-09-20.log`, `${LINE('env-sync', 'today', NOW)}\n`]]))
    on('ui.render', ($, e) => { const { Box } = $.ui.resolve(e); return <Box /> })
    await started($)
    w.hasRoom = false
    const narrow = await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, viewport: NARROW, props: { ...PANE, placement: 'inline' } })
    await w.clock.settle()
    expect(w.panes.map(p => [p.id, p.isPlaced])).toEqual([[PANE_ID, false]])
    expect((await $.command.run(run('status'))).text).toContain('on, but the terminal is too narrow')
    await narrow.unmount()
    const wide = await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: PANE })
    expect(await wide.find({ text: 'env-sync: today (20.09 13:00)' })).toBeDefined()
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 1 in the stream')
  })

  test('a session that starts with no room for the pane says so instead of taking the lines of the mods', async ($, on) => {
    const w = world(on, { open: true })
    w.hasRoom = false
    await started($)
    expect((await $.command.run(run('status'))).text).toContain('on, but the terminal is too narrow')
    expect((await $.tool.call({ tool: 'mcp__sidebar__read' })).result).toContain('too narrow')
    // It is on, so the bare command turns it off.
    await $.command.run(run(''))
    expect((await $.command.run(run('status'))).text).toBe('off')
    expect(w.store.open).toBe(false)
    expect(w.panes).toEqual([])
  })

  test('a session its settings start in fullscreen is not asked to switch, and neither is one the person opens the pane in', async ($, on) => {
    const w = world(on, { open: true })
    w.settings = { tui: 'fullscreen' }
    await started($)
    await $.command.run(run('off'))
    expect((await $.command.run(run('on'))).text).toContain('is open')
    expect((await $.command.run({ ...run('on'), presentation: { isFullscreen: true, columns: 109 } })).text).toContain('once the terminal is 110 columns wide')
    await w.clock.settle()
    expect(w.commands).toEqual([])
    expect(w.heard).toEqual([])
  })

  test('the pane opened on the main screen closes and asks for the fullscreen layout once', async ($, on) => {
    const w = world(on)
    on('ui.render', ($, e) => { const { Box } = $.ui.resolve(e); return <Box /> })
    await started($)
    const answer = await $.command.run({ ...run('on'), presentation: { isFullscreen: false, columns: 160 } })
    expect(answer.text).toContain('once the session is in the fullscreen layout')
    await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, viewport: { columns: 160, rows: 40, isFullscreen: false }, props: { ...PANE, placement: 'inline' } })
    await w.clock.settle()
    expect(w.commands).toEqual(['tui fullscreen'])
    expect(w.panes).toEqual([])
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on, { open: true })
    await started($)
    w.store.open = false
    await $.turn.start({ text: '', turnId: 't2', agentId: 'a1' })
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
    await turn($)
    expect(w.panes).toEqual([])
    expect((await $.command.run(run('status'))).text).toBe('off')
    w.store.open = true
    await turn($)
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
    // The choice is still on after the pane was taken away in this session alone, so no turn opens it again.
    w.panes = []
    await turn($)
    expect(w.panes).toEqual([])
  })

  test('a window on the main screen that follows the choice is not started again in another layout', async ($, on) => {
    const w = world(on)
    on('ui.render', ($, e) => { const { Box } = $.ui.resolve(e); return <Box /> })
    await started($)
    w.store.open = true
    await turn($)
    await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, viewport: { columns: 160, rows: 40, isFullscreen: false }, props: { ...PANE, placement: 'inline' } })
    await w.clock.settle()
    expect(w.commands).toEqual([])
    expect(w.panes).toEqual([])
  })

  test('a choice that cannot be read is told once and leaves the turn and the pane alone', async ($, on) => {
    const w = world(on, { open: true })
    await started($)
    w.locked.add('store')
    expect(await turn($)).toEqual({ turnId: 't1' })
    await turn($)
    expect(w.heard).toEqual([expect.stringContaining("the pane was not brought up to date at the turn's start: ")])
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
  })

  test('another surface that seats the pane above its own prompt leaves the terminal pane open', async ($, on) => {
    const w = world(on, { open: true })
    await started($)
    await $.ui.mount({ plugin: 'sidebar', surface: 'mobile', component: 'Pane', requestId: PANE_ID, props: { ...PANE, placement: 'inline' } })
    await w.clock.settle()
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
    expect((await $.command.run(run('status'))).text).toBe('on, 0 section(s), 0 in the stream')
  })

  test('the wheel scrolls the stream alone and keeps the engine window still; a new entry keeps the scrolled view', async ($, on) => {
    const files = new Map([[`${LOG_DIR}/app-2026-09-20.log`, `${LINE('env-sync', 'older', OLD)}\n${LINE('env-sync', 'newer', NOW)}\n`]])
    world(on, { open: true }, files)
    await started($)
    const wheel = (by: number) => $.ui.scroll({ component: 'Pane', requestId: PANE_ID, offset: Math.max(0, by), by, bodyRows: 20, contentRows: 20, origin: { kind: 'person' } } as never)
    const pane = await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: PANE })
    const heads = async () => ({ newer: await pane.find({ text: 'env-sync: newer (20.09 13:00)' }), divider: await pane.find({ text: /1 newer \^/ }) })
    expect(await heads()).toMatchObject({ newer: expect.anything(), divider: undefined })
    expect(await wheel(1)).toEqual({})
    expect(await heads()).toMatchObject({ newer: undefined, divider: expect.anything() })
    expect(await wheel(-3)).toEqual({})
    expect(await heads()).toMatchObject({ newer: expect.anything(), divider: undefined })
  })

  test('a pane the surface seats beside the transcript stays and draws', async ($, on) => {
    const w = world(on, { open: true }, new Map([[`${LOG_DIR}/app-2026-09-20.log`, `${LINE('env-sync', 'today', NOW)}\n`]]))
    await started($)
    const pane = await $.ui.mount({ plugin: 'sidebar', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: PANE })
    expect(w.panes.map(p => p.id)).toEqual([PANE_ID])
    expect(await pane.find({ text: 'env-sync: today (20.09 13:00)' })).toBeDefined()
  })
})
