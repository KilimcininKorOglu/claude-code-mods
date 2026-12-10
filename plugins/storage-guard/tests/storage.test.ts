import { describe, expect, test, tier } from 'claude-code/testing'

import { bareError, denyText, doneLines, failsClosed, isGuarded, isSource, lineOf, modeOf, noteText, placesOf, sidebarLines, stillUsed, storageLines } from '../hooks/storage'

tier('user')

describe('storage', () => {
  test('finds each form of localStorage and sessionStorage used as code', () => {
    const flagged = [
      "localStorage.setItem('token', token)",
      "const theme = sessionStorage.getItem('theme')",
      'window.localStorage.removeItem(key)',
      "const store = window['localStorage']",
      'const { sessionStorage } = window',
      'if (typeof localStorage !== "undefined") save()',
      'const label = `saved: ${localStorage.getItem(key)}`',
      '<script>localStorage.clear()</script>',
    ]
    for (const line of flagged) expect([line, storageLines('', line)]).toEqual([line, [line]])
  })

  test('leaves strings, comments, cookies and other names alone', () => {
    const clean = [
      '// localStorage.setItem("token", token)',
      ' * reads sessionStorage first',
      '<!-- localStorage is not used here -->',
      'const msg = "we never use localStorage"',
      'const label = `localStorage is off`',
      'document.cookie = `token=${token}; Secure; SameSite=Lax`',
      'save(token) // not localStorage',
      'const myLocalStorage = createStore()',
      'indexedDB.open("app")',
    ]
    for (const line of clean) expect([line, storageLines('', line)]).toEqual([line, []])
  })

  test('skips lines the old text had', () => {
    const after = 'const a = 1\nlocalStorage.setItem("a", a)\nsessionStorage.clear()'
    expect(storageLines('sessionStorage.clear()', after)).toEqual(['localStorage.setItem("a", a)'])
    expect(lineOf(after, 'sessionStorage.clear()')).toBe(3)
    expect(lineOf(after, 'nope')).toBe(undefined)
  })

  test('reads JavaScript, TypeScript, component files and their tests', () => {
    for (const path of ['a.js', 'a.jsx', 'a.ts', 'a.tsx', 'a.mjs', 'a.cjs', 'a.mts', 'a.cts', 'A.vue', 'A.svelte', 'a.astro', 'index.html', 'auth.test.ts', 'auth.spec.js']) {
      expect(isSource(path), path).toBe(true)
    }
    for (const path of ['a.py', 'README.md', 'a.json', 'a.d.ts.map']) expect(isSource(path), path).toBe(false)
  })

  test('a measure keeps the lines the file still uses, and a commented-out line counts as fixed', () => {
    const lines = ['localStorage.setItem("a", a)', 'sessionStorage.clear()']
    const text = 'x()\n// localStorage.setItem("a", a)\nsessionStorage.clear()\n'
    expect(stillUsed(text, lines)).toEqual(['sessionStorage.clear()'])
    expect(placesOf('src/a.ts', text, ['sessionStorage.clear()'])).toEqual(['src/a.ts:3'])
    expect(placesOf('src/a.ts', undefined, ['sessionStorage.clear()'])).toEqual(['src/a.ts'])
    expect(stillUsed('', lines)).toEqual([])
  })

  test('the note names a cookie and at most eight places', () => {
    expect(noteText(['src/auth.ts:12'])).toBe(
      "storage-guard: this edit stores data in the browser with localStorage or sessionStorage: src/auth.ts:12. Store it in a cookie instead (document.cookie, or the server's Set-Cookie).",
    )
    expect(noteText(Array.from({ length: 10 }, (_, i) => `a.ts:${i}`))).toContain('a.ts:7 · 2 more.')
  })

  test('the places past eight are one faint count in the sidebar, not one more red place', () => {
    const places = Array.from({ length: 10 }, (_, i) => `a.ts:${i}`)
    expect(sidebarLines(places).slice(-2)).toEqual([{ text: 'a.ts:7', kind: 'error' }, { text: '2 more', kind: 'dim' }])
    expect(doneLines('a.ts', places).slice(-2)).toEqual([{ text: 'a.ts:7', kind: 'ok' }, { text: '2 more', kind: 'dim' }])
    expect(sidebarLines(['a.ts:1'])).toEqual([{ text: 'a.ts:1', kind: 'error' }])
  })

  // The gate has no exception: a commit, push or merge that only asks git stops like any other.
  test('stops a commit, a push and a merge, also one that only asks, and leaves every other command alone', () => {
    for (const command of [
      'git commit -m "x"', 'cd app && git commit', 'git -c user.name=x push', 'git merge main', 'npm t && git push origin main',
      'git commit --dry-run', 'git push --help', 'git merge -h',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git log', 'git status', 'gitcommit']) expect(isGuarded(command), command).toBe(false)
  })

  test('takes git wherever it is not the tail of a longer name: after a quote, a backquote or a backslash', () => {
    // bash(1): `bash -c`, `sh -c` and `eval` run their quoted argument as a command, and `\git` is git with
    // aliases skipped; the gate reads no shell words, so a text that only names a commit stops too.
    for (const command of [
      'bash -c "git commit -m x"', "sh -c 'git push'", 'eval "git merge main"', '\\git commit -m x', '`git commit -m x`',
      'echo "git commit"', 'echo "run git commit"', '`git push`', '\\git merge', 'g"i"t push',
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

  // git(1): any global option may stand before the subcommand; -c, -C, --git-dir, --work-tree, --namespace,
  // --attr-source and --config-env also take their value as the next word.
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

  // A gate that failed stops only where a working gate would have stopped: on, in deny mode, a finding open.
  test('a failed gate stops a command only on, in deny mode, with a finding open', () => {
    expect(failsClosed(true, 'deny', 1)).toBe(true)
    expect(failsClosed(true, 'deny', 0)).toBe(false)
    expect(failsClosed(false, 'deny', 1)).toBe(false)
    expect(failsClosed(true, 'note', 1)).toBe(false)
  })

  test('drops the prefixes the engine puts in front of a failure, and nothing else', () => {
    expect(bareError('storage-guard: $.store.get failed')).toBe('$.store.get failed')
    // A failure beneath a Write hook comes behind `HooksError: `.
    expect(bareError('HooksError: no implementation for store.get')).toBe('no implementation for store.get')
    expect(bareError('the store file is locked')).toBe('the store file is locked')
    expect(bareError('the file storage-guard: a.ts was not read')).toBe('the file storage-guard: a.ts was not read')
  })

  test('the gate says why', () => {
    expect(modeOf('deny')).toBe('deny')
    expect(modeOf('x')).toBe(undefined)
    expect(denyText(['src/auth.ts:12'])).toBe(
      'stopped: 1 place(s) store data in localStorage or sessionStorage: src/auth.ts:12. Move the data to a cookie, then run the command again; there is no way around this gate.',
    )
  })
})
