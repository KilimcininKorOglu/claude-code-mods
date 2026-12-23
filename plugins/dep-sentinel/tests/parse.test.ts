import { describe, expect, test, tier } from 'claude-code/testing'

import { planOf } from '../hooks/parse'

tier('user')

const names = (command: string): string[] => planOf(command).installs.map(p => `${p.ecosystem}:${p.name}${p.version === undefined ? '' : `@${p.version}`}${p.exact ? '!' : ''}`)

describe('parse', () => {
  test('reads npm, pnpm, yarn and bun installs, scoped names and exact pins', async () => {
    expect(names('npm install lodash@4.17.15 @types/node -D')).toEqual(['npm:lodash@4.17.15!', 'npm:@types/node'])
    expect(names('cd web && pnpm add react@^18 && yarn add Zod')).toEqual(['npm:react@^18', 'npm:zod'])
    expect(names('bun add ./local-pkg https://x.test/a.tgz file:../b left-pad@=1.3.0')).toEqual(['npm:left-pad@1.3.0!'])
    expect(names('npm install')).toEqual([])
    expect(names('npm ci && npm run build')).toEqual([])
  })

  test('reads pip, uv and poetry installs with normalized names; a requirements file is not read', async () => {
    expect(names('pip install Flask_Cors requests==2.25.0 "django>=4" numpy[extra]==1.26.0')).toEqual(['PyPI:flask-cors', 'PyPI:requests@2.25.0!', 'PyPI:django', 'PyPI:numpy@1.26.0!'])
    expect(names('python3 -m pip install -U --index-url https://x.test/simple httpx')).toEqual(['PyPI:httpx'])
    expect(names('uv add ruff && poetry add black')).toEqual(['PyPI:ruff', 'PyPI:black'])
    expect(names('pip install -r requirements.txt')).toEqual([])
    expect(names('pip install -e .')).toEqual([])
  })

  test('reads go, cargo and composer installs', async () => {
    expect(names('go get github.com/gin-gonic/gin@v1.9.0 golang.org/x/tools/cmd/goimports@latest ./...')).toEqual(['Go:github.com/gin-gonic/gin@v1.9.0!', 'Go:golang.org/x/tools/cmd/goimports'])
    expect(names('cargo add serde@1.0.100 tokio@=1.38.0 --features full')).toEqual(['crates.io:serde@1.0.100', 'crates.io:tokio@1.38.0!'])
    expect(names('composer require monolog/monolog:2.0.0 guzzlehttp/guzzle ^7.0 php')).toEqual(['Packagist:monolog/monolog@2.0.0!', 'Packagist:guzzlehttp/guzzle@^7.0'])
  })

  test('sees the skip prefix, keeps each package once and ignores other commands', async () => {
    expect(planOf('DEP_SENTINEL_SKIP=1 npm i lodash@4.17.15').skipped).toBe(true)
    expect(planOf('npm i lodash@4.17.15').skipped).toBe(false)
    expect(names('npm i a b a')).toEqual(['npm:a', 'npm:b'])
    expect(names('echo "npm install evil" && git status')).toEqual([])
    // Every package of the command is checked, and so is a second version of one.
    expect(planOf('npm i a b c d e f g h i j k l').installs).toHaveLength(12)
    expect(names('npm i a && npm i a@1.0.0')).toEqual(['npm:a', 'npm:a@1.0.0!'])
  })

  test('a redirection and its target are not packages', async () => {
    expect(names('cargo add regex -p browser_oxide --offline 2>&1 | tail -2')).toEqual(['crates.io:regex'])
    expect(names('npm i left-pad > log 2> err &>all <in')).toEqual(['npm:left-pad'])
    expect(names('pip install httpx >/dev/null 2>&- && npm i a &')).toEqual(['PyPI:httpx', 'npm:a'])
  })

  // bash(1): a backslash and a newline join two lines, `&` ends a command, `( )` runs its list in a subshell,
  // and quoted and plain parts that touch are one word.
  test('splits a command as bash does: joined lines, a lone &, a subshell and a partly quoted word', () => {
    expect(names('npm install \\\n  lodash \\\n  react')).toEqual(['npm:lodash', 'npm:react'])
    expect(names('npm i a & npm i b')).toEqual(['npm:a', 'npm:b'])
    expect(names('(cd web && npm i foo)')).toEqual(['npm:foo'])
    expect(names('pip install "foo"==1.0')).toEqual(['PyPI:foo@1.0!'])
  })

  // bash(1): a word that begins with `#` starts a comment, and the lines up to a heredoc's end word are its text.
  test('a comment and the text of a heredoc install nothing', () => {
    expect(names('npm i foo # the lodahs one')).toEqual(['npm:foo'])
    expect(names("cat > README.md <<'EOF'\nnpm install my-own-pkg\nEOF\nnpm i foo")).toEqual(['npm:foo'])
    expect(names('cat <<-END >notes\n\tnpm install one\n\tEND\npip install two')).toEqual(['PyPI:two'])
    // `<<<` hands one word over and `1<<2` is arithmetic: neither has a body.
    expect(names('cat <<< "x"\nnpm i foo')).toEqual(['npm:foo'])
    expect(names('echo $((1<<2))\nnpm i foo')).toEqual(['npm:foo'])
  })

  // Each tool's own --help: `-w` takes a value from npm and none from pnpm, and these pip options take one.
  test("an option's value is no package, and an option without a value hides none", () => {
    expect(names('pnpm add -w foo')).toEqual(['npm:foo'])
    expect(names('npm i -w web foo')).toEqual(['npm:foo'])
    expect(names('yarn add --optional foo')).toEqual(['npm:foo'])
    expect(names('pip install --timeout 100 -t lib --progress-bar off foo')).toEqual(['PyPI:foo'])
    expect(names('pip install -r requirements.txt foo')).toEqual(['PyPI:foo'])
    expect(names('go install -tags netgo -ldflags "-s -w" github.com/a/b')).toEqual(['Go:github.com/a/b'])
  })

  test('finds the install behind the options and the words a tool takes before it', () => {
    expect(names('npm --prefix web install foo')).toEqual(['npm:foo'])
    expect(names('pnpm --filter web add foo')).toEqual(['npm:foo'])
    expect(names('yarn workspace web add foo')).toEqual(['npm:foo'])
    expect(names('yarn global add foo')).toEqual(['npm:foo'])
    expect(names('cargo +nightly add foo')).toEqual(['crates.io:foo'])
    expect(names('go -C sub get github.com/a/b')).toEqual(['Go:github.com/a/b'])
    expect(names('composer global require a/b')).toEqual(['Packagist:a/b'])
    expect(names('npm run install foo')).toEqual([])
  })

  // cargo-install(1): a version without an operator installs exactly that version.
  test('reads the installs of command line tools: cargo install, uv tool install and pipx', () => {
    expect(names('cargo install ripgrep@14.0.0 --locked')).toEqual(['crates.io:ripgrep@14.0.0!'])
    expect(names('uv tool install ruff && pipx install --python 3.12 black')).toEqual(['PyPI:ruff', 'PyPI:black'])
  })

  test('finds the install behind a program that runs it, a word of the shell and a path to the tool', () => {
    expect(names('sudo -u bob npm i -g foo')).toEqual(['npm:foo'])
    expect(names('env -u NODE_ENV CI=1 npm i foo')).toEqual(['npm:foo'])
    expect(names('timeout -s KILL 60 pip install foo')).toEqual(['PyPI:foo'])
    expect(names('if npm i foo; then nice -n 5 npm i bar; fi')).toEqual(['npm:foo', 'npm:bar'])
    expect(names('.venv/bin/pip install foo && .venv/bin/python -m pip install bar')).toEqual(['PyPI:foo', 'PyPI:bar'])
    expect(names('python3.12 -m pip install foo; pip3.12 install bar')).toEqual(['PyPI:foo', 'PyPI:bar'])
    expect(planOf('sudo DEP_SENTINEL_SKIP=1 npm i foo').skipped).toBe(true)
    expect(names('sudo ls npm i foo')).toEqual([])
    expect(names('TOOL=/usr/bin/timeout npm i foo')).toEqual(['npm:foo'])
  })

  // npm-package-arg: an alias names the package after `npm:`; a git, file or workspace range is no registry's.
  test('checks the package an alias names, and none that comes from a directory, git or a name built at run time', () => {
    expect(names('npm i x@npm:react@18.0.0')).toEqual(['npm:react@18.0.0!'])
    expect(names('npm i a@file:../a b@github:me/b c@workspace:* d@me/d')).toEqual([])
    expect(names('cargo add foo --path ../foo')).toEqual([])
    expect(names('cargo install foo --git=https://example.com/foo')).toEqual([])
    expect(names('go get github.com/a/b@none')).toEqual([])
    expect(names('go install golang.org/dl/go${FLOOR}@latest')).toEqual([])
    expect(names('pip install foo$SUFFIX')).toEqual([])
  })

  // PEP 440 versions, the @ operator of poetry's dependency specification and composer's `vendor/package=version`.
  test('knows every way to pin a Python or a Packagist version', () => {
    expect(names('pip install a==2.0.0rc1 b==1.0.post1 c===1.0 d==1.0.*')).toEqual(['PyPI:a@2.0.0rc1!', 'PyPI:b@1.0.post1!', 'PyPI:c@1.0!', 'PyPI:d'])
    expect(names('poetry add foo@1.2.3 bar@^2.0 baz@latest')).toEqual(['PyPI:foo@1.2.3!', 'PyPI:bar', 'PyPI:baz'])
    expect(names('composer require a/b=1.0.0')).toEqual(['Packagist:a/b@1.0.0!'])
  })
})
