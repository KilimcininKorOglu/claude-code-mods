import { describe, expect, mock, test, tier, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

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

/** The open flag, each section written, the keys cleared, and, when asked for, each line's colour. */
type Bar = { open: boolean; sections: { key: string; title: string; lines: string[] }[]; cleared: string[]; kinds?: string[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; title: string; lines: { text: string; kind?: string }[] }
    if (bar.open) bar.sections.push({ key: s.key, title: s.title, lines: s.lines.map(l => l.text) })
    if (bar.open) bar.kinds?.push(...s.lines.map(l => l.kind ?? ''))
    return { value: bar.open }
  })
  on('sidebar.clear', (_, e) => {
    const c = e as unknown as { key: string }
    bar.cleared.push(c.key)
    bar.sections = bar.sections.filter(s => s.key !== c.key)
    return { value: undefined }
  })
}

const NOW = Date.parse('2026-09-19T12:00:00Z')

const run = (args: string): CommandRunInput => ({
  command: 'dep-sentinel', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const LODASH = { 'dist-tags': { latest: '4.17.21' }, versions: { '4.17.15': {}, '4.17.21': {} }, time: { created: '2012-04-23T00:00:00Z' } }
const OSV_BAD = { vulns: [{ id: 'GHSA-29mw-wpgm-hmr9', affected: [{ ranges: [{ events: [{ introduced: '0' }, { fixed: '4.17.21' }] }] }] }] }

/**
 * Registry answers by URL, the URLs asked, and what reached the shell; `store` is the store every window
 * shares, which a test writes as another window.
 */
type World = {
  answers: Map<string, { status: number; body: unknown }>
  osv: unknown
  asked: string[]
  /** The package names OSV.dev was asked for. */
  osvAsked: string[]
  ran: string[]
  logs: string[]
  down: boolean
  downFor?: string
  /** What happens while a registry is asked, as when the person types a command. */
  whileAsked?: () => Promise<unknown>
  store: Map<string, unknown>
  /** The store cannot be read, as when another window holds its file. */
  storeFails?: true
  /** The command table refuses the mod's command. */
  registerFails?: true
  /** The session start beneath the mod fails. */
  startFails?: true
  /** A Bash command beneath the mod fails. */
  bashFails?: true
  /** What a Bash command beneath the mod answers instead of running. */
  bashAnswer?: { deny: string } | { isError: true; result: string }
  /** What happens while a Bash command runs beneath the mod, as when the person types a command. */
  whileRuns?: () => Promise<unknown>
}

const LEFT_PAD = { 'dist-tags': { latest: '1.3.0' }, versions: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`1.${i}.0`, {}])), time: { created: '2016-01-01T00:00:00Z' } }

function world(on: On): World {
  const w: World = {
    answers: new Map([
      ['https://registry.npmjs.org/lodash', { status: 200, body: LODASH }],
      ['https://registry.npmjs.org/left-pad', { status: 200, body: LEFT_PAD }],
    ]),
    osv: {},
    osvAsked: [],
    asked: [],
    ran: [],
    logs: [],
    down: false,
    store: new Map(),
  }
  on('store.get', (_, e) => {
    if (w.storeFails === true) throw new Error('the store file is locked')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  mock.clock(on, { now: NOW })
  on('session.start', (_, e) => {
    if (w.startFails === true) throw new Error('the session start failed beneath')
    return { cwd: e.cwd }
  })
  on('command.register', (_, e) => {
    if (w.registerFails === true) throw new Error('the command table is locked')
    return { value: { command: e.name } }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('http.fetch', async (_, e) => {
    w.asked.push(e.url)
    await w.whileAsked?.()
    if (e.url === 'https://api.osv.dev/v1/query') w.osvAsked.push((JSON.parse(String(e.init?.body)) as { package: { name: string } }).package.name)
    if (w.down || (w.downFor !== undefined && e.url.includes(w.downFor))) throw new Error('network unreachable')
    const hit = e.url === 'https://api.osv.dev/v1/query' ? { status: 200, body: w.osv } : w.answers.get(e.url) ?? { status: 404, body: {} }
    return { value: { status: hit.status, ok: hit.status < 300, headers: {}, text: typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body) } }
  })
  on('tool.call', { tool: 'Bash' }, async (_, e) => {
    await w.whileRuns?.()
    if (w.bashFails === true) throw new Error('the command failed beneath')
    if (w.bashAnswer !== undefined) return w.bashAnswer as never
    w.ran.push(e.command)
    return { result: 'ok' } as never
  })
  return w
}

describe('dep-sentinel', () => {
  test('stops an old pinned version with a known vulnerability and names the latest', async ($, on) => {
    const w = world(on)
    w.osv = OSV_BAD
    const r = await $.tool.call({ tool: 'Bash', command: 'npm install lodash@4.17.15' })
    expect(r.deny).toBe('stopped this install: lodash@4.17.15 (npm) is not the latest version: the latest is 4.17.21 · lodash@4.17.15 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; fixed in 4.17.21. Install the latest version or the right name instead. If the user needs exactly this, tell them why, then run the same command again with the DEP_SENTINEL_SKIP=1 prefix.')
    expect(w.ran).toEqual([])
  })

  test('lets the latest version run, and stops a name no registry knows', async ($, on) => {
    const w = world(on)
    expect(await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })).toEqual({ result: 'ok' })
    expect(w.asked).toEqual(['https://registry.npmjs.org/lodash', 'https://api.osv.dev/v1/query'])
    const r = await $.tool.call({ tool: 'Bash', command: 'npm i lodash-utilz-x' })
    expect(r.deny).toMatch(/^stopped this install: lodash-utilz-x \(npm\) does not exist on the registry; check the name\./)
  })

  // Measured: the registry answers 200 for web3-essential with `time.unpublished` and no version, and npm install answers 404.
  test('stops an npm package whose every version was unpublished', async ($, on) => {
    const w = world(on)
    w.answers.set('https://registry.npmjs.org/gone', { status: 200, body: { name: 'gone', time: { created: '2024-01-01T00:00:00Z', unpublished: { time: '2024-02-01T00:00:00Z', versions: ['1.0.0'] } } } })
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i gone' })).deny).toContain('gone (npm) does not exist on the registry')
    expect(w.ran).toEqual([])
  })

  // The mod's purpose: every package is checked before the install runs, however many the command names.
  test('checks the twelfth package of a command too', async ($, on) => {
    const w = world(on)
    const many = Array.from({ length: 11 }, (_, i) => `good-package-${i}`)
    for (const name of many) w.answers.set(`https://registry.npmjs.org/${name}`, { status: 200, body: LEFT_PAD })
    const r = await $.tool.call({ tool: 'Bash', command: `npm i ${many.join(' ')} no-such-package-x` })
    expect(r.deny).toContain('no-such-package-x (npm) does not exist on the registry')
    expect(w.ran).toEqual([])
  })

  // pip(1), npm-config(7): the command's own registry serves the package, so the public 404 says nothing about it.
  test('a package of a registry the command names is not stopped as missing, and one the public registry knows is still checked', async ($, on) => {
    const w = world(on)
    w.osv = OSV_BAD
    for (const command of ['npm i @corp/ui --registry https://npm.example.com', 'pip install --extra-index-url=https://pypi.example.com/simple corp-lib', 'cargo add corp-crate --registry corp']) {
      expect((await $.tool.call({ tool: 'Bash', command })).deny, command).toBe(undefined)
    }
    // npm's -f is --force, which names no registry.
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i -f no-such-package-x' })).deny).toContain('does not exist on the registry')
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i lodash@4.17.15 --registry https://npm.example.com' })).deny).toContain('is not the latest version')
  })

  // Measured: the engine's fetch cuts rollup's 6 MB document at 4,194,304 bytes and still answers 200.
  test('an npm document cut at the fetch limit is read through npm view, and a failing npm view leaves the package unchecked', async ($, on) => {
    const w = world(on)
    const cut = `{"name":"rollup","versions":{"0.1.0":{"description":"${'x'.repeat(4 * 1024 * 1024)}`
    w.answers.set('https://registry.npmjs.org/rollup', { status: 200, body: cut })
    const argvs: string[][] = []
    let npmFails = false
    on('process.run', (_, e) => {
      argvs.push([...e.argv])
      const view = [{ 'time.created': '2015-05-14T22:30:38.015Z', 'dist-tags.latest': '4.63.5', versions: ['4.63.4', '4.63.5'] }]
      const whole = { isStdoutTruncated: false, isStderrTruncated: false }
      return { value: npmFails ? { exitCode: 1, stdout: '', stderr: 'npm error code E404\n', ...whole } : { exitCode: 0, stdout: JSON.stringify(view), stderr: '', ...whole } }
    })
    expect(await $.tool.call({ tool: 'Bash', command: 'npm i -D rollup' })).toEqual({ result: 'ok' })
    // The name comes after `--`: npm reads `-x`, which `npm i a@npm:-x` installs, as a flag otherwise (measured).
    expect(argvs).toEqual([['npm', 'view', '--json', '--', 'rollup', 'time.created', 'dist-tags.latest', 'versions']])
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i rollup@4.63.4' })).deny).toMatch(/rollup@4\.63\.4 \(npm\) is not the latest version: the latest is 4\.63\.5/)
    npmFails = true
    const r = await $.tool.call({ tool: 'Bash', command: 'npm i rollup' })
    expect(r.context?.join('\n')).toMatch(/rollup \(npm view exited 1: npm error code E404\)/)
  })

  // Measured: ruff (6 MB), grpcio (10 MB) and swc_core (10 MB) pass the limit too, so they stayed unchecked at every install.
  test('a PyPI and a crates.io document cut at the fetch limit are read without their version list', async ($, on) => {
    const w = world(on)
    const filler = 'x'.repeat(4 * 1024 * 1024)
    const file = (time: string) => `[{"filename":"f","upload_time_iso_8601":"${time}"}]`
    w.answers.set('https://pypi.org/pypi/big/json', { status: 200, body: `{"info":{"description":"a \\"version\\":\\"9.9.9\\" b","name":"big","version":"2.0.0"},"last_serial":1,"releases":{"1.0.0":${file('2020-01-01T00:00:00Z')},"2.0.0":${file('2026-01-01T00:00:00Z')},"3.0.0a1":[{"comment_text":"${filler}` })
    w.answers.set('https://crates.io/api/v1/crates/big', { status: 200, body: `{"versions":[{"num":"${filler}` })
    w.answers.set('https://crates.io/api/v1/crates/big?include=', { status: 200, body: { crate: { max_stable_version: '2.0.0', created_at: '2020-01-01T00:00:00Z', num_versions: 40 }, versions: null } })
    expect(await $.tool.call({ tool: 'Bash', command: 'pip install big && cargo add big' })).toEqual({ result: 'ok' })
    const r = await $.tool.call({ tool: 'Bash', command: 'pip install big==1.0.0 && cargo install big@1.0.0' })
    expect(r.deny).toContain('big@1.0.0 (PyPI) is not the latest version: the latest is 2.0.0')
    expect(r.deny).toContain('big@1.0.0 (crates.io) is not the latest version: the latest is 2.0.0')
  })

  withSidebar('an open sidebar takes the unchecked and skipped packages, and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.tool.call({ tool: 'Bash', command: 'DEP_SENTINEL_SKIP=1 npm i lodash@4.17.15' })
    expect(bar.sections.map(s => s.key)).toEqual(['unchecked', 'skipped'])
    expect(bar.sections[1]?.lines).toHaveLength(1)
    expect(bar.sections[1]?.lines[0]).toMatch(/^lodash \(not checked: .+\)$/)
    expect(w.logs).toEqual([])
  })

  withSidebar('a later install that checks the package clears the entry and writes a new one', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.down = false
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    expect(bar.cleared).toEqual(['unchecked'])
    expect(bar.sections).toEqual([{ key: 'unchecked', title: 'packages checked after all', lines: ['lodash'] }])
  })

  test('the transcript reads the closed finding when the sidebar is not there', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.down = false
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    expect(w.logs[1]).toBe('a later install checked the packages that stayed unchecked: lodash')
  })

  test('a checked npm package does not close the unchecked PyPI package of the same name', async ($, on) => {
    const w = world(on)
    w.downFor = 'pypi.org'
    await $.tool.call({ tool: 'Bash', command: 'pip install lodash' })
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
    expect(w.logs).toHaveLength(1)
  })

  test('finds a Go module from a package path under it', async ($, on) => {
    const w = world(on)
    const base = 'https://proxy.golang.org/golang.org/x/tools'
    w.answers.set(`${base}/@latest`, { status: 200, body: { Version: 'v0.30.0', Time: '2026-01-01T00:00:00Z' } })
    w.answers.set(`${base}/@v/list`, { status: 200, body: 'v0.1.0\nv0.30.0' })
    w.answers.set(`${base}/@v/v0.1.0.info`, { status: 200, body: { Version: 'v0.1.0', Time: '2019-01-01T00:00:00Z' } })
    expect(await $.tool.call({ tool: 'Bash', command: 'go install golang.org/x/tools/cmd/goimports@latest' })).toEqual({ result: 'ok' })
    expect(w.asked[0]).toBe('https://proxy.golang.org/golang.org/x/tools/cmd/goimports/@latest')
    // Measured: OSV.dev lists 32 vulnerabilities for golang.org/x/net v0.7.0 and one for its package path http2.
    expect(w.osvAsked).toEqual(['golang.org/x/tools'])
  })

  test('a listed Go version whose .info answers 404 is skipped for the next oldest one', async ($, on) => {
    const w = world(on)
    const base = 'https://proxy.golang.org/example.com/tool/v2'
    w.answers.set(`${base}/@latest`, { status: 200, body: { Version: 'v2.30.0', Time: '2026-11-18T00:00:00Z' } })
    w.answers.set(`${base}/@v/list`, { status: 200, body: 'v2.1.0\nv2.2.0\nv2.3.0\nv2.30.0' })
    // The proxy answers plain text for a listed version whose go.mod lacks the /v2 suffix.
    w.answers.set(`${base}/@v/v2.1.0.info`, { status: 404, body: 'not found: example.com/tool/v2@v2.1.0: invalid version' })
    w.answers.set(`${base}/@v/v2.2.0.info`, { status: 404, body: 'not found: example.com/tool/v2@v2.2.0: invalid version' })
    w.answers.set(`${base}/@v/v2.3.0.info`, { status: 200, body: { Version: 'v2.3.0', Time: '2019-01-01T00:00:00Z' } })
    // A latest-only publish time would read the module as published a day ago and deny it as new.
    expect(await $.tool.call({ tool: 'Bash', command: 'go install example.com/tool/v2/cmd/tool@latest' })).toEqual({ result: 'ok' })
  })

  // Measured: gvisor.dev/gvisor and golang.org/x/exp have an empty version list, and the Time of @latest is the last commit's.
  test('a Go module without a tagged version is not read as published at its last commit', async ($, on) => {
    const w = world(on)
    const base = 'https://proxy.golang.org/example.com/untagged'
    w.answers.set(`${base}/@latest`, { status: 200, body: { Version: 'v0.0.0-20260918000000-abcdefabcdef', Time: '2026-09-18T00:00:00Z' } })
    w.answers.set(`${base}/@v/list`, { status: 200, body: '' })
    expect(await $.tool.call({ tool: 'Bash', command: 'go get example.com/untagged' })).toEqual({ result: 'ok' })
  })

  // Go modules reference: the go command looks for the module at every prefix of a package path. The module
  // go.starlark.net is a bare host, and a package may lie many directories under its module.
  test('finds a Go module at a bare host and far above the package, and stops one no prefix of which is a module', async ($, on) => {
    const w = world(on)
    for (const path of ['go.example.net', 'example.com/m']) {
      w.answers.set(`https://proxy.golang.org/${path}/@latest`, { status: 200, body: { Version: 'v0.1.0', Time: '2020-01-01T00:00:00Z' } })
      w.answers.set(`https://proxy.golang.org/${path}/@v/list`, { status: 200, body: '' })
    }
    expect(await $.tool.call({ tool: 'Bash', command: 'go get go.example.net/lib' })).toEqual({ result: 'ok' })
    expect(await $.tool.call({ tool: 'Bash', command: 'go install example.com/m/a/b/c/d/e@latest' })).toEqual({ result: 'ok' })
    expect((await $.tool.call({ tool: 'Bash', command: 'go get example.com/none/a/b/c/d/e' })).deny).toContain('does not exist on the registry')
    // A path deeper than the mod asks for is unchecked, not missing.
    const deep = await $.tool.call({ tool: 'Bash', command: `go get example.com/m/${'d/'.repeat(20)}e` })
    expect(deep.context?.[0]).toContain('none of its first 16 parent paths is a module')
  })

  // The prefix says the person wants exactly this package. It runs, and a known vulnerability of it is still said.
  test('an install the skip prefix lets through runs, and its known vulnerability is told to the person and the model', async ($, on) => {
    const w = world(on)
    w.osv = OSV_BAD
    const found = 'lodash@4.17.15 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; fixed in 4.17.21'
    const skip = (packages: string) => $.tool.call({ tool: 'Bash', command: `DEP_SENTINEL_SKIP=1 npm i ${packages}` })
    const r = await skip('lodash@4.17.15')
    expect(r.result).toBe('ok')
    expect(r.context).toHaveLength(1)
    expect(r.context?.[0]).toContain(found)
    // The old pin is what the prefix asks for, so nobody reads it as a reason again.
    expect(w.logs).toEqual([`skipped on request: ${found}`])
    w.osv = {}
    expect(await skip('lodash@4.17.15 no-such-package-x')).toEqual({ result: 'ok' })
    expect(w.logs.at(-1)).toBe('skipped on request: lodash · no-such-package-x')
    w.down = true
    expect(await skip('lodash@4.17.15')).toEqual({ result: 'ok' })
    expect(w.logs.at(-1)).toMatch(/^skipped on request: lodash \(not checked: .+\)$/)
    expect((await $.command.run(run(''))).text).toContain('no package is open')
    expect(w.ran).toHaveLength(3)
  })

  // AGENTS.md rule 1, and an install stopped beneath the mod brought no package.
  test('a skipped install says nothing when it was stopped beneath the mod or the mod was turned off meanwhile', async ($, on) => {
    const w = world(on)
    w.osv = OSV_BAD
    const skip = () => $.tool.call({ tool: 'Bash', command: 'DEP_SENTINEL_SKIP=1 npm i lodash@4.17.15' })
    w.bashAnswer = { deny: 'stopped by another mod' }
    expect(await skip()).toEqual({ deny: 'stopped by another mod' })
    w.bashAnswer = undefined
    w.whileAsked = () => $.command.run(run('off'))
    expect(await skip()).toEqual({ result: 'ok' })
    expect(w.logs).toEqual([])
  })

  test('a network failure lets the install run with a note, and off checks nothing', async ($, on) => {
    const w = world(on)
    w.down = true
    const r = await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    // The test engine skips a mock that throws and rejects with its own error, so only the prefix is fixed.
    expect(r.context?.[0]).toMatch(/^dep-sentinel could not check every package, so the install ran unchecked for: lodash \(.+\)\. Tell the user\.$/)
    expect(w.logs[0]).toMatch(/^the install ran unchecked for: lodash \(.+\)$/)
    w.asked = []
    expect((await $.command.run(run('off'))).text).toBe('off: installs run unchecked')
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash@4.17.15' })
    await $.tool.call({ tool: 'Bash', command: 'DEP_SENTINEL_SKIP=1 npm i lodash@4.17.15' })
    expect(w.asked).toEqual([])
    expect(w.logs).toHaveLength(1)
    expect(w.ran).toEqual(['npm i lodash', 'npm i lodash@4.17.15', 'DEP_SENTINEL_SKIP=1 npm i lodash@4.17.15'])
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
  })

  // A finding says a package is installed unchecked, so a command another mod stopped opens none. `npm i x &&
  // npm test` fails after the install, so a failed command keeps the finding and the model still reads the note.
  test('an install stopped beneath the mod opens no finding, and one whose command failed opens it with the note', async ($, on) => {
    const w = world(on)
    w.down = true
    w.bashAnswer = { deny: 'stopped by another mod' }
    expect(await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })).toEqual({ deny: 'stopped by another mod' })
    expect(await $.tool.call({ tool: 'Bash', command: 'DEP_SENTINEL_SKIP=1 npm i lodash' })).toEqual({ deny: 'stopped by another mod' })
    expect(w.logs).toEqual([])
    expect((await $.command.run(run(''))).text).toContain('no package is open')
    w.bashAnswer = { isError: true, result: 'exit code 1' }
    const r = await $.tool.call({ tool: 'Bash', command: 'npm i lodash && npm test' })
    expect(r.context?.[0]).toContain('the install ran unchecked for: lodash')
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
  })

  test('the gate runs the owed check itself, so the network coming back opens it', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.command.run(run('mode deny'))
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).deny).toContain('installed unchecked: lodash')
    // The registry answers now: the gate's own check closes the finding, with no second install.
    w.down = false
    w.osv = OSV_BAD
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).result).toBe('ok')
    // What the late answer says is written as the package closes, then the finding closes.
    expect(w.logs.slice(1)).toEqual([
      'the check that was owed says: lodash@4.17.21 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; no fixed version is listed',
      'the registry and OSV.dev answered for the packages that stayed unchecked: lodash',
    ])
    expect((await $.command.run(run(''))).text).toContain('no package is open')
  })

  test('the turn end runs the owed check again and the next prompt carries the note', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    // No turn has ended yet, so the model is owed nothing.
    await prompt('first')
    expect(notes[0]).toEqual([])
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await prompt('second')
    expect(notes[1]?.[0]).toBe('dep-sentinel: 1 package(s) are still installed unchecked: lodash. Run the install again so the registry and OSV.dev answer, or take the package out.')
    // One note per turn: the next prompt without a turn in between carries none.
    await prompt('third')
    expect(notes[2]).toEqual([])
    // The registry answers now: the turn's end closes the finding and owes no note.
    w.down = false
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('the registry and OSV.dev answered for the packages that stayed unchecked: lodash')
    await prompt('fourth')
    expect(notes[3]).toEqual([])
  })

  // The model runs commands through other plugins, and the gate holds the model.
  test('only the person turns the mod off or changes its mode; another caller reads the status', async ($, on) => {
    const w = world(on)
    const from = async (args: string, origin: unknown) => (await $.command.run({ ...run(args), origin } as never)).text
    for (const origin of [{ kind: 'plugin', name: 'self-command' }, { kind: 'plugin', name: 'x', asUser: true }, { kind: 'sdk' }, { kind: 'scheduled-trigger' }]) {
      for (const args of ['off', ' off\n', 'mode note', 'mode\tdeny', 'mode\ndeny']) expect(await from(args, origin), args).toContain('ignored: only an off or a mode you run yourself works')
      expect(await from('', origin)).toContain('on · mode note · no package is open')
    }
    expect([...w.store.keys()]).toEqual([])
    expect(await from('mode deny', { kind: 'bridge' })).toContain('mode deny:')
    expect(await from('on', { kind: 'plugin', name: 'x' })).toContain('on:')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    // Every window shares the store: another one turned deny mode on, and this one never ran the command.
    w.store.set('mode', 'deny')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toContain('installed unchecked: lodash')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · 1 package(s) still unchecked; npm, PyPI, Go, crates.io and Packagist installs are checked')
    w.store.set('mode', 'note')
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect((await $.command.run(run(''))).text).toBe('on · mode note · 1 package(s) still unchecked; npm, PyPI, Go, crates.io and Packagist installs are checked')
  })

  test('in deny mode a commit stops while a package stayed unchecked, and runs once a later install checked it', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    expect((await $.command.run(run('mode deny'))).text).toBe('mode deny: git commit, push and merge stop while a package stayed unchecked')
    const denied = await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })
    expect(denied.deny).toBe('stopped: 1 package(s) were installed unchecked: lodash. Run the install again so the registry and OSV.dev answer, then run the command again; there is no way around this gate.')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · 1 package(s) still unchecked; npm, PyPI, Go, crates.io and Packagist installs are checked')
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' })).result).toBe('ok')
    w.down = false
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
  })

  // README item 8: whatever the late answer has to say gets its own entry. A package that answers while
  // another one stays open closes with what it found, not in silence.
  test('a package the late check closes says what it found while another one stays open', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash left-pad' })
    w.down = false
    w.downFor = 'registry.npmjs.org/left-pad'
    w.osv = OSV_BAD
    await end('t1')
    expect(w.logs.slice(1)).toEqual(['the check that was owed says: lodash@4.17.21 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; no fixed version is listed'])
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
    w.downFor = undefined
    w.osv = {}
    await end('t2')
    // The finding closes once both answered, and names both.
    expect(w.logs.at(-1)).toBe('the registry and OSV.dev answered for the packages that stayed unchecked: lodash · left-pad')
  })

  // README item 10: there is no bypass. A gate that cannot read its settings stops a guarded command in
  // deny mode instead of letting it run, and an install it cannot check runs and is named unchecked.
  test('a gate that cannot measure stops a guarded command in deny mode, and an install it cannot check runs unchecked', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.command.run(run('mode deny'))
    w.down = false
    w.storeFails = true
    const denied = await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })
    expect(denied.deny).toMatch(/^stopped: the gate could not measure the open packages \(.+\)\. Run the command again; there is no way around this gate\.$/)
    expect(w.ran).toEqual(['npm i lodash'])
    // A command the gate does not guard still runs.
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' })).result).toBe('ok')
    const r = await $.tool.call({ tool: 'Bash', command: 'npm i left-pad' })
    expect(r.result).toBe('ok')
    expect(r.context?.[0]).toBe('dep-sentinel could not check every package, so the install ran unchecked for: left-pad (no implementation for store.get). Tell the user.')
    w.storeFails = undefined
    expect((await $.command.run(run(''))).text).toContain('2 package(s) still unchecked')
  })

  test('a gate that cannot measure stops nothing in note mode or once the mod is off', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).result).toBe('ok')
    w.storeFails = undefined
    await $.command.run(run('mode deny'))
    await $.command.run(run('off'))
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).result).toBe('ok')
    // An off mod checks nothing, so an install it cannot read the settings for runs with no note.
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i left-pad' })).context).toBe(undefined)
  })

  // AGENTS.md rules 1 and 3: an off mod denies and writes nothing, also for a check that started while it was on.
  test('a mod turned off while an install runs closes no finding and says nothing', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.down = false
    const said = w.logs.length
    w.whileRuns = () => $.command.run(run('off'))
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    expect(w.logs).toHaveLength(said)
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
  })

  test('a mod turned off while a check runs stops nothing, opens nothing and says nothing', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i left-pad' })
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.whileAsked = () => $.command.run(run('off'))
    // The gate, an install a reason would stop and one that could not be checked, each with the off in between.
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).deny).toBe(undefined)
    await $.command.run(run('on'))
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })).context).toBe(undefined)
    await $.command.run(run('on'))
    w.down = false
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i no-such-package-x' })).deny).toBe(undefined)
    await $.command.run(run('on'))
    // The registry answers at the turn's end, after the off: the package stays open for the next check.
    await end('t1')
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · 1 package(s) still unchecked; npm, PyPI, Go, crates.io and Packagist installs are checked')
    // A step that fails while the mod is off is not reported either.
    w.storeFails = true
    await end('t2')
    expect(w.logs).toHaveLength(said)
  })

  // A step of the mod's own that failed lets the event go on as it would without the mod, with one line per
  // step, said again only when the step fails another way.
  test('a session start whose step fails goes on, names every failed step, and still reads the mode', async ($, on) => {
    const w = world(on)
    const start = () => $.session.start({ surface: null, isInteractive: true, cwd: '/Users/u' })
    w.registerFails = true
    w.store.set('mode', 'deny')
    await start()
    expect(w.logs).toEqual(['the session start step failed, no implementation for command.register'])
    // The mode was read although the command was not registered: the gate's copy says deny.
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.storeFails = true
    expect((await $.tool.call({ tool: 'Bash', command: 'git push' })).deny).toMatch(/^stopped: the gate could not measure the open packages/)
    await start()
    expect(w.logs.at(-1)).toBe('the session start step failed, no implementation for command.register; no implementation for store.get')
  })

  // AGENTS.md rules 2 and 8: the line of a failed step goes to the sidebar while it takes it, once per step.
  withSidebar('an open sidebar takes the line of a failed step once, in yellow, and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [], cleared: [], kinds: [] }
    seatSidebar(on, bar)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.storeFails = true
    await end('t1')
    await end('t2')
    expect(bar.sections.slice(1)).toEqual([{ key: 'failed', title: 'a step failed', lines: ['the turn end step failed, no implementation for store.get'] }])
    expect(bar.kinds?.at(-1)).toBe('warn')
    expect(w.logs).toEqual([])
  })

  test('a turn end whose step fails keeps its answer and says so once', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.storeFails = true
    expect((await end('t1')).text).toBe('done')
    await end('t2')
    expect(w.logs.slice(1)).toEqual(['the turn end step failed, no implementation for store.get'])
  })

  // A note is owed to the mod as it stands at the prompt: one turned off since the turn ended owes nothing.
  test('a note owed at the turn end is not sent once another window turned the mod off', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.store.set('enabled', false)
    await prompt('off')
    // Turned on again, the mod still owes nothing until a turn ends.
    w.store.set('enabled', true)
    await prompt('on')
    expect(notes).toEqual([[], []])
  })

  test('a turn end that cannot read the store still owes the note of an open package', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.storeFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = undefined
    await prompt('next')
    await prompt('again')
    expect(notes).toEqual([['dep-sentinel: 1 package(s) are still installed unchecked: lodash. Run the install again so the registry and OSV.dev answer, or take the package out.'], []])
  })

  test('a turn that ends while the mod is off owes nothing, also once it is on again', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.command.run(run('off'))
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    await $.command.run(run('on'))
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[]])
  })

  // A prompt step that cannot read the settings lets the prompt go on, and the note stays owed.
  test('a prompt whose step fails goes on without the note and leaves it owed for the next prompt', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = true
    await prompt('locked')
    expect(notes).toEqual([[]])
    expect(w.logs.slice(1)).toEqual(['the prompt step failed, no implementation for store.get'])
    w.storeFails = undefined
    await prompt('free')
    expect(notes[1]?.[0]).toBe('dep-sentinel: 1 package(s) are still installed unchecked: lodash. Run the install again so the registry and OSV.dev answer, or take the package out.')
  })

  // A failure beneath the mod is the caller's to see; the mod adds no line of its own to it.
  test('a session start, a turn end or a prompt that fails beneath the mod reaches the caller as it came, with no line', async ($, on) => {
    const w = world(on)
    let beneath = false
    on('turn.complete', (_, e) => {
      if (beneath) throw new Error('the turn end failed beneath')
      return { text: e.answer ?? '' }
    })
    on('prompt.submit', (_, e) => {
      if (beneath) throw new Error('the prompt failed beneath')
      return { text: e.text }
    })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    const said = w.logs.length
    beneath = true
    w.startFails = true
    await expect($.session.start({ surface: null, isInteractive: true, cwd: '/Users/u' })).rejects.toThrow(/^no implementation for session\.start/)
    await expect($.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })).rejects.toThrow(/^no implementation for turn\.complete/)
    await expect($.prompt.submit({ text: 'x', origin: { kind: 'composer' }, wait: false })).rejects.toThrow(/^no implementation for prompt\.submit/)
    expect(w.logs).toHaveLength(said)
  })

  // The note is owed until a prompt carries it to the model; one that failed beneath never got there.
  test('a prompt that fails beneath the mod leaves the note owed, so the next prompt carries it, and only that one', async ($, on) => {
    const w = world(on)
    let beneath = false
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      if (beneath) throw new Error('the prompt failed beneath')
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    beneath = true
    await expect(prompt('lost')).rejects.toThrow(/^no implementation for prompt\.submit/)
    beneath = false
    await prompt('again')
    expect(notes).toEqual([['dep-sentinel: 1 package(s) are still installed unchecked: lodash. Run the install again so the registry and OSV.dev answer, or take the package out.']])
    await prompt('after')
    expect(notes.at(-1)).toEqual([])
  })

  // The model installed the package, so it must read what the late check found: until now only the person did.
  // plan-split drops a prompt, and one it dropped never reached the model.
  test('the next prompt that reaches the model tells it once what a late check found, and none does once the mod is off', async ($, on) => {
    const w = world(on)
    let isDropped = true
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return isDropped ? { drop: 'stopped by another mod' } : { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    const lateCheck = async (turnId: string) => {
      w.down = true
      await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
      w.down = false
      await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    }
    w.osv = OSV_BAD
    await lateCheck('t1')
    await prompt('dropped')
    isDropped = false
    await prompt('through')
    await prompt('after')
    const found = 'lodash@4.17.21 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9'
    expect(notes[1]).toHaveLength(1)
    expect(notes[1]?.[0]).toContain(found)
    expect(notes[2]).toEqual([])
    await lateCheck('t2')
    w.store.set('enabled', false)
    await prompt('off')
    w.store.set('enabled', true)
    await prompt('on')
    expect(notes.slice(3)).toEqual([[], []])
  })

  test('a prompt dropped beneath the mod leaves the note of an open package owed', async ($, on) => {
    const w = world(on)
    let isDropped = true
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return isDropped ? { drop: 'stopped by another mod' } : { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await prompt('dropped')
    isDropped = false
    await prompt('through')
    expect(notes[1]?.[0]).toContain('1 package(s) are still installed unchecked: lodash')
  })

  // The gate let the command through, so a failure beneath it is the command's own, not a gate that could not measure.
  test('a command the gate let through that fails beneath the mod reaches the caller as it came, in deny mode with a package open', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.bashFails = true
    await expect($.tool.call({ tool: 'Bash', command: 'ls' })).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toHaveLength(said)
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
  })

  // A package that closed, opened again with a later unchecked install and closed again is one package of
  // the finding, so the closing line names it once.
  test('a package that closes twice is named once when the finding closes', async ($, on) => {
    const w = world(on)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash left-pad' })
    w.down = false
    w.downFor = 'registry.npmjs.org/left-pad'
    await end('t1')
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.down = false
    w.downFor = undefined
    await end('t2')
    expect(w.logs.at(-1)).toBe('the registry and OSV.dev answered for the packages that stayed unchecked: lodash · left-pad')
  })

  // A subagent installs while the main loop works: the answer for the older version says nothing about the newer install.
  test('a package another install leaves unchecked while an owed check runs stays open', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    await $.command.run(run('mode deny'))
    w.down = false
    w.whileAsked = async () => {
      w.whileAsked = undefined
      w.down = true
      await $.tool.call({ tool: 'Bash', command: 'npm i lodash@4.17.15' })
      w.down = false
    }
    expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).deny).toContain('installed unchecked: lodash')
  })

  test('a package another install leaves unchecked while an install is checked stays open', async ($, on) => {
    const w = world(on)
    w.whileAsked = async () => {
      w.whileAsked = undefined
      w.down = true
      await $.tool.call({ tool: 'Bash', command: 'npm i lodash@4.17.15' })
      w.down = false
    }
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    expect(w.logs.filter(line => line.includes('a later install checked'))).toEqual([])
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
  })

  // README item 8: a later install of the package closes the finding. One the mod stopped replaced nothing.
  test('an install the mod stops leaves the package an earlier install brought unchecked open', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.down = false
    w.osv = OSV_BAD
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i lodash@4.17.15' })).deny).toContain('lodash@4.17.15')
    expect(w.logs.filter(line => line.includes('a later install checked'))).toEqual([])
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
  })

  test('an install stopped beneath the mod, or one whose command failed, closes no finding', async ($, on) => {
    const w = world(on)
    w.down = true
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    w.down = false
    w.bashAnswer = { deny: 'stopped by another mod' }
    expect((await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })).deny).toBe('stopped by another mod')
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
    w.bashAnswer = { isError: true, result: 'exit code 1' }
    await $.tool.call({ tool: 'Bash', command: 'npm i lodash' })
    expect((await $.command.run(run(''))).text).toContain('1 package(s) still unchecked')
  })

  test('only the word mode is the mode command, and the store keeps what it held', async ($, on) => {
    const w = world(on)
    expect((await $.command.run(run('modedeny'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect((await $.command.run(run('mode deny now'))).text).toBe('mode expects note or deny')
    expect(w.store.has('mode')).toBe(false)
  })
})
