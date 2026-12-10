import { describe, expect, mock, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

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
const COMMAND_FILE = '/Users/u/.claude/commands/review.md'
const RULES_FILE = '/Users/u/.claude/rules/db.md'

const run = (args: string): CommandRunInput => ({ command: 'context-restore', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

/**
 * Files on disk with their last write, what the model was last handed, and what the person read; `store`
 * is the store every window shares, which a test writes as another window; `fail` names the engine calls that
 * throw.
 */
type World = { files: Map<string, { text: string; mtimeMs: number }>; calls: string[]; notes: string[][]; logs: string[]; bar: { open: boolean; lines: string[] }; store: Map<string, unknown>; fail: Set<string> }

/** Throws for an engine call the test made fail; the kit hands the mod `no implementation for <event>`. */
function failIf(w: World, event: string): void {
  if (w.fail.has(event)) throw new Error(`${event} failed`)
}

function world(on: On): World {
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
    fail: new Set(),
  }
  on('store.get', (_, e) => ({ value: w.store.get(e.key) }))
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  mock.env(on, { HOME: '/Users/u' })
  mock.clock(on, { now: T0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // The directory the session started in, which a Bash cd does not move.
  on('session.root', () => ({ value: '/work' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('fs.exists', (_, e) => ({ value: w.files.has(e.path) }))
  on('fs.stat', (_, e) => {
    failIf(w, 'fs.stat')
    return { value: { kind: 'file' as const, size: 1, mtimeMs: w.files.get(e.path)?.mtimeMs ?? 0, isLink: false } }
  })
  on('fs.read', (_, e) => {
    failIf(w, 'fs.read')
    const f = w.files.get(e.path)
    if (f === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: f.text }
  })
  on('skill.prompt', (_, e) => ({ text: e.text }))
  on('tool.call', { tool: 'Read' }, (_, e) => (w.files.has(e.file_path) ? { result: 'text' } : { result: 'no file', isError: true }) as never)
  on('prompt.attachment', (_, e) => ({ text: e.text }))
  on('prompt.submit', (_, e) => { w.notes.push([...(e.context ?? [])]); return { text: e.text } })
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

  test('a call of a skill whose file changed on disk gets the current text in place of the engine\'s copy', async ($, on) => {
    const w = world(on)
    await started($)
    w.files.set(SKILL_FILE, { text: '---\nname: rules-skill\n---\n\n# Rules\n\nRule two.\n', mtimeMs: T0 + 10 })
    expect(await call($, 'rules-skill', SKILL)).toBe(`Base directory for this skill: ${SKILL_DIR}\n\n# Rules\n\nRule two.\n`)
    expect(w.logs).toEqual(['changed on disk, the call got the current text: rules-skill'])
    // Nothing reaches the model between calls: a changed skill waits for its next call.
    await prompt($)
    expect(w.notes.at(-1)).toEqual([])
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
    expect(w.logs).toEqual(['a changed rules file was not read, so the model keeps its earlier text: no implementation for fs.read'])
    expect(w.notes).toEqual([[], []])
    w.fail.delete('fs.read')
    await prompt($)
    expect(w.notes.at(-1)?.[0]?.endsWith('\n\nUse parameters, always.')).toBe(true)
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
    expect(await call($, 'rules-skill', SKILL)).toBe(`Base directory for this skill: ${SKILL_DIR}\n\n# Rules\n\nRule two.\n`)
    await prompt($)
    expect(w.notes.at(-1)?.[0]?.endsWith('\n\nUse parameters, always.')).toBe(true)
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
})
