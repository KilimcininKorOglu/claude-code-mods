import { describe, expect, test, tier } from 'claude-code/testing'

import { callKeys, keyLines, newKeys } from '../hooks/keys'
import { addFile, bareError, denyText, doneLines, fileLang, heldKeys, isGuarded, jsonKeys, missingKeys, modeOf, noteText, phpKeys, poKeys, sectionKey, sidebarLines, verdict, yamlKeys, type Catalog } from '../hooks/locale'

tier('user')

describe('keys', () => {
  test('reads every call form and skips variables, template literals and lazy keys', () => {
    const src = [
      "t('a.one'); this.$t(\"a.two\"); i18n.t('a.three'); i18n.global.t('a.four'); I18n.t('a.five')",
      "__('messages.hi'); trans('x.y'); trans_choice('x.items', 3); @lang('x.z')",
      "_('Hello world'); gettext('Bye'); ngettext('One file', 'Files', n)",
      "t(name); t(`a.${b}`); t('.lazy'); obj.t('not.this'); format('no'); it's('no')",
      "t('it\\'s')",
    ].join('\n')
    expect([...callKeys(src)].sort()).toEqual([
      'Bye', 'Hello world', 'One file', 'a.five', 'a.four', 'a.one', 'a.three', 'a.two', "it's", 'messages.hi', 'x.items', 'x.y', 'x.z',
    ])
  })

  test('only keys the old text did not call are new', () => {
    expect(newKeys("t('a'); t('b')", "t('a'); t('b'); t('c')")).toEqual(['c'])
  })

  // A plain object inherits toString, constructor and the rest, so a Lines map keyed by the key text must not
  // read those as a key's line; a key named like a prototype member would otherwise print the function source.
  test('a key named like a prototype member gets its own line, never an inherited one', () => {
    expect(keyLines("t('toString')\nt('constructor')")).toEqual({ toString: 1, constructor: 2 })
    expect(noteText([{ key: 'toString', langs: 'all' }], {})).toBe(
      'i18n-watch: this edit uses translation keys the locale files lack: toString (missing in every locale). Add them to each locale file.',
    )
    // The sidebar path reads the same line map, so it is guarded too.
    expect(sidebarLines('f.vue', [{ key: 'toString', langs: 'all' }], {}).at(-1)?.text).toBe('toString (missing in every locale)')
  })
})

describe('locale files', () => {
  test('names the language and namespace from the path', () => {
    expect(fileLang('tr.json')).toEqual({ lang: 'tr' })
    expect(fileLang('en-US/common.json')).toEqual({ lang: 'en-US', ns: 'common' })
    expect(fileLang('tr/LC_MESSAGES/django.po')).toEqual({ lang: 'tr', ns: 'django' })
    expect(fileLang('messages.tr.yaml')).toEqual({ lang: 'tr', ns: 'messages' })
    expect(fileLang('config.json')).toBe(undefined)
  })

  test('reads nested JSON with i18next plurals', () => {
    expect(jsonKeys('{"a":{"b":"x","item_one":"1"},"c":["y"]}')).toEqual(['a', 'a.b', 'a.item_one', 'a.item', 'c'])
    expect(() => jsonKeys('{')).toThrow()
  })

  test('reads a Laravel PHP array with nested arrays', () => {
    const php = "<?php\n\nreturn [\n    'title' => 'Hi',\n    'nav' => [\n        'home' => 'Home',\n    ],\n    \"inline\" => ['x' => 'y'],\n    'foot' => 'F',\n];\n"
    expect(phpKeys(php)).toEqual(['title', 'nav', 'nav.home', 'inline', 'foot'])
  })

  test('reads YAML by indent and drops a Rails top key', () => {
    const yml = 'tr:\n  checkout:\n    total: Toplam\n    "vat": KDV\n  # note: x\n  list:\n    - a: b\n'
    expect(yamlKeys(yml, 'tr')).toContain('checkout.total')
    expect(yamlKeys(yml, 'tr')).toContain('checkout.vat')
    expect(yamlKeys(yml, 'tr')).not.toContain('note')
  })

  test('reads gettext msgids with continuation lines', () => {
    const po = 'msgid ""\nmsgstr ""\n"Language: tr\\n"\n\nmsgid "Hello"\nmsgstr "Merhaba"\n\nmsgid ""\n"Long "\n"one"\nmsgstr "Uzun"\n'
    expect(poKeys(po)).toEqual(['Hello', 'Long one'])
  })

  test('names the languages that lack each key', () => {
    const catalog: Catalog = new Map()
    addFile(catalog, 'en/checkout.json', '{"total":"Total","vat":"VAT"}')
    addFile(catalog, 'tr/checkout.json', '{"total":"Toplam"}')
    addFile(catalog, 'de.json', '{}')
    const missing = missingKeys(catalog, ['checkout.total', 'checkout:vat', 'total', 'nope'])
    expect(missing).toEqual([
      { key: 'checkout.total', langs: ['de'] },
      { key: 'checkout:vat', langs: ['de', 'tr'] },
      { key: 'total', langs: ['de'] },
      { key: 'nope', langs: 'all' },
    ])
    expect(missingKeys(new Map(), ['x'])).toEqual([])
    // The line of each key is named where it was measured, and left out where it was not.
    expect(noteText(missing.slice(1, 2).concat(missing.slice(3)), { 'checkout:vat': 42 })).toBe(
      'i18n-watch: this edit uses translation keys the locale files lack: checkout:vat:42 (missing in de, tr) · nope (missing in every locale). Add them to each locale file.',
    )
    const many = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, langs: 'all' as const }))
    expect(noteText(many, {})).toContain('k9 (missing in every locale) · 2 more.')
  })

  test('the sidebar colours the key red, its line faint, and the locales by how many lack it', () => {
    const missing = [{ key: 'checkout:vat', langs: ['de', 'tr'] }, { key: 'nope', langs: 'all' as const }]
    expect(sidebarLines('src/Cart.vue', missing, { 'checkout:vat': 42 })).toEqual([
      { text: 'src/Cart.vue', kind: 'error' },
      {
        text: 'checkout:vat:42 (missing in de, tr)',
        parts: [{ text: 'checkout:vat', kind: 'error' }, { text: ':42', kind: 'dim' }, { text: ' (missing in ', kind: 'dim' }, { text: 'de, tr', kind: 'warn' }, { text: ')', kind: 'dim' }],
      },
      {
        text: 'nope (missing in every locale)',
        parts: [{ text: 'nope', kind: 'error' }, { text: ' (missing in ', kind: 'dim' }, { text: 'every locale', kind: 'error' }, { text: ')', kind: 'dim' }],
      },
    ])
    const many = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, langs: 'all' as const }))
    expect(sidebarLines('a.vue', many, {}).at(-1)).toEqual({ text: '2 more', kind: 'dim' })
    expect(doneLines('a.vue', ['x'], ['y'])).toEqual([
      { text: 'a.vue', kind: 'ok' },
      { text: 'x', kind: 'ok' },
      { text: 'y (no longer used)', parts: [{ text: 'y', kind: 'ok' }, { text: ' (no longer used)', kind: 'dim' }] },
    ])
  })

  // README item 7: a file that is there and cannot be read proves nothing, so while a locale file is unread
  // the catalog proves no key present, and only a key the code stopped calling leaves the finding.
  test('while a locale file is unread no key counts as added, and only a key the code dropped leaves the finding', () => {
    const catalog: Catalog = new Map([['en', new Set(['a', 'b'])]])
    const unread = verdict(catalog, ['a', 'b', 'c'], new Set(['a', 'c']), false)
    expect(unread).toEqual({ missing: [{ key: 'c', langs: 'all' }], gone: ['b'], added: [], cleared: [] })
    expect(heldKeys(unread, ['a', 'b'], false)).toEqual(['c', 'a'])
    // With every locale file read, a key every locale has leaves the finding.
    const read = verdict(catalog, ['a', 'b', 'c'], new Set(['a', 'c']), true)
    expect(read.added).toEqual(['a'])
    expect(heldKeys(read, ['a', 'b'], true)).toEqual(['c'])
  })

  // The sidebar key names one file's section. `/` and `-` both sanitize to `-`, and the key is cut to 64, so a
  // bare key would hand two different files one section; one file closing would then clear the other's.
  test('a section key stays within the sidebar bounds and never merges two files', () => {
    expect(sectionKey('src/Cart.vue')).not.toBe(sectionKey('src-Cart.vue'))
    const deep = `a/${'x'.repeat(70)}`
    expect(sectionKey(`${deep}/Header.tsx`)).not.toBe(sectionKey(`${deep}/Footer.tsx`))
    for (const key of [sectionKey('src/Cart.vue'), sectionKey(`${deep}/Header.tsx`), sectionKey('')]) {
      expect(key).toMatch(/^[A-Za-z0-9._:-]{1,64}$/)
    }
  })
})

describe('the gate', () => {
  // The gate has no exception (README: "There is no bypass"): a commit, push or merge that only asks git stops
  // like any other, and a word elsewhere in the command does not open it.
  test('the gate stops a commit, a push and a merge, also one that only asks, and says why', () => {
    for (const command of [
      'git commit -m x', 'git push origin main', 'git merge main', 'git -c a=b merge main', 'cd app && git push origin main',
      'git commit --dry-run', 'git push --dry-run', 'git push --help', 'git merge -h', 'git commit -m x && npm --help',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git status', 'git log', 'echo "gitcommit"']) expect(isGuarded(command), command).toBe(false)
    expect(modeOf('deny')).toBe('deny')
    expect(modeOf('x')).toBe(undefined)
    expect(denyText([{ file: 'src/Cart.vue', keys: ['checkout.fee'], lines: { 'checkout.fee': 7 } }])).toBe(
      'stopped: 1 file(s) use translation keys the locale files lack: src/Cart.vue (checkout.fee:7). Add the keys to every locale file, then run the command again; there is no way around this gate.',
    )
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

  // The engine words one failure with and without `HooksError: ` and the mod's name in different hooks; the
  // person reads it bare, so a repeated failure is said once.
  test('a failure reads without the engine prefix or the mod name', () => {
    expect(bareError('HooksError: i18n-watch: no implementation for store.get')).toBe('no implementation for store.get')
    expect(bareError('i18n-watch: no implementation for store.get')).toBe('no implementation for store.get')
    expect(bareError('no implementation for store.get')).toBe('no implementation for store.get')
  })
})
