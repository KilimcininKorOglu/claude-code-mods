import { describe, expect, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { sectionKey, verdict } from '../hooks/locale'
import { keyLines } from '../hooks/keys'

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

type Bar = { open: boolean; sections: { key: string; title: string; lines: string[] }[]; cleared: string[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; title: string; lines: { text: string }[] }
    if (bar.open) bar.sections.push({ key: s.key, title: s.title, lines: s.lines.map(l => l.text) })
    return { value: bar.open }
  })
  on('sidebar.clear', (_, e) => {
    const c = e as unknown as { key: string }
    bar.cleared.push(c.key)
    bar.sections = bar.sections.filter(s => s.key !== c.key)
    return { value: undefined }
  })
}

const ROOT = '/Users/u/app'

const run = (args: string): CommandRunInput => ({
  command: 'i18n-watch', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/**
 * Files by absolute path; `logs` the logged lines, `top` the repository git answers for a directory inside it,
 * `cwd` the shell's directory, which a Bash `cd` moves, `root` the directory the session started in, `topFails`
 * makes the root lookup not run at all, `store` the store every window shares, which a test writes as another
 * window; `storeFails` makes it unreadable, as when another window holds its file; `registerFails` makes the
 * command table refuse the mod's command; `startFails` makes the session start beneath the mod fail,
 * `bashFails` a Bash command. `index` is what `git diff --cached` answers, a file none of the
 * tests open a finding in, and `git` records every git argv the mod ran, so a test proves the index unread.
 */
type World = {
  files: Map<string, string>
  reads: number
  logs: string[]
  index: string[]
  git: string[]
  top: string
  topFails?: true
  cwd: string
  root?: string
  store: Map<string, unknown>
  storeFails?: true
  registerFails?: true
  startFails?: true
  bashFails?: true
  big?: Set<string>
}

function isDirPath(w: World, path: string): boolean {
  return [...w.files.keys()].some(f => f.startsWith(`${path}/`))
}

/** `git rev-parse --show-toplevel` as git answers it in `dir`: the repository holding it, else exit 128. */
function topAnswer(w: World, dir: string) {
  return `${dir}/`.startsWith(`${w.top}/`)
    ? { exitCode: 0, stdout: `${w.top}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
    : { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository', isStdoutTruncated: false, isStderrTruncated: false }
}

function world(on: On, files: Record<string, string>): World {
  const w: World = { files: new Map(Object.entries(files).map(([p, t]) => [`${ROOT}/${p}`, t])), reads: 0, logs: [], index: ['README.md'], git: [], top: ROOT, cwd: ROOT, store: new Map() }
  on('store.get', (_, e) => {
    if (w.storeFails === true) throw new Error('the store file is locked')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => {
    if (w.startFails === true) throw new Error('the session start failed beneath')
    return { cwd: e.cwd }
  })
  on('session.root', () => ({ value: w.root ?? w.cwd }))
  // The shell's directory, which a Bash `cd` moves; the mod must not take its roots from it.
  on('session.cwd', () => ({ value: w.cwd }))
  on('command.register', (_, e) => {
    if (w.registerFails === true) throw new Error('the command table is locked')
    return { value: { command: e.name } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('fs.exists', (_, e) => ({ value: w.files.has(e.path) || isDirPath(w, e.path) }))
  on('fs.stat', (_, e) => ({ value: { kind: isDirPath(w, e.path) ? 'dir' as const : 'file' as const, size: 0, mtimeMs: 0, isLink: false } }))
  on('fs.list', (_, e) => {
    const dir = e.path ?? ROOT
    const names = new Set([...w.files.keys()].filter(f => f.startsWith(`${dir}/`)).map(f => f.slice(dir.length + 1).split('/')[0] ?? ''))
    return { value: [...names].sort().map(name => ({ name, kind: isDirPath(w, `${dir}/${name}`) ? 'dir' as const : 'file' as const, size: w.big?.has(name) === true ? 3_000_000 : 10, mtimeMs: 1, isLink: false })) }
  })
  on('fs.read', (_, e) => {
    w.reads++
    const text = w.files.get(e.path)
    if (text === undefined) throw new Error('ENOENT')
    return { value: text } as never
  })
  // The mod runs git only to find the repository. The index answers too, so a gate that read it would act on
  // the answer, and `w.git` shows whether it asked.
  on('process.run', (_, e) => {
    const { argv, init } = e as unknown as { argv: string[]; init?: { cwd?: string } }
    w.git.push(argv.join(' '))
    if (argv.includes('--cached')) return { value: { exitCode: 0, stdout: w.index.map(p => `${p}\0`).join(''), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    if (!argv.includes('--show-toplevel')) throw new Error(`unexpected git call: ${argv.join(' ')}`)
    if (w.topFails === true) throw new Error('git did not run')
    return { value: topAnswer(w, init?.cwd ?? w.cwd) }
  })
  on('tool.call', { tool: 'Bash' }, () => {
    if (w.bashFails === true) throw new Error('the command failed beneath')
    return { result: 'ok' }
  })
  on('tool.call', { tool: 'Edit' }, () => ({ result: 'ok' }))
  on('tool.call', { tool: 'Write' }, () => ({ result: 'ok' }))
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
}

/**
 * An Edit as the engine applies it: the world's file becomes `text` (the whole file after the edit), and
 * the tool is called with the fragment the model wrote, so the mod reads the file it will measure.
 */
function edit(w: World, $: Engine, file: string, before: string, after: string, text = after): Promise<{ context?: string[]; deny?: string }> {
  w.files.set(`${ROOT}/${file}`, text)
  return $.tool.call({ tool: 'Edit', file_path: `${ROOT}/${file}`, old_string: before, new_string: after } as never) as never
}

const LOCALES = {
  'locales/en.json': '{"checkout":{"total":"Total","vat":"VAT"}}',
  'locales/tr.json': '{"checkout":{"total":"Toplam"}}',
  'locales/de.json': '{"checkout":{}}',
}

const bash = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command } as never)

describe('i18n-watch', () => {
  test('the pure measures: the line of a key and what a claim reads as', () => {
    expect(keyLines("t('a')\n\nt('b')")).toEqual({ a: 1, b: 3 })
    const catalog = new Map([['en', new Set(['a'])]])
    // The code dropped `b`, `a` is in every locale, so nothing is missing and the finding closes.
    expect(verdict(catalog, ['a', 'b'], new Set(['a']))).toEqual({ missing: [], gone: ['b'], added: ['a'], cleared: [] })
    // A file that could not be read drops no key.
    expect(verdict(catalog, ['b'], undefined).missing).toEqual([{ key: 'b', langs: 'all' }])
  })

  test('an edit that calls keys some locales lack gets the note, and the person sees one line', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    const r = await edit(w, $, 'src/Cart.vue', "{{ $t('checkout.title') }}", "{{ $t('checkout.title') }} {{ $t('checkout.total') }} {{ $t('checkout.vat') }} {{ $t('checkout.fee') }}")
    expect(r.context).toEqual([
      'i18n-watch: this edit uses translation keys the locale files lack: checkout.total:1 (missing in de) · checkout.vat:1 (missing in de, tr) · checkout.fee:1 (missing in every locale). Add them to each locale file.',
    ])
    expect(w.logs).toEqual([
      'keys src/Cart.vue uses that the locale files lack: checkout.total:1 (missing in de) · checkout.vat:1 (missing in de, tr) · checkout.fee:1 (missing in every locale)',
    ])
  })

  test('a path is shown against the git repository, and the locale files are still read under the session directory', async ($, on) => {
    const w = world(on, LOCALES)
    w.top = '/Users/u'
    await started($)
    await edit(w, $, 'src/Cart.vue', "{{ $t('checkout.title') }}", "{{ $t('checkout.vat') }}")
    expect(w.logs).toEqual(['keys app/src/Cart.vue uses that the locale files lack: checkout.vat:1 (missing in de, tr)'])
  })

  test('a reload after a cd reads the locales and shows paths against the directory the session started in', async ($, on) => {
    const w = world(on, LOCALES)
    const nested = `${ROOT}/vendor/lib`
    w.root = ROOT
    w.cwd = nested
    // A reload runs the session start again at the shell's directory: once a nested repository, once a
    // folder outside any.
    for (const [top, name] of [[nested, 'A'], ['/Users/other', 'B']] as const) {
      w.top = top
      await $.session.start({ surface: null, isInteractive: true, cwd: nested })
      await $.turn.start({ text: 'go', turnId: `t-${name}` } as never)
      await edit(w, $, `src/${name}.vue`, "{{ $t('checkout.title') }}", "{{ $t('checkout.vat') }}")
      expect(w.logs.at(-1), top).toBe(`keys src/${name}.vue uses that the locale files lack: checkout.vat:1 (missing in de, tr)`)
    }
    // Once more where git does not run at all.
    w.topFails = true
    await $.session.start({ surface: null, isInteractive: true, cwd: nested })
    await $.turn.start({ text: 'go', turnId: 't-C' } as never)
    await edit(w, $, 'src/C.vue', "{{ $t('checkout.title') }}", "{{ $t('checkout.vat') }}")
    expect(w.logs.at(-1), 'no git').toBe('keys src/C.vue uses that the locale files lack: checkout.vat:1 (missing in de, tr)')
  })

  // rule 8: a git that cannot name the repository is reported, so the person knows paths fall back to the
  // session directory, instead of the failure being swallowed in silence.
  test('a git that cannot name the repository is reported while the mod is on', async ($, on) => {
    const w = world(on, LOCALES)
    w.topFails = true
    await started($)
    expect(w.logs.some(l => l.startsWith(`git did not run, so files are shown against ${ROOT}:`))).toBe(true)
  })

  // rule 1: a mod that is off writes nothing, not even the git fallback line.
  test('a git that cannot name the repository is silent while the mod is off', async ($, on) => {
    const w = world(on, LOCALES)
    w.store.set('enabled', false)
    w.topFails = true
    await started($)
    expect(w.logs).toEqual([])
  })

  // A locale file too big to read is not silently dropped; it is named unread, so a key defined only in it is
  // not taken as missing without the person being told the file could not be read.
  test('a locale file too big to read is named unread, not silently dropped', async ($, on) => {
    const w = world(on, { ...LOCALES, 'locales/big.json': '{}' })
    w.big = new Set(['big.json'])
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    expect(w.logs.some(l => l.includes('locales/big.json') && l.includes('larger than'))).toBe(true)
  })

  // An empty catalog (every locale directory gone) cannot prove a key present, so an open finding must not
  // close green as though the locales gained the keys; it stays open until a locale is read again.
  withSidebar('an open finding is not closed green when the locale directory is gone', async ($, on) => {
    const w = world(on, LOCALES)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    const open = (): boolean => bar.sections.some(s => s.key === sectionKey('src/Cart.vue') && s.title === 'missing translation keys')
    expect(open()).toBe(true)
    // The locale directory disappears; a new turn drops the cached catalog, so the next measure reloads empty.
    for (const k of [...w.files.keys()]) if (k.includes('/locales/')) w.files.delete(k)
    await $.turn.start({ text: 'go', turnId: 't2' } as never)
    // An edit to another file re-measures the open finding against the now-empty catalog.
    await edit(w, $, 'src/Other.vue', '', 'nothing here')
    expect(open()).toBe(true)
  })

  test('an edit before any session start reads the locales under the directory the session started in', async ($, on) => {
    const w = world(on, LOCALES)
    w.root = ROOT
    w.cwd = `${ROOT}/vendor/lib`
    await $.turn.start({ text: 'go', turnId: 't1' } as never)
    await edit(w, $, 'src/Cart.vue', "{{ $t('checkout.title') }}", "{{ $t('checkout.vat') }}")
    expect(w.logs).toEqual(['keys src/Cart.vue uses that the locale files lack: checkout.vat:1 (missing in de, tr)'])
  })

  withSidebar('a key the next edit deletes closes the finding, and the commit runs', async ($, on) => {
    const w = world(on, LOCALES)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    await $.command.run(run('mode deny'))
    expect((await bash($, 'git commit -m x')).deny).toContain('index.php (Unauthorized Access:1)')
    // The same turn takes the string out again: the text is gone and the call moved to another file.
    await edit(w, $, 'index.php', "__('Unauthorized Access')", 'modalUnauthorized()', 'modalUnauthorized()')
    expect(bar.cleared).toEqual(['index.php'])
    expect(bar.sections.at(-1)).toEqual({ key: 'index.php', title: 'translation keys gone', lines: ['index.php', 'Unauthorized Access (no longer used)'] })
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · no file is open')
  })

  test('a key the edit replaced leaves no claim behind', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'index.php', '', "__('You are not authorized to open this.')")
    await edit(w, $, 'index.php', "__('You are not authorized to open this.')", "__('You are not authorized to access this page.')")
    await $.command.run(run('mode deny'))
    const denied = await bash($, 'git commit -m x')
    expect(denied.deny).toContain('index.php (You are not authorized to access this page.:1)')
    expect(denied.deny).not.toContain('to open this.')
  })

  test('a file the code deleted closes its finding', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    w.files.delete(`${ROOT}/index.php`)
    await $.command.run(run('mode deny'))
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('index.php no longer uses: Unauthorized Access')
  })

  // README item 9: there is no bypass. Which files a commit holds is read from a command the shell runs
  // (`git add x && git commit`), so the gate does not read the index and every commit stops alike.
  test('every commit, push and merge stops while a finding stands, also one that only asks git', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    await $.command.run(run('mode deny'))
    for (const command of [
      'git commit -m docs', 'git add index.php && git commit -m x', 'git commit -am wip', 'git push', 'git merge main',
      'git commit --dry-run', 'git push --help', 'bash -c "git push"', 'g"i"t push',
    ]) {
      expect((await bash($, command)).deny, command).toContain('index.php (Unauthorized Access:1)')
    }
    // The index holds only README.md, and the gate never asked git for it.
    expect(w.git.filter(c => c.includes('--cached'))).toEqual([])
  })

  test('a gate that cannot read its settings stops a guarded command in deny mode and nothing in note mode', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    w.storeFails = true
    // The last mode read is note: the push runs.
    expect((await bash($, 'git push')).result).toBe('ok')
    w.storeFails = undefined
    await $.command.run(run('mode deny'))
    w.storeFails = true
    const denied = await bash($, 'git push')
    expect(denied.deny).toMatch(/^stopped: the gate could not measure the files that lack translation keys \(.+\)\. Run the command again; there is no way around this gate\.$/)
    expect((await bash($, 'git status')).result).toBe('ok')
  })

  test("the turn's end owes the model a note, and the next prompt carries it once", async ($, on) => {
    const w = world(on, LOCALES)
    const contexts: (readonly string[] | undefined)[] = []
    on('prompt.submit', (_, e) => { contexts.push(e.context); return { text: e.text } })
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const ends = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 10, isAborted: false, turnId, reason: 'answer' } as never)
    const asks = () => $.prompt.submit({ text: 'carry on', origin: { kind: 'composer' }, wait: false } as never)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    await ends('t1')
    await asks()
    expect(contexts.at(-1)).toEqual([
      'i18n-watch: 1 file(s) still use translation keys the locale files lack: index.php (Unauthorized Access:1). Add the keys to every locale file, or take the calls out.',
    ])
    // The note is owed once per turn, not at every prompt.
    await asks()
    expect(contexts.at(-1)).toBe(undefined)
    // A turn that closed the finding owes nothing.
    await edit(w, $, 'index.php', "__('Unauthorized Access')", 'modalUnauthorized()', 'modalUnauthorized()')
    await ends('t2')
    await asks()
    expect(contexts.at(-1)).toBe(undefined)
  })

  withSidebar('an open sidebar takes the keys and the transcript stays clean', async ($, on) => {
    const w = world(on, LOCALES)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    expect(bar.sections).toEqual([{ key: sectionKey('src/Cart.vue'), title: 'missing translation keys', lines: ['src/Cart.vue', 'checkout.fee:1 (missing in every locale)'] }])
    expect(w.logs).toEqual([])
  })

  // `src/Cart.vue` and the root file `src-Cart.vue` both sanitize to `src-Cart.vue`: a bare key would give them
  // one section, and closing one would clear the other's open finding from the pane.
  withSidebar('two files that sanitize to one key keep separate sections, and closing one leaves the other', async ($, on) => {
    const w = world(on, LOCALES)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    await edit(w, $, 'src-Cart.vue', '', "{{ $t('checkout.fee') }}")
    expect(new Set(bar.sections.map(s => s.key)).size).toBe(2)
    // Close the subdirectory file; the root file's finding is still open and must stay in the pane.
    await edit(w, $, 'src/Cart.vue', "{{ $t('checkout.fee') }}", '<p />', '<p />')
    expect(bar.cleared).toEqual([sectionKey('src/Cart.vue')])
    expect(bar.sections.some(s => s.title === 'missing translation keys')).toBe(true)
  })

  withSidebar('a locale edit that adds every missing key clears the entry and writes a new one', async ($, on) => {
    const w = world(on, LOCALES)
    const bar: Bar = { open: true, sections: [], cleared: [] }
    seatSidebar(on, bar)
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    for (const lang of ['en', 'tr', 'de']) w.files.set(`${ROOT}/locales/${lang}.json`, '{"checkout":{"fee":"Fee"}}')
    await edit(w, $, 'locales/de.json', '{}', '{"checkout":{"fee":"Fee"}}')
    expect(bar.cleared).toEqual([sectionKey('src/Cart.vue')])
    expect(bar.sections.at(-1)).toEqual({
      key: sectionKey('src/Cart.vue'),
      title: 'translation keys added',
      lines: ['src/Cart.vue', 'checkout.fee'],
    })
    expect(w.logs).toEqual([])
  })

  test('a finding stays open until the last missing key is added, then the person reads one line', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }} {{ $t('checkout.vat') }}")
    w.files.set(`${ROOT}/locales/de.json`, '{"checkout":{"vat":"MwSt"}}')
    await edit(w, $, 'locales/de.json', '{}', '{"checkout":{"vat":"MwSt"}}')
    expect(w.logs).toHaveLength(1)
    w.files.set(`${ROOT}/locales/de.json`, '{"checkout":{"vat":"MwSt","fee":"Gebühr"}}')
    w.files.set(`${ROOT}/locales/tr.json`, '{"checkout":{"total":"Toplam","vat":"KDV","fee":"Ücret"}}')
    const en = '{"checkout":{"total":"Total","vat":"VAT","fee":"Fee"}}'
    await edit(w, $, 'locales/en.json', '{}', '"fee":"Fee"', en)
    expect(w.logs[1]).toBe('every locale now has the keys src/Cart.vue lacked: checkout.fee · checkout.vat')
  })

  test('reads Laravel, YAML and gettext trees, and Write checks the whole file', async ($, on) => {
    const w = world(on, {
      'resources/lang/en/messages.php': "<?php\nreturn [\n    'hi' => 'Hi',\n];\n",
      'resources/lang/tr/messages.php': '<?php\nreturn [\n];\n',
      'config/locales/en.yml': 'en:\n  shop:\n    buy: Buy\n',
      'config/locales/tr.yml': 'tr:\n  shop:\n    buy: Al\n',
      'locale/tr/LC_MESSAGES/django.po': 'msgid "Hello"\nmsgstr "Merhaba"\n',
    })
    await started($)
    const content = "<?php echo __('messages.hi'); echo t('shop.buy'); echo _('Hello');"
    w.files.set(`${ROOT}/app/x.php`, content)
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/app/x.php`, content } as never)
    expect(r.context?.[0]).toBe(
      'i18n-watch: this edit uses translation keys the locale files lack: messages.hi:1 (missing in tr) · Hello:1 (missing in en). Add them to each locale file.',
    )
  })

  test('no note without new keys, without locale files, for a non-source file, or when off', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    expect((await edit(w, $, 'src/a.ts', "t('checkout.total')", "t('checkout.total') // x")).context).toBe(undefined)
    expect((await edit(w, $, 'README.md', '', "t('checkout.fee')")).context).toBe(undefined)
    expect(w.reads).toBe(0)
    expect((await $.command.run(run('off'))).text).toBe('off: edits are not checked')
    expect((await edit(w, $, 'src/a.ts', '', "t('checkout.fee')")).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no file is open')
  })

  test('in deny mode a commit stops while a key is missing, and runs once every locale has it', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    expect((await $.command.run(run('mode deny'))).text).toBe('mode deny: git commit, push and merge stop while a file lacks translation keys')
    const denied = await bash($, 'git commit -m x')
    expect(denied.deny).toContain('stopped: 1 file(s) use translation keys the locale files lack: src/Cart.vue (checkout.fee:1)')
    expect(denied.result).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · 1 file(s) still lack keys')
    expect((await bash($, 'git status')).result).toBe('ok')
    // The keys are in every locale now: the gate reads them again and the push runs.
    for (const lang of ['en', 'tr', 'de']) w.files.set(`${ROOT}/locales/${lang}.json`, '{"checkout":{"fee":"Fee"}}')
    expect((await bash($, 'git push')).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('every locale now has the keys src/Cart.vue lacked: checkout.fee')
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
  })

  // A limit-skipped locale file (one over the size limit) makes the scan partial but is not a read failure,
  // so it must not hold a finding open: once the key is in every readable locale the finding closes and the
  // deny gate opens, even though the big file is still unread.
  test('a limit-skipped locale file does not hold a finding open or keep the gate shut', async ($, on) => {
    const w = world(on, { ...LOCALES, 'locales/big.json': '{}' })
    w.big = new Set(['big.json'])
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    await $.command.run(run('mode deny'))
    // checkout.fee is genuinely missing from the readable locales, so the gate is shut though a file was skipped.
    expect((await bash($, 'git commit -m x')).deny).toContain('src/Cart.vue (checkout.fee:1)')
    // The person adds the key to every readable locale; the skipped big file still cannot be read.
    for (const lang of ['en', 'tr', 'de']) w.files.set(`${ROOT}/locales/${lang}.json`, '{"checkout":{"fee":"Fee"}}')
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('every locale now has the keys src/Cart.vue lacked: checkout.fee')
  })

  // A key defined only in a file a scan limit skipped must not be read missing for that file's language: the
  // mod cannot prove the language lacks it. A fully read language that truly lacks it is still named, and the
  // finding never falsely closes as "every locale now has the keys".
  test('a key only in a skipped file is not read missing for its language, but a read one still is', async ($, on) => {
    const w = world(on, {
      'locales/en/common.json': '{"greeting":"Hi"}',
      'locales/en/checkout.json': '{"fee":"Fee"}',
      'locales/tr/strings.json': '{"greeting":"Merhaba"}',
    })
    w.big = new Set(['checkout.json'])
    await started($)
    // en has a skipped file, so checkout.fee is not read missing for en; tr is fully read and genuinely lacks it.
    const r = await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    expect(r.context).toEqual(['i18n-watch: this edit uses translation keys the locale files lack: checkout.fee:1 (missing in tr). Add them to each locale file.'])
    await $.command.run(run('mode deny'))
    // tr is fully read and genuinely lacks the key (the note above named only tr), so the gate shuts on the file.
    expect((await bash($, 'git commit -m x')).deny).toContain('src/Cart.vue (checkout.fee:1)')
    // The person adds the key to the fully read language. en's skipped file stays unread, so the mod cannot prove
    // every locale has the key: the finding closes as `cleared`, never as a false "every locale now has the keys".
    w.files.set(`${ROOT}/locales/tr/strings.json`, '{"greeting":"Merhaba","checkout":{"fee":"Ucret"}}')
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('src/Cart.vue keys no longer reported missing, a scan limit left some locales unchecked: checkout.fee')
  })

  // An excluded language whose only file was skipped is absent from the catalog, so the remaining languages must
  // read by name, never "every locale": that would claim the unread language lacks the key, which cannot be known.
  test('a flat excluded language absent from the catalog never lets the note read every locale', async ($, on) => {
    const w = world(on, { 'locales/en.json': '{}', 'locales/tr.json': '{}', 'locales/de.json': '{}' })
    w.big = new Set(['en.json'])
    await started($)
    const r = await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    expect(r.context).toEqual(['i18n-watch: this edit uses translation keys the locale files lack: checkout.fee:1 (missing in de, tr). Add them to each locale file.'])
    await $.command.run(run('mode deny'))
    expect((await bash($, 'git commit -m x')).deny).toContain('src/Cart.vue (checkout.fee:1)')
    // Both read languages gain the key, but en's only file stays skipped and absent from the catalog, so the close
    // reads `cleared`, never "every locale now has the keys", which would claim the unread en has it too.
    w.files.set(`${ROOT}/locales/tr.json`, '{"checkout":{"fee":"Ucret"}}')
    w.files.set(`${ROOT}/locales/de.json`, '{"checkout":{"fee":"Gebuhr"}}')
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('src/Cart.vue keys no longer reported missing, a scan limit left some locales unchecked: checkout.fee')
  })

  // The read count bounds reading, not listing: the walk keeps going past 200 files so a language with a file
  // past the count is left out of the missing check like one with an over-size file, and a fully read language
  // that lacks the key is still named. Otherwise a 300-file repo would get no finding at all.
  test('a key only in a file past the read count is not read missing for its language, but a read one still is', async ($, on) => {
    const files: Record<string, string> = { 'locales/tr/strings.json': '{"greeting":"Merhaba"}' }
    for (let i = 0; i < 205; i++) files[`locales/zz/n${String(i).padStart(3, '0')}.json`] = '{"greeting":"Hallo"}'
    // Sorts after every n*.json, so it is among the files past the read count and never read.
    files['locales/zz/zzz-last.json'] = '{"checkout":{"fee":"Gebuhr"}}'
    const w = world(on, files)
    await started($)
    const r = await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    expect(r.context).toEqual(['i18n-watch: this edit uses translation keys the locale files lack: checkout.fee:1 (missing in tr). Add them to each locale file.'])
  })

  // A directory at the depth limit names no language, so the scan cannot say which language its files belong to.
  // Every language is then left out of the missing check, the strongest exclusion, so the mod reports nothing.
  test('a directory at the depth limit with no language segment leaves every language out, so nothing is reported', async ($, on) => {
    const w = world(on, {
      'locales/en.json': '{"greeting":"Hi"}',
      'locales/tr.json': '{"greeting":"Merhaba"}',
      'locales/shared/web/pages/deep/x.json': '{}',
    })
    await started($)
    const r = await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    // No language could be attributed to the skipped directory, so no locale is proven to lack the key: no note.
    expect(r.context).toBe(undefined)
    await $.command.run(run('mode deny'))
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")
    // Every window shares the store: another one turned deny mode on, and this one never ran the command.
    w.store.set('mode', 'deny')
    expect((await bash($, 'git push')).deny).toContain('src/Cart.vue (checkout.fee:1)')
    w.store.set('enabled', false)
    expect((await bash($, 'git push')).result).toBe('ok')
    expect((await edit(w, $, 'src/Other.vue', '', "{{ $t('checkout.tax') }}")).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · 1 file(s) still lack keys')
  })

  // README item 7: a file that is there and cannot be read keeps its finding, because an unread file proves
  // nothing; the code that stopped calling a key still closes it.
  test('a locale file that cannot be parsed keeps the finding open, and the gate stays shut', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.total') }}")
    expect(w.logs.at(-1)).toBe('keys src/Cart.vue uses that the locale files lack: checkout.total:1 (missing in de)')
    await $.command.run(run('mode deny'))
    // The only locale that lacked the key breaks: the others have it, which proves nothing about de.
    w.files.set(`${ROOT}/locales/de.json`, '{')
    const denied = (await bash($, 'git commit -m x')).deny
    expect(denied).toContain('src/Cart.vue (checkout.total:1)')
    // The way out is to repair the file, so the deny names it.
    expect(denied).toContain('locales/de.json')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · 1 file(s) still lack keys')
    // The code stops calling the key, which the code itself proves, so the finding closes.
    await edit(w, $, 'src/Cart.vue', "{{ $t('checkout.total') }}", '<p />')
    expect(w.logs.at(-1)).toBe('src/Cart.vue no longer uses: checkout.total')
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
  })

  // README item 7: only a key the finding named can close it; a key the same edit brought in, which no
  // readable locale lacks, neither holds the finding open nor reads as one the file lacked.
  test('an edit that swaps a held key for one the read locales have closes the finding while a locale is unread', async ($, on) => {
    const w = world(on, { ...LOCALES, 'locales/tr.json': '{"checkout":{"total":"Toplam","vat":"KDV"}}' })
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.total') }}")
    await $.command.run(run('mode deny'))
    w.files.set(`${ROOT}/locales/de.json`, '{')
    // A new turn drops the catalog, so the broken file is what the next edit reads.
    await $.turn.start({ text: 'again', turnId: 't2' } as never)
    await edit(w, $, 'src/Cart.vue', "{{ $t('checkout.total') }}", "{{ $t('checkout.vat') }}")
    expect(w.logs.at(-1)).toBe('src/Cart.vue no longer uses: checkout.total')
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · no file is open')
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
  })

  test('an edit that swaps a held key for one every locale has names only the key it took out', async ($, on) => {
    const w = world(on, { ...LOCALES, 'locales/tr.json': '{"checkout":{"total":"Toplam","vat":"KDV"}}', 'locales/de.json': '{"checkout":{"vat":"MwSt"}}' })
    await started($)
    await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.total') }}")
    await edit(w, $, 'src/Cart.vue', "{{ $t('checkout.total') }}", "{{ $t('checkout.vat') }}")
    expect(w.logs.at(-1)).toBe('src/Cart.vue no longer uses: checkout.total')
  })

  test('a broken locale file is skipped and logged once', async ($, on) => {
    const w = world(on, { ...LOCALES, 'locales/fr.json': '{' })
    await started($)
    expect((await edit(w, $, 'src/a.ts', '', "t('checkout.total')")).context?.[0]).toContain('checkout.total:1 (missing in de)')
    await $.turn.start({ text: 'again', turnId: 't2' } as never)
    await edit(w, $, 'src/a.ts', "t('checkout.total')", "t('checkout.total') t('checkout.vat')", "t('checkout.total') t('checkout.vat')")
    const read = w.logs.filter(l => l.startsWith('some locale files were not read'))
    expect(read).toHaveLength(1)
    expect(read[0]).toMatch(/^some locale files were not read: locales\/fr\.json: /)
  })

  test('a project without locale directories gets nothing', async ($, on) => {
    const w = world(on, { 'src/a.ts': '' })
    await started($)
    expect((await edit(w, $, 'src/a.ts', '', "t('x.y')")).context).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  test('a session start whose step fails goes on, names every failed step, and still finds the repository', async ($, on) => {
    const w = world(on, LOCALES)
    w.top = '/Users/u'
    const start = () => $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
    w.registerFails = true
    await start()
    expect(w.logs).toEqual(['the session start step failed, no implementation for command.register'])
    // The repository was read although the command was not registered: the path is shown against it.
    await $.turn.start({ text: 'go', turnId: 't1' } as never)
    await edit(w, $, 'src/Cart.vue', "{{ $t('checkout.title') }}", "{{ $t('checkout.vat') }}")
    expect(w.logs.at(-1)).toBe('keys app/src/Cart.vue uses that the locale files lack: checkout.vat:1 (missing in de, tr)')
    w.storeFails = true
    await start()
    expect(w.logs.at(-1)).toBe('the session start step failed, no implementation for command.register; no implementation for store.get')
  })

  test('a turn end whose step fails keeps its answer and says so once', async ($, on) => {
    const w = world(on, LOCALES)
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' } as never)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    w.storeFails = true
    expect((await end('t1')).text).toBe('done')
    await end('t2')
    expect(w.logs.slice(1)).toEqual(['the turn end step failed, no implementation for store.get'])
  })

  // A note is owed to the mod as it stands at the prompt: one turned off since the turn ended owes nothing,
  // and a turn that ended while the mod was off owes nothing either.
  test('a note is not sent once another window turned the mod off', async ($, on) => {
    const w = world(on, LOCALES)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' } as never)
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as never)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    await end('t1')
    w.store.set('enabled', false)
    await prompt('off')
    // Turned on again, the mod still owes nothing until a turn ends.
    w.store.set('enabled', true)
    await prompt('on')
    // A turn that ends while the mod is off owes nothing once it is on again.
    w.store.set('enabled', false)
    await end('t2')
    w.store.set('enabled', true)
    await prompt('on again')
    expect(notes).toEqual([[], [], []])
  })

  test('a turn end that cannot read the store still owes the note of an open file', async ($, on) => {
    const w = world(on, LOCALES)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as never)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    w.storeFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    w.storeFails = undefined
    await prompt('next')
    await prompt('again')
    expect(notes).toEqual([
      ['i18n-watch: 1 file(s) still use translation keys the locale files lack: index.php (Unauthorized Access:1). Add the keys to every locale file, or take the calls out.'],
      [],
    ])
  })

  // A prompt step that cannot read the settings lets the prompt go on, and the note stays owed.
  test('a prompt whose step fails goes on without the note and leaves it owed for the next prompt', async ($, on) => {
    const w = world(on, LOCALES)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as never)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    w.storeFails = true
    await prompt('locked')
    expect(notes).toEqual([[]])
    expect(w.logs.slice(1)).toEqual(['the prompt step failed, no implementation for store.get'])
    w.storeFails = undefined
    await prompt('free')
    expect(notes[1]).toEqual([
      'i18n-watch: 1 file(s) still use translation keys the locale files lack: index.php (Unauthorized Access:1). Add the keys to every locale file, or take the calls out.',
    ])
  })

  test('an edit whose step fails keeps its result and says so once', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    w.storeFails = true
    const r = (await edit(w, $, 'src/Cart.vue', '', "{{ $t('checkout.fee') }}")) as { result?: unknown }
    expect(r.result).toBe('ok')
    const written = (await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/b.ts`, content: "t('checkout.fee')" } as never)) as { result?: unknown }
    expect(written.result).toBe('ok')
    expect(w.logs).toEqual(['the edit was not checked: no implementation for store.get'])
  })

  // Each tool has its own failure path, so a Write that comes first must stand and say so on its own.
  test('a Write whose step fails first keeps its result and says so once', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    w.storeFails = true
    const written = (await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/b.ts`, content: "t('checkout.fee')" } as never)) as { result?: unknown }
    expect(written.result).toBe('ok')
    expect(w.logs).toEqual(['the edit was not checked: no implementation for store.get'])
  })

  // The gate let the command through, so a failure beneath it is the command's own, not a gate that could not measure.
  test('a command the gate let through that fails beneath the mod reaches the caller as it came, in deny mode with a finding open', async ($, on) => {
    const w = world(on, LOCALES)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.bashFails = true
    await expect(bash($, 'ls')).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toHaveLength(said)
  })

  // A failure beneath the mod is the caller's to see; the mod adds no line of its own to it.
  test('a session start, a turn end or a prompt that fails beneath the mod reaches the caller as it came, with no line', async ($, on) => {
    const w = world(on, LOCALES)
    let beneath = false
    on('turn.complete', (_, e) => {
      if (beneath) throw new Error('the turn end failed beneath')
      return { text: e.answer ?? '' }
    })
    on('prompt.submit', (_, e) => {
      if (beneath) throw new Error('the prompt failed beneath')
      return { text: e.text }
    })
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    const said = w.logs.length
    beneath = true
    w.startFails = true
    await expect(started($)).rejects.toThrow(/^no implementation for session\.start/)
    await expect($.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' } as never)).rejects.toThrow(/^no implementation for turn\.complete/)
    await expect($.prompt.submit({ text: 'x', origin: { kind: 'composer' }, wait: false } as never)).rejects.toThrow(/^no implementation for prompt\.submit/)
    expect(w.logs).toHaveLength(said)
  })

  // The note is owed until a prompt carries it to the model; one that failed beneath never got there.
  test('a prompt that fails beneath the mod leaves the note owed, so the next prompt carries it, and only that one', async ($, on) => {
    const w = world(on, LOCALES)
    let beneath = false
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      if (beneath) throw new Error('the prompt failed beneath')
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as never)
    await started($)
    await edit(w, $, 'index.php', '', "__('Unauthorized Access')")
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    beneath = true
    await expect(prompt('lost')).rejects.toThrow(/^no implementation for prompt\.submit/)
    beneath = false
    await prompt('again')
    expect(notes).toEqual([[
      'i18n-watch: 1 file(s) still use translation keys the locale files lack: index.php (Unauthorized Access:1). Add the keys to every locale file, or take the calls out.',
    ]])
    await prompt('after')
    expect(notes.at(-1)).toEqual([])
  })

  test('only the word mode is the mode command, and the store keeps what it held', async ($, on) => {
    const w = world(on, LOCALES)
    expect((await $.command.run(run('modedeny'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect((await $.command.run(run('mode deny now'))).text).toBe('mode expects note or deny')
    expect(w.store.has('mode')).toBe(false)
  })
})
