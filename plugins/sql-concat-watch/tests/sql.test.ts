import { describe, expect, test, tier } from 'claude-code/testing'

import { bareError, denyText, doneLines, failsClosed, isGuarded, lineOf, modeOf, noteText, placesOf, sectionKey, sidebarLines, sqlLines, stillBuilt } from '../hooks/sql'

tier('user')

describe('sql', () => {
  test('finds each language form of SQL joined from strings', () => {
    const flagged = [
      'db.query(`SELECT * FROM users WHERE id = ${id}`)',
      'const q = "SELECT name FROM users WHERE id = " + id',
      'String q = "DELETE FROM orders WHERE id=" + orderId;',
      'cur.execute(f"SELECT * FROM t WHERE name = \'{name}\'")',
      'cur.execute("SELECT * FROM t WHERE id = %s" % uid)',
      'cur.execute("UPDATE t SET a = {}".format(a))',
      '$db->query("SELECT * FROM users WHERE email = \'$email\'");',
      "$db->query('DELETE FROM users WHERE id = ' . $id);",
      'q := fmt.Sprintf("SELECT * FROM users WHERE id = %d", id)',
      'User.find_by_sql("SELECT * FROM users WHERE name = \'#{name}\'")',
      'var q = $"INSERT INTO logs VALUES ({msg})";',
      'prisma.$queryRawUnsafe(`SELECT * FROM users WHERE id = ${id}`)',
      'const q = "select id, name from users where id = " + id',
    ]
    for (const line of flagged) expect([line, sqlLines('', line)]).toEqual([line, [line]])
  })

  test('leaves parameters, safe tags, comments and prose alone', () => {
    const clean = [
      'db.query("SELECT * FROM users WHERE id = ?", [id])',
      'db.query("SELECT * FROM users WHERE id = $1", [id])',
      'await sql`SELECT * FROM users WHERE id = ${id}`',
      'await prisma.$queryRaw`SELECT * FROM users WHERE id = ${id}`',
      'db.execute(sql`DELETE FROM t WHERE id = ${id}`)',
      '// const q = "SELECT * FROM t WHERE id = " + id',
      'const msg = "Please select a file from the list: " + name',
      'const label = `where to go: ${place}`',
      'const total = a + " items"',
      // A PHP or Ruby parameter array after the string's closing quote is not part of the SQL.
      '$status = \\Database::fetchRow("SELECT status FROM email_queue WHERE id = ?", [$id])[\'status\'] ?? null;',
      'User.find_by_sql(["SELECT * FROM users WHERE name = ?", name]) # #{note}',
      '$db->query("SELECT * FROM users WHERE note = \\"x\\" AND id = ?", [$id]);',
    ]
    for (const line of clean) expect([line, sqlLines('', line)]).toEqual([line, []])
  })

  // postgres.js and Kysely document the row type as a type argument of the tag.
  test('a type argument on a tag changes neither a safe tag nor an unsafe one', () => {
    const safe = 'db.execute(sql`DELETE FROM t WHERE id = ${id}`)'
    for (const type of ['<User[]>', '<{ id: string }[]>', '<Map<string, User>>']) {
      expect(sqlLines('', safe.replace('sql`', `sql${type}\``)), type).toEqual([])
      expect(sqlLines('', safe.replace('sql`', `raw${type}\``)), type).toHaveLength(1)
    }
  })

  test('reads a template literal over several lines, and skips lines the old text had', () => {
    const after = 'const q = `\n  SELECT *\n  FROM users\n  WHERE id = ${id}\n`\nconst r = "DELETE FROM t WHERE id = " + id'
    expect(sqlLines('', after)).toEqual(['const r = "DELETE FROM t WHERE id = " + id', 'WHERE id = ${id}'])
    expect(sqlLines('const r = "DELETE FROM t WHERE id = " + id', after)).toEqual(['WHERE id = ${id}'])
    expect(lineOf(after, 'WHERE id = ${id}')).toBe(4)
    expect(lineOf(after, 'nope')).toBe(undefined)
  })

  // A generated or minified file can be one line; the engine ends a hooks module that computes too long.
  test('reads a line of 420 KB that repeats a keyword', () => {
    const text = `x = "${'SELECT '.repeat(60_000)}" + id`
    expect(sqlLines('', text)).toEqual([])
    expect(sqlLines('', `${text} + " FROM t"`)).toHaveLength(1)
  })

  test('a template literal is read on its own line, not on an earlier one that holds the same text', () => {
    const line = 'WHERE id = ${id}'
    // The first one is a comment, which builds nothing; the second one is built.
    expect(sqlLines('', `// ${line}\nconst q = \`\n  SELECT *\n  FROM users\n  ${line}\n\``)).toEqual([line])
  })

  // Embedded data (base64) is one long word, and a template literal can stand beside it.
  test('reads a word of 280 KB beside a template literal', () => {
    const line = 'const q = `SELECT a FROM t WHERE id = ${id}`'
    expect(sqlLines('', `const data = '${'a'.repeat(280_000)}'\n${line}`)).toEqual([line])
  })

  test('measures the reported lines in the file as it is now', () => {
    const joined = 'db.query("SELECT * FROM t WHERE id = " + id)'
    const template = 'db.query(`SELECT * FROM t WHERE id = ${id}`)'
    expect(stillBuilt(`${joined}\n${template}\n`, [joined, template])).toEqual([joined, template])
    expect(stillBuilt(`// ${joined}\n  // ${template}\n`, [joined, template])).toEqual([])
    expect(stillBuilt('db.query("SELECT * FROM t WHERE id = ?", [id])\n', [joined])).toEqual([])
    expect(placesOf('a.ts', `x\n${joined}\n`, [joined])).toEqual(['a.ts:2'])
    expect(placesOf('a.ts', undefined, [joined])).toEqual(['a.ts'])
  })

  test('the note names at most eight places', () => {
    expect(noteText(['src/db.ts:14', 'src/db.ts:22'])).toBe(
      'sql-concat-watch: this edit builds SQL from strings: src/db.ts:14 · src/db.ts:22. Pass values as query parameters (?, $1, :name) instead of joining them into the SQL text.',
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
    expect(bareError('sql-concat-watch: $.store.get failed')).toBe('$.store.get failed')
    // A failure beneath a Write hook comes behind `HooksError: `.
    expect(bareError('HooksError: no implementation for store.get')).toBe('no implementation for store.get')
    expect(bareError('the store file is locked')).toBe('the store file is locked')
    expect(bareError('the file sql-concat-watch: a.ts was not read')).toBe('the file sql-concat-watch: a.ts was not read')
  })

  test('the gate says why', () => {
    expect(modeOf('deny')).toBe('deny')
    expect(modeOf('x')).toBe(undefined)
    expect(denyText(['src/db.ts:14'])).toBe(
      'stopped: 1 place(s) build SQL from strings: src/db.ts:14. Pass the values as query parameters (?, $1, :name), then run the command again; there is no way around this gate.',
    )
  })

  test('a lossy or over-64 path keys apart from one that sanitises the same', () => {
    // The replace maps `/` to `-`, so two different paths can sanitise to one key; the hash keeps them apart.
    expect(sectionKey('src/db/q.ts')).not.toBe(sectionKey('src-db-q.ts'))
    // Two paths past 64 that share their first 64 characters must still key apart, and the key stays within 64.
    const a = `${'a/'.repeat(40)}one.ts`
    const b = `${'a/'.repeat(40)}two.ts`
    expect(sectionKey(a)).not.toBe(sectionKey(b))
    expect(sectionKey(a).length).toBeLessThanOrEqual(64)
  })
})
