import { describe, expect, test, tier } from 'claude-code/testing'

import { gitCalls, heredocsOf, joinPath, splitCommand } from '../hooks/command'

tier('user')

const HEREDOC_COMMIT = [
  'git add a.ts && git commit -m "$(cat <<\'EOF\'',
  'fix: stop reading "git push" in messages',
  '',
  '; git push --force',
  'EOF',
  ')"',
].join('\n')

describe('gitCalls', () => {
  test('lists every git call of a chain in order, with its subcommand and arguments', async () => {
    const calls = gitCalls('git add a.ts b.ts && git commit -m "fix: x" ; git push')
    expect(calls.map(c => c.sub)).toEqual(['add', 'commit', 'push'])
    expect(calls[0]?.args).toEqual(['a.ts', 'b.ts'])
    expect(calls[1]?.args).toEqual(['-m', 'fix: x'])
  })

  test('does not read a commit message as a command', async () => {
    expect(gitCalls(HEREDOC_COMMIT).map(c => c.sub)).toEqual(['add', 'commit'])
    expect(gitCalls('echo "then git push"')).toEqual([])
  })

  test('reads a line that a backslash joins to the next one as one line', async () => {
    const calls = gitCalls('git add -- \\\n  a.ts \\\n  b.ts && \\\ngit commit -m "fix: x"')
    expect(calls.map(c => c.sub)).toEqual(['add', 'commit'])
    expect(calls[0]?.args).toEqual(['--', 'a.ts', 'b.ts'])
  })

  test('leaves a comment out, so an apostrophe in it hides no call after it', async () => {
    expect(gitCalls("# don't push yet\ngit commit -m 'fix: x' # git push").map(c => c.sub)).toEqual(['commit'])
    expect(gitCalls('git commit -m "fix: close #12" a#b.ts')[0]?.args).toEqual(['-m', 'fix: close #12', 'a#b.ts'])
  })

  test('reads a call behind a shell keyword or xargs', async () => {
    const loop = 'for f in a b; do git add "$f"; done; if git push; then { git commit -m x; } else ! git merge y; fi'
    expect(gitCalls(loop).map(c => c.sub)).toEqual(['add', 'push', 'commit', 'merge'])
    expect(gitCalls('git ls-files -o -z | xargs -0 -n 5 git add --').map(c => [c.sub, c.fromXargs])).toEqual([['ls-files', false], ['add', true]])
    expect(gitCalls('ls | xargs echo git push')).toEqual([])
  })

  test('reads a call behind a command that runs it, past the options of that command', async () => {
    const fronts = [
      'timeout 60', 'timeout -s KILL 60', 'timeout --signal=KILL -k 5 60', 'gtimeout 1m', 'nice -n 5', 'sudo', 'sudo -u me', 'env -i', 'env -u FOO A=1', 'env --', '/usr/bin/env',
      'time -p', 'command --', 'exec -a x', 'caffeinate -i', 'stdbuf -oL', 'setsid', 'coproc', 'eval', 'nohup nice timeout 9',
    ]
    for (const front of fronts) expect(gitCalls(`${front} git push origin`).map(c => [c.sub, c.args, c.where]), front).toEqual([['push', ['origin'], '']])
    for (const front of ['env -C /r', 'sudo -D /r', 'sudo -i']) expect(gitCalls(`${front} git push`).map(c => [c.sub, c.where]), front).toEqual([['push', null]])
    for (const line of ['timeout 60 echo git push', 'sudo echo git push', 'constructor git push', 'command -v git']) expect(gitCalls(line), line).toEqual([])
  })

  test('follows cd and -C to the directory each call runs in', async () => {
    const calls = gitCalls('cd plugins/x && git add a && git -C ../y status && cd /abs && git commit')
    expect(calls.map(c => c.where)).toEqual(['plugins/x', 'plugins/y', '/abs'])
  })

  test('follows a cd behind a shell keyword or builtin, and a pushd', async () => {
    for (const line of ['if cd sub; then git add a; fi', '{ cd sub; git add a; }', 'builtin cd sub && git add a', 'command cd sub && git add a', 'pushd sub && git add a']) {
      expect(gitCalls(line).map(c => c.where), line).toEqual(['sub'])
    }
    for (const line of ['pushd && git add a', 'pushd +1 && git add a', 'pushd sub && popd && git add a']) expect(gitCalls(line).map(c => c.where), line).toEqual([null])
  })

  test('comes back to the directory a subshell started in', async () => {
    const calls = gitCalls('cd a && (cd b && git status) && git add x; v=$(cd $D; git log); git commit')
    expect(calls.map(c => c.where)).toEqual(['a/b', 'a', null, 'a'])
  })

  test('marks the directory unknown when a cd or -C depends on the shell', async () => {
    expect(gitCalls('cd $D && git commit')[0]?.where).toBe(null)
    expect(gitCalls('cd ~/repo && git commit')[0]?.where).toBe(null)
    expect(gitCalls('git -C $W commit')[0]?.where).toBe(null)
  })

  test('reads ~ and a bare cd as the home directory', async () => {
    const calls = gitCalls('cd ~/x && git add a; git -C ~ status; cd && git push; cd ~other && git commit', '/Users/u')
    expect(calls.map(c => c.where)).toEqual(['/Users/u/x', '/Users/u', '/Users/u', null])
  })

  test('does not take a repository named by --git-dir or a GIT_ variable for the one git runs in', async () => {
    const calls = gitCalls('git --git-dir=/r/.git commit; git --work-tree /r add a; GIT_DIR=/r/.git git commit; GIT_AUTHOR_NAME=x git commit')
    expect(calls.map(c => [c.sub, c.where])).toEqual([['commit', null], ['add', null], ['commit', null], ['commit', '']])
  })

  test('gives a call the variables an earlier export set, until the subshell that set them ends', async () => {
    const envs = (line: string) => gitCalls(line).map(c => c.env)
    expect(envs('export HUSKY=0 A=1; git commit -m x && HUSKY=1 git push')).toEqual([['HUSKY=0', 'A=1'], ['HUSKY=1', 'A=1']])
    expect(envs('declare -x SKIP=lint; git commit -m x')).toEqual([['SKIP=lint']])
    expect(envs('(export HUSKY=0; git commit -m x); git push')).toEqual([['HUSKY=0'], []])
    expect(envs('HUSKY=0; echo export HUSKY=0; git push')).toEqual([[]])
    expect(gitCalls('export GIT_DIR=/r/.git; git add a')[0]?.where).toBe(null)
  })

  // The engine skips a gate that computes for about 40 seconds, so a long command must not take that long.
  test('reads a command of 20,000 directory changes or 5,000 exports in seconds', async () => {
    const start = performance.now()
    expect(gitCalls(`${Array.from({ length: 5000 }, (_, i) => `export A${i}=1;`).join('')}git push`)[0]?.env.length).toBe(5000)
    expect(gitCalls(`${'cd a;'.repeat(20_000)}git push`)[0]?.where).toBe(null)
    expect(gitCalls(`${'cd ..;'.repeat(20_000)}cd /r && git push`)[0]?.where).toBe('/r')
    expect(performance.now() - start).toBeLessThan(5000)
  })

  test('keeps the environment, the -c settings and a wrapper out of the subcommand', async () => {
    const [call] = gitCalls('HUSKY=0 env A=1 git -c core.hooksPath=/dev/null -c user.name=x commit -m y')
    expect(call?.sub).toBe('commit')
    expect(call?.env).toEqual(['HUSKY=0', 'A=1'])
    expect(call?.configs).toEqual(['core.hooksPath=/dev/null', 'user.name=x'])
    expect(gitCalls('/usr/bin/git push')[0]?.sub).toBe('push')
  })
})

describe('heredocsOf', () => {
  test('returns each body with the line that opened it', async () => {
    const [doc] = heredocsOf(HEREDOC_COMMIT)
    expect(doc?.tag).toBe('EOF')
    expect(doc?.body).toBe('fix: stop reading "git push" in messages\n\n; git push --force')
    expect(doc?.opener.includes('$(cat')).toBe(true)
  })

  test('does not take a here-string for a heredoc, which would hide the lines after it', async () => {
    expect(heredocsOf('read x <<<word\ngit push')).toEqual([])
    expect(gitCalls('read x <<<word\ngit push').map(c => c.sub)).toEqual(['push'])
  })

  test('drops the leading tabs of a <<- body', async () => {
    expect(heredocsOf('cat <<-END\n\tone\n\t\ttwo\n\tEND')[0]?.body).toBe('one\ntwo')
  })
})

describe('splitCommand', () => {
  test('removes quotes and redirections', async () => {
    expect(splitCommand('git commit -m "a b" 2>&1 | tail -5')).toEqual([['git', 'commit', '-m', 'a b'], ['tail', '-5']])
    expect(splitCommand('git push &> out.log && git status 2> err <in')).toEqual([['git', 'push'], ['git', 'status']])
  })
})

describe('joinPath', () => {
  test('resolves . and .. against a base, relative or absolute', async () => {
    expect(joinPath('', 'a/./b')).toBe('a/b')
    expect(joinPath('a/b', '../c')).toBe('a/c')
    expect(joinPath('a', '../../c')).toBe('../c')
    expect(joinPath('/r/a', '../../..')).toBe('/')
    expect(joinPath('a', '/abs/x')).toBe('/abs/x')
    expect(joinPath('a', '')).toBe('a')
  })
})
