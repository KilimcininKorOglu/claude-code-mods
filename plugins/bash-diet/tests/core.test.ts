import { describe, expect, test, tier } from 'claude-code/testing'

import { read, withEnv, withFlags } from '../hooks/command'
import { ruleOf } from '../hooks/dsl'
import { cleanup } from '../hooks/filters/generic'
import { anyLonger, capped, collapseRepeats, cutLine, stripAnsi } from '../hooks/filters/common'
import { failureOf, joined, persistedPathOf, planFor, replaces } from '../hooks/pipeline'
import { hashOf, needsFile, staleFiles } from '../hooks/recall'
import { classify } from '../hooks/rules'
import { lex, parse } from '../hooks/shell'
import { bareError, fmtTokens, isExcluded, patternError, sessionLine, sessionText } from '../hooks/text'

tier('user')

const words = (command: string): string[] | undefined => {
  const r = read(command)
  return r.kind === 'target' ? r.target.words : undefined
}

describe('shell reading', () => {
  test('splits words, quotes and operators', () => {
    expect(lex(`git commit -m "fix: a \\"b\\"" && echo 'x y'`).tokens.map(t => t.text))
      .toEqual(['git', 'commit', '-m', 'fix: a "b"', '&&', 'echo', 'x y'])
    expect(lex('cargo test 2>&1 | tail -20').tokens.map(t => t.text)).toEqual(['cargo', 'test', '2>&', '1', '|', 'tail', '-20'])
    expect(lex('ls # a comment').tokens.map(t => t.text)).toEqual(['ls'])
    expect(lex('git \\\n  status').tokens.map(t => t.text)).toEqual(['git', 'status'])
  })

  test('a construct that hides where output comes from is opaque', () => {
    for (const cmd of ['echo $(date)', 'echo `date`', 'cat <<EOF\nx\nEOF', 'diff <(ls a) <(ls b)', '(cd a && ls)', 'make |& tee log', `echo "unclosed`, `echo "$(date)"`]) {
      expect(read(cmd).kind, cmd).toBe('opaque')
    }
    expect(read('git log > out.txt').kind).toBe('opaque')
    expect(read('git log 2> err.txt').kind).toBe('target')
    expect(read('git log > /dev/null').kind).toBe('target')
  })

  test('reads the command a chain or pipeline prints', () => {
    expect(words('cd app && cargo test')).toEqual(['cargo', 'test'])
    expect(words('FOO=1 timeout 60 nice -n 5 go test ./...')).toEqual(['go', 'test', './...'])
    expect(words('cargo test 2>&1 | tail -20')).toEqual(['cargo', 'test'])
    expect(words('git log | grep fix')).toEqual(['grep', 'fix'])
    expect(read('git status && git diff').kind).toBe('mixed')
    expect(read('ls | sort | uniq').kind).toBe('mixed')
    expect(read('cat app.log | tail -f').kind).toBe('mixed')
    expect(words('tail -f app.log | head')).toEqual(['tail', '-f', 'app.log'])
    expect(read('BASH_DIET_RAW=1 git diff').kind).toBe('raw')
    expect(read('BASH_DIET_RAW=0 git diff').kind).toBe('target')
    expect(parse('a; b &').segments.map(g => g.background)).toEqual([false, true])
  })

  // The options that take a value come from the man pages of timeout (GNU), nice (BSD and GNU), sudo and
  // time (BSD and GNU), and from bash's `exec [-cl] [-a name]` and `command [-pVv]`.
  test('a wrapper reads its options as the wrapper does, an option that takes a value with that value', () => {
    for (const cmd of [
      'timeout --signal KILL 60 git status', 'timeout --signal=KILL 60 git status', 'timeout --kill-after 5 60 git status', 'timeout -k5 60 git status', 'timeout -v 60 git status',
      'nice --adjustment 5 git status', 'nice -n5 git status', 'nice -5 git status', 'nice -n 5 -- git status',
      'sudo -u bob git status', 'sudo --user bob git status', 'sudo -E -u bob git status', 'sudo -ubob git status',
      'exec -a name git status', 'time -p git status', '/usr/bin/time -o out.txt git status',
      '/usr/bin/env FOO=1 git status', '/usr/bin/timeout 5 git status', '/usr/bin/sudo git status',
    ]) {
      expect(words(cmd), cmd).toEqual(['git', 'status'])
    }
    // These run no command of their own: `command -v` names where git is, `sudo -l` lists rights, `sudo -e` edits.
    for (const cmd of ['command -v git', 'command -V git', 'sudo -l', 'sudo -e /etc/hosts', 'sudo -lu bob']) {
      expect(words(cmd)?.[0], cmd).toBe(cmd.split(' ')[0])
    }
    const r = read('/usr/bin/sudo git log')
    if (r.kind !== 'target') throw new Error(`no target for /usr/bin/sudo git log: ${r.kind}`)
    expect(r.target.canAddFlags).toBe(false)
  })

  test('a flag goes after the subcommand, and only where nothing else joins the command', () => {
    const r = read('go test ./... -run X')
    if (r.kind !== 'target') throw new Error(r.kind)
    expect(r.target.canAddFlags).toBe(true)
    expect(withFlags('go test ./... -run X', r.target, 1, ['-json'])).toBe('go test -json ./... -run X')
    for (const cmd of ['cd a && go test', 'go test | tail', 'sudo go test', 'go test 2>&1']) {
      const x = read(cmd)
      expect(x.kind === 'target' && x.target.canAddFlags, cmd).toBe(false)
    }
  })

  test('a locale variable goes in front only where the command stands alone and nothing else sets its language', () => {
    const add = (cmd: string): string | undefined => {
      const r = read(cmd)
      return r.kind === 'target' && r.target.canAddEnv ? withEnv(cmd, r.target, ['LC_ALL=C']) : undefined
    }
    expect(add('git status')).toBe('LC_ALL=C git status')
    expect(add('FOO=1 git status')).toBe('FOO=1 LC_ALL=C git status')
    // A wrapper would read the variable as its own argument, and a chain, pipe or redirect is not one command.
    for (const cmd of ['cd a && git status', 'git status | head', 'git status 2>&1', 'timeout 5 git status', 'nice git status', 'env FOO=1 git status', 'sudo git status']) {
      expect(add(cmd), cmd).toBe(undefined)
    }
    // A language the person set stays theirs.
    for (const cmd of ['LC_ALL=tr_TR.UTF-8 git status', 'LANG=tr_TR.UTF-8 git status', 'LC_MESSAGES=tr_TR.UTF-8 git status', 'LANGUAGE=tr git status']) {
      expect(add(cmd), cmd).toBe(undefined)
    }
  })
})

describe('classify', () => {
  test('names the tool behind runners, paths and git options', () => {
    expect(classify(['npx', '--yes', 'tsc', '--noEmit'])).toMatchObject({ tool: 'tsc', sub: '', args: ['--noEmit'] })
    expect(classify(['python3', '-m', 'pytest', '-x'])).toMatchObject({ tool: 'pytest', args: ['-x'] })
    expect(classify(['/usr/bin/git', '-C', 'repo', '--no-pager', 'log', '-5'])).toMatchObject({ tool: 'git', sub: 'log', nameEnd: 4 })
    expect(classify(['./gradlew.bat', 'build'])).toMatchObject({ tool: 'gradlew', sub: 'build' })
    expect(classify(['php', 'artisan', 'test'])).toMatchObject({ tool: 'artisan', sub: 'test' })
    expect(classify(['pnpm', 'exec', 'vitest', 'run'])).toMatchObject({ tool: 'vitest', args: ['run'] })
    expect(classify(['pnpm', 'test'])).toMatchObject({ tool: 'pnpm', sub: 'test' })
    expect(classify(['cargo'])).toMatchObject({ tool: 'cargo', sub: '' })
  })

  // RUNNERS is indexed by the command's first word, so a word that names an Object.prototype member
  // (valueOf, __proto__, hasOwnProperty) must not be read as a runner; it is the tool, never a crash.
  test('a command whose name is an object-prototype member is that tool, not a runner', () => {
    expect(classify(['valueOf', 'a'])).toMatchObject({ tool: 'valueOf', sub: '', args: ['a'] })
    expect(classify(['__proto__', 'x'])).toMatchObject({ tool: '__proto__', sub: '' })
    expect(classify(['hasOwnProperty'])).toMatchObject({ tool: 'hasOwnProperty', sub: '' })
  })
})

describe('filter plumbing', () => {
  test('the generic cleanup drops escapes and redraws and folds repeats, keeping every line of content', () => {
    expect(stripAnsi('\u001b[31mred\u001b[0m \u001b]0;title\u0007ok')).toBe('red ok')
    expect(cleanup('a\r\n10%\r50%\rdone\nx\nx\nx\n\n\n\nb\n').text).toBe('a\ndone\nx (×3)\n\nb')
    expect(collapseRepeats(['a', 'b', 'b'])).toEqual(['a', 'b (×2)'])
    expect(capped(['1', '2', '3'], 2)).toEqual({ lines: ['1', '2', '… +1 more'], elided: true })
  })

  test('a plan: left alone, generic, or a command no table names', () => {
    expect(planFor('BASH_DIET_RAW=1 ls')).toBe(undefined)
    expect(planFor('echo $(ls)')).toBe(undefined)
    expect(planFor('git status && git diff')?.family).toBe('other')
    expect(planFor('./weird-tool --x')?.family).toBe('other')
  })

  test('a file the model reads with cat, head, tail, awk or sed is left as it is, unless a rule of the person names it', () => {
    for (const cmd of ['cat data.csv', 'head -50 data.csv', 'tail -n 20 app.log', "awk '{print $1}' data.csv", 'sed -n 1,60p data.csv', '/usr/bin/sed -n 1p a', 'sudo cat /etc/hosts', 'FOO=1 cat a']) {
      expect(planFor(cmd), cmd).toBe(undefined)
    }
    // A reader that only cuts another command's output leaves that command's filter in place.
    expect(planFor('cargo test 2>&1 | tail -20')?.family).toBe('cargo test')
    expect(planFor('cat app.log | grep error')?.family).toBe('grep')
    const own = ruleOf('mine', 'global', { match_command: '^cat ' }).rule
    if (own === undefined) throw new Error('the rule did not compile')
    expect(planFor('cat data.csv', [own])?.family).toBe('global rule mine')
  })

  test('reads failures, persisted output, and when the filtered text replaces the raw one', () => {
    expect(failureOf('Exit code 3\nboom')).toEqual({ exitCode: 3, output: 'boom' })
    expect(failureOf('Command timed out')).toBe(undefined)
    expect(persistedPathOf('<persisted-output>\nOutput too large (1KB). Full output saved to: /t/a.txt\nPreview')).toBe('/t/a.txt')
    expect(joined('out\n', 'err')).toBe('out\nerr')
    expect(joined('', 'err')).toBe('err')
    expect(replaces('abc', 'abcd', false)).toBe(false)
    expect(replaces('abc', 'abcd', true)).toBe(true)
    // The recorded case: one character of 3626 left out is no saving worth a changed result.
    const raw = 'x'.repeat(3626)
    expect(replaces(raw, raw.slice(1), false)).toBe(false)
    // Both bars must hold: 40 characters of 3626 is under 5%, 180 of 3626 is over it.
    expect(replaces(raw, raw.slice(40), false)).toBe(false)
    expect(replaces(raw, raw.slice(182), false)).toBe(true)
    // 39 characters of 100 is over 5% and under 40 characters.
    expect(replaces('y'.repeat(100), 'y'.repeat(61), false)).toBe(false)
    expect(replaces('y'.repeat(100), 'y'.repeat(60), false)).toBe(true)
  })

  test('keeps a file for a cut or long failed output, named by a stable hash', async () => {
    expect(needsFile(true, 0, 10)).toBe(true)
    expect(needsFile(false, 1, 499)).toBe(false)
    expect(needsFile(false, 1, 500)).toBe(true)
    expect(needsFile(false, 0, 10_000)).toBe(false)
    const h = await hashOf('ls', 'a')
    expect(h).toMatch(/^[0-9a-f]{12}$/)
    expect(await hashOf('ls', 'a')).toBe(h)
    const day = 24 * 60 * 60 * 1000
    expect(staleFiles([{ name: 'new', mtimeMs: 40 * day }, { name: 'old', mtimeMs: 1 * day }], 40 * day)).toEqual(['old'])
  })

  test('texts: tokens, gain and excludes', () => {
    expect(fmtTokens(830)).toBe('830')
    expect(fmtTokens(12_400)).toBe('12k')
    expect(fmtTokens(1_500)).toBe('1.5k')
    expect(sessionText(0, 0, 0)).toBe('no Bash result shrunk yet')
    expect(sessionText(2, 4000, 1000)).toBe('2 result(s) shrunk · 4.0k → 1.0k chars (−75%) · ~750 tokens estimated')
    // The sidebar line colours the share taken out green and the estimate faint, and reads as the status text.
    expect(sessionLine(0, 0, 0)).toEqual({ text: 'no Bash result shrunk yet', kind: 'dim' })
    expect(sessionLine(2, 4000, 1000)).toEqual({
      text: sessionText(2, 4000, 1000),
      parts: [{ text: '2 result(s) shrunk · 4.0k → 1.0k chars ' }, { text: '(−75%)', kind: 'ok' }, { text: ' · ' }, { text: '~750 tokens estimated', kind: 'dim' }],
    })
    expect(isExcluded(['npm'], ['npm', 'test'])).toBe(true)
    expect(isExcluded(['npm'], ['npmx'])).toBe(false)
    expect(isExcluded(['^git (log|diff)'], ['git', 'diff'])).toBe(true)
    expect(patternError('^(')).toContain('not a valid regex')
    expect(patternError('')).toBe('expects a command prefix or a ^regex')
  })

  // The store is shared by every window and can hold what this version's exclude never writes: a regex
  // that does not compile excludes nothing, and the entries after it still apply.
  test('an exclude regex that does not compile matches nothing, and the other excludes still match', () => {
    expect(isExcluded(['^('], ['git', 'log'])).toBe(false)
    expect(isExcluded(['^(', 'npm'], ['npm', 'test'])).toBe(true)
    expect(isExcluded(['^(', '^git (log|diff)'], ['git', 'diff'])).toBe(true)
    expect(isExcluded(['^(', 'npm'], ['git', 'log'])).toBe(false)
  })

  // The engine prints the mod's name in front of every log line, so a line that kept the engine's own
  // `bash-diet: ` or `HooksError: ` in front of the failure would name the mod twice.
  test('an engine failure loses the prefixes the engine puts in front of it, and keeps the rest as it came', () => {
    expect(bareError('bash-diet: $.fs.list(/Users/u/tmp/bash-diet) failed: ENOTDIR')).toBe('$.fs.list(/Users/u/tmp/bash-diet) failed: ENOTDIR')
    expect(bareError('HooksError: no implementation for store.get')).toBe('no implementation for store.get')
    expect(bareError('HooksError: bash-diet: $.fs.rename(/Users/u/a.tmp) failed: EEXIST')).toBe('$.fs.rename(/Users/u/a.tmp) failed: EEXIST')
    expect(bareError('$.fs.read(/Users/u/bash-diet: x) failed')).toBe('$.fs.read(/Users/u/bash-diet: x) failed')
  })
})

describe('cutLine', () => {
  test('a cut line counts what the screen draws as one character and never splits one', () => {
    // A flag is two code points, a family emoji five joined ones, `é` here a letter and a separate accent.
    expect(cutLine('abcdef🇹🇷xyz', 8)).toBe('abcdef🇹🇷…')
    expect(cutLine('abcdef👨‍👩‍👧xyz', 8)).toBe('abcdef👨‍👩‍👧…')
    expect(cutLine('abcdeféxyz', 8)).toBe('abcdefé…')
    expect(cutLine('abcdef🇹🇷x', 8)).toBe('abcdef🇹🇷x')
  })

  test('a line reads as longer exactly when cutLine would shorten it', () => {
    for (const line of ['abcdef🇹🇷x', 'abcdef👨‍👩‍👧x', 'abcdef🇹🇷xy', 'abcdefghi']) {
      expect(anyLonger([line], 8), line).toBe(cutLine(line, 8) !== line)
    }
    expect(anyLonger(['abcdef🇹🇷x'], 8)).toBe(false)
  })
})
