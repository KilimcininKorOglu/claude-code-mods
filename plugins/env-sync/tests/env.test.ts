import { describe, expect, test, tier } from 'claude-code/testing'

import { commitDirs, denyText, diffReads, doneLines, errorText, repoOf, isCommit, isGuarded, isHomeRoot, lineReads, listedNames, modeOf, noteText, openReads, referenceLabel, rootKey, sidebarLines } from '../hooks/env'

tier('user')

describe('env reads', () => {
  test('the $_SERVER values the web server sets without a prefix are not env reads', () => {
    const line = "$_SERVER['HTTPS']; $_SERVER['AUTH_TYPE']; $_SERVER['ORIG_PATH_INFO']; $_SERVER['REDIRECT_URL']; $_SERVER['UNIQUE_ID']; $_SERVER['HTTPS_PROXY_TOKEN']"
    expect(lineReads(line)).toEqual(['HTTPS_PROXY_TOKEN'])
  })

  // Vite's "Built-in Constants" and Astro's "Default environment variables": the build sets these on import.meta.env.
  test('a constant Vite or Astro sets on import.meta.env is no env read', () => {
    const line = 'import.meta.env.MODE; import.meta.env.BASE_URL; import.meta.env.PROD; import.meta.env.DEV; import.meta.env.SSR; import.meta.env.SITE'
    expect(lineReads(line)).toEqual([])
    expect(lineReads('import.meta.env.SITE_KEY; process.env.BASE_URL')).toEqual(expect.arrayContaining(['SITE_KEY', 'BASE_URL']))
  })

  // environ(7), the Windows variables (a real finding named COMPUTERNAME) and GitHub's "Default environment
  // variables". GITHUB_TOKEN is not among them: a workflow passes it, and an app that reads it documents it.
  test('a variable the OS or the CI sets is no env read, and one that only looks like it is', () => {
    expect(lineReads('env::var("COMPUTERNAME"); os.Getenv("USERPROFILE"); os.getenv("LC_ALL"); process.env.GITHUB_SHA; process.env.RUNNER_TEMP')).toEqual([])
    expect(lineReads('process.env.GITHUB_TOKEN; process.env.TZ')).toEqual(['GITHUB_TOKEN', 'TZ'])
  })

  // Setting a variable needs nothing from the reference file; a test that prepares its environment does it.
  test('a variable the code sets or deletes is not read there', () => {
    const sets = ["process.env.KEY = 'x'", "process.env['KEY'] = 'x'", "os.environ['KEY'] = 'x'", "ENV['KEY'] = 'x'", "$_ENV['KEY'] = 'x';", "$_SERVER['KEY'] = 'x';", 'delete process.env.KEY']
    for (const line of sets) expect(lineReads(line), line).toEqual([])
    const reads = ["process.env.KEY === 'x'", "process.env.KEY ??= 'x'", "ENV['KEY'] ||= 'x'", "ENV['KEY'] =~ /x/", "os.environ['KEY'] == 'x'", 'process.env.A_COPY = process.env.KEY']
    for (const line of reads) expect(lineReads(line), line).toEqual(['KEY'])
  })

  // A comment runs nothing. ECMAScript's `#field` and a pointer write in Go or Rust start a line of code.
  test('a comment line reads nothing, and a line of code that starts like one does', () => {
    const comments = ['// const k = process.env.KEY', '  * Set process.env.KEY first.', '/** process.env.KEY */', "# KEY = os.getenv('KEY')", "\t## os.getenv('KEY')"]
    for (const line of comments) expect(lineReads(line), line).toEqual([])
    const code = ['  #key = process.env.KEY', '*key = os.Getenv("KEY")', 'const k = process.env.KEY // the key', "url = 'http://a' + process.env.KEY"]
    for (const line of code) expect(lineReads(line), line).toEqual(['KEY'])
    expect(lineReads("# os.getenv('GONE')\nkey = os.getenv('KEY')\n")).toEqual(['KEY'])
  })

  // README item 4's table. PEP 3333 names the request values of a WSGI `environ`.
  test('reads a destructured environment, optional chaining, Bun, Deno, a bare environ and the getenv map', () => {
    expect(lineReads("const { KEY_A, KEY_B: b, KEY_C = 'x', lower } = process.env")).toEqual(['KEY_A', 'KEY_B', 'KEY_C'])
    expect(lineReads('const { VITE_A, MODE } = import.meta.env')).toEqual(['VITE_A'])
    expect(lineReads('const { KEY_A } = process.env.NESTED; const { KEY_B } = config')).toEqual(['NESTED'])
    const forms = ['process.env?.KEY', "process.env?.['KEY']", "import.meta.env['KEY']", 'Bun.env.KEY', "Deno.env.get('KEY')", "environ['KEY']", "environ.get('KEY')", 'System.getenv().get("KEY")']
    for (const line of forms) expect(lineReads(line), line).toEqual(['KEY'])
    expect(lineReads("environ['REQUEST_METHOD']; environ.get('HTTP_HOST'); environ['PATH_INFO']; import.meta.env['MODE']")).toEqual([])
  })

  test('reads every language form and skips system and request names', () => {
    const lines = [
      'const a = process.env.STRIPE_KEY; const b = process.env["DB_URL"]; import.meta.env.VITE_API',
      "os.getenv('PY_A'); os.environ['PY_B']; os.environ.get('PY_C')",
      'os.Getenv("GO_A"); os.LookupEnv("GO_B")',
      "env('LARA_A'); getenv('PHP_A'); $_ENV['PHP_B']; $_SERVER['APP_KEY']; $_SERVER['REQUEST_URI']",
      'std::env::var("RS_A"); env::var_os("RS_B")',
      "ENV['RB_A']; ENV.fetch('RB_B')",
      'System.getenv("JAVA_A")',
      'process.env.NODE_ENV; process.env.HOME; process.env.lower; $obj->env("NO"); config.env("NO2")',
    ]
    expect(lines.flatMap(lineReads).sort()).toEqual([
      'APP_KEY', 'DB_URL', 'GO_A', 'GO_B', 'JAVA_A', 'LARA_A', 'PHP_A', 'PHP_B', 'PY_A', 'PY_B', 'PY_C', 'RB_A', 'RB_B', 'RS_A', 'RS_B', 'STRIPE_KEY', 'VITE_API',
    ])
  })

  // README item 3: two files may be checked against two reference files, so each file's read of a name is kept.
  test('names the file and line of each added read, once per file, and skips prose and deleted files', () => {
    const diff = [
      'diff --git a/src/pay.ts b/src/pay.ts',
      '--- a/src/pay.ts',
      '+++ b/src/pay.ts',
      '@@ -3,0 +4,2 @@ export',
      '+const a = 1',
      '+const key = process.env.STRIPE_KEY',
      '@@ -20 +22 @@',
      '-const u = 1',
      '+const url = process.env.REDIS_URL ?? process.env.STRIPE_KEY',
      'diff --git a/README.md b/README.md',
      '+++ b/README.md',
      '@@ -1,0 +2 @@',
      '+Set `process.env.DOC_ONLY`.',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-process.env.GONE',
      '+++ b/app/cache.py',
      '@@ -0,0 +1,4 @@',
      '+import os',
      '+',
      '+',
      "+REDIS = os.getenv('REDIS_URL') or os.getenv('CACHE_TTL')",
    ].join('\n')
    expect(diffReads(diff)).toEqual([
      { name: 'STRIPE_KEY', file: 'src/pay.ts', line: 5 },
      { name: 'REDIS_URL', file: 'src/pay.ts', line: 22 },
      { name: 'REDIS_URL', file: 'app/cache.py', line: 4 },
      { name: 'CACHE_TTL', file: 'app/cache.py', line: 4 },
    ])
  })

  // The `+++` lines are git's own, byte for byte (`git -c core.quotePath=false show`): a tab ends a name that holds
  // a blank, and quotes hold one with a quote in it. A name read wrongly is no file on disk, so its finding closed.
  test('a file name with a blank, a quote or a letter outside ASCII is read as it is on disk', () => {
    const diff = [
      '+++ b/src/my file.ts\t', '@@ -0,0 +1 @@', '+const a = process.env.KEY_A',
      '+++ b/src/ödeme.ts', '@@ -0,0 +1 @@', '+const b = process.env.KEY_B',
      '+++ "b/src/a\\"b\\\\c.ts"', '@@ -0,0 +1 @@', '+const c = process.env.KEY_C',
      '+++ b/docs/read me.md\t', '@@ -0,0 +1 @@', '+process.env.KEY_D',
    ].join('\n')
    expect(diffReads(diff).map(r => r.file)).toEqual(['src/my file.ts', 'src/ödeme.ts', 'src/a"b\\c.ts'])
  })

  // git's own output for a file whose first line is `++ b/fake.ts`: the hunk header counts its two added lines.
  test('an added line that looks like a file header stays a line of its file', () => {
    const diff = ['+++ b/src/plus.ts', '@@ -0,0 +1,2 @@', '+++ b/fake.ts', '+x = process.env.KEY_P'].join('\n')
    expect(diffReads(diff)).toEqual([{ name: 'KEY_P', file: 'src/plus.ts', line: 2 }])
  })

  // A real finding named DRY_RUN of a cleanup workflow, whose own `env:` block sets it.
  test('a file under .github/ reads nothing a reference file would document', () => {
    const diff = ['+++ b/.github/workflows/cleanup.yml', '@@ -0,0 +1 @@', '+const dry = process.env.DRY_RUN', '+++ b/src/github/a.ts', '@@ -0,0 +1 @@', '+process.env.KEY_A'].join('\n')
    expect(diffReads(diff).map(r => r.name)).toEqual(['KEY_A'])
  })

  test('reads the names a reference file lists', () => {
    const names = listedNames('A=1\nexport B=\n# C=placeholder\n  #D =x\n# just a comment\nE\nlower_case=1\n')
    expect([...names].sort()).toEqual(['A', 'B', 'C', 'D', 'lower_case'])
    // A Windows editor may save the file with a byte order mark, which dotenv strips.
    expect([...listedNames('\uFEFFFIRST=1\nB=\n')]).toEqual(['FIRST', 'B'])
  })

  test('the note names at most ten variables', () => {
    expect(noteText([{ name: 'STRIPE_KEY', file: 'src/pay.ts', line: 12 }, { name: 'REDIS_URL', file: 'app/cache.py', line: 4 }], '.env.example')).toBe(
      'env-sync: this commit reads env variables .env.example lacks: STRIPE_KEY (src/pay.ts:12) · REDIS_URL (app/cache.py:4). Add them to .env.example with a placeholder value, never a real secret.',
    )
    const many = Array.from({ length: 13 }, (_, i) => ({ name: `V${i}`, file: 'a.ts', line: i }))
    expect(noteText(many, '.env.sample')).toContain('V9 (a.ts:9) · 3 more. Add them to .env.sample')
  })

  test('the sidebar colours the variable red and where it is read faint', () => {
    expect(sidebarLines([['.env.example', [{ name: 'STRIPE_KEY', file: 'src/pay.ts', line: 12 }]]])).toEqual([
      { text: 'STRIPE_KEY (src/pay.ts:12)', parts: [{ text: 'STRIPE_KEY', kind: 'error' }, { text: ' (src/pay.ts:12)', kind: 'dim' }] },
    ])
    const many = Array.from({ length: 13 }, (_, i) => ({ name: `V${i}`, file: 'a.ts', line: i }))
    expect(sidebarLines([['.env.example', many]]).at(-1)).toEqual({ text: '3 more', kind: 'dim' })
    expect(doneLines([['.env.example', [{ name: 'A', file: 'a.ts', reference: '.env.example' }]]], ['B'])).toEqual([
      { text: 'A', kind: 'ok' },
      { text: 'B (no longer read)', parts: [{ text: 'B', kind: 'ok' }, { text: ' (no longer read)', kind: 'dim' }] },
    ])
  })
})

describe('commits', () => {
  test('knows a commit and its directory', () => {
    expect(isCommit('git add a.ts && git commit -m x')).toBe(true)
    expect(isCommit('git -c user.email=k@x -c user.name=d commit -m x')).toBe(true)
    expect(commitDirs('cd sub && git -c user.name=d -C deep commit -m x', '/src/app')).toContain('/src/app/sub/deep')
    expect(isCommit('git log')).toBe(false)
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

  test('a directory the shell expands first, or a bare cd home, leaves the commit unchecked', () => {
    expect(() => commitDirs('cd $D && git commit -m x', '/r')).toThrow("the commit's directory is not known: cd $D")
    expect(() => commitDirs('bash -c "cd $D && git commit -m x"', '/r')).toThrow("the commit's directory is not known: cd $D")
    // With no home to read, a `~` and a bare cd are as unknown as any word the shell rewrites.
    expect(() => commitDirs('git -C ~/app commit -m x', '/r')).toThrow("the commit's directory is not known: git -C ~/app")
    expect(() => commitDirs('cd && git commit -m x', '/r')).toThrow("the commit's directory is not known: cd")
    expect(() => commitDirs('cd ~/app && git commit -m x', '/r', '')).toThrow("the commit's directory is not known: cd ~/app")
  })

  // bash(1), tilde expansion: an unquoted `~` or `~/...` at a word's start is HOME; `~user` and `~+` are not, and
  // quotes keep `~` a name. 23 of the 43 real commits that went unchecked had such a `cd`.
  test('a ~ and a bare cd lead home', () => {
    const home = '/Users/u'
    expect(commitDirs('cd ~/app && git commit -m x', '/r', home)).toContain('/Users/u/app')
    expect(commitDirs('git -C ~/"my app" commit -m x', '/r', home)).toContain('/Users/u/my app')
    expect(commitDirs('cd ~ && git commit -m x', '/r', home)).toContain('/Users/u')
    expect(commitDirs('cd && cd app && git commit -m x', '/r', home)).toContain('/Users/u/app')
    expect(commitDirs('echo "cd ~/x" && git commit -m x', '/r', home)).toEqual(['/r'])
    expect(commitDirs("cd '~/app' && git commit -m x", '/r', home)).toContain('/r/~/app')
    for (const word of ['~other/app', '~+', '~/$D']) expect(() => commitDirs(`cd ${word} && git commit -m x`, '/r', home), word).toThrow(`not known: cd ${word}`)
  })

  // A commit message or an echo is text, not a command that moves the shell: it adds no error.
  test('a cd named only in a text that runs no commit leaves the commit checked', () => {
    expect(commitDirs('git commit -m "use cd $HOME"', '/r')).toEqual(['/r'])
    expect(commitDirs('git commit -m "fix cd"', '/r')).toEqual(['/r'])
    expect(commitDirs('echo "cd ~/x" && git commit -m x', '/r')).toEqual(['/r'])
  })

  // The check holds the Bash call back, so its time grows with the command's length and not with its square:
  // these 50,000 characters took over three seconds when each match read the whole line again.
  test('a long command full of quoted assignments is read at once', () => {
    const from = performance.now()
    expect(commitDirs(`${"'GIT_DIR=a' ".repeat(4200)}; git commit -m x`, '/r')).toEqual(['/r'])
    expect(performance.now() - from).toBeLessThan(1000)
  })

  test('a command that names too many directories is not checked', () => {
    const many = Array.from({ length: 5 }, (_, i) => `cd d${i}`).join('; ')
    expect(() => commitDirs(`${many}; git commit -m x`, '/r')).toThrow("the commit's directory is not known: the command names more than 16 directories")
  })

  // The gate has no exception (README: "There is no bypass"): a commit, push or merge that only asks git stops
  // like any other, and a word elsewhere in the command does not open it.
  test('the gate stops a commit, a push and a merge, also one that only asks, and says why', () => {
    for (const command of [
      'git commit -m x', 'git push', 'git -c a=b merge main', 'cd app && git push origin main',
      'git commit --dry-run', 'git push --dry-run', 'git push --help', 'git merge -h', 'git commit -m x && npm --help',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git status', 'git log', 'echo "gitcommit"']) expect(isGuarded(command), command).toBe(false)
    expect(modeOf('deny')).toBe('deny')
    expect(modeOf('x')).toBe(undefined)
    expect(denyText([['.env.example', [{ name: 'A' }, { name: 'B' }]]])).toBe('stopped: .env.example still lacks 2 variable(s): A · B. Add them with a placeholder value and run the command again; there is no way around this gate.')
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

  // One section per repository: the key must stay apart for two repositories of one directory name and fit
  // the characters and the length the sidebar takes.
  test('a section key names the repository by its last directory and tells two of one name apart', () => {
    const a = rootKey('/Users/u/a/app')
    expect(a.startsWith('app-')).toBe(true)
    expect(a).not.toBe(rootKey('/Users/u/b/app'))
    expect(rootKey('/Users/u/a/app')).toBe(a)
    const long = rootKey(`/Users/u/${'x'.repeat(200)} y`)
    expect(long.length).toBeLessThanOrEqual(64)
    expect(long).toMatch(/^[A-Za-z0-9._:-]+$/)
    expect(long).not.toBe(rootKey(`/Users/u/${'x'.repeat(200)} z`))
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

  // The engine prints the mod name in front of every line the mod logs, and an engine error already starts with
  // it, as a live run showed: `env-sync: the commit's env reads were not checked: env-sync: $.process.run(git) ...`.
  test('a failure line carries the engine error without a second mod name', () => {
    expect(errorText(new Error("env-sync: $.process.run(git) failed to start: ENOENT: no such file or directory, posix_spawn 'git'"))).toBe("$.process.run(git) failed to start: ENOENT: no such file or directory, posix_spawn 'git'")
    expect(errorText(new Error('HooksError: env-sync: no implementation for store.get'))).toBe('no implementation for store.get')
    expect(errorText('git show HEAD failed')).toBe('git show HEAD failed')
  })

  // README item 8: only the session's own repository is named bare. Before git answered at the session start,
  // the session's directory decides, and a sibling that only shares a name prefix is another repository.
  test('the session own repository is the one git named, else the one holding the session directory', () => {
    expect(isHomeRoot('/Users/u/app', undefined, '/Users/u/app/src')).toBe(true)
    expect(isHomeRoot('/Users/u/app', undefined, '/Users/u/app')).toBe(true)
    expect(isHomeRoot('/Users/u/app2', undefined, '/Users/u/app/src')).toBe(false)
    expect(isHomeRoot('/Users/u/app', undefined, '/Users/u/app2')).toBe(false)
    // A nested repository the session started in is its own; the outer one is not.
    expect(isHomeRoot('/Users/u/app', '/Users/u/app/lib', '/Users/u/app/lib')).toBe(false)
    expect(isHomeRoot('/Users/u/app/lib', '/Users/u/app/lib', '/Users/u/app/lib')).toBe(true)
    expect(referenceLabel('/Users/u/lib', '.env.example', false)).toBe('/Users/u/lib/.env.example')
    expect(referenceLabel('/Users/u/app', '.env.example', true)).toBe('.env.example')
  })

  // README item 5: each variable is named once. A later commit that reads an open variable in another file adds
  // no second entry, so the status, the note and the gate never name it twice; the first file stays the one measured.
  // One name in two packages may be missing from two reference files, and adding it to one leaves the other open.
  test('a finding holds each variable once per reference file, at the file that first read it', () => {
    const reference = '.env.example'
    const stripe = { name: 'STRIPE_KEY', file: 'src/pay.ts', reference }
    const db = { name: 'DB_URL', file: 'src/db.ts', reference }
    expect(openReads([stripe], [{ ...stripe, file: 'src/refund.ts' }, db])).toEqual([stripe, db])
    expect(openReads([], [db, { ...db, file: 'b.ts' }])).toEqual([db])
    const web = { ...db, file: 'apps/web/db.ts', reference: 'apps/web/.env.example' }
    expect(openReads([db], [web])).toEqual([db, web])
  })
})
