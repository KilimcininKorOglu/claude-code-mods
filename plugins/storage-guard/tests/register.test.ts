import { describe, expect, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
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

type Bar = { open: boolean; sections: { key: string; lines: string[] }[] }

function seatSidebar(on: On, bar: Bar): void {
  on('sidebar.set', (_, e) => {
    const s = e as unknown as { key: string; lines: { text: string }[] }
    if (bar.open) bar.sections.push({ key: s.key, lines: s.lines.map(l => l.text) })
    return { value: bar.open }
  })
  on('sidebar.clear', () => ({ value: undefined }))
}

const ROOT = '/Users/u/app'

const run = (args: string): CommandRunInput => ({
  command: 'storage-guard', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

/**
 * `file` is the edited file's text after the edit; `readFails` makes the read fail, `gone` deletes it;
 * `cwd` is the shell's directory, which a Bash `cd` moves, `root` the directory the session started in;
 * `store` is the store every window shares, which a test writes as another window; `storeFails` makes
 * every read of it fail; `startFails` makes the session start beneath the mod fail, `bashFails` a Bash command.
 */
type World = { file: string; readFails: boolean; gone: boolean; reads: number; logs: string[]; cwd: string; root?: string; store: Map<string, unknown>; storeFails?: true; startFails?: true; bashFails?: true; commands: string[] }

function world(on: On): World {
  const w: World = { file: '', readFails: false, gone: false, reads: 0, logs: [], cwd: ROOT, store: new Map(), commands: [] }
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
  // The shell's directory, which a Bash `cd` moves; the mod must not take its root from it.
  on('session.cwd', () => ({ value: w.cwd }))
  on('command.register', (_, e) => {
    w.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('fs.exists', () => ({ value: !w.gone }))
  on('fs.read', () => {
    w.reads++
    if (w.readFails) throw new Error('EACCES')
    return { value: w.file } as never
  })
  on('tool.call', { tool: 'Bash' }, () => {
    if (w.bashFails === true) throw new Error('the command failed beneath')
    return { result: 'ok' } as never
  })
  on('tool.call', { tool: 'Edit' }, () => ({ result: 'ok' }) as never)
  on('tool.call', { tool: 'Write' }, () => ({ result: 'ok' }) as never)
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
}

const SAVE = "localStorage.setItem('token', token)"
const READ = "const theme = sessionStorage.getItem('theme')"
const COOKIE = 'document.cookie = `token=${token}; Secure; SameSite=Lax`'

/** `git rev-parse --show-toplevel` as git answers it in `dir`: `top` when `dir` lies in it, else exit 128. */
function topAnswer(top: string, dir: string) {
  return `${dir}/`.startsWith(`${top}/`)
    ? { exitCode: 0, stdout: `${top}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
    : { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository', isStdoutTruncated: false, isStderrTruncated: false }
}

const edit = ($: Engine, file: string, before: string, after: string) =>
  $.tool.call({ tool: 'Edit', file_path: `${ROOT}/${file}`, old_string: before, new_string: after } as never)

const bash = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command } as never)

describe('storage-guard', () => {
  test('an edit that adds localStorage gets the note with the line in the file', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `import { api } from './api'\n\n${SAVE}\n`
    expect((await edit($, 'src/auth.ts', 'save(token)', SAVE)).context).toEqual([
      "storage-guard: this edit stores data in the browser with localStorage or sessionStorage: src/auth.ts:3. Store it in a cookie instead (document.cookie, or the server's Set-Cookie).",
    ])
    expect(w.logs).toEqual(['browser storage instead of a cookie: src/auth.ts:3'])
  })

  test('a file outside the session directory is shown against the git repository the session started in', async ($, on) => {
    const w = world(on)
    on('process.run', (_, e) => ({ value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: e.argv.includes('--show-toplevel') ? '/Users/u\n' : '', stderr: '' } }))
    await started($)
    w.file = `${SAVE}\n`
    await $.tool.call({ tool: 'Edit', file_path: '/Users/u/web/auth.ts', old_string: 'save(token)', new_string: SAVE } as never)
    expect(w.logs).toEqual(['browser storage instead of a cookie: web/auth.ts:1'])
  })

  test('a reload after a cd keeps showing paths against the directory the session started in', async ($, on) => {
    const w = world(on)
    const nested = `${ROOT}/vendor/lib`
    let top = ROOT
    let gitDown = false
    on('process.run', (_, e) => {
      if (gitDown) throw new Error('git did not run')
      return { value: topAnswer(top, (e as unknown as { init?: { cwd?: string } }).init?.cwd ?? w.cwd) }
    })
    w.root = ROOT
    w.cwd = nested
    w.file = `${SAVE}\n`
    // A reload runs the session start again at the shell's directory: once a nested repository, once a
    // folder outside any.
    for (const [repo, name] of [[nested, 'a'], ['/Users/other', 'b']] as const) {
      top = repo
      await $.session.start({ surface: null, isInteractive: true, cwd: nested })
      await edit($, `src/${name}.ts`, 'save(token)', SAVE)
      expect(w.logs.at(-1), repo).toBe(`browser storage instead of a cookie: src/${name}.ts:1`)
    }
    // Once more where git does not run at all.
    gitDown = true
    await $.session.start({ surface: null, isInteractive: true, cwd: nested })
    await edit($, 'src/c.ts', 'save(token)', SAVE)
    expect(w.logs.at(-1), 'no git').toBe('browser storage instead of a cookie: src/c.ts:1')
  })

  test('an edit before any session start shows its path against the directory the session started in', async ($, on) => {
    const w = world(on)
    w.root = ROOT
    w.cwd = `${ROOT}/vendor/lib`
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    expect(w.logs).toEqual(['browser storage instead of a cookie: src/auth.ts:1'])
  })

  withSidebar('an open sidebar takes the places and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    expect(bar.sections).toEqual([{ key: 'src-auth.ts', lines: ['src/auth.ts:1'] }])
    expect(w.logs).toEqual([])
  })

  test('a Write is numbered from its own content without a read, and a test file is read too', async ($, on) => {
    const w = world(on)
    await started($)
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/auth.test.ts`, content: `import { it } from 'vitest'\n${READ}\n` } as never)
    expect(r.context?.[0]).toContain('localStorage or sessionStorage: src/auth.test.ts:2.')
    expect(w.reads).toBe(0)
  })

  test('no note for a cookie, a non-source file, or when off', async ($, on) => {
    world(on)
    await started($)
    expect((await edit($, 'src/a.ts', 'x', COOKIE)).context).toBe(undefined)
    expect((await edit($, 'notes.md', 'x', SAVE)).context).toBe(undefined)
    expect((await $.command.run(run('off'))).text).toBe('off: edits are not checked')
    expect((await edit($, 'src/a.ts', 'x', SAVE)).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode note · no file is open')
    expect((await $.command.run(run('on'))).text).toBe('on: each edit is checked for localStorage and sessionStorage')
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
  })

  withSidebar('a later edit that moves the data to a cookie closes the finding in green', async ($, on) => {
    const w = world(on)
    const bar: Bar = { open: true, sections: [] }
    seatSidebar(on, bar)
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    w.file = `${COOKIE}\n`
    await edit($, 'src/other.ts', 'x', 'const y = 1')
    expect(bar.sections.at(-1)).toEqual({ key: 'src-auth.ts', lines: ['src/auth.ts', 'src/auth.ts:1'] })
  })

  test('a partial fix keeps the finding open with the places the file holds now', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n${READ}\n`
    await edit($, 'src/auth.ts', 'x', `${SAVE}\n${READ}`)
    await $.command.run(run('mode deny'))
    // The save moved to a cookie and the read moved down a line: one place stands, at its new line.
    w.file = `${COOKIE}\n\n${READ}\n`
    expect((await bash($, 'git push')).deny).toBe(
      'stopped: 1 place(s) store data in localStorage or sessionStorage: src/auth.ts:3. Move the data to a cookie, then run the command again; there is no way around this gate.',
    )
    expect(w.logs.some(l => l.startsWith('the browser storage is gone'))).toBe(false)
    // A commented-out line uses nothing: the finding closes.
    w.file = `${COOKIE}\n\n// ${READ}\n`
    expect((await bash($, 'git push')).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the browser storage is gone from src/auth.ts: src/auth.ts:3')
  })

  test('a file the code deleted closes its finding, and one that cannot be read keeps it', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.command.run(run('mode deny'))
    // The file is there and unreadable: nothing is proven, so the gate holds.
    w.readFails = true
    expect((await bash($, 'git commit -m x')).deny).toContain('src/auth.ts:1')
    w.gone = true
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the browser storage is gone from src/auth.ts: src/auth.ts:1')
  })

  test('in deny mode a commit stops while a file uses the storage, and runs once the file is fixed', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    expect((await $.command.run(run('mode deny'))).text).toBe('mode deny: git commit, push and merge stop while a file uses localStorage or sessionStorage')
    expect((await bash($, 'git commit -m x')).deny).toBe(
      'stopped: 1 place(s) store data in localStorage or sessionStorage: src/auth.ts:1. Move the data to a cookie, then run the command again; there is no way around this gate.',
    )
    expect((await $.command.run(run(''))).text).toBe('on · mode deny · 1 file(s) still use localStorage or sessionStorage')
    expect((await bash($, 'git status')).result).toBe('ok')
    w.file = `${COOKIE}\n`
    expect((await bash($, 'git merge main')).result).toBe('ok')
    expect(w.logs.at(-1)).toBe('the browser storage is gone from src/auth.ts: src/auth.ts:1')
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
    expect((await $.command.run(run('mode note'))).text).toBe('mode note: the places are only reported')
  })

  // A commit's files are known only once it runs: `git add src/auth.ts && git commit` stages the file after
  // any read of the index the gate could make, so the gate stops every commit while a finding stands.
  test('every commit stops while a finding stands, also one whose index holds another file', async ($, on) => {
    const w = world(on)
    on('process.run', (_, e) => {
      const out = e.argv.includes('--show-toplevel') ? `${ROOT}\n` : 'src/other.ts\0'
      return { value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: out, stderr: '' } }
    })
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.command.run(run('mode deny'))
    for (const command of ['git commit -m other', 'git add src/auth.ts && git commit -m x', 'git push']) {
      expect((await bash($, command)).deny, command).toContain('src/auth.ts:1')
    }
  })

  // The engine skips a hook that fails and runs the command, so a gate that cannot measure must stop it itself.
  test('a gate that cannot measure stops a guarded command in deny mode, and lets the rest run', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.command.run(run('mode deny'))
    w.storeFails = true
    const denied = await bash($, 'git commit -m x')
    expect(denied.deny).toMatch(/^stopped: the gate could not measure the open files \(.+\)\. Run the command again; there is no way around this gate\.$/)
    expect(denied.result).toBe(undefined)
    // A command the gate does not guard still runs.
    expect((await bash($, 'git status')).result).toBe('ok')
    // In note mode nothing is stopped, so a gate that cannot measure stops nothing either.
    w.storeFails = undefined
    await $.command.run(run('mode note'))
    w.storeFails = true
    expect((await bash($, 'git commit -m x')).result).toBe('ok')
  })

  // The gate let the command through, so a failure beneath it is the command's own, not a gate that could not measure.
  test('a command the gate let through that fails beneath the mod reaches the caller as it came, in deny mode with a finding open', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.command.run(run('mode deny'))
    const said = w.logs.length
    w.bashFails = true
    await expect(bash($, 'ls')).rejects.toThrow(/^no implementation for tool\.call/)
    expect(w.logs).toHaveLength(said)
  })

  test('a gate that cannot measure stops nothing once the person turned the mod off', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.command.run(run('mode deny'))
    await $.command.run(run('off'))
    w.storeFails = true
    const r = await bash($, 'git commit -m x')
    expect(r.deny).toBe(undefined)
    expect(r.result).toBe('ok')
  })

  // A step of the mod's own that failed lets the session start go on, with one line said once.
  test('a session start whose store read fails goes on, registers the command and says so once', async ($, on) => {
    const w = world(on)
    w.storeFails = true
    await started($)
    expect(w.commands).toEqual(['storage-guard'])
    expect(w.logs).toEqual([expect.stringMatching(/^the session start step failed, no implementation for store\.get/)])
    await started($)
    expect(w.logs).toHaveLength(1)
  })

  // A step that fails does not keep the others from running: the root git answers is still read.
  test('a session start whose store read fails still reads the root paths are shown against', async ($, on) => {
    const w = world(on)
    on('process.run', () => ({ value: { isStdoutTruncated: false, isStderrTruncated: false, exitCode: 0, stdout: '/Users/u\n', stderr: '' } }))
    w.storeFails = true
    await started($)
    w.storeFails = undefined
    w.file = `${SAVE}\n`
    await $.tool.call({ tool: 'Edit', file_path: '/Users/u/web/auth.ts', old_string: 'save(token)', new_string: SAVE } as never)
    expect(w.logs.at(-1)).toBe('browser storage instead of a cookie: web/auth.ts:1')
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
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.store.set('enabled', false)
    await prompt('off')
    // Turned on again, the mod still owes nothing until a turn ends.
    w.store.set('enabled', true)
    await prompt('on')
    expect(notes).toEqual([[], []])
  })

  test('a prompt whose step fails goes through, says so once, and keeps the note owed', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = true
    await prompt('first')
    await prompt('second')
    expect(w.logs.filter(l => l.startsWith('the prompt step failed'))).toEqual([expect.stringMatching(/^the prompt step failed, no implementation for store\.get/)])
    w.storeFails = undefined
    await prompt('third')
    expect(notes).toEqual([[], [], ['storage-guard: 1 place(s) still store data in localStorage or sessionStorage: src/auth.ts:1. Move the data to a cookie, or take the lines out.']])
  })

  // A turn end that cannot measure leaves an open file as it stood: open files are still owed a note.
  test('a turn end that cannot read the store still owes the note of an open file', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    w.storeFails = true
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    w.storeFails = undefined
    await prompt('next')
    await prompt('again')
    expect(notes).toEqual([['storage-guard: 1 place(s) still store data in localStorage or sessionStorage: src/auth.ts:1. Move the data to a cookie, or take the lines out.'], []])
  })

  // An off mod owes nothing; turned on again, it owes a note only after a turn ends.
  test('a turn that ends while the mod is off owes nothing, also once it is on again', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.command.run(run('off'))
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    await $.command.run(run('on'))
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes).toEqual([[]])
  })

  test('a turn end whose step fails keeps its answer, says so once, and measures again once the store answers', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    const end = (turnId: string) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    w.storeFails = true
    expect((await end('t1')).text).toBe('done')
    await end('t2')
    expect(w.logs.slice(1)).toEqual([expect.stringMatching(/^the turn end step failed, no implementation for store\.get/)])
    w.storeFails = undefined
    await end('t3')
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(notes.at(-1)).toEqual(['storage-guard: 1 place(s) still store data in localStorage or sessionStorage: src/auth.ts:1. Move the data to a cookie, or take the lines out.'])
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
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    const said = w.logs.length
    beneath = true
    w.startFails = true
    await expect(started($)).rejects.toThrow(/^no implementation for session\.start/)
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
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    beneath = true
    await expect(prompt('lost')).rejects.toThrow(/^no implementation for prompt\.submit/)
    beneath = false
    await prompt('again')
    expect(notes).toEqual([['storage-guard: 1 place(s) still store data in localStorage or sessionStorage: src/auth.ts:1. Move the data to a cookie, or take the lines out.']])
    await prompt('after')
    expect(notes.at(-1)).toEqual([])
  })

  // A check that fails must not take the edit with it: the edit already ran, so it stands and the person
  // reads once that it went unchecked.
  test('an edit whose check fails stands, and the person reads once that it was not checked', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n`
    w.storeFails = true
    expect(((await edit($, 'src/auth.ts', 'save(token)', SAVE)) as { result?: string }).result).toBe('ok')
    expect(w.logs).toEqual([expect.stringMatching(/^the edit was not checked: .+/)])
    // The engine words the same store failure apart under a Write and an Edit; neither writes a new line.
    const write = () => $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/other.ts`, content: SAVE } as never)
    expect(((await write()) as { result?: string }).result).toBe('ok')
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    expect(w.logs).toHaveLength(1)
    w.storeFails = undefined
    expect((await $.command.run(run(''))).text).toBe('on · mode note · no file is open')
  })

  // The Write hook answers for itself: a first failure under a Write is said, not left to an Edit's line.
  test('a Write whose check fails stands, and the person reads that it was not checked', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n`
    w.storeFails = true
    const r = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/auth.ts`, content: SAVE } as never)
    expect((r as { result?: string }).result).toBe('ok')
    expect(w.logs).toEqual([expect.stringMatching(/^the edit was not checked: .+/)])
  })

  // `mode` is a word of its own, and every word after it is the mode: neither `modedeny` nor `mode deny now`
  // names deny, so the store keeps what it held.
  test('a mode word joined to the next or with more after it is no mode, and the store keeps what it held', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('modedeny'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect((await $.command.run(run('mode deny now'))).text).toBe('mode expects note or deny')
    expect(w.store.has('mode')).toBe(false)
    expect((await $.command.run(run('  mode   deny  '))).text).toBe('mode deny: git commit, push and merge stop while a file uses localStorage or sessionStorage')
    expect(w.store.get('mode')).toBe('deny')
  })

  test('the turn end reads the open file again and the next prompt carries the note', async ($, on) => {
    const w = world(on)
    const notes: string[][] = []
    on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
    on('prompt.submit', (_, e) => {
      notes.push([...(e.context ?? [])])
      return { text: e.text }
    })
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
    // No turn has ended yet, so the model is owed nothing.
    await prompt('first')
    expect(notes[0]).toEqual([])
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    await prompt('second')
    expect(notes[1]?.[0]).toBe('storage-guard: 1 place(s) still store data in localStorage or sessionStorage: src/auth.ts:1. Move the data to a cookie, or take the lines out.')
    // One note per turn: the next prompt without a turn in between carries none.
    await prompt('third')
    expect(notes[2]).toEqual([])
    w.file = `${COOKIE}\n`
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect(w.logs.at(-1)).toBe('the browser storage is gone from src/auth.ts: src/auth.ts:1')
    await prompt('fourth')
    expect(notes[3]).toEqual([])
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    w.file = `${SAVE}\n`
    await edit($, 'src/auth.ts', 'save(token)', SAVE)
    // Every window shares the store: another one turned deny mode on, and this one never ran the command.
    w.store.set('mode', 'deny')
    expect((await bash($, 'git push')).deny).toContain('src/auth.ts:1')
    w.store.set('enabled', false)
    expect((await bash($, 'git push')).result).toBe('ok')
    expect((await edit($, 'src/other.ts', 'save(token)', SAVE)).context).toBe(undefined)
    expect((await $.command.run(run(''))).text).toBe('off · mode deny · 1 file(s) still use localStorage or sessionStorage')
  })

  test('a failed read leaves the line number out and is logged once', async ($, on) => {
    const w = world(on)
    await started($)
    w.readFails = true
    expect((await edit($, 'src/a.ts', 'x', SAVE)).context?.[0]).toContain('sessionStorage: src/a.ts. Store')
    await edit($, 'src/b.ts', 'x', SAVE)
    const read = w.logs.filter(l => l.startsWith('the edited file was not read'))
    expect(read).toHaveLength(1)
  })
})
