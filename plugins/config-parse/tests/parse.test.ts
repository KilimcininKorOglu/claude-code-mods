import { describe, expect, test, tier } from 'claude-code/testing'

import { denyText, doneLog, envError, isGuarded, isJsonc, isNarrowable, isMissingTool, isSpawnMissing, jsoncText, jsonError, kindOf, logText, modeOf, noteText, pythonCode, pythonError, sectionKey, shownPath, sidebarLines } from '../hooks/parse'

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

  test('reads a JSON-with-comments file as its tool does, and keeps a strict one strict', async () => {
    for (const path of ['/a/tsconfig.json', '/a/tsconfig.build.json', '/a/jsconfig.json', '/a/.vscode/settings.json', '/a/.devcontainer/devcontainer.json', '/a/x.jsonc']) {
      expect(isJsonc(path), path).toBe(true)
    }
    for (const path of ['/a/package.json', '/a/composer.json', '/a/vscode/settings.json']) expect(isJsonc(path), path).toBe(false)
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
    expect(envError('1BAD=2')).toBe('line 1 is not a setting: 1BAD=2')
  })

  test('builds the python program of a kind and reads what it printed', async () => {
    // A `---` stream and an application tag are valid YAML: every document is read, and a tag builds nothing.
    expect(pythonCode('yaml')).toContain('yaml.load_all(')
    expect(pythonCode('yaml')).toContain('class L(yaml.SafeLoader)')
    expect(pythonCode('yaml')).toContain('L.add_multi_constructor("",')
    expect(pythonCode('toml')).toContain('tomllib.load')
    expect(isMissingTool("ModuleNotFoundError: No module named 'yaml'")).toBe(true)
    expect(isMissingTool('yaml.scanner.ScannerError: mapping values are not allowed here')).toBe(false)
    // The engine's rejection of a program it did not find is no parse result: the kind is skipped.
    expect(isSpawnMissing("posix_spawn 'python3' failed: ENOENT")).toBe(true)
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

  test('stops a commit, a push and a merge, and leaves every other command alone', async () => {
    for (const command of ['git commit -m "x"', 'cd app && git commit', 'git -c user.name=x push', 'git merge main', 'npm t && git push origin main']) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git commit --dry-run', 'git log', 'git status', 'git push --help', 'echo "git commit"', 'gitcommit']) {
      expect(isGuarded(command), command).toBe(false)
    }
  })

  // git-commit(1): with no pathspec and no -a, -i, -o, -p, --interactive or --pathspec-from-file, a commit records the index.
  test('a git commit run alone that records the index is narrowed to it', () => {
    const heredoc = `git commit -m "$(cat <<'EOF'\nfix(ci): parse the config\n\nIt's the "release" job.\nEOF\n)"`
    for (const command of [
      'git commit -m x', 'git commit -q -m "fix: a b"', "git commit -m 'a b'", 'git commit -qm x', 'git commit -mx', heredoc,
      // A quote inside a `$(` substitution inside double quotes opens a word of its own and closes nothing.
      'git commit -m "$(echo "a b")"',
      // Each short option that takes the next word as its value.
      'git commit -F msg.txt', 'git commit -C HEAD', 'git commit -c HEAD', 'git commit -t tmpl.txt',
      // Each long option that takes the next word as its value.
      'git commit --message x', 'git commit --file msg.txt', 'git commit --reuse-message HEAD', 'git commit --reedit-message HEAD',
      'git commit --template tmpl.txt', 'git commit --author "A <a@example.com>" -m x', 'git commit --date now -m x', 'git commit --fixup HEAD',
      'git commit --squash HEAD', 'git commit --trailer "Signed-off-by: A" -m x', 'git commit --cleanup strip -m x', 'git commit --message=x --no-verify',
      // git(1): assignments before git, and git's own options that do not move it to another repository.
      'GIT_EDITOR=true git commit -m x', 'git -c user.name=x commit -m x', 'git --namespace ns commit -m x', 'git --config-env a=B commit -m x',
      'git --attr-source HEAD commit -m x', '/usr/bin/git commit -m x',
    ]) {
      expect(isNarrowable(command), command).toBe(true)
    }
  })

  // bash(1) QUOTING: a quote or an escape keeps a word whole, and a backslash before a newline joins the lines.
  test('a command is split into words as the shell splits it', () => {
    for (const command of ['git commit -m "a \\" b"', 'git commit -m a\\ b', 'git commit \\\n  -m x', 'git  commit   -m x']) {
      expect(isNarrowable(command), command).toBe(true)
    }
    // A quote that does not close proves nothing.
    for (const command of ['git commit -m "x', "git commit -m 'x"]) expect(isNarrowable(command), command).toBe(false)
  })

  test('a commit chained with another command is not narrowed: the index read before it is not the one it takes', () => {
    for (const command of [
      'git add package.json && git commit -m x', 'git commit -m x&&true', 'git commit -m x;true', 'git commit -m x|cat',
      'git commit -m x\n-q', 'git commit -m x`true`', 'git commit -m x(y', 'git commit -m x)y',
    ]) {
      expect(isNarrowable(command), command).toBe(false)
    }
  })

  // git-commit(1): a pathspec, -a, -i, -o, -p, --interactive and --pathspec-from-file take files the index does not hold.
  // gitcli(7): a long option may be cut to a prefix no other option shares, and git reads it as the whole option.
  test('a commit that takes files from the working tree is not narrowed', () => {
    for (const command of [
      'git commit -m x package.json', 'git commit -mx package.json', 'git commit -m x -- -x.json',
      // A pathspec none of whose letters is a short option that takes files.
      'git commit -m x README.md',
      // bash(1) QUOTING: inside double quotes the backslash stays before a character that is not special, so git
      // reads "\-m" as a pathspec, not as a second -m that takes README.md as its value.
      'git commit -m x "\\-m" README.md',
      'git commit --all -m x', 'git commit --include -m x', 'git commit --only --amend -m x', 'git commit --interactive',
      'git commit --patch -m x', 'git commit --pathspec-from-file=list -m x', 'git commit --patc -m x',
      'git commit -a -m x', 'git commit -am x', 'git commit -i -m x', 'git commit -o --amend -m x', 'git commit -p -m x',
    ]) {
      expect(isNarrowable(command), command).toBe(false)
    }
  })

  // git(1): -C, --git-dir and --work-tree, and GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and GIT_COMMON_DIR, point git elsewhere.
  test('a commit on another repository, work tree or index file is not narrowed', () => {
    for (const command of [
      'git -C ../other commit -m x', 'git --git-dir=../other/.git commit -m x', 'git --git-dir ../other/.git commit -m x',
      'git --work-tree ../other commit -m x', 'git --work-tree=../other commit -m x',
      'GIT_DIR=../other/.git git commit -m x', 'GIT_WORK_TREE=../w git commit -m x', 'GIT_INDEX_FILE=/tmp/idx git commit -m x', 'GIT_COMMON_DIR=../c git commit -m x',
      // Only a commit records the index.
      'git push', 'git merge main', 'git', 'npm commit -m x', 'gitx commit -m x', 'legit commit -m x',
    ]) {
      expect(isNarrowable(command), command).toBe(false)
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
    expect(sectionKey('src/a.json')).toBe('src-a.json')
  })
})
