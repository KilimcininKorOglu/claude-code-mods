import { describe, expect, test, tier } from 'claude-code/testing'

import { bareError, commitUrl, denyText, doneLines, failsClosed, isGuarded, isWorkflow, logText, modeOf, noteText, openRefs, refOf, sectionKey, shownPath, sidebarLines, unpinnedUse, unpinnedUses } from '../hooks/pin'

tier('user')

const SHA = 'a'.repeat(40)

describe('pin', () => {
  test('two workflows whose sanitised paths would be equal keep two sidebar keys inside the 64-character limit', () => {
    // `/` and `-` both sanitise to `-`, so these two paths would key the same without the hash of the whole
    // path; the sidebar refuses a key over 64 characters (board.ts isName).
    const a = sectionKey('.github/workflows/a b.yml')
    const b = sectionKey('.github/workflows/a-b.yml')
    expect(a).not.toBe(b)
    const long = `.github/workflows/${'x'.repeat(70)}.yml`
    for (const key of [a, b, sectionKey(long)]) expect(key).toMatch(/^[A-Za-z0-9._:-]{1,64}$/)
    // The same path keys the same, so one workflow keeps one section.
    expect(sectionKey(long)).toBe(sectionKey(long))
  })

  test('an engine failure loses the prefixes the engine put in front of it, and keeps the rest', async () => {
    // Measured live with api.github.com unreachable: a `$` call fails behind the mod's own name.
    const refused = '$.http.fetch(https://api.github.com/repos/actions/cache/commits/main) failed: ECONNREFUSED: ECONNREFUSED: Unable to connect. Is the computer able to access the url?'
    expect(bareError(`action-pin: ${refused}`)).toBe(refused)
    // Measured in claude plugin test: a failure beneath an Edit hook comes behind `HooksError: `.
    expect(bareError('HooksError: no implementation for store.get')).toBe('no implementation for store.get')
    // A failure with no prefix, and the mod's name later in the text, stay as they are.
    expect(bareError('it took too long')).toBe('it took too long')
    expect(bareError('the file action-pin: a.yml was not read')).toBe('the file action-pin: a.yml was not read')
  })

  test('takes a workflow and a composite action, and no other yaml', async () => {
    expect(isWorkflow('/r/.github/workflows/ci.yml')).toBe(true)
    expect(isWorkflow('.github/workflows/release.yaml')).toBe(true)
    expect(isWorkflow('/r/.github/actions/setup/action.yml')).toBe(true)
    // GitHub reads the directory `.github` alone, so a directory whose name only ends that way holds no workflow.
    for (const p of ['docker-compose.yml', '/r/.github/dependabot.yml', '/r/src/workflows/ci.yml', '/r/.github/workflows/sub/ci.yml', '/r/me.github/workflows/ci.yml', 'me.github/actions/setup/action.yml']) {
      expect(isWorkflow(p), p).toBe(false)
    }
  })

  test('reads a uses line and leaves a pinned, local or container one', async () => {
    expect(unpinnedUse('      - uses: actions/checkout@v4')).toEqual({ action: 'actions/checkout', ref: 'v4' })
    expect(unpinnedUse('    uses: "docker/build-push-action@master"')).toEqual({ action: 'docker/build-push-action', ref: 'master' })
    expect(unpinnedUse('    uses: owner/repo/sub/action@v1.2.3 # comment')).toEqual({ action: 'owner/repo/sub/action', ref: 'v1.2.3' })
    // A step in YAML flow style is a step too, and its closing brace or comma is no part of the ref.
    expect(unpinnedUse('  - {uses: actions/cache@v4}')).toEqual({ action: 'actions/cache', ref: 'v4' })
    expect(unpinnedUse('  - { uses: actions/cache@v4, with: {path: x} }')).toEqual({ action: 'actions/cache', ref: 'v4' })
    // YAML 1.2: a key may be quoted, and blanks may stand before its colon; each of these is the key `uses`.
    for (const line of ['  - "uses": actions/cache@v4', "    'uses': actions/cache@v4", '  - uses : actions/cache@v4', '  - {"uses": actions/cache@v4}']) {
      expect(unpinnedUse(line), line).toEqual({ action: 'actions/cache', ref: 'v4' })
    }
    for (const line of [`  - uses: actions/checkout@${SHA}`, '  - uses: ./.github/actions/setup', '  - uses: docker://alpine:3.20', '  - run: npm test', '  - uses: actions/checkout']) {
      expect(unpinnedUse(line), line).toBe(undefined)
    }
  })

  test('a ref with control characters or of thousands of characters reaches no text as written, and is still reported', () => {
    // git-check-ref-format(1): a ref holds no control character, and one written raw would drive the terminal.
    const uses = unpinnedUses('', `  - uses: actions/checkout@v4\u001b[2J\u001b]0;x\u0007\n  - uses: a/b@${'x'.repeat(5000)}\n`)
    expect(uses.map(u => u.action)).toEqual(['actions/checkout', 'a/b'])
    for (const text of [noteText(uses), logText('ci.yml', uses), denyText(uses.map(refOf))]) {
      expect(text).toContain('actions/checkout@v4')
      expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/)
      expect(text.length).toBeLessThan(1500)
    }
  })

  test('a path of any length hides no moving ref, and a commit behind one is still a pin', () => {
    // The gate must stop every moving ref, so no length may make a step unreadable.
    const long = `o/r/${'p'.repeat(5000)}`
    const uses = unpinnedUses('', `  - uses: ${long}@v1\n`)
    expect(uses.map(u => u.ref)).toEqual(['v1'])
    expect(noteText(uses).length).toBeLessThan(1500)
    expect(unpinnedUses('', `  - uses: ${long}@${'a'.repeat(40)}\n`)).toEqual([])
  })

  test('takes only the added lines, each action once', async () => {
    const before = '  - uses: actions/checkout@v4\n'
    const after = '  - uses: actions/checkout@v4\n  - uses: actions/setup-node@v4\n  - uses: actions/setup-node@v4\n  - uses: actions/cache@main\n'
    expect(unpinnedUses(before, after)).toEqual([
      { action: 'actions/setup-node', ref: 'v4' },
      { action: 'actions/cache', ref: 'main' },
    ])
    expect(unpinnedUses(after, after)).toEqual([])
  })

  test('counts a line the file already held once as added when the edit writes it a second time', async () => {
    // A new job that uses the same moving ref adds a step that runs that ref, like any other added step.
    const before = 'jobs:\n  a:\n    - uses: actions/checkout@v4\n'
    const after = `${before}  b:\n    - uses: actions/checkout@v4\n`
    expect(unpinnedUses(before, after)).toEqual([{ action: 'actions/checkout', ref: 'v4' }])
    // Moving the one line elsewhere in the file adds no step.
    expect(unpinnedUses(before, 'jobs:\n    - uses: actions/checkout@v4\n  a:\n')).toEqual([])
  })

  test('builds the commit URL from the repository, not the path inside it', async () => {
    expect(commitUrl('actions/checkout', 'v4')).toBe('https://api.github.com/repos/actions/checkout/commits/v4')
    expect(commitUrl('owner/repo/sub/action', 'v1.2.3')).toBe('https://api.github.com/repos/owner/repo/commits/v1.2.3')
    expect(commitUrl('my-org/repo.name_x', 'v1')).toBe('https://api.github.com/repos/my-org/repo.name_x/commits/v1')
    // GitHub: an owner is 1 to 39 letters, digits or hyphens, not starting with a hyphen; a repository is 1 to 100
    // letters, digits, `.`, `_` or `-`, and never `.` or `..`. Anything else would reach another API path.
    const notRepositories = ['a/..', 'a/.', '../a/b', 'a/b?x=1', 'a/b%2F..', 'example.com/x', '-a/b', 'a', `${'a'.repeat(40)}/b`, `a/${'b'.repeat(101)}`]
    for (const action of notRepositories) expect(commitUrl(action, 'v1'), action).toBe(undefined)
  })

  test('a ref that would leave the commit path is never sent, and every other ref is one path segment', async () => {
    // `commits/` lists the commits and `commits/..` reaches the repository itself: neither answers one commit.
    expect(commitUrl('actions/checkout', ''), 'empty').toBe(undefined)
    expect(commitUrl('actions/checkout', '.'), '.').toBe(undefined)
    expect(commitUrl('actions/checkout', '..'), '..').toBe(undefined)
    // These stay inside `commits/`, so GitHub answers them as a ref.
    expect(commitUrl('actions/checkout', '.hidden')).toBe('https://api.github.com/repos/actions/checkout/commits/.hidden')
    expect(commitUrl('actions/checkout', '...')).toBe('https://api.github.com/repos/actions/checkout/commits/...')
    expect(commitUrl('actions/checkout', 'v4/..')).toBe('https://api.github.com/repos/actions/checkout/commits/v4%2F..')
    expect(commitUrl('actions/checkout', 'v1.2.3')).toBe('https://api.github.com/repos/actions/checkout/commits/v1.2.3')
  })

  test('the note names the SHA to write, and says so without one', async () => {
    const withSha = [{ action: 'actions/checkout', ref: 'v4', sha: SHA }]
    expect(noteText(withSha)).toContain(`actions/checkout@v4 → ${SHA}`)
    expect(noteText(withSha)).toContain(`for example: uses: actions/checkout@${SHA} # v4`)
    expect(logText('.github/workflows/ci.yml', withSha)).toBe(`.github/workflows/ci.yml uses actions by a moving ref: actions/checkout@v4 → ${SHA}`)
    expect(shownPath('/Users/u/app/.github/workflows/ci.yml', '/Users/u/app/')).toBe('.github/workflows/ci.yml')
    expect(shownPath('/tmp/ci.yml', '/Users/u/app')).toBe('/tmp/ci.yml')
    expect(shownPath('/tmp/ci.yml', undefined)).toBe('/tmp/ci.yml')
    expect(noteText([{ action: 'actions/checkout', ref: 'v4' }])).toContain('Pin each to the commit SHA of that tag')
  })

  test('the sidebar colours the moving ref red and the commit faint, the file red and the action default', () => {
    const lines = sidebarLines('.github/workflows/ci.yml', [{ action: 'actions/checkout', ref: 'v4', sha: SHA }, { action: 'actions/cache', ref: 'main' }])
    expect(lines).toEqual([
      { text: '.github/workflows/ci.yml', kind: 'error' },
      { text: `actions/checkout@v4 → ${SHA}`, parts: [{ text: 'actions/checkout' }, { text: '@v4', kind: 'error' }, { text: ` → ${SHA}`, kind: 'dim' }] },
      { text: 'actions/cache@main', parts: [{ text: 'actions/cache' }, { text: '@main', kind: 'error' }] },
    ])
    const many = Array.from({ length: 12 }, (_, i) => ({ action: `a/b${i}`, ref: 'v1' }))
    expect(sidebarLines('ci.yml', many).at(-1)).toEqual({ text: '2 more', kind: 'dim' })
    expect(doneLines('ci.yml', ['a/b@v1'])).toEqual([{ text: 'ci.yml', kind: 'ok' }, { text: 'a/b@v1', kind: 'ok' }])
  })

  test('the gate stops a commit, a push and a merge, and says why', () => {
    for (const command of ['git commit -m x', 'git push origin main', 'git merge main']) expect(isGuarded(command), command).toBe(true)
    // git(1): any of git's own options may come before the subcommand, a value either after `=` or as the next word.
    for (const command of ['git -P commit -m x', 'git --no-optional-locks merge main', 'git --git-dir ../other/.git commit -m x', 'git --work-tree /w push', 'git --config-env a=B commit -m x', 'git --exec-path=/x push']) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git status', 'git log']) expect(isGuarded(command), command).toBe(false)
    expect(modeOf('note')).toBe('note')
  })

  test('takes git named by a path, and an option value that is quoted or holds a space', () => {
    // git(1): -c, -C, --git-dir, --work-tree, --namespace, --attr-source and --config-env take the next word as
    // their value; a shell word may be quoted, so `user.name="A B"` is one value.
    for (const command of [
      'git --namespace n push', 'git --attr-source HEAD commit', 'git -c a=b -P push', 'git -C .. --no-pager merge main',
      '/usr/bin/git commit -m x', './git push', 'git commit>out.txt',
      'git -c user.name="A B" commit -m x', `git -C '/a b' commit`, 'git --git-dir="/a b/.git" push',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
  })

  test('takes git wherever it is not the tail of a longer name: after a quote, a backquote or a backslash', () => {
    // bash(1): `bash -c`, `sh -c` and `eval` run their quoted argument as a command, and `\git` is git with
    // aliases skipped; the gate reads no shell words, so a search for the text stops too.
    for (const command of [
      'bash -c "git commit -m x"', "sh -c 'git push'", 'eval "git merge main"', '\\git commit -m x', '`git commit -m x`',
      'rg "git commit" .', '`git push`', '\\git merge', 'g"i"t push',
      // bash(1) removes quotes and backslashes from a word and joins a line a backslash ends, so each of
      // these runs `git commit`, `git push` or `git merge`.
      'git "commit" -m x', "git 'push'", 'git \\\ncommit -m x', 'g"i"t commit', 'git c\\ommit', "git me''rge main",
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
    // A longer name that ends in git is another program.
    for (const command of ['mygit commit', 'repo.git commit', 'my-git push', 'legit merge']) expect(isGuarded(command), command).toBe(false)
  })

  test('stops a call each reading of the text finds alone', () => {
    // bash(1): an apostrophe in a comment pairs with no quote, so the text as written shows the commit.
    expect(isGuarded("# it's\ngit -C 'dir' commit"), 'as written').toBe(true)
    // Quote removal joins `g"i"t` into git, while a quoted blank keeps `user.name="A B"` one option value.
    expect(isGuarded('g"i"t -c user.name="A B" commit'), 'as bash builds its words').toBe(true)
    // `bash -c` runs its quoted argument as a command, whose own quotes bash removes in turn.
    expect(isGuarded(`bash -c "git 'commit'"`), 'each quoted run').toBe(true)
  })

  test('leaves alone a git command whose name only starts with commit, push or merge', () => {
    // git(1) lists merge-base, merge-file, merge-tree, commit-graph and commit-tree as subcommands of their own;
    // the word after a value-taking option is that option's value, not the subcommand.
    for (const command of [
      'git merge-base a b', 'git merge-file a b c', 'git merge-tree a b', 'git commit-graph verify', 'git commit-tree HEAD^{tree}',
      'git -P log push', 'git stash push', 'mygit commit',
      'git -c commit.gpgsign=false log', 'git -c merge.ff=only pull', 'git -c push.default=current status', 'git -C commit status',
      ';('.repeat(50000),
    ]) {
      expect(isGuarded(command), command.slice(0, 40)).toBe(false)
    }
  })

  test('a dry run or a help request stops too, because the shell may read its words as another command', () => {
    // The person's decision: while a finding is open every commit, push and merge stops. bash(1) reads
    // `# --dry-run` as a comment, so `git commit # --dry-run` is a real commit; no reading of the words is trusted.
    const asking = ['git push --dry-run', 'git push origin main --dry-run', 'git commit --help', 'git merge -h', 'git -c a=b commit --dry-run', 'git commit # --dry-run', 'git commit --{dry-run,quiet}', 'git commit "`echo --dry-run`"']
    for (const command of asking) expect(isGuarded(command), command).toBe(true)
    expect(modeOf('')).toBe(undefined)
    expect(refOf({ action: 'actions/checkout', ref: 'v4', sha: SHA })).toBe('actions/checkout@v4')
    expect(openRefs(['a@1'], [{ action: 'a', ref: '1' }, { action: 'b', ref: '2' }])).toEqual(['a@1', 'b@2'])
    expect(denyText(['actions/checkout@v4'])).toBe(
      'stopped: 1 action(s) are used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, with the ref as a trailing comment, then run the command again; there is no way around this gate.',
    )
  })

  test('a failed gate stops the command only while the mod is on, in deny mode, with a finding open', () => {
    // Measured live: a gate that runs out of time after closing the last open finding reaches its catch with
    // none open, and the catch's next(e) runs the command; no finding is left to stop it for.
    expect(failsClosed(true, 'deny', 1)).toBe(true)
    expect(failsClosed(true, 'deny', 0)).toBe(false)
    expect(failsClosed(false, 'deny', 1)).toBe(false)
    expect(failsClosed(true, 'note', 1)).toBe(false)
  })
})
