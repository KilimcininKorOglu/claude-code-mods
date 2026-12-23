import { describe, expect, test, tier } from 'claude-code/testing'

import { commitDirs, denyText, isCommit, isCommitOnly, isGuarded, isManifest, lockCandidates, modeOf, newCommits, noteText, repoOf, sectionKey, type Stale } from '../hooks/pairs'
import { touchesDependencies } from '../hooks/manifest'

tier('user')

/** One side of a change whose lines are given as a diff shows them: the lines without the other side's marker. */
const sideOf = (other: '+' | '-', lines: string[]): string => `${lines.filter(l => !l.startsWith(other)).map(l => l.slice(1)).join('\n')}\n`

/** Whether a manifest changed the way these diff lines show touches its dependencies. */
const touches = (manifest: string, ...lines: string[]): boolean => touchesDependencies(manifest, sideOf('+', lines), sideOf('-', lines))

describe('commits', () => {
  test('knows a commit\'s directory', () => {
    expect(commitDirs('cd sub && git -c user.name=d -C deep commit -m x', '/src/app')).toContain('/src/app/sub/deep')
    expect(commitDirs('cd sub && git -C inner commit -m x', '/r')).toContain('/r/sub/inner')
    // `cd -` goes back to the directory before, and each `cd` starts where the one before it ended.
    expect(commitDirs('cd internal/web && git add a.go && cd - >/dev/null && git commit -m x', '/r')).toContain('/r')
    expect(commitDirs('cd a && cd b && git commit -m x', '/r')).toContain('/r/a/b')
    // `..` is resolved, so the directory the commit runs in is named as git names its repository.
    const back = commitDirs('cd a && cd .. && git commit -m x', '/r')
    expect(back).toContain('/r')
    expect(back.filter(dir => dir.split('/').includes('..'))).toEqual([])
    // A command that changes no directory is looked at in the session's directory alone.
    expect(commitDirs('git add a.ts && git commit -m x', '/r')).toEqual(['/r'])
  })

  test('a commit inside a quoted run or a backquote is looked for where its own cd and -C lead', () => {
    expect(commitDirs('cd sub && bash -c "git commit -m x"', '/r')).toContain('/r/sub')
    expect(commitDirs('bash -c "cd sub && git commit -m x"', '/r')).toContain('/r/sub')
    expect(commitDirs("bash -c 'git -C sub commit -m x'", '/r')).toContain('/r/sub')
    expect(commitDirs('cd a; `cd b && git commit -m x`', '/r')).toContain('/r/a/b')
    expect(commitDirs('g"i"t commit -m x', '/r')).toEqual(['/r'])
    expect(commitDirs('cd sub && bash -c "g\\"i\\"t commit -m x"', '/r')).toContain('/r/sub')
    expect(commitDirs('rg "git commit" . ; cd sub && bash -c "git commit -m x"', '/r')).toContain('/r/sub')
    expect(commitDirs('git -C "my dir" commit -m x', '/r')).toContain('/r/my dir')
    expect(commitDirs('cd "my dir" && g"i"t commit -m x', '/r')).toContain('/r/my dir')
  })

  // bash(1): a `cd` in a child shell (`bash -c`, a backquote, `(...)`, `$(...)`) leaves the commit's shell where it
  // was; `pushd` and a `cd` in `{ ...; }` move it; a newline ends a command as `;` does; a heredoc's text runs nothing.
  test('the directory the shell commits in is among those looked at, whatever cd the text holds', () => {
    const cases: [string, string][] = [
      ['bash -c "make && cd sub"; git commit -m x', '/r'],
      ['echo `cd sub && pwd` && git commit -m x', '/r'],
      ['cd a && bash -c "cd b" && git commit -m x', '/r/a'],
      ['(cd a && make) && git commit -m x', '/r'],
      ['V=$(cd a && cat VERSION) && git commit -m x', '/r'],
      ['{ cd a; } && git commit -m x', '/r/a'],
      ['pushd a && git commit -m x', '/r/a'],
      ['pushd a && popd && git commit -m x', '/r'],
      ['(cd a && git commit -m x)', '/r/a'],
      ['git add a\ncd sub\ngit commit -m x', '/r/sub'],
      ['cd a\n  cd b && git commit -m x', '/r/a/b'],
      ["cat > s.sh <<'EOF'\ncd build\nEOF\ngit commit -m x", '/r'],
      ['if [ -d a ]; then\ncd a\nfi\ngit commit -m x', '/r/a'],
      ['if [ -d a ]; then\ncd a\nfi\ngit commit -m x', '/r'],
      ['cd -P a && git commit -m x', '/r/a'],
      ['cd -- a && git commit -m x', '/r/a'],
    ]
    for (const [command, dir] of cases) expect(commitDirs(command, '/r'), command).toContain(dir)
  })

  // bash(1): `eval` runs its text in the commit's shell, and each cd starts where the one before it in the text ended.
  test('directory changes are followed in the order the text gives them, eval included', () => {
    expect(commitDirs('eval "cd a"; cd b && git commit -m x', '/r')).toContain('/r/a/b')
    expect(commitDirs('eval "cd a"; git -C b commit -m x', '/r')).toContain('/r/a/b')
    expect(commitDirs('eval cd a; cd b && git commit -m x', '/r')).toContain('/r/a/b')
    expect(() => commitDirs('eval "cd $D"; git commit -m x', '/r')).toThrow("the commit's directory is not known: cd $D")
  })

  // bash(1) quote removal: a word is the text its quotes and backslashes leave.
  test('a directory word is read as bash reads it', () => {
    expect(commitDirs('cd "my dir"/sub && git commit -m x', '/r')).toContain('/r/my dir/sub')
    expect(commitDirs('cd my\\ dir && git commit -m x', '/r')).toContain('/r/my dir')
    expect(commitDirs("cd 'a'\"b\" && git commit -m x", '/r')).toContain('/r/ab')
    expect(commitDirs('git -C my\\ dir commit -m x', '/r')).toContain('/r/my dir')
  })

  // bash(1): pathname, brace and tilde expansion rewrite a word before cd sees it, and --git-dir, --work-tree and
  // GIT_DIR send the commit to a repository no directory names.
  test('a word the shell rewrites, or a commit sent to another repository, leaves the commit unchecked', () => {
    const unknown = "the commit's directory is not known"
    for (const command of [
      'cd pkg-* && git commit -m x',
      'cd {a,b} && git commit -m x',
      'cd "$D"/sub && git commit -m x',
      'git --git-dir=../o/.git commit -m x',
      'git --work-tree ../o commit -m x',
      'GIT_DIR=../o/.git git commit -m x',
      'g"i"t -C sub commit -m x',
    ]) expect(() => commitDirs(command, '/r'), command).toThrow(unknown)
  })

  // bash(1): cd is a command only where a command name stands, so an argument or a path naming it moves nothing.
  test('a cd that is not a command adds no directory and no error', () => {
    expect(commitDirs('git add ci/cd && git commit -m x', '/r')).toEqual(['/r'])
    expect(commitDirs('echo cd; git commit -m x', '/r')).toEqual(['/r'])
    expect(commitDirs('echo ${cd} && git commit -m x', '/r')).toEqual(['/r'])
    expect(commitDirs('if cd a; then git commit -m x; fi', '/r')).toContain('/r/a')
  })

  // Every commit of the command is looked for, so commits in two repositories are both checked.
  test('commits in more than one directory are each looked for', () => {
    expect(commitDirs('cd a && git commit -m x; cd ../b && git commit -m y', '/r')).toEqual(expect.arrayContaining(['/r/a', '/r/b']))
    expect(commitDirs('bash -c "cd a && git commit -m x"; bash -c "cd b && git commit -m y"', '/r')).toEqual(expect.arrayContaining(['/r/a', '/r/b']))
  })

  // bash(1), tilde expansion: `~` and `~/x` are $HOME, a bare cd goes there, and `~user` is another person's home.
  test('a home directory is followed, and one no home is known for leaves the commit unchecked', () => {
    const home = '/Users/u'
    expect(commitDirs('cd ~/app && git commit -m x', '/r', home)).toContain('/Users/u/app')
    expect(commitDirs('git -C ~/"my app" commit -m x', '/r', home)).toContain('/Users/u/my app')
    expect(commitDirs('cd ~ && git commit -m x', '/r', home)).toContain('/Users/u')
    expect(commitDirs('cd && git commit -m x', '/r', home)).toContain('/Users/u')
    for (const command of ['cd ~root/app && git commit -m x', 'cd "~/app"-$D && git commit -m x']) {
      expect(() => commitDirs(command, '/r', home), command).toThrow("the commit's directory is not known")
    }
    // Quoted, the tilde is a plain character.
    expect(commitDirs('cd "~/app" && git commit -m x', '/r', home)).toContain('/r/~/app')
    expect(() => commitDirs('cd ~/app && git commit -m x', '/r', '')).toThrow("the commit's directory is not known: cd ~/app")
  })

  // The hook's own code has 40 s, and a command text has no length limit.
  test('a long command with many directory changes and quotes is read in one pass', () => {
    const long = `${'cd - "x"; '.repeat(4000)}git commit -m x`
    const start = performance.now()
    expect(commitDirs(long, '/r')).toEqual(['/r'])
    expect(performance.now() - start).toBeLessThan(2000)
  })

  test('a directory the shell expands first, or a home that is not known, leaves the commit unchecked', () => {
    expect(() => commitDirs('cd $D && git commit -m x', '/r')).toThrow("the commit's directory is not known: cd $D")
    expect(() => commitDirs('cd `mktemp -d` && git commit -m x', '/r')).toThrow("the commit's directory is not known: cd `mktemp")
    expect(() => commitDirs('git -C ~/app commit -m x', '/r')).toThrow("the commit's directory is not known: git -C ~/app")
    expect(() => commitDirs('bash -c "cd $D && git commit -m x"', '/r')).toThrow("the commit's directory is not known: cd $D")
    expect(() => commitDirs('cd && git commit -m x', '/r')).toThrow("the commit's directory is not known: cd ~")
  })

  // A commit message or an echo is text, not a command that moves the shell: it adds no error.
  test('a cd named only in a text that runs no commit leaves the commit checked', () => {
    expect(commitDirs('git commit -m "use cd $HOME"', '/r')).toEqual(['/r'])
    expect(commitDirs('git commit -m "fix cd"', '/r')).toEqual(['/r'])
    expect(commitDirs('echo "cd ~/x" && git commit -m x', '/r')).toEqual(['/r'])
  })

  test('a command that names too many directories is not checked', () => {
    const many = Array.from({ length: 5 }, (_, i) => `cd d${i}`).join('; ')
    expect(() => commitDirs(`${many}; git commit -m x`, '/r')).toThrow("the commit's directory is not known: the command names more than 16 directories")
  })

  // Measured with git: a repository with a commit exits 0 with its root and HEAD, one with no commit exits 1
  // with its root alone, and a directory that is no repository, or is not there, exits 128 with nothing.
  test('a repository is read from one rev-parse answer', () => {
    expect(repoOf(0, '/Users/u/lib\n73c4f36814d7643053b9b9caa7d7577f4ab9e680\n')).toEqual({ root: '/Users/u/lib', head: '73c4f36814d7643053b9b9caa7d7577f4ab9e680' })
    expect(repoOf(1, '/Users/u/lib\n')).toEqual({ root: '/Users/u/lib', head: '' })
    expect(repoOf(128, '')).toBe(undefined)
    expect(repoOf(128, '/Users/u/lib\n')).toBe(undefined)
    expect(repoOf(0, '')).toBe(undefined)
  })

  // README item 1: every commit the model runs is checked. The gate finds git three ways (as written, as bash
  // builds its words, each quoted run as a command), so a commit it stops in deny mode is one the check reads in
  // note mode too; whether one was made is HEAD's to say, so a dry run or a text that only names a commit says nothing.
  test('a commit is read the three ways the gate reads git, a flag in its message included', () => {
    for (const command of [
      'bash -c "git commit -m x"', '`git commit -m x`', 'g"i"t commit -m x', 'git c\\ommit -m x',
      'git commit -m "explain --dry-run mode"', 'git commit -m "fix -h"', 'git commit -m x && git push --dry-run', 'git commit --dry-run',
    ]) {
      expect(isCommit(command), command).toBe(true)
    }
    for (const command of ['git status', 'git commit-tree HEAD^{tree}', 'mygit commit -m x', 'echo "gitcommit"', 'git push']) {
      expect(isCommit(command), command).toBe(false)
    }
  })
})

describe('pairs', () => {
  // The lines git reflog --format='%H %gs' prints, newest first.
  test('the commits a command made are the commit moves after the HEAD it started from', () => {
    const log = 'ddd commit (amend): b\nccc commit: b\nbbb checkout: moving from x to y\naaa commit (initial): a\n'
    expect(newCommits(log, 'aaa', 'ddd')).toEqual(['ddd', 'ccc'])
    expect(newCommits(log, undefined, 'ddd')).toEqual(['ddd', 'ccc', 'aaa'])
    expect(newCommits('bbb clone: from https://example.com/x.git\n', undefined, 'bbb')).toEqual([])
    expect(newCommits('bbb committed to nothing\naaa commit: a\n', 'aaa', 'bbb')).toEqual([])
    expect(newCommits('', 'aaa', 'bbb')).toEqual(['bbb'])
    expect(newCommits('', undefined, 'bbb')).toEqual([])
  })

  test('a manifest is known by its file name, and a name every object holds is none', () => {
    expect(isManifest('apps/web/package.json')).toBe(true)
    for (const path of ['package-lock.json', 'constructor', 'src/toString', '__proto__']) expect(isManifest(path), path).toBe(false)
  })

  // `go mod tidy` and `go build` read and write only the go.sum beside the module's own go.mod.
  test('looks for the lockfile from the manifest directory up to the root, and for a go.sum beside its go.mod alone', () => {
    expect(lockCandidates('crates/a/Cargo.toml')).toEqual(['crates/a/Cargo.lock', 'crates/Cargo.lock', 'Cargo.lock'])
    expect(lockCandidates('go.mod')).toEqual(['go.sum'])
    expect(lockCandidates('tools/lint/go.mod')).toEqual(['tools/lint/go.sum'])
  })

  test('a package.json dependency counts, a script or the version does not', () => {
    expect(touches('package.json', ' {', '   "dependencies": {', '-    "left-pad": "^1.0.0"', '+    "left-pad": "^1.3.0"', '   }', ' }')).toBe(true)
    expect(touches('package.json', ' {', '   "scripts": {', '-    "a": "a"', '+    "a": "b"', '   },', '-  "version": "1.0.0"', '+  "version": "1.1.0"', ' }')).toBe(false)
  })

  // Each of these changes what the package manager resolves, whatever the layout of the file.
  test('a dependency change counts on one line, nested, in a list, in a table of its own or on a continued line', () => {
    expect(touches('package.json', '-{ "dependencies": { "a": "1" } }', '+{ "dependencies": { "a": "2" } }')).toBe(true)
    expect(touches('package.json', ' { "overrides": {', '   "a": {', '-    "b": "1"', '+    "b": "2"', ' } } }')).toBe(true)
    expect(touches('package.json', ' { "pnpm": { "overrides": {', '-    "b": "1"', '+    "b": "2"', ' } } }')).toBe(true)
    expect(touches('package.json', ' { "bundledDependencies": [', '-  "a"', '+  "b"', ' ] }')).toBe(true)
    expect(touches('Cargo.toml', ' [dependencies.serde]', '-version = "1.0.1"', '+version = "1.0.2"')).toBe(true)
    expect(touches('Cargo.toml', ' [dependencies] # runtime', '+serde = "1"')).toBe(true)
    expect(touches('pyproject.toml', ' [tool.uv.sources]', '-a = { path = "../a" }', '+a = { path = "../b" }')).toBe(true)
    expect(touches('Gemfile', " gem 'rails',", "-  '~> 7.1'", "+  '~> 7.2'")).toBe(true)
    expect(touches('pubspec.yaml', ' dependencies:', '   a:', '     git:', '-      ref: v1', '+      ref: v2')).toBe(true)
  })

  test('a manifest the commit adds counts when it asks for a dependency, and one that does not parse always', () => {
    expect(touchesDependencies('package.json', '', '{ "dependencies": { "a": "1" } }')).toBe(true)
    expect(touchesDependencies('package.json', '', '{ "name": "a" }')).toBe(false)
    expect(touchesDependencies('package.json', '{ "name": "a" }', '{ "name": "b", }')).toBe(true)
    expect(touchesDependencies('package.json', '[]', 'null')).toBe(true)
  })

  // The hook's own code has 40 s, and a manifest may hold any number of changed lines.
  test('a manifest with many changed lines is read in one pass', () => {
    const many = (n: number): string => JSON.stringify({ scripts: Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`s${i}`, `${n}`])) }, null, 2)
    const start = performance.now()
    expect(touchesDependencies('package.json', many(1), many(2))).toBe(false)
    expect(touchesDependencies('Cargo.toml', '[package]\n', `[package]\n${'[ '.repeat(20_000)}\n${'[x\n'.repeat(20_000)}`)).toBe(false)
    expect(performance.now() - start).toBeLessThan(2000)
  })

  // cargo --locked fails after a version bump alone, because Cargo.lock repeats the package's version.
  test('reads TOML tables, go.mod blocks, a Gemfile and pubspec.yaml', () => {
    expect(touches('Cargo.toml', ' [package]', '-version = "0.1.0"', '+version = "0.2.0"')).toBe(true)
    expect(touches('Cargo.toml', ' [package]', '-description = "a"', '+description = "b"')).toBe(false)
    expect(touches('Cargo.toml', ' [dependencies]', '+serde = "1"')).toBe(true)
    expect(touches('Cargo.toml', ' [target.x86_64-unknown-linux-gnu.dependencies]', '+libc = "0.2"')).toBe(true)
    expect(touches('pyproject.toml', ' [tool.ruff]', '+line-length = 100')).toBe(false)
    expect(touches('pyproject.toml', ' [tool.poetry.dependencies]', '+httpx = "^0.27"')).toBe(true)
    expect(touches('go.mod', ' require (', '+\tgithub.com/x/y v1.2.3', ' )')).toBe(true)
    expect(touches('go.mod', ' module example.com/a', '-go 1.21', '+go 1.22')).toBe(false)
    expect(touches('Gemfile', "+gem 'rails', '~> 7.1'")).toBe(true)
    expect(touches('Gemfile', '+# a comment')).toBe(false)
    expect(touches('pubspec.yaml', ' dependencies:', '+  http: ^1.2.0')).toBe(true)
    expect(touches('pubspec.yaml', ' flutter:', '+  uses-material-design: true')).toBe(false)
    expect(touches('pubspec.yaml', '-version: 1.0.0', '+version: 1.0.1', ' dependencies:', '   http: ^1.2.0')).toBe(false)
  })

  test('the note names each manifest and its lockfile', () => {
    expect(noteText([{ manifest: 'package.json', lock: 'package-lock.json' }, { manifest: 'go.mod', lock: 'go.sum' }])).toBe(
      "lockfile-sync: this commit changes package.json but not package-lock.json · go.mod but not go.sum. Run the package manager's install so the lockfile matches, and commit it.",
    )
  })

  // The gate has no exception (README: "There is no bypass"): a commit, push or merge that only asks git stops
  // like any other, and a word elsewhere in the command does not open it.
  test('the gate stops a commit, a push and a merge, also one that only asks, and says why', () => {
    for (const command of [
      'git commit -m x', 'git push origin main', 'git merge main', 'git -c a=b merge main', 'cd app && git push origin main',
      'git commit --dry-run', 'git push --dry-run', 'git push --help', 'git merge -h', 'git commit -m "add -h flag"', 'git commit -m x && npm --help',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git status', 'git log', 'echo "gitcommit"']) expect(isGuarded(command), command).toBe(false)
    expect(modeOf('note')).toBe('note')
    expect(modeOf('')).toBe(undefined)
    expect(denyText([{ manifest: 'package.json', lock: 'package-lock.json' }])).toBe(
      'stopped: 1 lockfile(s) are behind their manifest: package-lock.json behind package.json. Install the dependencies so the lockfile is written, and commit it. Then run the command again; there is no way around this gate.',
    )
  })

  // A push or a merge any reading of the text finds sends HEAD, so the command is no commit alone.
  test('a command that commits alone is told from one that also pushes or merges', () => {
    for (const command of ['git add a && git commit -m x', 'bash -c "git commit -m x"', 'git -C sub commit -m x', 'git "commit" -m x', 'git commit -m "push the button"']) {
      expect(isCommitOnly(command), command).toBe(true)
    }
    for (const command of [
      'git commit -m x && git push', 'git commit -m x; git -c a=b push', 'git commit -m x && bash -c "git push"', 'git commit -m x && g"i"t push',
      'git commit -m x && `git merge main`', 'git push', 'git merge main', 'git status',
    ]) {
      expect(isCommitOnly(command), command).toBe(false)
    }
  })

  test('takes git wherever it is not the tail of a longer name: after a quote, a backquote or a backslash', () => {
    // bash(1): `bash -c`, `sh -c` and `eval` run their quoted argument as a command, and `\git` is git with
    // aliases skipped; the gate reads no shell words, so a text that only names a commit stops too.
    for (const command of [
      'bash -c "git commit -m x"', "sh -c 'git push'", 'eval "git merge main"', '\\git commit -m x', '`git commit -m x`',
      'echo "git commit"', '`git push`', '\\git merge', 'g"i"t push',
      // bash(1) removes quotes and backslashes from a word and joins a line a backslash ends, so each of
      // these runs `git commit`, `git push` or `git merge`.
      'git "commit" -m x', "git 'push'", 'git \\\ncommit -m x', 'git c\\ommit', "git me''rge main",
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

  // git(1): any global option may stand before the subcommand; -c, -C, --git-dir, --work-tree, --namespace,
  // --attr-source and --config-env also take their value as the next word (measured on git 2.55).
  test('knows a commit, push or merge behind any global git option or a path to git', () => {
    for (const command of [
      'git -P commit -m x', 'git --no-optional-locks commit -m x', 'git --git-dir ../x/.git commit -m x',
      'git --work-tree . commit', 'git --namespace n push', 'git --attr-source HEAD commit', 'git --config-env a.b=HOME push',
      'git -c a=b -P push', 'git -C .. --no-pager merge main', '/usr/bin/git commit -m x', './git push', 'git commit>out.txt',
      'git -c user.name="A B" commit -m x', `git -C '/a b' commit`, 'git --git-dir="/a b/.git" push',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
  })

  test('leaves alone a git command whose name only starts with commit, push or merge', () => {
    for (const command of [
      'git merge-base a b', 'git merge-file a b c', 'git merge-tree a b', 'git commit-graph verify', 'git commit-tree HEAD^{tree}',
      'git -P log push', 'git stash push', 'mygit commit',
      'git -c commit.gpgsign=false log', 'git -c merge.ff=only pull', 'git -c push.default=current status', 'git -C commit status',
    ]) {
      expect(isGuarded(command), command).toBe(false)
    }
  })
})

describe('section key', () => {
  const s = (manifest: string): Stale[] => [{ manifest, lock: `${manifest}.lock` }]

  test('keeps two findings of one repo apart when their manifest paths sanitise the same', () => {
    const root = '/Users/u/app'
    // `web/api/package.json` and `web-api/package.json` both sanitise to `...web-api-package.json`; the
    // slash and the dash are the only difference, so a lossy key would collide and one would overwrite the other.
    expect(sectionKey(root, s('web/api/package.json'))).not.toBe(sectionKey(root, s('web-api/package.json')))
  })

  test('stays within the 64 the sidebar takes and keeps a plain key for a root manifest', () => {
    const root = '/Users/u/app'
    expect(sectionKey(root, s('package.json'))).toMatch(/^[0-9a-f]{8}-package\.json$/)
    const deep = 'packages/one/two/three/four/five/six/seven/eight/nine/ten/package.json'
    expect(sectionKey(root, s(deep)).length).toBeLessThanOrEqual(64)
  })
})
