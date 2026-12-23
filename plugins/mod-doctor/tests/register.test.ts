import { describe, expect, mock, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On, TurnCompleteInput } from 'claude-code'

import { installedOf, isNewer, jumpTone, logText, marketplaceOf, rowText, sidebarLines, sourcesOf, statusText, versionOf } from '../hooks/doctor'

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

type Bar = { open: boolean; sections: { lines: string[] }[]; cleared: number }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { lines: { text: string }[] }
    if (bar.open) bar.sections.push({ lines: s.lines.map(l => l.text) })
    return { value: bar.open }
  })
  on('sidebar.clear', () => { bar.cleared += 1; return { value: undefined } })
}

const run = (args: string): CommandRunInput => ({
  command: 'mod-doctor', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/** The record file of the host: two marketplaces of this person, and a plugin of a third. */
const RECORD = JSON.stringify({
  plugins: {
    'sidebar@kilimcininkoroglu-mods': [{ version: '0.4.1' }],
    'cache-warm@kilimcininkoroglu-mods': [{ version: '0.5.0' }],
    'turkish-native@turkish-native': [{ version: '1.0.0' }],
    'code-review@claude-plugins-official': [{ version: 'c447c320' }],
  },
})

/** Each marketplace clone's own manifest: one holds its plugins under plugins/, one is a plugin itself. */
const MANIFESTS: Record<string, string> = {
  'kilimcininkoroglu-mods': JSON.stringify({ plugins: [{ name: 'sidebar', source: './plugins/sidebar' }, { name: 'cache-warm', source: './plugins/cache-warm' }] }),
  'turkish-native': JSON.stringify({ plugins: [{ name: 'turkish-native', source: './' }] }),
  'claude-plugins-official': JSON.stringify({ plugins: [{ name: 'code-review', source: { source: 'git-subdir', url: 'https://x' } }] }),
}

/** The version each clone offers, by the path this mod reads it from, as the host normalises it. */
const CLONE: Record<string, string> = {
  'kilimcininkoroglu-mods/plugins/sidebar': '0.5.0',
  'kilimcininkoroglu-mods/plugins/cache-warm': '0.5.0',
  'turkish-native': '1.2.0',
}

/**
 * The logged lines of the person's channel, the paths read, the record file of this world, and the store
 * every window shares, which a test writes as another window. While `isStoreGone` each store read throws.
 */
type World = { logs: string[]; reads: string[]; record: string; store: Map<string, unknown>; isStoreGone?: boolean }

function world(on: On, record: string, env: Record<string, string> = { HOME: '/Users/u' }, manifests = MANIFESTS): World {
  const w: World = { logs: [], reads: [], record, store: new Map() }
  on('store.get', (_, e) => {
    if (w.isStoreGone === true) throw new Error('store is gone')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  mock.env(on, env)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // The directory the session started in, which a Bash cd does not move.
  on('session.root', () => ({ value: '/work' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
  on('fs.read', (_, e) => {
    w.reads.push(e.path)
    if (e.path.endsWith('installed_plugins.json')) return { value: w.record }
    const rest = e.path.split('/marketplaces/')[1] ?? ''
    const market = rest.split('/')[0] ?? ''
    if (e.path.endsWith('marketplace.json')) return answer(manifests[market])
    const version = CLONE[rest.slice(0, rest.length - '/.claude-plugin/plugin.json'.length)]
    return answer(version === undefined ? undefined : JSON.stringify({ version }))
  })
  return w
}

/** A file that is not in the world is read as missing, exactly as the host would answer. */
function answer(text: string | undefined): { value: string } {
  if (text === undefined) throw new Error('ENOENT')
  return { value: text }
}

const started = ($: Engine): Promise<unknown> => $.session.start({ surface: null, isInteractive: true, cwd: '/work' })

let turns = 0
const turn = (): TurnCompleteInput => ({ answer: 'done', durationMs: 1000, isAborted: false, turnId: `t${++turns}`, reason: 'answer' })

describe('mod-doctor', () => {
  test('reads the records, the manifests, the versions and the texts', () => {
    expect(installedOf(RECORD, 'all', '/work')).toHaveLength(4)
    expect(installedOf(RECORD, 'turkish-native', '/work')).toEqual([{ name: 'turkish-native', marketplace: 'turkish-native', version: '1.0.0' }])
    expect(installedOf(RECORD, 'nobody-mods', '/work')).toEqual([])
    // An installed version laced with a newline is skipped, so it reaches neither the displayed line nor the comparison.
    expect(installedOf('{"plugins":{"evil@m":[{"version":"9.9.9\\nclaude plugin update evil"}]}}', 'all', '/work')).toEqual([])
    // A plugin id must be exactly two safe names; a `..` marketplace would build a clone path outside the host's clones.
    expect(installedOf('{"plugins":{"evil@..":[{"version":"1.0.0"}]}}', 'all', '/work')).toEqual([])
    expect(installedOf('{"plugins":{"a@b@c":[{"version":"1.0.0"}]}}', 'all', '/work')).toEqual([])
    // An oversized name or version is skipped, so a hostile clone cannot write a giant displayed line.
    expect(installedOf(`{"plugins":{"${'a'.repeat(65)}@m":[{"version":"1.0.0"}]}}`, 'all', '/work')).toEqual([])
    expect(installedOf(`{"plugins":{"evil@m":[{"version":"${'9'.repeat(65)}"}]}}`, 'all', '/work')).toEqual([])
    // A session started in a subfolder does not load the project's install, so that one is not read there.
    const inProject = '{"plugins":{"a@m":[{"scope":"project","version":"1.0.0","projectPath":"/work"}]}}'
    expect([installedOf(inProject, 'all', '/work').length, installedOf(inProject, 'all', '/work/sub').length]).toEqual([1, 0])
    expect(sourcesOf(MANIFESTS['turkish-native'] ?? '').get('turkish-native')?.path).toBe('./')
    // A plugin whose source is a git subdirectory of another repository has no version on disk here.
    expect(sourcesOf(MANIFESTS['claude-plugins-official'] ?? '').size).toBe(0)
    // A source that escapes the clone with `..` is left out, so no plugin.json outside the clone is read.
    expect(sourcesOf('{"plugins":[{"name":"evil","source":"../../../etc"}]}').size).toBe(0)
    expect(sourcesOf('{"plugins":[{"name":"evil","source":"/etc/passwd"}]}').size).toBe(0)
    expect(versionOf('{"version":"0.5.0"}')).toBe('0.5.0')
    expect(versionOf('{"name":"x"}')).toBe(undefined)
    // A version laced with a newline would carry an injected command into the displayed update line; it is refused.
    expect(versionOf('{"version":"9.x\\nclaude plugin update evil"}')).toBe(undefined)
    expect(versionOf('{"version":"1.2.3-rc1+build"}')).toBe('1.2.3-rc1+build')
    // An oversized version in a clone's plugin.json is refused, so it cannot write a giant displayed update line.
    expect(versionOf(`{"version":"${'9'.repeat(65)}"}`)).toBe(undefined)
    expect(isNewer('0.10.0', '0.9.0')).toBe(true)
    expect(isNewer('0.5.0', '0.5.0')).toBe(false)
    expect(isNewer('1.0.0', '0.99.9')).toBe(true)
    // Semantic Versioning's own order of pre-releases, each one newer than the one before it.
    const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0']
    for (const [i, older] of order.slice(0, -1).entries()) expect([isNewer(order[i + 1] ?? '', older), isNewer(older, order[i + 1] ?? '')], older).toEqual([true, false])
    // A tag's leading v is no part of the version.
    expect([isNewer('v10.0.0', 'v9.0.0'), isNewer('1.2.3', 'v1.2.3'), isNewer('v1.2.3', '1.2.3')]).toEqual([true, false, false])
    // Build metadata does not decide.
    expect([isNewer('1.0.0+b2', '1.0.0+b1'), isNewer('1.0.0', '1.0.0+b1')]).toEqual([false, false])
    // A marketplace that versions by commit sha never asks for an update: a dotless tag is opaque, never newer.
    expect(isNewer('d51a9f10', 'c447c320')).toBe(false)
    expect(isNewer('12345678', 'c447c320')).toBe(false)
    expect(isNewer('2', '1')).toBe(false)
    expect(isNewer('1.2.0', 'c447c320')).toBe(false)
    expect(rowText({ name: 'sidebar', marketplace: 'my-mods', installed: '0.4.1', offered: '0.5.0' })).toBe('sidebar 0.4.1 → 0.5.0')
    for (const bad of ['', 'a b', 'a/b', '.', '..']) expect(marketplaceOf(bad), bad).toBe(undefined)
    expect(statusText(true, 'all', 3, 0, [])).toBe("on · every marketplace · 3 plugin(s) installed, each at its clone's version")
  })

  test('the pane draws eight rows, counts the rest, and ends with the update command', () => {
    const mods = Array.from({ length: 10 }, (_, i) => ({ name: `m${i}`, marketplace: 'my-mods', installed: '0.1.0', offered: '0.2.0' }))
    const lines = sidebarLines(mods)
    expect(lines).toHaveLength(10)
    expect(lines[0]).toEqual({ text: 'm0 0.1.0 → 0.2.0', parts: [{ text: 'm0 ' }, { text: '0.1.0', kind: 'dim' }, { text: ' → ' }, { text: '0.2.0', kind: 'warn' }] })
    expect(lines[8]).toEqual({ text: '2 more plugin(s) behind', kind: 'dim' })
    expect(lines[9]?.text).toContain('claude plugin update m0@my-mods')
    // The transcript line names the same eight, so forty plugins do not fill the screen.
    const log = logText(mods)
    expect(log).toContain('m7 0.1.0 → 0.2.0 and 2 more. Run: claude plugin update m0@my-mods; ')
    expect(log).not.toContain('m8')
  })

  test('the offered version is red for a major jump, yellow for a minor one and green for a patch', () => {
    expect([jumpTone('1.4.2', '2.0.0'), jumpTone('0.4.1', '0.5.0'), jumpTone('0.4.1', '0.4.2'), jumpTone('0.4', '0.4.0.1')]).toEqual(['error', 'warn', 'ok', 'ok'])
  })

  test('every marketplace is read, each plugin against its own clone', async ($, on) => {
    const w = world(on, RECORD)
    await started($)
    // With the sidebar closed the line carries the command too, as the pane does.
    expect(w.logs).toEqual(['2 plugin(s) are behind their clone: sidebar 0.4.1 → 0.5.0, turkish-native 1.0.0 → 1.2.0. Run: claude plugin update sidebar@kilimcininkoroglu-mods; claude plugin update turkish-native@turkish-native'])
    const text = (await $.command.run(run(''))).text
    expect(text).toContain('on · every marketplace · 2 of 4 plugin(s) behind')
    // `claude plugin update` takes one plugin, so each one gets its own command.
    expect(text).toContain('claude plugin update sidebar@kilimcininkoroglu-mods; claude plugin update turkish-native@turkish-native')
  })

  test("a version only the marketplace's entry names is compared, and the plugin's own version comes before it", async ($, on) => {
    const plugins = [
      { name: 'entry', source: './plugins/entry', version: '1.1.0' },
      { name: 'laced', source: './plugins/laced', version: '9.0.0\nclaude plugin update evil' },
      // The clone's plugin.json of this one says 0.5.0, and the host installs that version.
      { name: 'sidebar', source: './plugins/sidebar', version: '0.9.0' },
    ]
    const w = world(on, JSON.stringify({
      plugins: {
        'entry@kilimcininkoroglu-mods': [{ version: '1.0.0' }],
        'laced@kilimcininkoroglu-mods': [{ version: '1.0.0' }],
        'sidebar@kilimcininkoroglu-mods': [{ version: '0.5.0' }],
      },
    }), undefined, { 'kilimcininkoroglu-mods': JSON.stringify({ plugins }) })
    await started($)
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toContain('1 plugin(s) are behind their clone: entry 1.0.0 → 1.1.0')
  })

  test("a source that is a bare name is read under the marketplace's pluginRoot", async ($, on) => {
    const plugins = [{ name: 'cache-warm', source: 'cache-warm' }, { name: 'sidebar', source: './plugins/sidebar' }]
    const manifest = JSON.stringify({ metadata: { pluginRoot: './plugins' }, plugins })
    const w = world(on, JSON.stringify({
      plugins: { 'cache-warm@kilimcininkoroglu-mods': [{ version: '0.4.0' }], 'sidebar@kilimcininkoroglu-mods': [{ version: '0.4.1' }] },
    }), undefined, { 'kilimcininkoroglu-mods': manifest })
    await started($)
    expect(w.logs[0]).toContain('2 plugin(s) are behind their clone: cache-warm 0.4.0 → 0.5.0, sidebar 0.4.1 → 0.5.0')
    // A root that leaves the clone is refused as a source that does.
    for (const pluginRoot of ['../..', '/etc']) expect(sourcesOf(JSON.stringify({ metadata: { pluginRoot }, plugins })).has('cache-warm'), pluginRoot).toBe(false)
  })

  test('one marketplace alone is read when the person names it', async ($, on) => {
    world(on, RECORD)
    await started($)
    expect((await $.command.run(run('marketplace turkish-native'))).text).toBe('marketplace turkish-native: that marketplace alone is checked from now on')
    expect((await $.command.run(run(''))).text).toContain('on · turkish-native · 1 of 1 plugin(s) behind')
    // A plugin of another repository has no version here, so the status does not say it is up to date.
    await $.command.run(run('marketplace claude-plugins-official'))
    expect((await $.command.run(run(''))).text).toBe('on · claude-plugins-official · 1 plugin(s) installed, none behind, 1 without a version to compare')
    // Two measures at once count apart: the timer's can run beside the one the command asked for.
    const both = await Promise.all([$.command.run(run('')), $.command.run(run(''))])
    expect(both.map(r => r.text?.endsWith(', 1 without a version to compare'))).toEqual([true, true])
    expect((await $.command.run(run('marketplace all'))).text).toContain('every marketplace')
    expect((await $.command.run(run(''))).text).toContain('2 of 4 plugin(s) behind')
  })

  test("each turn's end measures again, and says a finding once", async ($, on) => {
    const w = world(on, RECORD)
    await started($)
    expect(w.logs).toHaveLength(1)
    // The same finding at the turn's end says nothing new.
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(1)
    // The person ran the update in another window while this session was open.
    const behind = w.record
    w.record = JSON.stringify({ plugins: { 'cache-warm@kilimcininkoroglu-mods': [{ version: '0.5.0' }] } })
    await $.turn.complete(turn())
    expect((await $.command.run(run(''))).text).toBe("on · every marketplace · 1 plugin(s) installed, each at its clone's version")
    // A later turn still measures: a plugin that falls behind again is said again.
    w.record = behind
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(2)
  })

  withSidebar('an idle session measures again every 60 s, so an update run in another window takes the rows down', async ($, on) => {
    const w = world(on, RECORD)
    const clock = mock.clock(on, { now: Date.parse('2026-09-28T12:00:00Z') })
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    expect(bar.sections.at(-1)?.lines[0]).toBe('sidebar 0.4.1 → 0.5.0')
    // The person ran the update in another window; this session has no turn.
    w.record = JSON.stringify({ plugins: { 'cache-warm@kilimcininkoroglu-mods': [{ version: '0.5.0' }] } })
    await clock.advance(59_000)
    expect(bar.cleared).toBe(0)
    await clock.advance(1000)
    expect(bar.cleared).toBe(1)
    // Turned off in another window, the timer measures nothing more.
    w.store.set('enabled', false)
    await clock.advance(60_000)
    const reads = w.reads.length
    await clock.advance(60_000)
    expect(w.reads.length).toBe(reads)
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on, RECORD)
    await started($)
    expect(w.logs).toHaveLength(1)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    w.store.set('marketplace', 'turkish-native')
    const reads = w.reads.length
    await $.turn.complete(turn())
    expect(w.reads.length).toBe(reads)
    // Turned on again there, this window measures the stored scope at its next turn's end.
    w.store.set('enabled', true)
    await $.turn.complete(turn())
    expect(w.logs.at(-1)).toContain('1 plugin(s) are behind their clone: turkish-native 1.0.0 → 1.2.0.')
    w.store.set('enabled', false)
    const readsOff = w.reads.length
    const logsOff = w.logs.length
    // Off: the command answers with the setting and scope, but measures and draws nothing (rule 1).
    expect((await $.command.run(run(''))).text).toBe('off · turkish-native')
    expect(w.reads.length).toBe(readsOff)
    expect(w.logs.length).toBe(logsOff)
  })

  test('while off the command stores a scope but measures and draws nothing', async ($, on) => {
    const w = world(on, RECORD)
    await started($)
    const base = w.logs.length
    w.store.set('enabled', false)
    const reads = w.reads.length
    // marketplace while off: the scope is stored (a setting), but nothing is measured or drawn.
    expect((await $.command.run(run('marketplace turkish-native'))).text).toBe('marketplace turkish-native: that marketplace alone is checked from now on')
    expect(w.store.get('marketplace')).toBe('turkish-native')
    expect(w.reads.length).toBe(reads)
    expect(w.logs.length).toBe(base)
    // status while off: the setting and scope, no measure, no draw.
    expect((await $.command.run(run(''))).text).toBe('off · turkish-native')
    expect(w.reads.length).toBe(reads)
    expect(w.logs.length).toBe(base)
  })

  test('a scope with no installed plugin says so, and off measures nothing', async ($, on) => {
    const w = world(on, RECORD)
    await started($)
    expect((await $.command.run(run('marketplace a b'))).text).toContain('marketplace expects a name')
    // A mistyped word is not read as the word and a name.
    const stored = w.store.get('marketplace')
    expect((await $.command.run(run('marketplaces'))).text).toContain('expects nothing (the status), on, off or marketplace')
    expect(w.store.get('marketplace')).toBe(stored)
    expect(w.store.get('marketplace')).toBe(undefined)
    await $.command.run(run('marketplace nobody-mods'))
    expect((await $.command.run(run(''))).text).toBe('no installed plugin of nobody-mods was read; the marketplace name may be another one')
    expect((await $.command.run(run('off'))).text).toBe('off: nothing is measured')
    expect((await $.command.run(run('what'))).text).toBe('expects nothing (the status), on, off or marketplace <name | all>')
    expect(w.logs).toHaveLength(1)
  })

  test("each plugin is read from the records of this session: the user one and this project's, never another project's", async ($, on) => {
    const w = world(on, JSON.stringify({
      plugins: {
        // Another project runs the new version; this session runs the user install.
        'sidebar@kilimcininkoroglu-mods': [{ scope: 'project', version: '0.5.0', projectPath: '/other' }, { scope: 'user', version: '0.4.1' }],
        // This project pins an older version over the user install.
        'cache-warm@kilimcininkoroglu-mods': [{ scope: 'user', version: '0.5.0' }, { scope: 'project', version: '0.4.0', projectPath: '/work' }],
        // Installed for another project alone.
        'turkish-native@turkish-native': [{ scope: 'project', version: '1.0.0', projectPath: '/other' }],
      },
    }))
    await started($)
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toContain('2 plugin(s) are behind their clone: cache-warm 0.4.0 → 0.5.0, sidebar 0.4.1 → 0.5.0.')
  })

  test('the command names the scope of the install it must reach when the plugin has more than one', async ($, on) => {
    const w = world(on, JSON.stringify({
      plugins: {
        // Without --scope the command updates the project's install here, and the user one stays behind.
        'sidebar@kilimcininkoroglu-mods': [{ scope: 'user', version: '0.4.1' }, { scope: 'project', version: '0.5.0', projectPath: '/work' }],
        'turkish-native@turkish-native': [{ scope: 'user', version: '1.0.0' }],
        // A scope the command does not take never reaches the line the person copies.
        'cache-warm@kilimcininkoroglu-mods': [{ scope: 'user; rm -rf x', version: '0.4.0' }, { scope: 'project', version: '0.5.0', projectPath: '/work' }],
      },
    }))
    await started($)
    const text = (await $.command.run(run(''))).text
    expect(text).toContain('claude plugin update sidebar@kilimcininkoroglu-mods --scope user;')
    expect(text).toMatch(/; claude plugin update turkish-native@turkish-native$/)
    expect(text).not.toContain('rm -rf')
    // The user install was updated and the project's one fell behind: another finding, so it is said again.
    expect(w.logs).toHaveLength(1)
    w.record = w.record.replace('"scope":"user","version":"0.4.1"', '"scope":"user","version":"0.5.0"').replace('"scope":"project","version":"0.5.0"', '"scope":"project","version":"0.4.1"')
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(2)
  })

  test("a reload after a cd still reads this project's record, the one of the directory the session started in", async ($, on) => {
    const w = world(on, JSON.stringify({
      plugins: {
        // This project pins an older version over the user install.
        'cache-warm@kilimcininkoroglu-mods': [{ scope: 'user', version: '0.5.0' }, { scope: 'project', version: '0.4.0', projectPath: '/work' }],
      },
    }))
    // A Bash cd took the shell out of the project, then the module loaded again: the engine starts the session there.
    await $.session.start({ surface: null, isInteractive: true, cwd: '/scratch' })
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toContain('1 plugin(s) are behind their clone: cache-warm 0.4.0 → 0.5.0.')
  })

  test('CLAUDE_CONFIG_DIR moves the record and the clones, as it moves them for the host', async ($, on) => {
    const w = world(on, RECORD, { HOME: '/Users/u', CLAUDE_CONFIG_DIR: '/cfg' })
    await started($)
    expect(w.reads.length).toBeGreaterThan(0)
    expect(w.reads.filter(p => !p.startsWith('/cfg/plugins/'))).toEqual([])
    expect(w.logs).toHaveLength(1)
  })

  test('with no config directory nothing is read, not even from the filesystem root', async ($, on) => {
    // Neither CLAUDE_CONFIG_DIR nor HOME is set, so the config directory is unknown.
    const w = world(on, RECORD, {})
    await started($)
    expect(w.reads).toHaveLength(0)
    expect((await $.command.run(run(''))).text).toContain('no installed plugin')
    expect(w.reads).toHaveLength(0)
  })

  withSidebar('an open sidebar takes the rows and the transcript stays clean', async ($, on) => {
    const w = world(on, RECORD)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    expect(bar.sections.at(-1)?.lines[0]).toBe('sidebar 0.4.1 → 0.5.0')
    expect(w.logs).toEqual([])
    await $.command.run(run('off'))
    expect(bar.cleared).toBe(1)
  })

  withSidebar('an off another window stored takes the section down at the next turn end, as off does here', async ($, on) => {
    const w = world(on, RECORD)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    await started($)
    expect(bar.sections).toHaveLength(1)
    w.store.set('enabled', false)
    await $.turn.complete(turn())
    expect(bar.cleared).toBe(1)
    expect(bar.sections).toHaveLength(1)
  })

  withSidebar('an off during an in-flight measure does not redraw the section', async ($, on) => {
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    const store = new Map<string, unknown>()
    on('store.get', (_, e) => ({ value: store.get(e.key) }))
    on('store.set', (_, e) => { store.set(e.key, e.value); return { value: undefined } })
    mock.env(on, { HOME: '/Users/u' })
    const clock = mock.clock(on, { now: Date.parse('2026-09-19T10:00:00Z') })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.root', () => ({ value: '/work' }))
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('ui.log', () => ({ value: undefined }))
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    // The record read parks once the gate is armed, so an off can land while the measure is in flight.
    let armed = false
    let reachedGate = false
    let openGate: () => void = () => {}
    let gate = new Promise<void>(resolve => { openGate = resolve })
    on('fs.read', async (_, e) => {
      if (armed && e.path.endsWith('installed_plugins.json')) { reachedGate = true; await gate }
      if (e.path.endsWith('installed_plugins.json')) return { value: RECORD }
      const rest = e.path.split('/marketplaces/')[1] ?? ''
      const market = rest.split('/')[0] ?? ''
      if (e.path.endsWith('marketplace.json')) return answer(MANIFESTS[market])
      const version = CLONE[rest.slice(0, rest.length - '/.claude-plugin/plugin.json'.length)]
      return answer(version === undefined ? undefined : JSON.stringify({ version }))
    })
    await started($)
    expect(bar.sections).toHaveLength(1)
    armed = true
    const pending = $.turn.complete(turn())
    await clock.settle()
    expect(reachedGate).toBe(true)
    // The measure read the mod as on, then the person turned it off and the section came down.
    await $.command.run(run('off'))
    expect(bar.cleared).toBe(1)
    openGate()
    await pending
    // The late measure belongs to the state it started in; off, it draws nothing (rule 3).
    expect(bar.sections).toHaveLength(1)
    // The status command measures too: an off that lands while it reads leaves the pane empty as well.
    store.set('enabled', true)
    armed = false
    await $.turn.complete(turn())
    expect(bar.sections).toHaveLength(2)
    armed = true
    gate = new Promise<void>(resolve => { openGate = resolve })
    const status = $.command.run(run(''))
    await clock.settle()
    await $.command.run(run('off'))
    openGate()
    expect((await status).text).toBe('off · every marketplace')
    expect(bar.sections).toHaveLength(2)
  })

  withSidebar('a failed measure is one line in the open sidebar, not in the transcript', async ($, on) => {
    const w = world(on, RECORD)
    const bar: Bar = { open: true, sections: [], cleared: 0 }
    seatSidebar(on, bar)
    w.isStoreGone = true
    await started($)
    await $.turn.complete(turn())
    expect(bar.sections).toHaveLength(1)
    expect(bar.sections[0]?.lines[0]).toContain('could not measure the installed plugins')
    expect(w.logs).toEqual([])
  })

  test('a settings read that throws keeps the command and leaks no rejection', async ($, on) => {
    const logs: string[] = []
    let gets = 0
    // The store read throws; on the timer that rejection would otherwise be nobody's to handle.
    on('store.get', () => { gets += 1; throw new Error('store is gone') })
    on('store.set', () => ({ value: undefined }))
    mock.env(on, { HOME: '/Users/u' })
    const clock = mock.clock(on, { now: Date.parse('2026-09-19T10:00:00Z') })
    const registered: string[] = []
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.root', () => ({ value: '/work' }))
    on('command.register', (_, e) => { registered.push(e.name); return { value: { command: e.name } } })
    on('ui.log', (_, e) => { logs.push(e.text); return { value: undefined } })
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await started($)
    // The command is registered even though the first settings read threw.
    expect(registered).toEqual(['mod-doctor'])
    // The failure reaches the person once (rule 2).
    expect(logs).toHaveLength(1)
    const atStart = gets
    // The 60 s timer fires (a fresh read is attempted) and the throw is caught again, with no second line and no unhandled rejection (rule 8).
    await clock.advance(60_000)
    await clock.settle()
    expect(gets).toBeGreaterThan(atStart)
    expect(logs).toHaveLength(1)
  })

  test('a clear begins a new conversation, so the finding is said again', async ($, on) => {
    const w = world(on, RECORD)
    const clock = mock.clock(on, { now: Date.parse('2026-09-19T10:00:00Z') })
    on('classic.SessionStart', () => ({}))
    await started($)
    // The finding reaches the new conversation's transcript once.
    expect(w.logs).toHaveLength(1)
    // The same finding at a turn's end says nothing more.
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(1)
    // A /clear begins a new conversation: what was said belongs to the one before, so the finding is said again (rule 13).
    await $.classic.SessionStart({ source: 'clear' } as never)
    await clock.advance(1000)
    expect(w.logs).toHaveLength(2)
    // A /resume draws its transcript after this hook, and a line written before that is gone: it waits a second.
    await $.classic.SessionStart({ source: 'resume' } as never)
    expect(w.logs).toHaveLength(2)
    await clock.advance(1000)
    expect(w.logs).toHaveLength(3)
    // A measure inside that second writes to the transcript that goes, so the line comes again after it.
    await $.classic.SessionStart({ source: 'resume' } as never)
    await $.turn.complete(turn())
    expect(w.logs).toHaveLength(4)
    await clock.advance(1000)
    expect(w.logs).toHaveLength(5)
    // A compaction keeps the conversation, so it does not repeat the finding.
    await $.classic.SessionStart({ source: 'compact' } as never)
    await clock.advance(1000)
    expect(w.logs).toHaveLength(5)
  })

  test('while off a settings read that throws is silent', async ($, on) => {
    const logs: string[] = []
    let armed = false
    const store = new Map<string, unknown>([['enabled', false]])
    // The store answers while off, then throws once armed, so the failure path runs with the mod off.
    on('store.get', (_, e) => {
      if (armed) throw new Error('store is gone')
      return { value: store.get(e.key) }
    })
    on('store.set', (_, e) => { store.set(e.key, e.value); return { value: undefined } })
    mock.env(on, { HOME: '/Users/u' })
    const clock = mock.clock(on, { now: Date.parse('2026-09-19T10:00:00Z') })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.root', () => ({ value: '/work' }))
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('ui.log', (_, e) => { logs.push(e.text); return { value: undefined } })
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    await started($)
    // Off from the start, so the session's first measure draws and logs nothing.
    expect(logs).toEqual([])
    armed = true
    // The timer and the turn end both read settings, which now throws; while off the failure is silent (rule 1).
    await clock.advance(60_000)
    await clock.settle()
    await $.turn.complete(turn())
    expect(logs).toEqual([])
  })
})
