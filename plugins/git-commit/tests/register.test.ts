import { describe, expect, mock, test, tier, type Engine, type Plugin, type TestBody } from 'claude-code/testing'
import type { CommandRunInput, On, ProcessRunResult } from 'claude-code'

import { joinPath } from '../hooks/command'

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

const ROOT = '/repo'
const INDEX = `${ROOT}/.git/index`

// Built at run time, so this file holds no line the gate itself reads as a secret.
const AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP'

/**
 * A repository in memory. `staged` is the real index; `indexes` holds each temporary index file by path,
 * and `trees` each tree written from one, as the paths that differ from HEAD;
 * `content` is the added lines per path; `realAdds` records a `git add` that ran without a temporary index,
 * which the mod must never run, and `locking` a git call that may lock the real index.
 */
type World = {
  /** The temporary index files cannot be deleted. */
  rmFails?: true
  store: Map<string, unknown>
  logs: string[]
  ran: string[]
  gitCalls: string[][]
  locking: string[][]
  subjects: string[]
  status: string
  staged: string[]
  modified: string[]
  untracked: string[]
  content: Record<string, string[]>
  ignored: Record<string, { source: string; line: string; pattern: string }>
  dirs: Set<string>
  existsThrows: Set<string>
  files: Record<string, string>
  indexes: Map<string, Set<string>>
  trees: Map<string, Set<string>>
  removed: string[]
  realAdds: string[][]
  noprefix: boolean
  cutPatch: boolean
  storeThrows: boolean
  offDuringRun: boolean
  /** What happens while git answers a call of the mod. */
  duringGit?: () => Promise<unknown>
}

type Git = { args: string[]; cwd: string; index?: string; stdin: string }
type Answer = ProcessRunResult

const ok = (stdout = ''): Answer => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const failed = (exitCode = 1): Answer => ({ ...ok(), exitCode })

/** A path as the repository names it, from the directory git ran in. */
const repoPath = (cwd: string, path: string) => joinPath(cwd, path).slice(ROOT.length + 1)

/** The paths after `--`, or every word that is not an option. */
const operands = (args: readonly string[]) => (args.includes('--') ? args.slice(args.indexOf('--') + 1) : args.filter(a => !a.startsWith('-')))

/** The paths an index holds changes for: a temporary one, or the real index. */
const held = (w: World, g: Git) => [...(g.index === undefined ? w.staged : (w.indexes.get(g.index) ?? []))]

/** The patch as git writes it: `diff.noprefix` drops `a/` and `b/` unless the call names its prefixes. */
function patchOf(w: World, g: Git, names: readonly string[]): string {
  const [a, b] = w.noprefix && !g.args.includes('--dst-prefix=b/') ? ['', ''] : ['a/', 'b/']
  return names.map(p => {
    const lines = w.content[p] ?? ['x']
    return [`diff --git ${a}${p} ${b}${p}`, `--- ${a}${p}`, `+++ ${b}${p}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map(l => `+${l}`)].join('\n')
  }).join('\n')
}

/** The tree a git call names, as the paths that differ from HEAD; HEAD itself has none. */
const treeIn = (w: World, g: Git) => g.args.map(a => w.trees.get(a.replace('--source=', ''))).find(t => t !== undefined) ?? new Set<string>()

function diffAnswer(w: World, g: Git): Answer {
  const base = treeIn(w, g)
  const names = held(w, g).filter(p => !base.has(p))
  if (g.args.includes('--name-only')) return ok(names.join('\0'))
  if (g.args.includes('--numstat')) return ok(names.map(p => `${(w.content[p] ?? ['x']).length}\t0\t${p}`).join('\0'))
  return { ...ok(patchOf(w, g, names)), isStdoutTruncated: w.cutPatch }
}

function checkIgnore(w: World, g: Git): Answer {
  const hits = g.stdin.split('\0').filter(p => w.ignored[p] !== undefined)
  const out = hits.map(p => { const h = w.ignored[p]; return `${h?.source}\0${h?.line}\0${h?.pattern}\0${p}\0` }).join('')
  return hits.length > 0 ? ok(out) : failed()
}

/** `git add`, and the calls that take paths out of the index, into a temporary index; into the real one they are recorded as a fault. */
function stage(w: World, g: Git): Answer {
  if (g.index === undefined) {
    w.realAdds.push(g.args)
    return ok()
  }
  const index = w.indexes.get(g.index) ?? new Set<string>()
  w.indexes.set(g.index, index)
  const paths = g.args.includes('-u') ? w.modified : operands(g.args.slice(1)).map(p => repoPath(g.cwd, p))
  for (const p of paths) {
    if (g.args[0] !== 'add' && !treeIn(w, g).has(p)) index.delete(p)
    else index.add(p)
  }
  return ok()
}

function revParse(g: Git): Answer {
  if (g.args.includes('--show-toplevel')) return ok(`${ROOT}\n`)
  if (g.args.includes('--git-path')) return ok(`${INDEX}\n`)
  return ok('abc123\n')
}

function readTree(w: World, g: Git): Answer {
  if (g.index !== undefined) w.indexes.set(g.index, new Set(treeIn(w, g)))
  return ok()
}

/** `git write-tree` of a temporary index; of the real one it is recorded as a fault. */
function writeTree(w: World, g: Git): Answer {
  if (g.index === undefined) w.realAdds.push(g.args)
  const tree = `tree${w.trees.size + 1}`
  w.trees.set(tree, new Set(held(w, g)))
  return ok(`${tree}\n`)
}

/** Each git subcommand the mod runs, answered from the world; `g.args` starts at the subcommand. */
const ANSWERS: Record<string, (w: World, g: Git) => Answer> = {
  'rev-parse': (_, g) => revParse(g),
  log: w => ok(w.subjects.join('\n')),
  status: w => ok(w.status),
  diff: diffAnswer,
  'check-ignore': checkIgnore,
  'cat-file': (w, g) => ok((w.content[(g.args.at(-1) ?? '').replace(':0:', '')] ?? ['x']).join('\n')),
  'ls-files': (w, g) => ok([...w.untracked, ...(g.args.includes('--cached') ? w.modified : [])].filter(p => operands(g.args).some(o => p === o || p.startsWith(`${o}/`))).join('\0')),
  add: stage,
  rm: stage,
  restore: stage,
  reset: stage,
  'read-tree': readTree,
  'write-tree': writeTree,
}

function gitAnswer(w: World, g: Git): Answer {
  const at = g.args.findIndex((a, i) => !a.startsWith('-') && g.args[i - 1] !== '-c')
  const answer = ANSWERS[g.args[at] ?? '']
  return answer === undefined ? ok() : answer(w, { ...g, args: g.args.slice(at) })
}

function recordGit(w: World, argv: readonly string[], env: Record<string, string | null> | undefined): void {
  w.gitCalls.push([...argv])
  if (env?.GIT_OPTIONAL_LOCKS !== '0') w.locking.push([...argv])
}

function hostAnswer(w: World, argv: readonly string[]): Answer {
  if (argv[0] === 'cp') w.indexes.set(argv.at(-1) ?? '', new Set(w.staged))
  if (argv[0] !== 'rm') return ok()
  w.removed.push(...operands(argv))
  return w.rmFails === true ? failed() : ok()
}

function world(on: On): World {
  const w: World = {
    store: new Map(), logs: [], ran: [], gitCalls: [], locking: [], subjects: ['feat(a): add x', 'fix(b): stop y', 'docs: note z'], status: '## main\0',
    staged: [], modified: [], untracked: [], content: {}, ignored: {}, dirs: new Set(), existsThrows: new Set(), files: {}, indexes: new Map(), trees: new Map(), removed: [], realAdds: [], noprefix: false, cutPatch: false, storeThrows: false, offDuringRun: false,
  }
  mock.env(on, { HOME: '/Users/u' })
  on('store.get', (_, e) => {
    if (w.storeThrows) throw new Error('refused')
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: ROOT }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('fs.exists', (_, e) => {
    if (w.existsThrows.has(e.path)) throw new Error('refused')
    return { value: e.path === INDEX || w.dirs.has(e.path) || w.files[e.path] !== undefined }
  })
  on('fs.stat', (_, e) => {
    if (!w.dirs.has(e.path) && w.files[e.path] === undefined) throw new Error('ENOENT')
    return { value: { kind: w.dirs.has(e.path) ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink: false } } as never
  })
  on('fs.read', (_, e) => {
    const text = w.files[e.path]
    if (text === undefined) throw new Error('ENOENT')
    return { value: text } as never
  })
  on('process.run', async (_, e) => {
    if (e.argv[0] !== 'git') return { value: hostAnswer(w, e.argv) }
    await w.duringGit?.()
    recordGit(w, e.argv, e.init?.env)
    const g: Git = { args: e.argv.slice(1), cwd: e.init?.cwd ?? ROOT, index: e.init?.env?.GIT_INDEX_FILE, stdin: e.init?.stdin ?? '' }
    return { value: gitAnswer(w, g) }
  })
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    w.ran.push(e.command)
    if (w.offDuringRun) w.store.set('enabled', false)
    return { result: 'ok' } as never
  })
  on('tool.call', { tool: 'Skill' }, (_, e) => ({ result: { success: true, commandName: e.skill }, text: `Launching skill: ${e.skill}` }) as never)
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('classic.SessionStart', () => ({}) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
  on('skill.prompt', (_, e) => ({ text: e.text }))
  on('attribution.text', (_, e) => ({ text: e.text }))
  return w
}

async function started($: Engine): Promise<void> {
  await $.session.start({ surface: null, isInteractive: true, cwd: ROOT })
}

const run = (args: string): CommandRunInput => ({
  command: 'git-commit', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
})

const bash = ($: Engine, command: string, agentId?: string) => $.tool.call({ tool: 'Bash', command, ...(agentId === undefined ? {} : { agentId }) } as never)
const openSkill = ($: Engine, args = '', agentId?: string) => $.tool.call({ tool: 'Skill', skill: 'git-commit:commit', args, ...(agentId === undefined ? {} : { agentId }) } as never)
const say = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
const endTurn = ($: Engine, agentId?: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', ...(agentId === undefined ? {} : { agentId }) } as never)

const COMMIT = 'git commit -m "fix(b): stop the leak"'

describe('the skill gate', () => {
  test('a commit the skill did not open stops, and runs once the skill is opened in the turn', async ($, on) => {
    const w = world(on)
    await started($)
    const denied = await bash($, COMMIT)
    expect(denied.deny).toContain('A git commit runs only after the git-commit:commit skill was opened in this turn')
    expect(denied.deny?.endsWith('There is no way around this gate.')).toBe(true)
    expect(w.logs).toEqual(['stopped: skill not opened'])
    expect(w.ran).toEqual([])
    await openSkill($)
    expect((await bash($, COMMIT)).result).toBe('ok')
    expect(w.ran).toEqual([COMMIT])
  })

  test('the skill opens only its own loop, and only until that loop\'s turn ends', async ($, on) => {
    world(on)
    await started($)
    await openSkill($)
    expect((await bash($, COMMIT, 'agent-1')).deny).toContain('skill was opened in this turn, by this agent')
    await openSkill($, '', 'agent-1')
    expect((await bash($, COMMIT, 'agent-1')).result).toBe('ok')
    await endTurn($)
    expect((await bash($, COMMIT)).deny).toContain('git-commit:commit')
    expect((await bash($, COMMIT, 'agent-1')).result).toBe('ok')
    await endTurn($, 'agent-1')
    expect((await bash($, COMMIT, 'agent-1')).deny).toContain('git-commit:commit')
  })

  test('a typed /git-commit:commit opens the main loop with the options it names', async ($, on) => {
    world(on)
    await started($)
    await say($, '/git-commit:commit --amend')
    await $.turn.start({ text: 'x', turnId: 't1' })
    expect((await bash($, `${COMMIT} --amend`)).result).toBe('ok')
    expect((await bash($, `${COMMIT} --no-verify`)).deny).toContain('--no-verify')
  })

  test('a /git-commit:commit typed while a turn runs opens the turn it starts, not the running one', async ($, on) => {
    world(on)
    await started($)
    await $.turn.start({ text: 'x', turnId: 't1' })
    await say($, '/git-commit:commit')
    expect((await bash($, COMMIT)).deny).toContain('skill was opened in this turn')
    await $.turn.start({ text: 'x', turnId: 'a1', agentId: 'agent-1' } as never)
    expect((await bash($, COMMIT, 'agent-1')).deny).toContain('skill was opened in this turn')
    await endTurn($)
    await $.turn.start({ text: 'x', turnId: 't2' })
    expect((await bash($, COMMIT)).result).toBe('ok')
    await endTurn($)
    await $.turn.start({ text: 'x', turnId: 't3' })
    expect((await bash($, COMMIT)).deny).toContain('skill was opened in this turn')
  })

  test('a new conversation asks for the skill and the push again, and a compaction does not', async ($, on) => {
    world(on)
    await started($)
    const change = (source: string, agent_id?: string) => $.classic.SessionStart({ hook_event_name: 'SessionStart', source, session_id: 's2', transcript_path: '/Users/u/s2.jsonl', cwd: ROOT, ...(agent_id === undefined ? {} : { agent_id }) } as never)
    for (const source of ['clear', 'resume', 'fork']) {
      await say($, 'commit and push')
      await openSkill($)
      await change('compact')
      await change(source, 'agent-1')
      expect((await bash($, `${COMMIT} && git push`)).result, source).toBe('ok')
      await change(source)
      expect((await bash($, COMMIT)).deny, source).toContain('skill was opened in this turn')
      expect((await bash($, 'git push')).deny, source).toContain('push')
    }
  })

  test('a flag the skill gates needs the option that opens it', async ($, on) => {
    world(on)
    await started($)
    await openSkill($)
    expect((await bash($, `${COMMIT} --no-verify`)).deny).toContain('`--no-verify` skips the repository\'s hooks')
    expect((await bash($, `HUSKY=0 ${COMMIT}`)).deny).toContain('`HUSKY=0` switches the repository\'s hooks off')
    await openSkill($, '--no-verify')
    expect((await bash($, `${COMMIT} --no-verify`)).result).toBe('ok')
    expect((await bash($, `${COMMIT} --allow-empty`)).deny).toContain('--allow-empty')
  })
})

describe('staging', () => {
  test('explicit paths pass; a dot, -A and a directory stop; --all opens them', async ($, on) => {
    const w = world(on)
    w.dirs.add(`${ROOT}/src`)
    await started($)
    expect((await bash($, 'git add src/a.ts README.md')).result).toBe('ok')
    expect((await bash($, 'git add .')).deny).toContain('`.` names a whole directory tree')
    expect((await bash($, 'git add -A')).deny).toContain('`git add -A` stages every change')
    expect((await bash($, 'git add src')).deny).toContain('`src` is a directory')
    expect((await bash($, 'git add -p src/a.ts')).deny).toContain('interactively')
    await openSkill($, '--all')
    expect((await bash($, 'git add -A')).result).toBe('ok')
    expect((await bash($, 'git add src')).result).toBe('ok')
  })

  test('a file whose own name holds brackets is a file, and a bracket pattern stays a glob', async ($, on) => {
    const w = world(on)
    w.modified = ['app/[id]/page.tsx']
    await started($)
    await openSkill($)
    expect((await bash($, "git add 'app/[id]/page.tsx'")).result).toBe('ok')
    expect((await bash($, `${COMMIT} -- 'app/[id]/page.tsx'`)).result).toBe('ok')
    expect((await bash($, "git add 'src/[ab].ts'")).deny).toContain('`src/[ab].ts` is a glob')
    expect((await bash($, "git add 'app/[id]'")).deny).toContain('`app/[id]` is a glob')
    expect((await bash($, "git add . 'app/[id]/page.tsx'")).deny).toContain('`.` names a whole directory tree')
  })

  test('a path under ~ is measured in the home directory', async ($, on) => {
    const w = world(on)
    w.dirs.add('/Users/u/repo/src')
    await started($)
    expect((await bash($, 'cd ~/repo && git add src')).deny).toContain('`src` is a directory')
  })

  test('the new files a git add stages reach the model as a note, and the command runs', async ($, on) => {
    const w = world(on)
    w.untracked = ['new.ts']
    await started($)
    const r = await bash($, 'git add new.ts old.ts')
    expect(r.result).toBe('ok')
    expect(r.context?.[0]).toContain('git add stages 1 untracked file(s): new.ts')
    expect(w.logs).toEqual(['noted: 1 new file(s) staged'])
  })

  test('git add -f of an ignored path stops and names the ignore file and line', async ($, on) => {
    const w = world(on)
    w.ignored['CLAUDE.md'] = { source: '/home/u/.gitignore_global', line: '5', pattern: 'CLAUDE.md' }
    await started($)
    expect((await bash($, 'git add -f CLAUDE.md')).deny).toContain('`git add -f` forces `CLAUDE.md`, which /home/u/.gitignore_global:5 (`CLAUDE.md`) ignores')
    expect((await bash($, 'git add -f src/a.ts')).result).toBe('ok')
  })
})

describe('what the commit records', () => {
  test('a secret file this command stages stops the commit, and the real index is never written', async ($, on) => {
    const w = world(on)
    await started($)
    await openSkill($)
    const denied = await bash($, `git add .env src/a.ts && ${COMMIT}`)
    expect(denied.deny).toContain('The commit holds `.env`, a file name that holds credentials')
    expect(w.realAdds).toEqual([])
    expect(w.removed.every(p => p.startsWith(`${INDEX}.git-commit-`))).toBe(true)
    expect(w.removed.length).toBeGreaterThan(0)
  })

  test('a .pem of public certificates passes, and any other .pem stops', async ($, on) => {
    const w = world(on)
    const cert = ['-----BEGIN CERTIFICATE-----', 'TUlJQ0lU+/Q0M==', '-----END CERTIFICATE-----']
    const key = ['-----BEGIN ' + 'ENCRYPTED PRIVATE KEY-----', 'TUlJQ0lU', '-----END ENCRYPTED PRIVATE KEY-----']
    await started($)
    await openSkill($)
    for (const lines of [cert, ['# Example Root', ...cert, '', ...cert]]) {
      w.content['certs/ca.pem'] = lines
      expect((await bash($, `git add certs/ca.pem && ${COMMIT}`)).deny).toBe(undefined)
    }
    for (const lines of [key, [...cert, ...key], cert.slice(0, 2), cert.slice(1), ['raw secret', ...cert], []]) {
      w.content['certs/ca.pem'] = lines
      expect((await bash($, `git add certs/ca.pem && ${COMMIT}`)).deny, lines.join('|')).toContain('The commit holds `certs/ca.pem`')
    }
    w.content['certs/ca.key'] = cert
    expect((await bash($, `git add certs/ca.key && ${COMMIT}`)).deny).toContain('The commit holds `certs/ca.key`')
  })

  test('a --continue that commits the index is stopped by a secret file, and needs no skill or message', async ($, on) => {
    const w = world(on)
    await started($)
    for (const line of ['git rebase --continue', 'GIT_EDITOR=true git merge --continue', 'git cherry-pick --cont', 'git revert --continue', 'git am --resolved']) {
      expect((await bash($, `git add src/a.ts credentials.json && ${line}`)).deny, line).toContain('The commit holds `credentials.json`')
      const r = await bash($, `git add src/a.ts && ${line}`)
      expect([r.deny, r.context], line).toEqual([undefined, undefined])
    }
    w.staged = ['credentials.json']
    expect((await bash($, 'git rebase --continue')).deny).toContain('The commit holds `credentials.json`')
    expect((await bash($, 'git rebase --abort')).deny).toBe(undefined)
    expect(w.realAdds).toEqual([])
  })

  test('a secret line stops the commit, named by place and kind, never by value', async ($, on) => {
    const w = world(on)
    w.staged = ['src/a.ts']
    w.content['src/a.ts'] = [`const key = "${AWS}"`]
    await started($)
    await openSkill($)
    const denied = await bash($, COMMIT)
    expect(denied.deny).toContain('src/a.ts:1 (AWS access key)')
    expect(denied.deny?.includes(AWS)).toBe(false)
  })

  test('a secret line is found whatever the person\'s diff.noprefix setting is', async ($, on) => {
    const w = world(on)
    w.noprefix = true
    w.staged = ['src/a.ts']
    w.content['src/a.ts'] = [`const key = "${AWS}"`]
    await started($)
    await openSkill($)
    expect((await bash($, COMMIT)).deny).toContain('src/a.ts:1 (AWS access key)')
  })

  test('a diff the engine cut is checked as far as it goes, and the model reads that the rest was not', async ($, on) => {
    const w = world(on)
    w.cutPatch = true
    w.staged = ['src/a.ts']
    await started($)
    await openSkill($)
    expect((await bash($, COMMIT)).context?.[0]).toContain('The mod did not measure every added line')
    w.content['src/a.ts'] = [`const key = "${AWS}"`]
    expect((await bash($, COMMIT)).deny).toContain('src/a.ts:1 (AWS access key)')
  })

  test('an ignored path the index holds stops the commit, and -a is measured with the tracked changes', async ($, on) => {
    const w = world(on)
    w.modified = ['AGENTS.md']
    w.ignored['AGENTS.md'] = { source: '/home/u/.gitignore_global', line: '3', pattern: 'AGENTS.md' }
    await started($)
    await openSkill($, '--modified')
    expect((await bash($, 'git commit -am "docs: note it"')).deny).toContain('The commit holds `AGENTS.md`, which /home/u/.gitignore_global:3 (`AGENTS.md`) ignores')
    expect(w.realAdds).toEqual([])
  })

  test('what the command takes out of the index before the commit is not held against it', async ($, on) => {
    const w = world(on)
    w.staged = ['.env', 'src/a.ts']
    await started($)
    await openSkill($)
    expect((await bash($, COMMIT)).deny).toContain('The commit holds `.env`')
    for (const first of ['git restore --staged -- .env', 'git rm .env', 'git reset -q', 'git reset -q HEAD -- .env']) expect((await bash($, `${first} && ${COMMIT}`)).deny, first).toBe(undefined)
    expect((await bash($, `git reset -q && git add .env && ${COMMIT}`)).deny).toContain('The commit holds `.env`')
    expect(w.realAdds).toEqual([])
  })

  test('each commit of a command is measured on its own, against the commit before it', async ($, on) => {
    const w = world(on)
    w.content['plugins/a/x.ts'] = Array.from({ length: 90 }, (_, i) => `line ${i}`)
    w.content['plugins/b/y.ts'] = Array.from({ length: 90 }, (_, i) => `line ${i}`)
    await started($)
    await openSkill($)
    const [a, b] = ['plugins/a/x.ts', 'plugins/b/y.ts']
    const twice = [
      `git add ${a} && ${COMMIT} && git add ${b} && ${COMMIT}`,
      `${COMMIT} -- ${a} && ${COMMIT} -- ${b}`,
      `${COMMIT} -- ${a} && git add ${b} && ${COMMIT}`,
      `git add ${a} && ${COMMIT} && git add src/c.ts && git reset -q && git add ${b} && ${COMMIT}`,
      `git add ${a} && ${COMMIT} && git add ${b} .env && git restore --staged -- .env && ${COMMIT}`,
    ]
    for (const command of twice) {
      const r = await bash($, command)
      expect(r.deny, command).toBe(undefined)
      expect(r.context, command).toBe(undefined)
    }
    expect((await bash($, `git add ${a} && ${COMMIT} && git add .env && ${COMMIT}`)).deny).toContain('The commit holds `.env`')
    expect(w.realAdds).toEqual([])
  })

  test('a commit after an index change the mod cannot repeat runs with a note, not on an old measure', async ($, on) => {
    const w = world(on)
    w.staged = ['.env']
    await started($)
    await openSkill($)
    expect((await bash($, `git stash && ${COMMIT}`)).context?.[0]).toContain('The mod did not measure what the commit holds')
  })

  test('a large commit across two packages runs with notes', async ($, on) => {
    const w = world(on)
    w.staged = ['plugins/a/x.ts', 'plugins/b/y.ts']
    w.content['plugins/a/x.ts'] = Array.from({ length: 120 }, (_, i) => `line ${i}`)
    await started($)
    await openSkill($)
    const r = await bash($, COMMIT)
    expect(r.result).toBe('ok')
    expect(r.context?.[0]).toContain('The commit changes 121 lines')
    expect(r.context?.[0]).toContain('The commit touches 2 areas (plugins/a, plugins/b)')
  })
})

describe('the message', () => {
  test('a subject that breaks the repository style, the length or the period rule stops', async ($, on) => {
    world(on)
    await started($)
    await openSkill($)
    const denied = await bash($, 'git commit -m "Fix the leak."')
    expect(denied.deny).toContain('This repository writes conventional subjects (3 of the last 3 subjects)')
    expect(denied.deny).toContain('ends with a period')
  })

  test('an AI signature in a heredoc message stops', async ($, on) => {
    world(on)
    await started($)
    await openSkill($)
    const command = 'git commit -m "$(cat <<\'EOF\'\nfix(b): stop the leak\n\nCo-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>\nEOF\n)"'
    expect((await bash($, command)).deny).toContain('AI signature line (`Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`)')
  })

  test('a message file the command itself writes is read from the command, not from its old text', async ($, on) => {
    const w = world(on)
    w.files[`${ROOT}/msg.txt`] = 'an old message.'
    await started($)
    await openSkill($)
    expect((await bash($, "cat > msg.txt <<'EOF'\nfix(b): stop the leak\nEOF\ngit commit -F msg.txt")).context).toBe(undefined)
    expect((await bash($, "cat <<'EOF' > \"$T/m\"\nfix(b): stop the leak.\nEOF\ngit commit -F \"$T/m\"")).deny).toContain('ends with a period')
    expect((await bash($, 'git log -1 --format=%B > msg.txt; git commit -F msg.txt')).context?.[0]).toContain('the message file msg.txt was not read')
  })

  test('a commit in a repository the command does not name is still held to the rules that need no history', async ($, on) => {
    world(on)
    await started($)
    await openSkill($)
    expect((await bash($, `cd "$D" && git commit -m "fix: ${'x'.repeat(80)}"`)).deny).toContain('the skill\'s limit is 72')
    expect((await bash($, 'cd "$D" && git commit -m "Any style"')).context?.[0]).toContain('The mod did not measure what the commit holds: the command does not say which repository it runs in.')
  })

  test('a message the command does not say runs with a note', async ($, on) => {
    world(on)
    await started($)
    await openSkill($)
    const r = await bash($, 'git commit -F msg.txt')
    expect(r.result).toBe('ok')
    expect(r.context?.[0]).toContain('The mod did not measure the commit message: the message file msg.txt was not read.')
  })
})

describe('push, branches and config', () => {
  test('a push runs only when the person asked for it or the skill was opened with --push', async ($, on) => {
    world(on)
    await started($)
    await say($, 'commitle')
    expect((await bash($, 'git push')).deny).toContain('The user did not ask for a push')
    await say($, 'commitle ve push et')
    expect((await bash($, 'git push')).result).toBe('ok')
    await say($, 'commitle')
    await openSkill($, '--push')
    expect((await bash($, 'git push origin main')).result).toBe('ok')
  })

  test('a branch operation runs only when the person asked for one, and a file restore always runs', async ($, on) => {
    const w = world(on)
    w.files[`${ROOT}/src/a.ts`] = 'x'
    await started($)
    await say($, 'commitle')
    expect((await bash($, 'git checkout -b feature')).deny).toContain('creates, switches or renames a branch')
    expect((await bash($, 'git switch main')).deny).toContain('git switch main')
    expect((await bash($, 'git checkout main')).deny).toContain('git checkout main')
    expect((await bash($, 'git checkout src/a.ts')).result).toBe('ok')
    expect((await bash($, 'git branch --show-current')).result).toBe('ok')
    await say($, 'yeni bir branch aç')
    expect((await bash($, 'git checkout -b feature')).result).toBe('ok')
  })

  test('a checkout whose path git cannot resolve is denied, not run, when the gate read throws', async ($, on) => {
    const w = world(on)
    // $.fs.exists rejects for a refused or network location; the gate must fall back, not crash or let it run.
    w.existsThrows.add(`${ROOT}/netpath`)
    await started($)
    await say($, 'commitle')
    expect((await bash($, 'git checkout netpath')).deny).toContain('creates, switches or renames a branch')
    expect(w.ran).toEqual([])
  })

  test('a git config write and -c core.hooksPath stop, and a read runs', async ($, on) => {
    world(on)
    await started($)
    await openSkill($, '--no-verify')
    expect((await bash($, 'git config user.name x')).deny).toContain('changes a setting')
    expect((await bash($, 'git config --get user.name')).result).toBe('ok')
    expect((await bash($, `git -c core.hooksPath=/dev/null ${COMMIT.slice(4)}`)).deny).toContain('core.hooksPath')
    expect((await bash($, 'git rebase -i HEAD~2')).deny).toContain('interactive editor')
  })

  test('a read-only git command measures nothing', async ($, on) => {
    const w = world(on)
    await started($)
    const r = await bash($, 'git status && git log --oneline -5 && git diff HEAD')
    expect(r.result).toBe('ok')
    expect(r.context).toBe(undefined)
    expect(w.gitCalls).toEqual([])
  })
})

describe('mode, settings and the other channels', () => {
  test('the note mode lets a rule break run and tells the model which rule it broke', async ($, on) => {
    const w = world(on)
    await started($)
    expect((await $.command.run(run('mode note'))).text).toBe('mode note: a git command that breaks the skill runs, and the model reads which rule it broke')
    const r = await bash($, COMMIT)
    expect(r.result).toBe('ok')
    expect(r.context?.[0]).toContain('this command broke the git-commit:commit skill (the mode is note, so it ran)')
    expect(w.logs).toEqual(['noted: skill not opened'])
  })

  test('a check that fails stops the calls the mod rules on, and runs every other command', async ($, on) => {
    const w = world(on)
    await started($)
    await openSkill($)
    w.storeThrows = true
    expect((await bash($, COMMIT)).deny).toContain('The mod could not check this command')
    expect(w.logs).toEqual(['stopped: check failed'])
    expect((await bash($, 'git status')).result).toBe('ok')
    expect(w.ran).toEqual(['git status'])
    w.storeThrows = false
    await $.command.run(run('mode note'))
    w.storeThrows = true
    expect((await bash($, COMMIT)).result).toBe('ok')
  })

  test('the command shows and sets the state', async ($, on) => {
    world(on)
    await started($)
    expect((await $.command.run(run(''))).text).toBe('on · mode deny')
    expect((await $.command.run(run('mode x'))).text).toBe('mode expects note or deny')
    expect((await $.command.run(run('x'))).text).toBe('expects nothing (the status), on, off or mode note | deny')
    expect((await $.command.run(run('off'))).text).toBe('off: git commands run unchecked, and the engine\'s own commit trailer text is back')
    expect((await bash($, COMMIT)).result).toBe('ok')
    expect((await $.command.run(run(''))).text).toBe('off · mode deny')
  })

  test('only the person turns the gate off or changes its mode; another caller reads the status', async ($, on) => {
    const w = world(on)
    await started($)
    const from = (args: string, origin: unknown) => $.command.run({ ...run(args), origin } as never)
    for (const origin of [{ kind: 'plugin', name: 'self-command' }, { kind: 'plugin', name: 'x', asUser: true }, { kind: 'sdk' }, { kind: 'scheduled-trigger' }]) {
      for (const args of ['off', ' off ', 'mode note', 'mode deny']) expect((await from(args, origin)).text, args).toContain('ignored: only an off or a mode you run yourself works')
      expect((await from('', origin)).text).toBe('on · mode deny')
    }
    expect([...w.store.keys()]).toEqual([])
    expect((await bash($, COMMIT)).deny).toContain('skill was opened in this turn')
    expect((await from('mode note', { kind: 'bridge' })).text).toContain('mode note:')
  })

  test('the skill\'s text carries the repository state and the options it was opened with', async ($, on) => {
    const w = world(on)
    w.status = ['## main...origin/main [ahead 1]', 'M  src/a.ts', '?? new.ts', ''].join('\0')
    w.staged = ['src/a.ts', '.env']
    await started($)
    const r = await $.skill.prompt({ skill: 'git-commit:commit', text: '# Commit\n\nARGUMENTS: --push' })
    expect(r.text.startsWith('# Commit\n\nARGUMENTS: --push\n\n## Current repository state (git-commit)')).toBe(true)
    expect(r.text).toContain('Branch: main...origin/main [ahead 1]')
    expect(r.text).toContain('Untracked (1): new.ts')
    expect(r.text).toContain('Options this skill was opened with: --push')
    expect(r.text).toContain('  fix(b): stop y')
    expect(r.text).toContain('staged .env is a file name that holds credentials')
    expect(w.locking).toEqual([])
  })

  test('a mod turned off while it checks a commit stops nothing and says nothing', async ($, on) => {
    const w = world(on)
    await started($)
    w.duringGit = () => $.command.run(run('off'))
    expect((await bash($, COMMIT)).result).toBe('ok')
    expect(w.ran).toEqual([COMMIT])
    expect(w.logs).toEqual([])
  })

  // AGENTS.md rule 1: an off mod writes no line, a failed step's included.
  test('a mod turned off while it checks a commit does not name the index files left behind', async ($, on) => {
    const w = world(on)
    w.staged = ['src/a.ts']
    w.rmFails = true
    await started($)
    w.duringGit = () => $.command.run(run('off'))
    await bash($, 'git add src/b.ts && git commit -m "docs: note it"')
    expect(w.removed.length).toBeGreaterThan(0)
    expect(w.logs).toEqual([])
  })

  test('a mod turned off in another window writes no note after the command, and adds no state to the skill', async ($, on) => {
    const w = world(on)
    w.untracked = ['new.ts']
    w.offDuringRun = true
    await started($)
    expect((await bash($, 'git add new.ts')).context).toBe(undefined)
    expect(w.logs).toEqual([])
    w.store.set('enabled', true)
    await $.turn.start({ text: 'x', turnId: 't2' })
    w.store.set('enabled', false)
    expect((await $.skill.prompt({ skill: 'git-commit:commit', text: '# Commit' })).text).toBe('# Commit')
  })

  test('the commit trailer text is empty while the mod is on', async ($, on) => {
    world(on)
    await started($)
    expect((await $.attribution.text({ kind: 'commit', text: 'Co-Authored-By: Claude' })).text).toBe('')
    expect((await $.attribution.text({ kind: 'pr', text: 'Generated with Claude Code' })).text).toBe('Generated with Claude Code')
    await $.command.run(run('off'))
    expect((await $.attribution.text({ kind: 'commit', text: 'Co-Authored-By: Claude' })).text).toBe('Co-Authored-By: Claude')
  })

  withSidebar('an open sidebar takes the line and the transcript stays clean', async ($, on) => {
    const w = world(on)
    const entries: { title: string; lines: string[] }[] = []
    on('sidebar.set', (_, e) => {
      const s = e as unknown as { title: string; lines: { text: string }[] }
      entries.push({ title: s.title, lines: s.lines.map(l => l.text) })
      return { value: true }
    })
    await started($)
    await bash($, COMMIT)
    expect(entries).toEqual([{ title: 'git command stopped', lines: ['skill not opened'] }])
    expect(w.logs).toEqual([])
  })

  // AGENTS.md rules 2 and 8: the line of a failed step goes to the sidebar, and to the transcript while the
  // sidebar does not take it.
  withSidebar('index files left behind are a yellow sidebar entry, and a transcript line with the sidebar closed', async ($, on) => {
    const w = world(on)
    const bar: { open: boolean; entries: unknown[] } = { open: true, entries: [] }
    on('sidebar.set', (_, e) => {
      const s = e as unknown as { key: string; title: string; lines: { text: string; kind?: string }[] }
      if (bar.open && s.key === 'failed') bar.entries.push({ title: s.title, lines: s.lines })
      return { value: bar.open }
    })
    w.staged = ['src/a.ts']
    w.rmFails = true
    await started($)
    await bash($, 'git add src/b.ts && git commit -m "docs: note it"')
    const left = `temporary index files were left behind: ${w.removed.join(', ')}`
    expect(w.removed.length).toBeGreaterThan(0)
    expect(bar.entries).toEqual([{ title: 'a step failed', lines: [{ text: left, kind: 'warn' }] }])
    expect(w.logs).toEqual([])
    bar.open = false
    w.removed = []
    await bash($, 'git add src/b.ts && git commit -m "docs: note it"')
    expect(w.logs).toContain(`temporary index files were left behind: ${w.removed.join(', ')}`)
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on)
    await started($)
    // Every window shares the store: another one chose the note mode, and this one never ran the command.
    w.store.set('mode', 'note')
    expect((await bash($, COMMIT)).result).toBe('ok')
    w.store.set('enabled', false)
    expect((await bash($, 'git push')).context).toBe(undefined)
    await $.turn.start({ text: 'x', turnId: 't2' })
    expect((await $.attribution.text({ kind: 'commit', text: 'Co-Authored-By: Claude' })).text).toBe('Co-Authored-By: Claude')
  })
})
