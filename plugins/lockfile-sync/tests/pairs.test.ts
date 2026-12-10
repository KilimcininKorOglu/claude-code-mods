import { describe, expect, test, tier } from 'claude-code/testing'

import { changedFiles, commitDir, denyText, isCommit, isGuarded, isManifest, lockCandidates, modeOf, noteText, touchesDependencies } from '../hooks/pairs'

tier('user')

/** A one-hunk diff whose lines are given as they appear after `@@`, from the file's first line. */
const diffOf = (...lines: string[]): string => `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n${lines.join('\n')}\n`

/** The file as it stands after that diff: its context and added lines, without the diff's own marker. */
const fileOf = (...lines: string[]): string => lines.filter(l => !l.startsWith('-')).map(l => l.slice(1)).join('\n')

/** The whole file is the diff's own post-image, which is the case a hunk that starts at line 1 covers. */
const touches = (manifest: string, ...lines: string[]): boolean =>
  touchesDependencies(manifest, diffOf(...lines), fileOf(...lines))

describe('commits', () => {
  test('finds the commit\'s directory, and names one the shell expands first', () => {
    expect(commitDir('cd sub && git -C inner commit -m x', '/r')).toBe('/r/sub/inner')
    // `cd -` goes back to the directory before, and each `cd` starts where the one before it ended.
    expect(commitDir('cd internal/web && git add a.go && cd - >/dev/null && git commit -m x', '/r')).toBe('/r')
    expect(commitDir('cd a && cd b && git commit -m x', '/r')).toBe('/r/a/b')
    expect(() => commitDir('cd $D && git commit -m x', '/r')).toThrow("the commit's directory is not known: cd $D")
    expect(() => commitDir('cd `mktemp -d` && git commit -m x', '/r')).toThrow("the commit's directory is not known: cd `mktemp")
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
  test('lists added and modified files, not deleted ones', () => {
    expect(changedFiles('M\tpackage.json\nA\tapps/web/package.json\nD\tgo.mod\n')).toEqual(['package.json', 'apps/web/package.json'])
    expect(isManifest('apps/web/package.json')).toBe(true)
    expect(isManifest('package-lock.json')).toBe(false)
  })

  test('looks for the lockfile from the manifest directory up to the root', () => {
    expect(lockCandidates('crates/a/Cargo.toml')).toEqual(['crates/a/Cargo.lock', 'crates/Cargo.lock', 'Cargo.lock'])
    expect(lockCandidates('go.mod')).toEqual(['go.sum'])
  })

  test('a package.json dependency counts, a script or the version does not', () => {
    expect(touches('package.json', ' {', '   "dependencies": {', '-    "left-pad": "^1.0.0"', '+    "left-pad": "^1.3.0"', '   }', ' }')).toBe(true)
    expect(touches('package.json', ' {', '   "scripts": {', '+    "lint": "eslint ."', '   },', '-  "version": "1.0.0",', '+  "version": "1.1.0",')).toBe(false)
  })

  test('a root key the hunk cannot reach is read from the file, not from the hunk', () => {
    // The hunk starts 40 lines in, so nothing in it reaches the root `{`; only the file says where the key sits.
    const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -40,2 +40,3 @@\n   "engines": { "node": ">=22" },\n+  "allowScripts": { "esbuild": true },\n   "private": true\n'
    const file = [...Array.from({ length: 38 }, (_, i) => `  "pad${i}": ${i},`)]
    const text = ['{', ...file, '  "engines": { "node": ">=22" },', '  "allowScripts": { "esbuild": true },', '  "private": true', '}'].join('\n')
    expect(touchesDependencies('package.json', diff, text)).toBe(false)
    // A manifest that cannot be read leaves the change counted.
    expect(touchesDependencies('package.json', diff, '')).toBe(true)
  })

  test('reads TOML tables, go.mod blocks, a Gemfile and pubspec.yaml', () => {
    expect(touches('Cargo.toml', ' [package]', '-version = "0.1.0"', '+version = "0.2.0"')).toBe(false)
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
      'stopped: 1 lockfile(s) are behind their manifest: package-lock.json behind package.json. Install the dependencies so the lockfile is written, then run the command again; there is no way around this gate.',
    )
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
