import { describe, expect, mock, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { appendedNote } from '../hooks/restore'

tier('user')

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the world answers. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

const T0 = 1_000_000
const SKILL_DIR = '/Users/u/.claude/skills/rules-skill'
const SKILL_FILE = `${SKILL_DIR}/SKILL.md`
/** The skill as the engine loaded it at the start and hands it at every call. */
const SKILL = `Base directory for this skill: ${SKILL_DIR}\n\n# Rules\n\nRule one.\n`
/** A call of the skill after its file changed to "Rule two.": the engine's copy, then the file's current text. */
const UPDATED = `${SKILL.trimEnd()}\n\n${appendedNote(SKILL_FILE, `Base directory for this skill: ${SKILL_DIR}\n\n# Rules\n\nRule two.\n`)}`
const COMMAND_FILE = '/Users/u/.claude/commands/review.md'
const RULES_FILE = '/Users/u/.claude/rules/db.md'
const PROJECT_COMMAND = '/work/.claude/commands/deploy.md'
const ROOT_LINE = 'the directory the session started in was not read, so a project or personal command is not checked: no implementation for session.root'
const FIX_FILE = '/Users/u/.claude/commands/fix.md'
const PLUGIN_RECORD = '/Users/u/.claude/plugins/installed_plugins.json'
const LINT_FILE = '/Users/u/.claude/plugins/cache/tool/commands/lint.md'
const CONFIG_LINE = 'the config directory was not read, so a personal or plugin command and the global rules are not checked: no implementation for env.get'
const UNSET_LINE = 'neither CLAUDE_CONFIG_DIR nor HOME is set, so a personal or plugin command and the global rules are not checked'
const CLOCK_LINE = 'the session start time was not read, so the session counts as started when it first reads: no implementation for clock.now'
const SETTING_LINE = 'the on/off setting was not read, so a read or a rules file is still recorded, and a call or a prompt changes nothing until it reads: no implementation for store.get'
const RULES_ATTACHMENT = `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`

const run = (args: string): CommandRunInput => ({ command: 'context-restore', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

/**
 * Files on disk with their last write, what the model was last handed, and what the person read; `store`
 * is the store every window shares, which a test writes as another window; `fail` names the engine calls that
 * throw.
 */
type World = {
  files: Map<string, { text: string; mtimeMs: number }>
  calls: string[]
  notes: string[][]
  logs: string[]
  bar: { open: boolean; lines: string[] }
  store: Map<string, unknown>
  fail: Set<string>
  /** Environment variables the engine reads as unset. */
  unset: Set<string>
  registered: string[]
  /** The order the start's command and directory were asked for. */
  order: string[]
  /** Every path the mod asked whether it exists. */
  probed: string[]
  /** A prompt beneath the mod answers with a drop while set: it does not enter. */
  drop: boolean
  /** Every path the mod read the text of. */
  read: string[]
  /** Paths whose stat and read fail, while every other path answers. */
  failPaths: Set<string>
  /** What a plugin beneath the mod adds after a skill's text, as git-commit adds the repository state. */
  block?: string
  clock: ReturnType<typeof mock.clock>
}

/** Throws for an engine call the test made fail; the kit hands the mod `no implementation for <event>`. */
function failIf(fail: Set<string>, event: string): void {
  if (fail.has(event)) throw new Error(`${event} failed`)
}

/**
 * `on` with the answers of `clock.now` and `env.get` guarded, because `mock.clock` and `mock.env` own those
 * events: a test can make either fail, or leave an environment variable unset.
 */
function guarded(on: On, fail: Set<string>, unset: Set<string>): On {
  const register = on as unknown as (...args: unknown[]) => unknown
  return ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.now' && event !== 'env.get') return register(event, ...rest)
    const answer = rest.at(-1) as (...args: unknown[]) => unknown
    return register(event, ...rest.slice(0, -1), (...args: unknown[]) => {
      failIf(fail, event)
      const name = (args[1] as { name?: string } | undefined)?.name
      return name !== undefined && unset.has(name) ? { value: undefined } : answer(...args)
    })
  }) as unknown as On
}

function world(on: On, env: Record<string, string> = { HOME: '/Users/u' }): World {
  const fail = new Set<string>()
  const unset = new Set<string>()
  const w: World = {
    files: new Map([
      [SKILL_FILE, { text: '---\nname: rules-skill\ndescription: x\n---\n\n# Rules\n\nRule one.\n', mtimeMs: T0 - 5 }],
      [COMMAND_FILE, { text: '---\ndescription: x\n---\n\nReview $ARGUMENTS and report.\n', mtimeMs: T0 - 5 }],
      [RULES_FILE, { text: 'Use parameters.', mtimeMs: T0 - 5 }],
    ]),
    calls: [],
    notes: [],
    logs: [],
    bar: { open: false, lines: [] },
    store: new Map(),
    fail,
    unset,
    registered: [],
    order: [],
    probed: [],
    drop: false,
    read: [],
    failPaths: new Set(),
    clock: mock.clock(guarded(on, fail, unset), { now: T0 }),
  }
  on('store.get', (_, e) => {
    failIf(fail, 'store.get')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  mock.env(guarded(on, fail, unset), env)
  on('session.start', (_, e) => {
    failIf(fail, 'session.start')
    return { cwd: e.cwd }
  })
  // The directory the session started in, which a Bash cd does not move.
  on('session.root', () => {
    w.order.push('session.root')
    failIf(fail, 'session.root')
    return { value: '/work' }
  })
  on('command.register', (_, e) => {
    w.order.push('command.register')
    failIf(fail, 'command.register')
    w.registered.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('fs.exists', (_, e) => {
    w.probed.push(e.path)
    return { value: w.files.has(e.path) }
  })
  on('fs.stat', (_, e) => {
    failIf(fail, 'fs.stat')
    if (w.failPaths.has(e.path)) throw new Error(`EACCES ${e.path}`)
    return { value: { kind: 'file' as const, size: 1, mtimeMs: w.files.get(e.path)?.mtimeMs ?? 0, isLink: false } }
  })
  on('fs.read', (_, e) => {
    failIf(fail, 'fs.read')
    if (w.failPaths.has(e.path)) throw new Error(`EACCES ${e.path}`)
    w.read.push(e.path)
    const f = w.files.get(e.path)
    if (f === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: f.text }
  })
  on('skill.prompt', (_, e) => ({ text: w.block === undefined ? e.text : `${e.text}\n\n${w.block}` }))
  on('tool.call', { tool: 'Read' }, (_, e) => {
    failIf(fail, 'tool.call')
    return (w.files.has(e.file_path) ? { result: 'text' } : { result: 'no file', isError: true }) as never
  })
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  on('prompt.submit', (_, e) => {
    failIf(fail, 'prompt.submit')
    w.notes.push([...(e.context ?? [])])
    return w.drop ? { drop: 'held by a hook beneath' } : { text: e.text }
  })
  on('classic.SessionStart', () => ({}))
  return w
}

/** Answers `$.sidebar.set`; only a test that loads the sidebar plugin may seat it. */
function seatSidebar(on: On, w: World): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { lines: { text: string }[] }
    if (w.bar.open) w.bar.lines.push(...s.lines.map(l => l.text))
    return { value: w.bar.open }
  })
}

const started = ($: Engine) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
const call = async ($: Engine, skill: string, text: string) => (await $.skill.prompt({ skill, text })).text
const read = ($: Engine, path: string, agentId?: string) => $.tool.call({ tool: 'Read', file_path: path, ...(agentId === undefined ? {} : { agentId }) } as never)
const prompt = ($: Engine, text = 'go') => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })

describe('context-restore', () => {
  test('a call whose file reads as the engine\'s copy keeps the engine\'s text', async ($, on) => {
    const w = world(on)
    await started($)
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    expect(w.logs).toEqual([])
  })

  test('a call of a skill whose file changed on disk gets the current text after the engine\'s copy', async ($, on) => {
    const w = world(on)
    await started($)
    w.files.set(SKILL_FILE, { text: '---\nname: rules-skill\n---\n\n# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'rules-skill', SKILL)).toBe(UPDATED)
    expect(w.logs).toEqual(['changed on disk, the call got the current text: rules-skill'])
    // Nothing reaches the model between calls: a changed skill waits for its next call.
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
  })

  test('what a plugin beneath adds to an unchanged skill reaches the model, with or without arguments, and no line says the file changed', async ($, on) => {
    const w = world(on)
    w.block = '## Current repository state\n\nBranch: main'
    await started($)
    expect(await call($, 'rules-skill', SKILL)).toBe(`${SKILL}\n\n${w.block}`)
    const called = `${SKILL}\n\nARGUMENTS: --push`
    expect(await call($, 'rules-skill', called)).toBe(`${called}\n\n${w.block}`)
    expect(w.logs).toEqual([])
  })

  test('a changed skill keeps the text the model was handed, with what a plugin beneath added, and gets the current text after it', async ($, on) => {
    const w = world(on)
    w.block = '## Current repository state\n\nBranch: main'
    await started($)
    w.files.set(SKILL_FILE, { text: '---\nname: rules-skill\n---\n\n# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    const current = `Base directory for this skill: ${SKILL_DIR}\n\n# Rules\n\nRule two.\n`
    expect(await call($, 'rules-skill', SKILL)).toBe(`${SKILL}\n\n${w.block}\n\n${appendedNote(SKILL_FILE, current)}`)
    expect(w.logs).toEqual(['changed on disk, the call got the current text: rules-skill'])
  })

  test('a command with placeholders keeps its filled text and gets the current file text after it', async ($, on) => {
    const w = world(on)
    await started($)
    expect(await call($, 'review', 'Review src/a.ts and report.\n')).toBe('Review src/a.ts and report.\n')
    w.files.set(COMMAND_FILE, { text: '---\ndescription: x\n---\n\nReview $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    const text = await call($, 'review', 'Review src/a.ts and report.\n')
    expect(text.startsWith('Review src/a.ts and report.\n\ncontext-restore: /Users/u/.claude/commands/review.md changed on disk after this session loaded it.')).toBe(true)
    expect(text.endsWith('Review $ARGUMENTS and list every risk.\n')).toBe(true)
  })

  test('a reload after a cd still finds the project command of the directory the session started in', async ($, on) => {
    const w = world(on)
    // A Bash cd moved the shell, then the module loaded again: the engine starts the session in the shell's directory.
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/sub' })
    w.files.set('/work/.claude/commands/deploy.md', { text: 'Deploy $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    const text = await call($, 'deploy', 'Deploy web and report.\n')
    expect(text.startsWith('Deploy web and report.\n\ncontext-restore: /work/.claude/commands/deploy.md changed on disk after this session loaded it.')).toBe(true)
    expect(text.endsWith('Deploy $ARGUMENTS and list every risk.\n')).toBe(true)
  })

  test('a skill call names the files of its directory the model read and that changed since, until they are read again', async ($, on) => {
    const w = world(on)
    const ssrf = `${SKILL_DIR}/subcommands/ssrf.md`
    const sqli = `${SKILL_DIR}/subcommands/sqli.md`
    w.files.set(ssrf, { text: 'Check fetch calls.', mtimeMs: T0 - 5 })
    w.files.set(sqli, { text: 'Check queries.', mtimeMs: T0 - 5 })
    await started($)
    await read($, ssrf)
    await read($, sqli)
    await read($, SKILL_FILE)
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    w.files.set(ssrf, { text: 'Check fetch calls and redirects.', mtimeMs: T0 + 10 })
    const note = `context-restore: these files of this skill's base directory changed on disk after this session read them, so the copies read earlier are out of date; read them again before you use them: subcommands/ssrf.md`
    expect(await call($, 'rules-skill', SKILL)).toBe(`${SKILL.trimEnd()}\n\n${note}`)
    expect(w.logs).toEqual(['changed on disk since the model read it, the call asks to read again: subcommands/ssrf.md (rules-skill)'])
    expect(await call($, 'rules-skill', SKILL)).toBe(`${SKILL.trimEnd()}\n\n${note}`)
    await read($, ssrf)
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
  })

  test('a read in a subagent, a failed read and a file of another directory are not named', async ($, on) => {
    const w = world(on)
    const fix = `${SKILL_DIR}/subcommands/fix.md`
    const other = '/Users/u/.claude/skills/other/notes.md'
    w.files.set(fix, { text: 'Fix it.', mtimeMs: T0 - 5 })
    w.files.set(other, { text: 'Notes.', mtimeMs: T0 - 5 })
    await started($)
    await read($, fix, 'agent-1')
    await read($, other)
    await read($, `${SKILL_DIR}/gone.md`)
    w.files.set(fix, { text: 'Fix it now.', mtimeMs: T0 + 10 })
    w.files.set(other, { text: 'New notes.', mtimeMs: T0 + 10 })
    w.files.set(`${SKILL_DIR}/gone.md`, { text: 'Here now.', mtimeMs: T0 + 10 })
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    expect(w.logs).toEqual([])
  })

  test('a built-in command with no file keeps the engine\'s text', async ($, on) => {
    world(on)
    await started($)
    expect(await call($, 'init', 'Please analyze this codebase.\n')).toBe('Please analyze this codebase.\n')
  })

  test('a call whose file cannot be read says so once, a new failure at once, and each skill on its own line', async ($, on) => {
    const w = world(on)
    await started($)
    w.fail.add('fs.stat')
    expect(await call($, 'review', 'Review a and report.\n')).toBe('Review a and report.\n')
    expect(await call($, 'review', 'Review a and report.\n')).toBe('Review a and report.\n')
    w.fail.delete('fs.stat')
    w.fail.add('fs.read')
    expect(await call($, 'review', 'Review a and report.\n')).toBe('Review a and report.\n')
    w.fail.delete('fs.read')
    w.fail.add('fs.stat')
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    w.fail.delete('fs.stat')
    w.fail.add('fs.read')
    expect(await call($, 'review', 'Review a and report.\n')).toBe('Review a and report.\n')
    expect(w.logs).toEqual([
      'the file of review was not read, so the call keeps the engine\'s text: no implementation for fs.stat',
      'the file of review was not read, so the call keeps the engine\'s text: no implementation for fs.read',
      'the file of rules-skill was not read, so the call keeps the engine\'s text: no implementation for fs.stat',
    ])
  })

  test('a read whose write time cannot be read says so once for each file, also while two files fail in turn', async ($, on) => {
    const w = world(on)
    await started($)
    w.fail.add('fs.stat')
    await read($, SKILL_FILE)
    await read($, SKILL_FILE)
    await read($, RULES_FILE)
    await read($, SKILL_FILE)
    await read($, RULES_FILE)
    expect(w.logs).toEqual([
      `the write time of ${SKILL_FILE} was not read, so a change to it is not noticed: no implementation for fs.stat`,
      `the write time of ${RULES_FILE} was not read, so a change to it is not noticed: no implementation for fs.stat`,
    ])
  })

  test('a changed rules file that cannot be read says so once across prompts, and its note goes once it reads', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    w.fail.add('fs.read')
    await prompt($)
    await prompt($)
    expect(w.logs).toEqual([`${RULES_FILE} was not read, so the model keeps its earlier text of it: no implementation for fs.read`])
    expect(w.notes).toEqual([[], []])
    w.fail.delete('fs.read')
    await prompt($)
    expect(w.notes.at(-1)?.[0]?.endsWith('\n\nUse parameters, always.')).toBe(true)
  })

  test('a changed rules file that cannot be read leaves the other changed files to go, and goes itself once it reads', async ($, on) => {
    const w = world(on)
    const api = '/Users/u/.claude/rules/api.md'
    w.files.set(api, { text: 'Version every route.', mtimeMs: T0 - 5 })
    await started($)
    // The unreadable file is recorded first, so the files after it are still read.
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${api} (user's private global instructions for all projects):\n\nVersion every route.`, origin: { kind: 'engine' } })
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    w.files.set(api, { text: 'Version every route, from v1.', mtimeMs: T0 + 10 })
    w.failPaths.add(api)
    await prompt($)
    expect(w.notes.at(-1)?.map(n => n.split('\n\n').at(-1))).toEqual(['Use parameters, always.'])
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
    w.failPaths.delete(api)
    await prompt($)
    expect(w.notes.at(-1)?.map(n => n.split('\n\n').at(-1))).toEqual(['Version every route, from v1.'])
    expect(w.logs).toEqual([
      `${api} was not read, so the model keeps its earlier text of it: no implementation for fs.stat`,
      'changed on disk, the new text went to the model: db.md',
      'changed on disk, the new text went to the model: api.md',
    ])
  })

  test('two changed rules files that cannot be read say so once each across prompts', async ($, on) => {
    const w = world(on)
    const api = '/Users/u/.claude/rules/api.md'
    w.files.set(api, { text: 'Version every route.', mtimeMs: T0 - 5 })
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${api} (user's private global instructions for all projects):\n\nVersion every route.`, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    w.files.set(api, { text: 'Version every route, from v1.', mtimeMs: T0 + 10 })
    w.failPaths.add(RULES_FILE)
    w.failPaths.add(api)
    await prompt($)
    await prompt($)
    expect(w.notes).toEqual([[], []])
    expect(w.logs).toEqual([
      `${RULES_FILE} was not read, so the model keeps its earlier text of it: no implementation for fs.stat`,
      `${api} was not read, so the model keeps its earlier text of it: no implementation for fs.stat`,
    ])
  })

  test('a recorded rules file a later attachment names while it cannot be read says so once, and its change still reaches the model once it reads', async ($, on) => {
    const w = world(on)
    const attachment = `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: attachment, origin: { kind: 'engine' } })
    w.failPaths.add(RULES_FILE)
    await $.prompt.attachment({ type: 'instructions', text: attachment, origin: { kind: 'engine' } })
    await prompt($)
    await prompt($)
    w.failPaths.delete(RULES_FILE)
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.logs.slice(0, -1)).toEqual([`${RULES_FILE} was not read, so the model keeps its earlier text of it: no implementation for fs.stat`])
    expect(w.notes.slice(0, 2)).toEqual([[], []])
    expect(w.notes[2]).toHaveLength(1)
  })

  test('global rules the session read before the config directory read are recorded once it reads, and a rules file recorded before keeps its record', async ($, on) => {
    const w = world(on)
    const global = '/Users/u/.claude/CLAUDE.md'
    const gone = '/Users/u/.claude/topics/gone.md'
    w.files.set(global, { text: 'Be brief.', mtimeMs: T0 - 5 })
    w.fail.add('env.get')
    await started($)
    const headers = [`Contents of ${global} (user's private global instructions for all projects):\n\nBe brief.`, `Contents of ${gone} (user's private global instructions for all projects):\n\nGone.`]
    await $.prompt.attachment({ type: 'instructions', text: [RULES_ATTACHMENT, ...headers].join('\n\n'), origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    w.fail.delete('env.get')
    await prompt($)
    w.files.set(global, { text: 'Be brief, always.', mtimeMs: T0 + 20 })
    await prompt($)
    await prompt($)
    expect(w.notes.map(n => n.length)).toEqual([1, 1, 0])
    expect(w.notes[0]?.[0]).toContain(`(${RULES_FILE})`)
    expect(w.notes[1]?.[0]).toContain(`(${global})`)
    // A stashed file that is gone is looked for once, when the config directory reads, and never again.
    expect(w.probed.filter(p => p === gone)).toHaveLength(1)
    expect(w.logs[0]).toBe(CONFIG_LINE)
  })

  test('global rules alone, read before the config directory read, are recorded once it reads, also after a prompt it still did not read at', async ($, on) => {
    const w = world(on)
    const global = '/Users/u/.claude/CLAUDE.md'
    w.files.set(global, { text: 'Be brief.', mtimeMs: T0 - 5 })
    w.fail.add('env.get')
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${global} (user's private global instructions for all projects):\n\nBe brief.`, origin: { kind: 'engine' } })
    await prompt($)
    w.fail.delete('env.get')
    await prompt($)
    w.files.set(global, { text: 'Be brief, always.', mtimeMs: T0 + 20 })
    await prompt($)
    expect(w.notes.map(n => n.length)).toEqual([0, 0, 1])
    expect(w.notes[2]?.[0]).toContain(`(${global})`)
    expect(w.logs).toEqual([CONFIG_LINE, 'changed on disk, the new text went to the model: CLAUDE.md'])
  })

  test('global rules read before the config directory read are not recorded while the mod is off, and are once it is on', async ($, on) => {
    const w = world(on)
    const global = '/Users/u/.claude/CLAUDE.md'
    w.files.set(global, { text: 'Be brief.', mtimeMs: T0 - 5 })
    w.fail.add('env.get')
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${global} (user's private global instructions for all projects):\n\nBe brief.`, origin: { kind: 'engine' } })
    w.fail.delete('env.get')
    w.store.set('enabled', false)
    await prompt($)
    w.files.set(global, { text: 'Be brief, always.', mtimeMs: T0 + 20 })
    w.store.set('enabled', true)
    await prompt($)
    w.files.set(global, { text: 'Be brief, always, in English.', mtimeMs: T0 + 30 })
    await prompt($)
    // The change made while the mod was off is not sent; the one after it is.
    expect(w.notes.map(n => n.length)).toEqual([0, 0, 1])
    expect(w.notes[2]?.[0]).toContain('Be brief, always, in English.')
  })

  test('a rules file that cannot be read as the session reads it leaves the others recorded, and is recorded once it reads', async ($, on) => {
    const w = world(on)
    const api = '/Users/u/.claude/rules/api.md'
    w.files.set(api, { text: 'Version every route.', mtimeMs: T0 - 5 })
    w.failPaths.add(api)
    await started($)
    // The unreadable file comes first, so the file after it is still recorded.
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${api} (user's private global instructions for all projects):\n\nVersion every route.\n\nContents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)?.map(n => n.split('\n\n').at(-1))).toEqual(['Use parameters, always.'])
    // Read once it reads, with the text on disk then: that text is the one the next change is told against.
    w.failPaths.delete(api)
    w.files.set(api, { text: 'Version every route, from v1.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
    w.files.set(api, { text: 'Version every route, from v2.', mtimeMs: T0 + 20 })
    await prompt($)
    expect(w.notes.at(-1)?.map(n => n.split('\n\n').at(-1))).toEqual(['Version every route, from v2.'])
    expect(w.logs).toEqual([
      `${api} was not read, so a change to it is noticed only once it reads: no implementation for fs.stat`,
      'changed on disk, the new text went to the model: db.md',
      'changed on disk, the new text went to the model: api.md',
    ])
  })

  test('the only rules file the session read, unreadable then, is tried again at each prompt until it reads', async ($, on) => {
    const w = world(on)
    w.failPaths.add(RULES_FILE)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    await prompt($)
    w.failPaths.delete(RULES_FILE)
    await prompt($)
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)?.map(n => n.split('\n\n').at(-1))).toEqual(['Use parameters, always.'])
    expect(w.logs).toEqual([
      `${RULES_FILE} was not read, so a change to it is noticed only once it reads: no implementation for fs.stat`,
      'changed on disk, the new text went to the model: db.md',
    ])
  })

  test('two rules files that wait to be read and stay unreadable say so once each across prompts', async ($, on) => {
    const w = world(on)
    const api = '/Users/u/.claude/rules/api.md'
    w.files.set(api, { text: 'Version every route.', mtimeMs: T0 - 5 })
    w.failPaths.add(RULES_FILE)
    w.failPaths.add(api)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.\n\nContents of ${api} (user's private global instructions for all projects):\n\nVersion every route.`, origin: { kind: 'engine' } })
    await prompt($)
    await prompt($)
    expect(w.notes).toEqual([[], []])
    expect(w.logs).toEqual([
      `${RULES_FILE} was not read, so a change to it is noticed only once it reads: no implementation for fs.stat`,
      `${api} was not read, so a change to it is noticed only once it reads: no implementation for fs.stat`,
    ])
  })

  test('a rules file that waits to be read is not read while the mod is off, and is read with its text then once it is on', async ($, on) => {
    const w = world(on)
    w.failPaths.add(RULES_FILE)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    w.failPaths.delete(RULES_FILE)
    // Another window turned the mod off: the file is not read, so its text at the prompt after on is the baseline.
    w.store.set('enabled', false)
    await prompt($)
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    w.store.set('enabled', true)
    await prompt($)
    w.files.set(RULES_FILE, { text: 'Use parameters, never concatenation.', mtimeMs: T0 + 20 })
    await prompt($)
    expect(w.notes.map(n => n.map(t => t.split('\n\n').at(-1)))).toEqual([[], [], ['Use parameters, never concatenation.']])
  })

  test('a rules file that was unreadable and is gone at the next prompt is no longer watched', async ($, on) => {
    const w = world(on)
    w.failPaths.add(RULES_FILE)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    w.failPaths.delete(RULES_FILE)
    w.files.delete(RULES_FILE)
    await prompt($)
    w.files.set(RULES_FILE, { text: 'Use parameters.', mtimeMs: T0 + 10 })
    await prompt($)
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 20 })
    await prompt($)
    expect(w.notes).toEqual([[], [], []])
  })

  test('a rules file the session read and that changed on disk reaches the model once', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, never string concatenation.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)?.[0]).toBe(`context-restore: db.md (${RULES_FILE}) changed on disk after this session read it. Its current text follows and replaces the earlier one; follow it from now on.\n\nUse parameters, never string concatenation.`)
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
    expect((await $.command.run(run(''))).text).toBe('on · every skill and command call is checked against its file, 1 rules file(s) watched · last: changed on disk, the new text went to the model: db.md')
  })

  test('the global CLAUDE.md that changed on disk reaches the model whole, and a project CLAUDE.md does not', async ($, on) => {
    const w = world(on)
    const global = '/Users/u/.claude/CLAUDE.md'
    const project = '/work/CLAUDE.md'
    w.files.set(global, { text: '# Rules\n\n- Answer in Turkish.', mtimeMs: T0 - 5 })
    w.files.set(project, { text: '# Project', mtimeMs: T0 - 5 })
    await started($)
    const attachment = `Contents of ${global} (user's private global instructions for all projects):\n\n# Rules\n\n- Answer in Turkish.\n\nContents of ${project} (project instructions, checked into the codebase):\n\n# Project`
    await $.prompt.attachment({ type: 'instructions', text: attachment, origin: { kind: 'engine' } })
    w.files.set(project, { text: '# Project, changed', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
    w.files.set(global, { text: '# Rules\n\n- Answer in Turkish.\n- Never use em dashes.', mtimeMs: T0 + 20 })
    await prompt($)
    expect(w.notes.at(-1)).toEqual([`context-restore: CLAUDE.md (${global}) changed on disk after this session read it. Its current text follows and replaces the earlier one; follow it from now on.\n\n# Rules\n\n- Answer in Turkish.\n- Never use em dashes.`])
    expect(w.logs).toEqual(['changed on disk, the new text went to the model: CLAUDE.md'])
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
  })

  test('a topic file the global CLAUDE.md links and that changed on disk reaches the model', async ($, on) => {
    const w = world(on)
    const global = '/Users/u/.claude/CLAUDE.md'
    const topic = '/Users/u/.claude/topics/git.md'
    w.files.set(global, { text: '@~/.claude/topics/git.md', mtimeMs: T0 - 5 })
    w.files.set(topic, { text: '# Git\n\n- Commit each fix alone.', mtimeMs: T0 - 5 })
    await started($)
    const attachment = `Contents of ${global} (user's private global instructions for all projects):\n\n@~/.claude/topics/git.md\n\nContents of ${topic} (user's private global instructions for all projects):\n\n# Git\n\n- Commit each fix alone.`
    await $.prompt.attachment({ type: 'instructions', text: attachment, origin: { kind: 'engine' } })
    w.files.set(topic, { text: '# Git\n\n- Commit each fix alone.\n- A push needs no approval.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)).toEqual([`context-restore: git.md (${topic}) changed on disk after this session read it. Its current text follows and replaces the earlier one; follow it from now on.\n\n# Git\n\n- Commit each fix alone.\n- A push needs no approval.`])
  })

  test('a rules file written again with the same text sends nothing, and its next real change does', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
    expect(w.logs).toEqual([])
    // The new write time is recorded at once, so the next prompt does not read the unchanged file again.
    const reads = w.read.filter(p => p === RULES_FILE).length
    await prompt($)
    expect(w.read.filter(p => p === RULES_FILE).length).toBe(reads)
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 20 })
    await prompt($)
    expect(w.notes.at(-1)?.[0]?.endsWith('\n\nUse parameters, always.')).toBe(true)
  })

  test('off leaves the engine\'s text as it is', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('off'))).text).toBe('off: the engine\'s text stays as it is')
    w.files.set(SKILL_FILE, { text: '# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on or off')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.set('enabled', false)
    w.files.set(SKILL_FILE, { text: '# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
    expect((await $.command.run(run(''))).text?.startsWith('off')).toBe(true)
    w.store.set('enabled', true)
    expect(await call($, 'rules-skill', SKILL)).toBe(UPDATED)
    await prompt($)
    expect(w.notes.at(-1)?.[0]?.endsWith('\n\nUse parameters, always.')).toBe(true)
  })

  test('a session start that fails beneath the mod reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = world(on)
    w.fail.add('session.start')
    await expect(started($)).rejects.toThrow(/^no implementation for session\.start/)
    expect(w.logs).toEqual([])
  })

  test('a session start whose command cannot be registered goes on with one line, and a call reads the places it skipped', async ($, on) => {
    const w = world(on)
    w.fail.add('command.register')
    await started($)
    expect(w.logs).toEqual(['the session start step failed, no implementation for command.register'])
    w.files.set(PROJECT_COMMAND, { text: 'Deploy $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    const text = await call($, 'deploy', 'Deploy web and report.\n')
    expect(text.startsWith(`Deploy web and report.\n\ncontext-restore: ${PROJECT_COMMAND} changed on disk after this session loaded it.`)).toBe(true)
  })

  test('a session start whose store cannot be read registers the command, and a call reads the store itself', async ($, on) => {
    const w = world(on)
    w.fail.add('store.get')
    await started($)
    expect(w.registered).toEqual(['context-restore'])
    expect(w.logs).toEqual([])
    w.fail.delete('store.get')
    w.files.set(SKILL_FILE, { text: '---\nname: rules-skill\n---\n\n# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'rules-skill', SKILL)).toBe(UPDATED)
  })

  test('a start directory that cannot be read is said once, a skill still gets its current text, and a command call reads it again', async ($, on) => {
    const w = world(on)
    w.fail.add('session.root')
    await started($)
    expect(w.registered).toEqual(['context-restore'])
    w.files.set(PROJECT_COMMAND, { text: 'Deploy $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'deploy', 'Deploy web and report.\n')).toBe('Deploy web and report.\n')
    w.files.set(SKILL_FILE, { text: '---\nname: rules-skill\n---\n\n# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'rules-skill', SKILL)).toBe(UPDATED)
    w.fail.delete('session.root')
    const text = await call($, 'deploy', 'Deploy web and report.\n')
    expect(text.startsWith(`Deploy web and report.\n\ncontext-restore: ${PROJECT_COMMAND} changed on disk after this session loaded it.`)).toBe(true)
    expect(w.logs).toEqual([ROOT_LINE, 'changed on disk, the call got the current text: rules-skill', 'changed on disk, the call got the current text: deploy'])
  })

  test('a config directory that cannot be read is said once, and a personal command call reads it again', async ($, on) => {
    const w = world(on)
    w.fail.add('env.get')
    await started($)
    expect(w.registered).toEqual(['context-restore'])
    w.files.set(COMMAND_FILE, { text: '---\ndescription: x\n---\n\nReview $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'review', 'Review a and report.\n')).toBe('Review a and report.\n')
    w.fail.delete('env.get')
    const text = await call($, 'review', 'Review a and report.\n')
    expect(text.startsWith(`Review a and report.\n\ncontext-restore: ${COMMAND_FILE} changed on disk after this session loaded it.`)).toBe(true)
    expect(w.logs).toEqual([CONFIG_LINE, 'changed on disk, the call got the current text: review'])
  })

  test('with neither CLAUDE_CONFIG_DIR nor HOME set no config directory is guessed, and a project command is still checked', async ($, on) => {
    const w = world(on)
    w.unset.add('HOME')
    await started($)
    w.files.set('/.claude/commands/review.md', { text: 'Review $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'review', 'Review a and report.\n')).toBe('Review a and report.\n')
    w.files.set(PROJECT_COMMAND, { text: 'Deploy $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    const text = await call($, 'deploy', 'Deploy web and report.\n')
    expect(text.startsWith(`Deploy web and report.\n\ncontext-restore: ${PROJECT_COMMAND} changed on disk after this session loaded it.`)).toBe(true)
    expect(w.logs).toEqual([UNSET_LINE, 'changed on disk, the call got the current text: deploy'])
  })

  test('an empty HOME and an empty CLAUDE_CONFIG_DIR count as unset', async ($, on) => {
    const w = world(on, { HOME: '', CLAUDE_CONFIG_DIR: '' })
    await started($)
    w.files.set('/.claude/commands/review.md', { text: 'Review $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'review', 'Review a and report.\n')).toBe('Review a and report.\n')
    expect(w.logs).toEqual([UNSET_LINE])
  })

  test('a start time that cannot be read is said once, and the session counts as started when the clock first reads', async ($, on) => {
    const w = world(on)
    w.files.set(FIX_FILE, { text: 'Fix $1 now.\n', mtimeMs: T0 - 5 })
    w.fail.add('clock.now')
    await started($)
    expect(w.registered).toEqual(['context-restore'])
    w.files.set(FIX_FILE, { text: 'Fix $1 now, and test it.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'fix', 'Fix a now.\n')).toBe('Fix a now.\n')
    w.fail.delete('clock.now')
    await w.clock.advance(20)
    // The clock first reads at T0 + 20, so the write at T0 + 10 came before the session counts as started.
    expect(await call($, 'fix', 'Fix a now.\n')).toBe('Fix a now.\n')
    w.files.set(FIX_FILE, { text: 'Fix $1 now, test it and lint it.\n', mtimeMs: T0 + 30 })
    const text = await call($, 'fix', 'Fix a now.\n')
    expect(text.startsWith(`Fix a now.\n\ncontext-restore: ${FIX_FILE} changed on disk after this session loaded it.`)).toBe(true)
    expect(w.logs).toEqual([CLOCK_LINE, 'changed on disk, the call got the current text: fix'])
  })

  // Each hook the clock can first read in, other than a call: the start it sets decides whether a later write counts.
  const firstReads: [string, ($: Engine) => Promise<unknown>][] = [
    ['a read', $ => read($, SKILL_FILE)],
    ['a rules attachment', $ => $.prompt.attachment({ type: 'instructions', text: `Contents of ${RULES_FILE} (user's private global instructions for all projects):\n\nUse parameters.`, origin: { kind: 'engine' } })],
    ['a prompt', $ => prompt($)],
  ]
  for (const [hook, step] of firstReads) {
    test(`a start time first read at ${hook} counts the session as started there`, async ($, on) => {
      const w = world(on)
      w.files.set(FIX_FILE, { text: 'Fix $1 now.\n', mtimeMs: T0 - 5 })
      w.fail.add('clock.now')
      await started($)
      w.fail.delete('clock.now')
      await w.clock.advance(20)
      await step($)
      await w.clock.advance(20)
      // Written after the start at T0 + 20, and before the call at T0 + 40 that would read the clock otherwise.
      w.files.set(FIX_FILE, { text: 'Fix $1 now, and test it.\n', mtimeMs: T0 + 30 })
      const text = await call($, 'fix', 'Fix a now.\n')
      expect(text.startsWith(`Fix a now.\n\ncontext-restore: ${FIX_FILE} changed on disk after this session loaded it.`)).toBe(true)
    })
  }

  test('a session start registers the command before it asks for any place', async ($, on) => {
    const w = world(on)
    await started($)
    expect(w.order).toEqual(['command.register', 'session.root'])
  })

  test('a personal command is not checked while the start directory is unknown, because a project command of its name comes first', async ($, on) => {
    const w = world(on)
    w.fail.add('session.root')
    await started($)
    w.files.set(COMMAND_FILE, { text: '---\ndescription: x\n---\n\nReview $ARGUMENTS and list every risk.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'review', 'Review a and report.\n')).toBe('Review a and report.\n')
    expect(w.logs).toEqual([ROOT_LINE])
  })

  test('a plugin command is checked while the start directory is unknown, because it needs the config directory alone', async ($, on) => {
    const w = world(on)
    w.fail.add('session.root')
    w.files.set(PLUGIN_RECORD, { text: JSON.stringify({ plugins: { 'tool@market': [{ installPath: '/Users/u/.claude/plugins/cache/tool' }] } }), mtimeMs: T0 - 5 })
    await started($)
    w.files.set(LINT_FILE, { text: 'Lint $ARGUMENTS and fix it.\n', mtimeMs: T0 + 10 })
    const text = await call($, 'tool:lint', 'Lint a.\n')
    expect(text.startsWith(`Lint a.\n\ncontext-restore: ${LINT_FILE} changed on disk after this session loaded it.`)).toBe(true)
    expect(w.logs).toEqual([ROOT_LINE, 'changed on disk, the call got the current text: tool:lint'])
  })

  test('no path is built from a config directory that was not read', async ($, on) => {
    const w = world(on)
    w.fail.add('env.get')
    await started($)
    await call($, 'deploy', 'Deploy web and report.\n')
    await call($, 'tool:lint', 'Lint a.\n')
    await call($, 'review', 'Review a and report.\n')
    expect(w.probed).toEqual([PROJECT_COMMAND, '/work/.claude/commands/review.md'])
  })

  test('on, off and the status answer while no place is known', async ($, on) => {
    const w = world(on)
    for (const event of ['session.root', 'env.get', 'clock.now']) w.fail.add(event)
    await started($)
    expect((await $.command.run(run('off'))).text).toBe('off: the engine\'s text stays as it is')
    expect((await $.command.run(run('on'))).text).toBe('on: a call of a changed skill or command gets its current text, and a changed rules file reaches the model')
    expect((await $.command.run(run(''))).text).toBe('on · every skill and command call is checked against its file, 0 rules file(s) watched')
    expect(w.logs).toEqual([CLOCK_LINE, ROOT_LINE, CONFIG_LINE])
  })

  test('a call whose setting cannot be read keeps the engine\'s text, says so once, and gets the current text once it reads', async ($, on) => {
    const w = world(on)
    await started($)
    w.files.set(SKILL_FILE, { text: '---\nname: rules-skill\n---\n\n# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    w.fail.add('store.get')
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    expect(w.logs).toEqual([SETTING_LINE])
    w.fail.delete('store.get')
    expect(await call($, 'rules-skill', SKILL)).toBe(UPDATED)
  })

  test('a prompt whose setting cannot be read sends no note, says so once, and the next prompt that reads it sends the note once', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: RULES_ATTACHMENT, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    w.fail.add('store.get')
    await prompt($)
    await prompt($)
    expect(w.notes).toEqual([[], []])
    expect(w.logs).toEqual([SETTING_LINE])
    w.fail.delete('store.get')
    await prompt($)
    await prompt($)
    expect(w.notes.slice(2).map(n => n.length)).toEqual([1, 0])
  })

  test('a read whose setting cannot be read is still recorded, so a later call asks to read the changed file again', async ($, on) => {
    const w = world(on)
    const ssrf = `${SKILL_DIR}/subcommands/ssrf.md`
    w.files.set(ssrf, { text: 'Check fetch calls.', mtimeMs: T0 - 5 })
    await started($)
    w.fail.add('store.get')
    await read($, ssrf)
    expect(w.logs).toEqual([SETTING_LINE])
    w.fail.delete('store.get')
    w.files.set(ssrf, { text: 'Check fetch calls and redirects.', mtimeMs: T0 + 10 })
    expect((await call($, 'rules-skill', SKILL)).endsWith('read them again before you use them: subcommands/ssrf.md')).toBe(true)
  })

  test('rules files whose setting cannot be read are still recorded, so a later prompt sends the changed one', async ($, on) => {
    const w = world(on)
    await started($)
    w.fail.add('store.get')
    await $.prompt.attachment({ type: 'instructions', text: RULES_ATTACHMENT, origin: { kind: 'engine' } })
    expect(w.logs).toEqual([SETTING_LINE])
    w.fail.delete('store.get')
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes.at(-1)?.[0]?.endsWith('\n\nUse parameters, always.')).toBe(true)
  })

  test('a read while the mod is off is not recorded, so a call after on names nothing', async ($, on) => {
    const w = world(on)
    const ssrf = `${SKILL_DIR}/subcommands/ssrf.md`
    w.files.set(ssrf, { text: 'Check fetch calls.', mtimeMs: T0 - 5 })
    await started($)
    w.store.set('enabled', false)
    await read($, ssrf)
    w.store.set('enabled', true)
    w.files.set(ssrf, { text: 'Check fetch calls and redirects.', mtimeMs: T0 + 10 })
    expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
    expect(w.logs).toEqual([])
  })

  test('rules files read while the mod is off are not recorded, so a prompt after on sends nothing', async ($, on) => {
    const w = world(on)
    await started($)
    w.store.set('enabled', false)
    await $.prompt.attachment({ type: 'instructions', text: RULES_ATTACHMENT, origin: { kind: 'engine' } })
    w.store.set('enabled', true)
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    await prompt($)
    expect(w.notes).toEqual([[]])
    expect((await $.command.run(run(''))).text).toBe('on · every skill and command call is checked against its file, 0 rules file(s) watched')
  })

  test('a read or a prompt that fails beneath the mod reaches the caller as it came, with no line from the mod', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: RULES_ATTACHMENT, origin: { kind: 'engine' } })
    w.fail.add('tool.call')
    w.fail.add('prompt.submit')
    await expect(read($, SKILL_FILE)).rejects.toThrow(/^no implementation for tool\.call/)
    await expect(prompt($)).rejects.toThrow(/^no implementation for prompt\.submit/)
    expect(w.logs).toEqual([])
  })

  test('a prompt that fails beneath the mod leaves the changed rules owed, so the next prompt carries them, and only that one', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: RULES_ATTACHMENT, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    w.fail.add('prompt.submit')
    await expect(prompt($)).rejects.toThrow(/^no implementation for prompt\.submit/)
    expect(w.logs).toEqual([])
    w.fail.delete('prompt.submit')
    await prompt($)
    await prompt($)
    expect(w.notes.map(n => n.length)).toEqual([1, 0])
    expect(w.notes[0]?.[0]?.endsWith('\n\nUse parameters, always.')).toBe(true)
    expect(w.logs).toEqual(['changed on disk, the new text went to the model: db.md'])
  })

  test('a prompt a hook beneath the mod drops leaves the changed rules owed, so the next prompt that enters carries them', async ($, on) => {
    const w = world(on)
    await started($)
    await $.prompt.attachment({ type: 'instructions', text: RULES_ATTACHMENT, origin: { kind: 'engine' } })
    w.files.set(RULES_FILE, { text: 'Use parameters, always.', mtimeMs: T0 + 10 })
    w.drop = true
    expect(await prompt($)).toEqual({ drop: 'held by a hook beneath' })
    expect(w.logs).toEqual([])
    w.drop = false
    await prompt($)
    await prompt($)
    expect(w.notes.map(n => n.length)).toEqual([1, 1, 0])
    expect(w.logs).toEqual(['changed on disk, the new text went to the model: db.md'])
  })

  withSidebar('an open sidebar takes the line and the transcript stays clean', async ($, on) => {
    const w = world(on)
    seatSidebar(on, w)
    w.bar.open = true
    await started($)
    w.files.set(SKILL_FILE, { text: '# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    await call($, 'rules-skill', SKILL)
    expect(w.bar.lines).toEqual(['changed on disk, the call got the current text: rules-skill'])
    expect(w.logs).toEqual([])
  })

  // A /clear, a resume and a fork each begin a new conversation in the same process, so the reads of the one
  // before them no longer sit in the model's context and must not be named.
  for (const source of ['clear', 'resume', 'fork'] as const) {
    test(`a ${source} drops the reads of the conversation before it, so a later skill call names none of them`, async ($, on) => {
      const w = world(on)
      const ssrf = `${SKILL_DIR}/subcommands/ssrf.md`
      w.files.set(ssrf, { text: 'Check fetch calls.', mtimeMs: T0 - 5 })
      await started($)
      await read($, ssrf)
      await $.classic.SessionStart({ source } as never)
      w.files.set(ssrf, { text: 'Check fetch calls and redirects.', mtimeMs: T0 + 10 })
      expect(await call($, 'rules-skill', SKILL)).toBe(SKILL)
      expect(w.logs).toEqual([])
    })
  }

  test('a new conversation clears the last event, so the status no longer shows one', async ($, on) => {
    const w = world(on)
    await started($)
    w.files.set(SKILL_FILE, { text: '---\nname: rules-skill\n---\n\n# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    await call($, 'rules-skill', SKILL)
    await $.classic.SessionStart({ source: 'clear' } as never)
    expect((await $.command.run(run(''))).text).toBe('on · every skill and command call is checked against its file, 0 rules file(s) watched')
  })

  test('an off mod writes nothing at the session start, even when every place it reads fails', async ($, on) => {
    const w = world(on)
    for (const event of ['session.root', 'env.get', 'clock.now']) w.fail.add(event)
    w.store.set('enabled', false)
    await started($)
    expect(w.registered).toEqual(['context-restore'])
    expect(w.logs).toEqual([])
  })
})
