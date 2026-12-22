import { describe, expect, test, tier } from 'claude-code/testing'

import { bareError, denyText, doneLog, envError, failsClosed, isGuarded, isJsonc, isMissingTool, isSpawnMissing, jsoncText, jsonError, kindOf, logText, modeOf, noteText, pythonCode, pythonError, sectionKey, shownPath, sidebarLines } from '../hooks/parse'

tier('user')

describe('parse', () => {
  test('names the configuration files it reads', async () => {
    expect(kindOf('/a/package.json')).toBe('json')
    expect(kindOf('/a/docker-compose.YML')).toBe('yaml')
    expect(kindOf('/a/Cargo.toml')).toBe('toml')
    expect(kindOf('/a/.env')).toBe('env')
    expect(kindOf('/a/.env.production')).toBe('env')
    for (const path of ['/a/main.ts', '/a/README.md', '/a/environment.py', '/a/.envrc']) expect(kindOf(path), path).toBe(undefined)
  })

  test('finds a JSON error and lets a good file through', async () => {
    expect(jsonError('{"a": 1}')).toBe(undefined)
    expect(jsonError('{"a": 1,}')).not.toBe(undefined)
    expect(jsonError('')).not.toBe(undefined)
  })

  // RFC 8259 section 8.1: a parser may ignore a byte order mark instead of treating it as an error.
  test('reads past a byte order mark in front of a file, and no further', () => {
    expect(jsonError('\uFEFF{"a": 1}')).toBe(undefined)
    expect(jsonError(jsoncText('\uFEFF{"a": 1, // b\n}'))).toBe(undefined)
    expect(jsonError('\uFEFF{"a": 1,}')).not.toBe(undefined)
    expect(jsonError('{"a": \uFEFF1}')).not.toBe(undefined)
    expect(envError('\uFEFFA=1\n')).toBe(undefined)
    expect(pythonCode('toml')).toContain('.decode("utf-8-sig")')
  })

  test('reads a JSON-with-comments file as its tool does, and keeps a strict one strict', async () => {
    // The names VS Code's own extensions map to `jsonc`.
    for (const path of [
      '/a/tsconfig.json', '/a/tsconfig.build.json', '/a/tsconfig-base.json', '/a/jsconfig.json', '/a/.vscode/settings.json',
      '/a/.devcontainer/devcontainer.json', '/a/x.jsonc', '/a/babel.config.json', '/a/.babelrc.json', '/a/.eslintrc.json',
      '/a/typedoc.json', '/a/language-configuration.json', '/a/themes/dark-color-theme.json', '/a/.github/hooks/lint.json',
    ]) {
      expect(isJsonc(path), path).toBe(true)
    }
    for (const path of ['/a/package.json', '/a/composer.json', '/a/vscode/settings.json', '/a/settings.json', '/a/tsconfigs.json', '/a/tsconfig-x/package.json']) expect(isJsonc(path), path).toBe(false)
    expect(kindOf('/a/x.jsonc')).toBe('json')
    const tsconfig = '{\n  // the build\n  "compilerOptions": { "strict": true, /* on */ "outDir": "dist", },\n  "include": ["src/**/*", "http://x//y"],\n}\n'
    expect(jsonError(tsconfig)).not.toBe(undefined)
    expect(jsonError(jsoncText(tsconfig))).toBe(undefined)
    expect(JSON.parse(jsoncText(tsconfig)).include).toEqual(['src/**/*', 'http://x//y'])
    // A real error still reads, and the blanked text keeps every line where it stood.
    expect(jsonError(jsoncText('{\n  // a\n  "a": 1\n  "b": 2\n}'))).not.toBe(undefined)
    expect(jsoncText('{\n/* a\nb */ "a": 1,\n}')).toBe('{\n    \n     "a": 1 \n}')
  })

  test('finds the first line of a .env file that is not a setting', async () => {
    expect(envError('# note\n\nA=1\nexport B=2\nC =3\n')).toBe(undefined)
    expect(envError('A=1\nthis is prose\n')).toBe('line 2 is not a setting: this is prose')
    // The shape of another format, a shell's test and a key python-dotenv and Compose both refuse.
    for (const line of ['A: 1', '[section]', 'if [ -n "$A" ]; then', 'A B=1']) expect(envError(line), line).toBe(`line 1 is not a setting: ${line}`)
  })

  // python-dotenv reads a key as every character up to `=`, `#` or a space; Compose takes letters, digits, `_`, `.` and `-`.
  test('takes a .env key with a dot, a hyphen or a digit in front as a setting, its quoted value too', () => {
    expect(envError('spring.profile=dev\nmy-key=1\n2FA_SECRET=x\nexport a.b-c\n')).toBe(undefined)
    expect(envError('log.format="two words\nmore words"\nB=1\n')).toBe(undefined)
    expect(envError('my-key="open\n')).toBe('line 1 opens a quote that is never closed')
  })

  // python-dotenv's parse_binding reads a key with no `=` as a setting with no value, then an optional
  // comment; Compose takes the same line and reads the value from the shell.
  test('takes a bare .env key, with or without export, as a setting', async () => {
    expect(envError('KEY\nexport OTHER\nTHIRD  # set in the shell\nFOURTH\r\n')).toBe(undefined)
    expect(envError('KEY extra\n')).toBe('line 1 is not a setting: KEY extra')
    expect(envError('two words\n')).toBe('line 1 is not a setting: two words')
  })

  // python-dotenv reads a quoted value up to its closing quote across lines (its quoted-value patterns use
  // DOTALL); the setting decided that a quote never closed to the file's end is the finding.
  test('reads a quoted .env value across lines, and a quote never closed is the finding', async () => {
    expect(envError('A="two words\nmore words"\nB=1\n')).toBe(undefined)
    expect(envError(`A='two words\nmore words'\n`)).toBe(undefined)
    expect(envError('A= "two words\nmore words"\n')).toBe(undefined)
    expect(envError('A="x\ntwo words\nthree words"\nprose here\n')).toBe('line 4 is not a setting: prose here')
    expect(envError('A=1\nB="two words\nC=2\n')).toBe('line 2 opens a quote that is never closed')
    expect(envError(`A=1\nB='two words\n`)).toBe('line 2 opens a quote that is never closed')
    expect(envError('A="say \\"hi\\"\n')).toBe('line 1 opens a quote that is never closed')
    expect(envError('A="say \\"hi\\""\n')).toBe(undefined)
    // Inside single quotes a backslash escapes nothing, as in the shell and Compose.
    expect(envError(`A='C:\\dir\\'\n`)).toBe(undefined)
    for (const text of [`A=it's fine\n`, 'A=say "hi\n', `# don't\n`, `A="x" # it's\n`, 'A="x"\r\n']) {
      expect(envError(text), text).toBe(undefined)
    }
  })

  // AGENTS.md: the engine prints the mod's name in front of each line, so no line says it again.
  test('an engine failure loses the prefixes the engine put in front of it, and keeps the rest', async () => {
    // Measured in a live session without python3: a `$` call fails behind the mod's own name.
    expect(bareError('config-parse: $.process.run(python3) failed to start: ENOENT: Executable not found in $PATH: "python3"'))
      .toBe('$.process.run(python3) failed to start: ENOENT: Executable not found in $PATH: "python3"')
    // Measured in claude plugin test: a failure beneath a Write hook comes behind `HooksError: `.
    expect(bareError('HooksError: no implementation for store.get')).toBe('no implementation for store.get')
    // A failure with no prefix, and a mod name later in the text, stay as they are.
    expect(bareError('python3 did not finish in time')).toBe('python3 did not finish in time')
    expect(bareError('the file config-parse: a.json was not read')).toBe('the file config-parse: a.json was not read')
  })

  test('builds the python program of a kind and reads what it printed', async () => {
    // A `---` stream and an application tag are valid YAML: every document is read, and a tag builds nothing.
    expect(pythonCode('yaml')).toContain('yaml.load_all(')
    expect(pythonCode('yaml')).toContain('class L(yaml.SafeLoader)')
    expect(pythonCode('yaml')).toContain('L.add_multi_constructor("",')
    // YAML 1.2 leaves a plain scalar's type to the reader, so a value PyYAML cannot convert (`2026-13-45`) is no parse error.
    const asText = /for t in "([a-z ]+)"\.split\(\):L\.add_constructor\("tag:yaml\.org,2002:"\+t,lambda l,n:l\.construct_scalar\(n\)\)/.exec(pythonCode('yaml'))
    expect(asText?.[1]?.split(' ').sort()).toEqual(['binary', 'bool', 'float', 'int', 'null', 'timestamp'])
    expect(pythonCode('toml')).toContain('tomllib.load')
    expect(isMissingTool("ModuleNotFoundError: No module named 'yaml'")).toBe(true)
    expect(isMissingTool('yaml.scanner.ScannerError: mapping values are not allowed here')).toBe(false)
    // The words in the file's own text or path name no missing tool: the exception alone does.
    expect(isMissingTool(`yaml.composer.ComposerError: found undefined alias 'ImportError'\n  in "/w/No module named.yml", line 1, column 4`)).toBe(false)
    // The engine's rejection of a program it did not find is no parse result: the kind is skipped.
    expect(isSpawnMissing("posix_spawn 'python3' failed: ENOENT")).toBe(true)
    expect(isSpawnMissing('config-parse: $.process.run(python3) failed to start: ENOENT: Executable not found in $PATH: "python3"')).toBe(true)
    expect(isSpawnMissing('python3 did not finish in time')).toBe(false)
    expect(isSpawnMissing("[Errno 2] No such file or directory: 'ENOENTS.yml'")).toBe(false)
    expect(pythonError('Traceback:\n  File "x"\nyaml.scanner.ScannerError: mapping values are not allowed here')).toBe('yaml.scanner.ScannerError: mapping values are not allowed here')
    expect(pythonError('TOMLDecodeError: Invalid value (at line 3)')).toBe('Invalid value (at line 3)')
    expect(pythonError('')).toBe('the file was not parsed')
    // PyYAML prints the mark after the error: the error stays, the position joins it, the file name does not.
    const scanner = [
      '    raise ScannerError(None, None,',
      '            "mapping values are not allowed here",',
      'yaml.scanner.ScannerError: mapping values are not allowed here',
      '  in "/work/a.yml", line 1, column 5',
    ].join('\n')
    expect(pythonError(scanner)).toBe('yaml.scanner.ScannerError: mapping values are not allowed here (line 1, column 5)')
    const parser = [
      'yaml.parser.ParserError: while parsing a block mapping',
      '  in "/work/a.yml", line 1, column 1',
      "expected <block end>, but found '<block mapping start>'",
      '  in "/work/a.yml", line 3, column 2',
    ].join('\n')
    expect(pythonError(parser)).toBe("yaml.parser.ParserError: while parsing a block mapping (line 1, column 1); expected <block end>, but found '<block mapping start>' (line 3, column 2)")
    expect(pythonError('    raise TOMLDecodeError("Invalid value", src, pos)\ntomllib.TOMLDecodeError: Invalid value (at line 1, column 5)')).toBe('tomllib.TOMLDecodeError: Invalid value (at line 1, column 5)')
  })

  test('drops the working directory from the module path before it imports a module of the repository\'s reach', async () => {
    // `python3 -c` puts '' (the working directory, the repository) first on sys.path, so a planted yaml.py
    // or tomllib.py would run in place of the real module; only `sys`, a builtin, may come before the drop.
    for (const kind of ['yaml', 'toml'] as const) {
      const lines = pythonCode(kind).split(/[\n;]/)
      const drop = lines.findIndex(l => l === 'sys.path[:]=[p for p in sys.path if p]')
      const firstImport = lines.findIndex(l => /^import /.test(l) && l !== 'import sys')
      expect(drop, kind).toBeGreaterThanOrEqual(0)
      expect(firstImport, kind).toBeGreaterThan(drop)
      expect(lines.slice(0, drop).every(l => l === 'import sys'), kind).toBe(true)
    }
  })

  test('writes one text for the model and one for the person, and one sidebar line', async () => {
    expect(noteText('json', 'package.json', 'Unexpected token }')).toBe('config-parse: package.json does not parse as JSON after this edit: Unexpected token }. Fix the file before you go on; a build or a service that reads it fails on this.')
    expect(logText('json', 'package.json', 'Unexpected token }')).toBe('package.json does not parse as JSON: Unexpected token }')
    expect(logText('env', '.env', 'line 2 is not a setting: x')).toBe('.env does not parse as a .env file: line 2 is not a setting: x')
    expect(doneLog('yaml', 'ci.yml')).toBe('ci.yml parses as YAML again')
    // The pane draws the title, not the key, so the file is a line of its own.
    expect(sidebarLines('package.json', 'boom')).toEqual([{ text: 'package.json', kind: 'error' }, { text: 'boom', kind: 'error' }])
  })

  test('the position a parser names is yellow inside the red error', () => {
    expect(sidebarLines('.env', 'line 2 is not a setting: x')[1]).toEqual({
      text: 'line 2 is not a setting: x',
      kind: 'error',
      parts: [{ text: 'line 2', kind: 'warn' }, { text: ' is not a setting: x', kind: 'error' }],
    })
    expect(sidebarLines('a.toml', 'tomllib.TOMLDecodeError: Invalid value (at line 1, column 5)')[1]?.parts).toEqual([
      { text: 'tomllib.TOMLDecodeError: Invalid value ', kind: 'error' },
      { text: '(at line 1, column 5)', kind: 'warn' },
    ])
  })

  // The gate has no exception: a commit, push or merge that only asks git stops like any other.
  test('stops a commit, a push and a merge, also one that only asks, and leaves every other command alone', async () => {
    for (const command of [
      'git commit -m "x"', 'cd app && git commit', 'git -c user.name=x push', 'git merge main', 'npm t && git push origin main',
      'git commit --dry-run', 'git push --help', 'git merge -h',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git log', 'git status', 'gitcommit']) {
      expect(isGuarded(command), command).toBe(false)
    }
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
  test('knows a commit, push or merge behind any global git option or a path to git', async () => {
    for (const command of [
      'git -P commit -m x', 'git --no-optional-locks commit -m x', 'git --git-dir ../x/.git commit -m x',
      'git --work-tree . commit', 'git --namespace n push', 'git --attr-source HEAD commit', 'git --config-env a.b=HOME push',
      'git -c a=b -P push', 'git -C .. --no-pager merge main', '/usr/bin/git commit -m x', './git push', 'git commit>out.txt',
      'git -c user.name="A B" commit -m x', `git -C '/a b' commit`, 'git --git-dir="/a b/.git" push',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
  })

  test('leaves alone a git command whose name only starts with commit, push or merge', async () => {
    for (const command of [
      'git merge-base a b', 'git merge-file a b c', 'git merge-tree a b', 'git commit-graph verify', 'git commit-tree HEAD^{tree}',
      'git -P log push', 'git stash push', 'mygit commit',
      'git -c commit.gpgsign=false log', 'git -c merge.ff=only pull', 'git -c push.default=current status', 'git -C commit status',
    ]) {
      expect(isGuarded(command), command).toBe(false)
    }
  })

  test('says why the command stopped and names the files, the rest counted', async () => {
    expect(denyText(['a.json'])).toBe('stopped: 1 file(s) do not parse: a.json. Fix them and run the command again; there is no way around this gate.')
    expect(denyText(Array.from({ length: 10 }, (_, i) => `f${i}.json`))).toContain('f7.json · 2 more.')
    expect(modeOf('deny')).toBe('deny')
    expect(modeOf('note')).toBe('note')
    for (const arg of ['', 'x', 'DENY']) expect(modeOf(arg), arg).toBe(undefined)
  })

  test('shows a path against the session directory and keys one section per file', async () => {
    expect(shownPath('/Users/u/app/src/a.json', '/Users/u/app/')).toBe('src/a.json')
    expect(shownPath('/other/a.json', '/Users/u/app')).toBe('/other/a.json')
    // A path in the characters the sidebar takes keys as itself; a lossy one keeps a prefix and a hash.
    expect(sectionKey('package.json')).toBe('package.json')
    expect(sectionKey('src/a.json')).toMatch(/^src-a\.json-[0-9a-f]{8}$/)
  })

  test('two files whose sanitised paths would be equal keep two sidebar keys inside the 64-character limit', () => {
    // `/` and `-` both sanitise to `-`, so config/app.json and config-app.json would key the same without
    // the hash of the whole path; the sidebar refuses a key over 64 characters (board.ts isName).
    const a = sectionKey('config/app.json')
    const b = sectionKey('config-app.json')
    expect(a).not.toBe(b)
    const long = `packages/${'x'.repeat(70)}/app.json`
    for (const key of [a, b, sectionKey(long)]) expect(key).toMatch(/^[A-Za-z0-9._:-]{1,64}$/)
    // The same path keys the same, so one file keeps one section.
    expect(sectionKey(long)).toBe(sectionKey(long))
  })

  test('a failed gate stops the command only while the mod is on, in deny mode, with a finding open', () => {
    // Measured live: a gate that runs out of time after closing the last open finding reaches its catch with
    // none open; no finding is left to stop the command for.
    expect(failsClosed(true, 'deny', 1)).toBe(true)
    expect(failsClosed(true, 'deny', 0)).toBe(false)
    expect(failsClosed(false, 'deny', 1)).toBe(false)
    expect(failsClosed(true, 'note', 1)).toBe(false)
  })
})
