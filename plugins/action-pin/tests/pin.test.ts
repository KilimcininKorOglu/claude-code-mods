import { describe, expect, test, tier } from 'claude-code/testing'

import { commitUrl, denyText, doneLines, isGuarded, isNarrowable, isWorkflow, logText, modeOf, noteText, openRefs, refOf, shownPath, sidebarLines, unpinnedUse, unpinnedUses } from '../hooks/pin'

tier('user')

const SHA = 'a'.repeat(40)

describe('pin', () => {
  test('takes a workflow and a composite action, and no other yaml', async () => {
    expect(isWorkflow('/r/.github/workflows/ci.yml')).toBe(true)
    expect(isWorkflow('.github/workflows/release.yaml')).toBe(true)
    expect(isWorkflow('/r/.github/actions/setup/action.yml')).toBe(true)
    for (const p of ['docker-compose.yml', '/r/.github/dependabot.yml', '/r/src/workflows/ci.yml', '/r/.github/workflows/sub/ci.yml']) {
      expect(isWorkflow(p), p).toBe(false)
    }
  })

  test('reads a uses line and leaves a pinned, local or container one', async () => {
    expect(unpinnedUse('      - uses: actions/checkout@v4')).toEqual({ action: 'actions/checkout', ref: 'v4' })
    expect(unpinnedUse('    uses: "docker/build-push-action@master"')).toEqual({ action: 'docker/build-push-action', ref: 'master' })
    expect(unpinnedUse('    uses: owner/repo/sub/action@v1.2.3 # comment')).toEqual({ action: 'owner/repo/sub/action', ref: 'v1.2.3' })
    for (const line of [`  - uses: actions/checkout@${SHA}`, '  - uses: ./.github/actions/setup', '  - uses: docker://alpine:3.20', '  - run: npm test', '  - uses: actions/checkout']) {
      expect(unpinnedUse(line), line).toBe(undefined)
    }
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

  test('builds the commit URL from the repository, not the path inside it', async () => {
    expect(commitUrl('actions/checkout', 'v4')).toBe('https://api.github.com/repos/actions/checkout/commits/v4')
    expect(commitUrl('owner/repo/sub/action', 'v1.2.3')).toBe('https://api.github.com/repos/owner/repo/commits/v1.2.3')
    expect(commitUrl('my-org/repo.name_x', 'v1')).toBe('https://api.github.com/repos/my-org/repo.name_x/commits/v1')
    // GitHub: an owner is 1 to 39 letters, digits or hyphens, not starting with a hyphen; a repository is 1 to 100
    // letters, digits, `.`, `_` or `-`, and never `.` or `..`. Anything else would reach another API path.
    const notRepositories = ['a/..', 'a/.', '../a/b', 'a/b?x=1', 'a/b%2F..', 'example.com/x', '-a/b', 'a', `${'a'.repeat(40)}/b`, `a/${'b'.repeat(101)}`]
    for (const action of notRepositories) expect(commitUrl(action, 'v1'), action).toBe(undefined)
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

  test('only a git commit that takes the index alone is narrowed to it', () => {
    // git-commit(1): with no pathspec and no -a, -i, -o or --pathspec-from-file, a commit records the index.
    const heredoc = `git commit -m "$(cat <<'EOF'\nfix(ci): pin the checkout\n\nIt's the "release" job.\nEOF\n)"`
    for (const command of ['git commit -m x', 'git commit -q -m "fix: a b"', 'git commit -qm x', 'git commit -mx', 'git commit -F msg.txt', 'git commit --author "A <a@example.com>" -m x', 'git commit --message=x --no-verify', 'GIT_EDITOR=true git commit -m x', 'git -c user.name=x commit -m x', heredoc]) {
      expect(isNarrowable(command), command).toBe(true)
    }
    const takesMore = [
      // The index the gate read is older than the one the commit takes.
      'git add .github/workflows/ci.yml && git commit -m ci', 'git add x; git commit -m x', 'git commit -m x\ngit push',
      // A pathspec commits files from the working tree, staged or not.
      'git commit -m x .github/workflows/ci.yml', 'git commit -m x -- .github/workflows/ci.yml', 'git commit --only -m x ci.yml', 'git commit -o ci.yml -m x', 'git commit -i ci.yml -m x', 'git commit --pathspec-from-file=list -m x',
      // -a stages every tracked file as it runs; -p picks hunks into the index.
      'git commit -am x', 'git commit -a -m x', 'git commit --all -m x', 'git commit -p',
      // Another repository, work tree or index file (git(1) ENVIRONMENT VARIABLES).
      'git -C ../other commit -m x', 'git --git-dir=../other/.git commit -m x', 'git --work-tree ../other commit -m x', 'GIT_INDEX_FILE=/tmp/idx git commit -m x', 'GIT_DIR=../other/.git git commit -m x',
      // Quotes that do not close prove nothing.
      'git commit -m "x',
    ]
    for (const command of takesMore) expect(isNarrowable(command), command).toBe(false)
  })

  test('the gate stops a commit, a push and a merge, and says why', () => {
    for (const command of ['git commit -m x', 'git push origin main', 'git merge main']) expect(isGuarded(command), command).toBe(true)
    // git(1): any of git's own options may come before the subcommand, a value either after `=` or as the next word.
    for (const command of ['git -P commit -m x', 'git --no-optional-locks merge main', 'git --git-dir ../other/.git commit -m x', 'git --work-tree /w push', 'git --config-env a=B commit -m x', 'git --exec-path=/x push']) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git status', 'git push --dry-run', 'git log']) expect(isGuarded(command), command).toBe(false)
    expect(modeOf('note')).toBe('note')
  })

  test('only an option of the guarded git command itself makes it a dry run or a help request', () => {
    // git-commit(1), git-merge(1), git-push(1): --dry-run, --help and -h change nothing in the repository.
    for (const command of ['git push --dry-run', 'git push origin main --dry-run', 'git commit --help', 'git merge -h', 'git -c a=b commit --dry-run', 'git push -o ci.skip --dry-run']) {
      expect(isGuarded(command), command).toBe(false)
    }
    // The word belongs to another command, to a quoted message, to an option's value or to a path: the git command runs.
    for (const command of ['git commit -m x && ls -h', 'git push; echo --dry-run', 'git commit -m "x --help y"', 'git commit -m --dry-run', 'git merge -m -h main', 'git push -o --dry-run origin', 'git commit -- --help']) {
      expect(isGuarded(command), command).toBe(true)
    }
    expect(modeOf('')).toBe(undefined)
    expect(refOf({ action: 'actions/checkout', ref: 'v4', sha: SHA })).toBe('actions/checkout@v4')
    expect(openRefs(['a@1'], [{ action: 'a', ref: '1' }, { action: 'b', ref: '2' }])).toEqual(['a@1', 'b@2'])
    expect(denyText(['actions/checkout@v4'])).toBe(
      'stopped: 1 action(s) are used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, with the ref as a trailing comment, then run the command again; there is no way around this gate.',
    )
  })
})
