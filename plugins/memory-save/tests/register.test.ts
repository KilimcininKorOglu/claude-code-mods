import { describe, expect, mock, test, tier, type Engine, type MockClock, type Plugin, type TestBody } from 'claude-code/testing'
import type { ModelForkResult, On, PromptOrigin, SessionStartInput, TurnCompleteInput } from 'claude-code'

/** sidebar as an inline plugin: it adds `$.sidebar`, whose calls the hooks of `seatSidebar` answer. */
const SIDEBAR: Plugin = {
  name: 'sidebar',
  register(on) {
    const stub = async (): Promise<never> => { throw new Error('answered by the test world') }
    on('engine.create', async (_, e, next) => ({ ...(await next(e)), sidebar: { set: stub, clear: stub, isOpen: stub } }))
  },
}

const withSidebar = (name: string, body: TestBody) => test(name, { plugins: [SIDEBAR] }, body)

/** `stream` holds the event entries, `failed` the yellow lines among them, `sections` each drawing of the state section. */
type Bar = { open: boolean; sections: { key: string; lines: string[] }[]; stream: string[]; failed?: string[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; until: string; lines: { text: string; kind?: string }[] }
    const lines = s.lines.map(l => l.text)
    if (bar.open && s.until === 'stream') bar.failed?.push(...s.lines.filter(l => l.kind === 'warn').map(l => l.text))
    if (bar.open && s.until === 'stream') bar.stream.push(...lines)
    else if (bar.open) bar.sections.push({ key: s.key, lines })
    return { value: bar.open }
  })
  on('sidebar.clear', () => ({ value: undefined }))
  on('sidebar.isOpen', () => ({ value: bar.open }))
}

tier('user')

const DIR = '/Users/u/.cli-tweaks/memory/app'
const FILE = `${DIR}/MEMORY.md`
const OLD = `# app

## CRITICAL RULES

- Run \`make test\` before a commit.

## Architecture & Config Facts

## Active Warnings

## Topic Files
`
const session: SessionStartInput = { surface: null, isInteractive: false, cwd: '/src/app/pkg' }
const turn = (agentId?: string): TurnCompleteInput => ({
  answer: 'done',
  durationMs: 10,
  isAborted: false,
  turnId: 't1',
  reason: 'answer',
  agentId,
})
const usage = { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }

type World = {
  files: Map<string, string>
  /** A string is a reply the fork answered with; a fork result is answered as it is. */
  replies: (string | ModelForkResult)[]
  prompts: string[]
  /** The transcript's event lines. */
  logs: string[]
  /** The transcript's state lines, the ones that end with the clock. */
  lines: string[]
  clock: MockClock
  /** The directory the session started in, `session.cwd` when unset. */
  root?: string
  /** The shell's directory, which a Bash `cd` moves. */
  cwd?: string
  /** When set, git answers by the directory it is asked from: the deepest of these top levels that holds it. */
  tops?: string[]
  /** When set, git's common dir as it is, for a layout `tops` cannot tell (a submodule). */
  commonDir?: string
  /** When set, a git call gets no answer and rejects with this text. */
  gitCut?: string
  /** When set, a plugin beneath stops every prompt. */
  drops?: boolean
  /** The paths that are symbolic links, which the engine renames nothing over. */
  links: string[]
  /** When set, every rename is refused, as on a full or read-only disk. */
  isRenameRefused?: boolean
  clockFails?: boolean
}

/** A state line ends with the clock; an event line does not. */
const STATE_LINE = / · (?:\w{3} )?\d\d:\d\d$/

const answer = (exitCode: number, stdout: string, stderr = '') => ({ value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode, stdout, stderr } })

/** What git answers in `dir`: the world's fixed repository, or the deepest of `tops` that holds `dir`. */
function gitAnswer(w: World, argv: readonly string[], dir: string) {
  if (w.gitCut !== undefined) return { deny: w.gitCut }
  const asked = argv.includes('--git-common-dir')
  if (w.tops === undefined) return answer(0, asked ? '/src/app/.git\n' : '')
  const top = w.tops.filter(t => `${dir}/`.startsWith(`${t}/`)).sort((a, b) => b.length - a.length)[0]
  if (top === undefined) return answer(128, '', 'fatal: not a git repository (or any of the parent directories): .git\n')
  return answer(0, `${asked ? (w.commonDir ?? `${top}/.git`) : top}\n`)
}

/** `on` whose `clock.now` answer throws while `fails` says so; the mock clock has no failure option. */
function failingClock(on: On, fails: () => boolean): On {
  const register = on as unknown as (...args: unknown[]) => unknown
  return ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.now') return register(event, ...rest)
    const now = rest.at(-1) as (...args: unknown[]) => unknown
    return register(event, ...rest.slice(0, -1), (...args: unknown[]) => {
      if (fails()) throw new Error('the clock is not readable')
      return now(...args)
    })
  }) as unknown as On
}

function world(on: On, files: Record<string, string> = {}): World {
  const clock = mock.clock(failingClock(on, () => w.clockFails === true), { now: Date.parse('2026-09-18T12:00:00Z') })
  const w: World = { files: new Map(Object.entries(files)), replies: [], prompts: [], logs: [], lines: [], links: [], clock }
  mock.env(on, { HOME: '/Users/u' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: w.root ?? session.cwd }))
  // A Bash `cd` moves the shell's directory, where a process runs when no directory is given.
  on('session.cwd', () => ({ value: w.cwd ?? w.root ?? session.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => (w.drops === true ? { drop: 'held back' } : { text: e.text }))
  on('tool.call', () => ({ result: undefined, text: '' }))
  on('process.run', (_, e) => gitAnswer(w, e.argv, (e as unknown as { init?: { cwd?: string } }).init?.cwd ?? w.cwd ?? w.root ?? session.cwd))
  on('fs.exists', (_, e) => ({ value: w.files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = w.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_, e) => {
    w.files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.stat', (_, e) => ({ value: { kind: 'file' as const, size: 0, mtimeMs: 0, isLink: w.links.includes(e.path) } }))
  on('fs.rename', (_, e) => {
    if (w.isRenameRefused === true || w.links.includes(e.to)) return { deny: 'refused' }
    w.files.set(e.to, w.files.get(e.from) ?? '')
    w.files.delete(e.from)
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    w.files.delete(e.path)
    return { value: undefined }
  })
  on('fs.list', (_, e) => ({
    value: [...w.files.keys()].filter(p => p.startsWith(`${e.path}/`)).map(p => ({ name: p.slice(e.path.length + 1), kind: w.links.includes(p) ? 'other' as const : 'file' as const, size: 0, mtimeMs: 0, isLink: w.links.includes(p) })),
  }))
  on('classic.SessionStart', () => ({}))
  // A fork takes one second of the mock clock, so a test can end turns while it runs.
  on('model.fork', async (_, e) => {
    w.prompts.push(e.prompt)
    await clock.sleep(1000)
    const reply = w.replies.shift() ?? { isAnswered: false, reason: 'nothing-to-fork' }
    return { value: typeof reply === 'string' ? { isAnswered: true, text: reply, usage } : reply }
  })
  on('ui.log', (_, e) => {
    if (e.to !== 'debug') (STATE_LINE.test(e.text) ? w.lines : w.logs).push(e.text)
    return { value: undefined }
  })
  return w
}

/** A turn a prompt of `kind` started, with the given main-loop and subagent tools run inside it. */
async function turnOf($: Engine, kind: string, t: TurnCompleteInput = turn(), tools: (string | undefined)[] = []): Promise<void> {
  await $.prompt.submit({ text: 'go on', origin: { kind } as PromptOrigin, wait: false })
  for (const agentId of tools) await $.tool.call({ tool: 'Read', file_path: '/src/app/a.ts', ...(agentId === undefined ? {} : { agentId }) })
  await $.turn.complete(t)
}

/** A turn the person started. */
const spoken = ($: Engine, t: TurnCompleteInput = turn()): Promise<void> => turnOf($, 'composer', t)

/** The save runs unawaited, so the test moves the clock past each fork before it looks. */
async function settled(w: World, forks: number): Promise<void> {
  for (let i = 0; i < forks; i++) await w.clock.advance(1000)
}

/** A main-loop session start of `source`. */
const started = ($: Engine, source: string): Promise<unknown> => $.classic.SessionStart({ source } as never)

describe('memory-save', () => {
  test('adds a rule to MEMORY.md and names it in the transcript once, with no state line', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Use pnpm."}],"topics":[]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(FILE)).toContain('- Run `make test` before a commit.\n- Use pnpm.\n')
    expect(w.logs).toEqual(['MEMORY.md: 1 added'])
    // The running save passes, and the change's own line already says what it wrote.
    expect(w.lines).toEqual([])
    expect(w.prompts[0]).toContain('<memory_file>\n# app')
  })

  test('with no sidebar, a save writes a state line only when its state changes', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push(
      '{"ops":[]}',
      '{"ops":[]}',
      { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage },
      { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage },
      { isAnswered: false, reason: 'empty-reply', usage },
      '{"ops":[]}',
    )
    await $.session.start(session)
    for (let i = 1; i <= 6; i++) {
      await spoken($)
      await settled(w, 1)
    }
    expect(w.lines).toHaveLength(4)
    expect(w.lines[0]).toMatch(/^no change · /)
    expect(w.lines[1]).toMatch(/^error: the fork got an API error, 529 \(overloaded\) · /)
    expect(w.lines[2]).toMatch(/^error: the fork replied with no text · /)
    expect(w.lines[3]).toMatch(/^no change · /)
  })

  test('a clear, a resume and a fork write the state into the new transcript, a compaction does not', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push(...Array.from({ length: 5 }, () => '{"ops":[]}'))
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    for (const source of ['compact', 'clear', 'resume', 'fork']) {
      await started($, source)
      await spoken($)
      await settled(w, 1)
    }
    expect(w.lines).toHaveLength(4)
    expect(w.lines.every(l => l.startsWith('no change · '))).toBe(true)
  })

  withSidebar('an open sidebar takes the save state and the event line, a closed one leaves both to the transcript', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    const bar: Bar = { open: true, sections: [], stream: [] }
    seatSidebar(on, bar)
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Use pnpm."}],"topics":[]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(bar.sections[0]?.key).toBe('save')
    expect(bar.sections[0]?.lines).toHaveLength(1)
    expect(bar.sections[0]?.lines[0]).toMatch(/^saving… · \d\d:\d\d$/)
    expect(bar.sections.at(-1)?.lines[0]).toMatch(/^\+1 · \d\d:\d\d$/)
    // The second line is the event line the same save wrote, without the section's own name.
    expect(bar.sections.at(-1)?.lines[1]).toBe('1 added')
    expect(bar.stream).toEqual(['1 added'])
    expect(w.lines).toEqual([])
    expect(w.logs).toEqual([])
    bar.open = false
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Use bun."}],"topics":[]}')
    await spoken($)
    await settled(w, 1)
    expect(w.logs).toEqual(['MEMORY.md: 1 added'])
  })

  test('a reload after a cd keeps saving to the memory of the project the session started in', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    const nested = '/src/app/pkg/vendor/lib'
    w.tops = ['/src/app', nested]
    // A reload runs the session start again at the shell's directory: once a nested repository, once a
    // folder outside any.
    for (const [i, cwd] of [nested, '/Users/other'].entries()) {
      w.cwd = cwd
      w.replies.push(`{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Rule ${i}."}]}`)
      await $.session.start({ ...session, cwd })
      await spoken($)
      await settled(w, 1)
      expect(w.files.get(FILE), cwd).toContain(`- Rule ${i}.\n`)
    }
    expect([...w.files.keys()]).toEqual([FILE])
  })

  test('a session started outside any repository keeps its folder name after a cd into one', async ($, on) => {
    const w = world(on)
    w.root = '/Users/u/notes'
    w.tops = ['/src/app']
    w.cwd = '/src/app/pkg'
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Rule."}]}')
    await $.session.start({ ...session, cwd: w.cwd })
    await spoken($)
    await settled(w, 1)
    expect([...w.files.keys()]).toEqual(['/Users/u/.cli-tweaks/memory/notes/MEMORY.md'])
  })

  test('a git that gives no answer opens no memory, is reported, and is asked again at the next save', async ($, on) => {
    // The session starts in /src/app/pkg: named after its folder it would open the memory of a project `pkg`.
    const other = '/Users/u/.cli-tweaks/memory/pkg/MEMORY.md'
    const w = world(on, { [other]: OLD, [FILE]: OLD })
    w.gitCut = 'aborted: still running after 10000ms'
    await $.session.start(session)
    expect(await started($, 'startup')).toEqual({})
    await w.clock.advance(1000)
    expect(w.lines[0]).toStartWith('error: memory not loaded: ')
    await spoken($)
    await settled(w, 1)
    expect(w.prompts).toEqual([])
    expect(w.lines.join('\n')).toContain('still running after 10000ms')
    expect(w.files.get(other)).toBe(OLD)
    w.gitCut = undefined
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Rule."}]}')
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(FILE)).toContain('- Rule.')
    expect(w.files.get(other)).toBe(OLD)
  })

  test('a machine without git names the project after the folder the session started in', async ($, on) => {
    const w = world(on)
    w.gitCut = 'failed to start: ENOENT: Executable not found in $PATH: "git"'
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Rule."}]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect([...w.files.keys()]).toEqual(['/Users/u/.cli-tweaks/memory/pkg/MEMORY.md'])
  })

  test('a session started in a subfolder of a submodule uses the submodule\'s name', async ($, on) => {
    const w = world(on)
    w.root = '/src/app/lib/src'
    w.tops = ['/src/app/lib']
    w.commonDir = '/src/app/.git/modules/lib'
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Rule."}]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect([...w.files.keys()]).toEqual(['/Users/u/.cli-tweaks/memory/lib/MEMORY.md'])
  })

  test('creates the file from the skeleton when the project has no memory', async ($, on) => {
    const w = world(on)
    w.replies.push('{"ops":[{"op":"add","section":"Active Warnings","text":"- The build needs Go 1.23."}]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(FILE)).toContain('## Active Warnings\n\n- The build needs Go 1.23.\n')
    expect(w.logs).toEqual(['MEMORY.md: created, 1 added'])
    expect(w.prompts[0]).toContain('MEMORY.md does not exist yet')
  })

  test('writes nothing and says so when nothing was learned', async ($, on) => {
    const w = world(on)
    w.replies.push('{"ops":[],"topics":[]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.size).toBe(0)
    expect(w.logs).toEqual([])
    expect(w.lines).toHaveLength(1)
    expect(w.lines[0]).toMatch(/^no change · /)
  })

  test('puts a file out of the template into it before the fork reads it, and keeps the old file', async ($, on) => {
    const legacy = '# app\n\n## CRITICAL RULES\n\n- Run `make test`.\n\n## Overview\n\n- Old fact.\n\n## Topic Files\n'
    const w = world(on, { [FILE]: legacy })
    w.replies.push('{"ops":[{"op":"add","section":"Active Warnings","text":"- New warning."}]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(`${DIR}/MEMORY.pre-migration.md`)).toBe(legacy)
    expect(w.logs[0]).toBe('MEMORY.md: put into the four sections (old copy: MEMORY.pre-migration.md)')
    expect(w.prompts[0]).toContain('## Architecture & Config Facts\n\n### Unsorted: Overview\n\n- Old fact.\n\n## Active Warnings')
    expect(w.prompts[0]).toContain('MANDATORY SORT')
    expect(w.files.get(FILE)).toContain('## Active Warnings\n\n- New warning.\n\n## Topic Files')
    expect(w.logs[1]).toBe('MEMORY.md: 1 added')
  })

  test('a line about the file a resume loaded waits until the resumed transcript is on the screen', async ($, on) => {
    const w = world(on, { [FILE]: '# app\n\n## Overview\n\n- Old fact.\n' })
    await $.session.start(session)
    await started($, 'resume')
    await w.clock.settle()
    // A line written in the hook, or right after it, goes with the transcript the person left.
    expect(w.logs).toEqual([])
    await w.clock.advance(1000)
    expect(w.logs).toEqual(['MEMORY.md: put into the four sections (old copy: MEMORY.pre-migration.md)'])
  })

  // AGENTS.md rules 2 and 8: an open sidebar takes the line of a failed step, and the transcript stays clean.
  withSidebar('a save whose state cannot be written says so in the open sidebar', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    const bar = { open: true, sections: [], stream: [], failed: [] as string[] }
    seatSidebar(on, bar)
    await $.session.start(session)
    w.clockFails = true
    await spoken($)
    await w.clock.settle()
    expect(bar.failed).toEqual([expect.stringMatching(/^error: /)])
    expect(w.logs).toEqual([])
  })

  test('a save whose state cannot be written says so, and the next one runs', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    await $.session.start(session)
    w.clockFails = true
    await spoken($)
    await w.clock.settle()
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toStartWith('error: ')
    w.clockFails = false
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Rule."}]}')
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(FILE)).toContain('- Rule.')
  })

  test('appends to a topic file and lists it', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push('{"topics":[{"file":"history.md","append":"- Moved the API."}]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(`${DIR}/history.md`)).toBe('# app: history\n\n- Moved the API.\n')
    expect(w.files.get(FILE)).toContain('## Topic Files\n\n- `history.md`.\n')
  })

  test('a write that fails half way leaves the old file whole, no stray file, and an error', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.isRenameRefused = true
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Use pnpm."}]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect([...w.files]).toEqual([[FILE, OLD]])
    expect(w.lines.at(-1)).toMatch(/^error: .*refused/)
  })

  test('a MEMORY.md that is a link is written through it', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.links.push(FILE)
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Use pnpm."}]}')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(FILE)).toContain('- Use pnpm.')
    expect([...w.files.keys()]).toEqual([FILE])
  })

  test('a topic file that is a link is named to the session like any other', async ($, on) => {
    const w = world(on, { [FILE]: OLD, [`${DIR}/api.md`]: 'a', [`${DIR}/history.md`]: 'h' })
    w.links.push(`${DIR}/history.md`)
    await $.session.start(session)
    expect(JSON.stringify(await started($, 'startup'))).toContain(`Topic files in ${DIR}: api.md, history.md`)
  })

  test('leaves an unreadable reply to the next turn: no state line, one transcript line', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push('I saved it.')
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(FILE)).toBe(OLD)
    expect(w.lines).toEqual([])
    expect(w.logs.at(-1)).toContain("this turn's reply was not read (reply has no JSON object with ops or topics); 2 output tokens")
  })

  test('keeps a reply that is not valid JSON, the last one only, so its cause can be read', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    const broken = '{"ops":[{"op":"add","section":"Active Warnings","text":"- A "quoted" word."}]}'
    w.replies.push('{"ops":[', broken)
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    await spoken($)
    await settled(w, 2)
    expect(w.files.get(`${DIR}/memory-save.failed-reply.txt`)).toBe(broken)
    expect(w.logs.at(-1)).toMatch(/this turn's reply was not read \(reply is not valid JSON \(.+\)\); 2 output tokens, kept in memory-save.failed-reply.txt/)
    expect(w.files.get(FILE)).toBe(OLD)
  })

  test('skips a misquoted line, saves the rest, and names the line to the next fork', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push(
      '{"ops":[{"op":"remove","line":"- **Run `make test` before a commit.**"},{"op":"add","section":"Active Warnings","text":"- New."}]}',
      '{"ops":[{"op":"remove","line":"- **Gone.**"}]}',
    )
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(FILE)).toContain('- New.')
    expect(w.logs).toEqual(['MEMORY.md: 1 added; 1 skipped, not in the file: - **Run `make test` before a commit.**'])
    await spoken($)
    await settled(w, 1)
    expect(w.prompts[1]).toContain('MANDATORY EXACT COPY')
    expect(w.logs.at(-1)).toBe('MEMORY.md: no change; 1 skipped, not in the file: - **Gone.**')
    // Each state already got its own event line.
    expect(w.lines).toEqual([])
  })

  test('writes no line when there is nothing to fork, as in a claude -p that is exiting or after a /clear', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push({ isAnswered: false, reason: 'nothing-to-fork' })
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.prompts).toHaveLength(1)
    expect(w.lines).toEqual([])
    expect(w.logs).toEqual([])
    expect(w.files.get(FILE)).toBe(OLD)
  })

  test('saves after a turn an app drove through the SDK or a Slack ping started, with words alone', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push('{"ops":[]}', '{"ops":[]}')
    await $.session.start(session)
    for (const kind of ['sdk', 'slack-ping']) {
      await turnOf($, kind)
      await settled(w, 1)
    }
    expect(w.prompts).toHaveLength(2)
  })

  test('names the status and kind of an API error, and keeps no failed reply', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage })
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.lines).toHaveLength(1)
    expect(w.lines[0]).toMatch(/^error: the fork got an API error, 529 \(overloaded\)/)
    expect(w.files.has(`${DIR}/memory-save.failed-reply.txt`)).toBe(false)
    expect(w.files.get(FILE)).toBe(OLD)
  })

  test('shows the error when the fork replies with no text', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push({ isAnswered: false, reason: 'empty-reply', usage })
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.lines).toHaveLength(1)
    expect(w.lines[0]).toMatch(/^error: the fork replied with no text/)
  })

  test('refuses a bullet over the character cap and keeps the file', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push(JSON.stringify({ ops: [{ op: 'add', section: 'Active Warnings', text: `- ${'x'.repeat(700)}` }] }))
    await $.session.start(session)
    await spoken($)
    await settled(w, 1)
    expect(w.files.get(FILE)).toBe(OLD)
    expect(w.lines).toEqual([])
    expect(w.logs.at(-1)).toContain('bullet of 702 characters, the limit is 600')
  })

  test('does not save on a subagent turn or an API error turn', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    await $.session.start(session)
    await spoken($, turn('a1'))
    await spoken($, { ...turn(), reason: 'error' })
    await w.clock.settle()
    expect(w.prompts).toEqual([])
  })

  test('skips the save after a turn a plugin or a task notification started and no main-loop tool ran in', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    await $.session.start(session)
    await turnOf($, 'plugin')
    await turnOf($, 'task-notification', turn(), ['agent-1'])
    await w.clock.settle()
    expect(w.prompts).toEqual([])
    expect(w.lines).toEqual([])
  })

  test('a prompt typed over a running turn is saved after the turn it starts itself', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push('{"ops":[]}', '{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- One."}]}', '{"ops":[]}')
    await $.session.start(session)
    await $.prompt.submit({ text: 'count', origin: { kind: 'composer' }, wait: false })
    // Typed while t1 runs: the engine announces it once, here, and starts t2 with it after t1.
    await $.prompt.submit({ text: 'remember this', origin: { kind: 'composer' }, turnId: 't1', wait: false } as never)
    await $.turn.complete(turn())
    await settled(w, 1)
    await $.turn.complete({ ...turn(), turnId: 't2' })
    await settled(w, 1)
    expect(w.files.get(FILE)).toContain('- One.')
    await turnOf($, 'plugin')
    await w.clock.settle()
    expect(w.prompts).toHaveLength(2)
  })

  test('a cleared conversation leaves nothing to save to the next one', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push('{"ops":[]}')
    await $.session.start(session)
    // One save runs, a second turn waits for it, and a third was cut before it ended.
    await spoken($)
    await w.clock.settle()
    await spoken($)
    await w.clock.settle()
    await $.prompt.submit({ text: 'go on', origin: { kind: 'composer' }, wait: false })
    await $.tool.call({ tool: 'Read', file_path: '/src/app/a.ts' })
    await started($, 'clear')
    await settled(w, 2)
    await turnOf($, 'plugin')
    await w.clock.settle()
    expect(w.prompts).toHaveLength(1)
  })

  test('a prompt another plugin stopped starts no turn, so it does not make the next turn worth a save', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    await $.session.start(session)
    w.drops = true
    await $.prompt.submit({ text: 'go on', origin: { kind: 'composer' }, wait: false })
    w.drops = false
    await turnOf($, 'plugin')
    await w.clock.settle()
    expect(w.prompts).toEqual([])
  })

  test('saves after a turn a plugin started when a main-loop tool ran in it', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- One."}]}')
    await $.session.start(session)
    await turnOf($, 'plugin', turn(), [undefined])
    await settled(w, 1)
    expect(w.prompts).toHaveLength(1)
    expect(w.files.get(FILE)).toContain('- One.')
  })

  test('runs one save at a time and one more for a turn that ended during it', async ($, on) => {
    const w = world(on, { [FILE]: OLD })
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- One."}]}')
    w.replies.push('{"ops":[{"op":"add","section":"CRITICAL RULES","text":"- Two."}]}')
    await $.session.start(session)
    await spoken($)
    await spoken($)
    await spoken($)
    await settled(w, 2)
    expect(w.prompts).toHaveLength(2)
    expect(w.prompts[1]).toContain('- One.')
    expect(w.files.get(FILE)).toContain('- One.\n- Two.\n')
  })
})
