import { describe, expect, test, tier } from 'claude-code/testing'

import type { FilterResult } from '../hooks/filters/common'
import { GH, markdownBody } from '../hooks/filters/gh'
import { GIT } from '../hooks/filters/git'
import { planFor, runFilter } from '../hooks/pipeline'

tier('user')

/** Runs a table entry the way the pipeline does. */
function run(key: string, text: string, args: string[] = [], exitCode = 0): FilterResult {
  const filter = GIT[key] ?? GH[key]
  if (filter === undefined) throw new Error(`no filter ${key}`)
  return filter.run({ args, text, exitCode })
}

const saving = (raw: string, out: string): number => Math.round((1 - out.length / raw.length) * 100)

// Captured from git 2.x with LC_ALL=C in a scratch repository.
const STATUS = 'On branch main\nChanges to be committed:\n  (use "git restore --staged <file>..." to unstage)\n\tnew file:   added.txt\n\tdeleted:    old.txt\n\nChanges not staged for commit:\n  (use "git add <file>..." to update what will be committed)\n  (use "git restore <file>..." to discard changes in working directory)\n\tmodified:   app.txt\n\tmodified:   log.txt\n\nUntracked files:\n  (use "git add <file>..." to include in what will be committed)\n\tuntracked1.txt\n\tuntracked2.txt\n\n'

const DIFF = 'diff --git a/app.txt b/app.txt\nindex 8b2034d..4224f45 100644\n--- a/app.txt\n+++ b/app.txt\n@@ -3,7 +3,7 @@ line 2\n line 3\n line 4\n line 5\n-line 6\n+line six changed\n line 7\n line 8\n line 9\n@@ -38,7 +38,7 @@ line 37\n line 38\n line 39\n line 40\n-line 41\n+line forty-one changed\n line 42\n line 43\n line 44\ndiff --git a/log.txt b/log.txt\nindex eff967a..203534c 100644\n--- a/log.txt\n+++ b/log.txt\n@@ -10,3 +10,4 @@ c9\n c10\n c11\n c12\n+more\n'

const commitBlock = (hash: string, n: number): string =>
  `commit ${hash}\nAuthor: Ada Lovelace <a@b.c>\nDate:   Fri Sep 25 14:47:56 2026 +0300\n\n    fix: change number ${n}\n\n`

describe('git status', () => {
  test('the long format as the branch, each section, and one letter per file', () => {
    const r = run('git status', STATUS)
    expect(r.text).toBe('* main\nstaged:\n  A added.txt\n  D old.txt\nunstaged:\n  M app.txt\n  M log.txt\nuntracked:\n  untracked1.txt\n  untracked2.txt')
    expect(saving(STATUS, r.text)).toBeGreaterThanOrEqual(60)
  })

  test('tracking, a clean tree, an in-progress rebase and a detached HEAD', () => {
    expect(run('git status', "On branch main\nYour branch is ahead of 'origin/main' by 2 commits.\n  (use \"git push\" to publish your local commits)\n\nnothing to commit, working tree clean\n").text)
      .toBe('* main [ahead 2]\nclean, nothing to commit')
    expect(run('git status', "interactive rebase in progress; onto 1a2b3c4\nLast command done (1 command done):\n   pick 5d6e7f8 msg\nYou are currently rebasing branch 'feat' on '1a2b3c4'.\n  (fix conflicts and then run \"git rebase --continue\")\n\nUnmerged paths:\n  (use \"git add <file>...\" to mark resolution)\n\tboth modified:   a.ts\n\n").text)
      .toBe('rebase in progress\nconflicts:\n  UU a.ts')
    expect(run('git status', 'HEAD detached at 1a2b3c4\nnothing to commit, working tree clean\n').text).toBe('* HEAD detached at 1a2b3c4\nclean, nothing to commit')
  })

  test('a short or porcelain status is left to the cleanup', () => {
    expect(run('git status', ' M a.ts\n?? b.ts\n', ['-s']).text).toBe(' M a.ts\n?? b.ts')
  })

  test('a plain status asks for the C locale, since the filter reads only git\'s English lines', () => {
    expect(planFor('git status')?.env).toEqual(['LC_ALL=C'])
    expect(planFor('git status src')?.env).toEqual(['LC_ALL=C'])
    // A format of its own reads the same in every language, and another command keeps the language it has.
    for (const cmd of ['git status -s', 'git status --short', 'git status --porcelain', 'git status --porcelain=v2', 'git status -z', 'git log', 'git status | head', 'LANG=tr_TR.UTF-8 git status']) {
      expect(planFor(cmd)?.env, cmd).toEqual([])
    }
  })

  test('a status reads its format as git does: a bundle of short options, a shortened name and the last format option decide', () => {
    // Measured with git 2.55.0 in a scratch repository: each of these prints the short or porcelain format.
    for (const args of ['-sb', '-bs', '-sz', '-vs', '-suno', '--porc', '--p', '--shor', '--nul', '--porc=v2', '--long --porcelain', '--no-short -s']) {
      expect(planFor(`git status ${args}`)?.env, args).toEqual([])
    }
    // Each of these prints the long format; `--` ends the options, and a path is no option.
    for (const args of ['-uno', '-v', '-s --long', '--porcelain --long', '--no-short', '-s --no-short', '-s --no-porcelain', '--lon', '-- -s', 'docs']) {
      expect(planFor(`git status ${args}`)?.env, args).toEqual(['LC_ALL=C'])
    }
    expect(run('git status', STATUS, ['-s', '--long']).text).toBe(run('git status', STATUS).text)
  })

  // Captured from git 2.55.0: the Turkish catalog, `status.short=true` set in the git config with no -s on
  // the command line, and `status.showStash` with `status.submoduleSummary` in English.
  const TURKISH_STAGED = 'Üzerinde bulunulan dal: master\n\nHenüz bir işleme yok\n\nİşlenecek değişiklikler:\n  (hazırlıktan çıkarmak için "git rm --cached <dosya>..." kullanın)\n\tyeni dosya:           b.txt\n\nİzlenmeyen dosyalar:\n  (işlenecekler arasına koymak için "git add <dosya>..." kullanın)\n\talfa-dosyasi.txt\n\tbeta-dosyasi.txt\n\n'
  const TURKISH_CLEAN = 'Üzerinde bulunulan dal: main\nDalınız "origin/main" ile güncel.\n\nİşlenecek bir şey yok, çalışma ağacı temiz\n'
  const SHORT_INDENTED = ' M modul-a.txt\n M modul-b.txt\n M modul-c.txt\n'
  const SHORT_COLUMN_ZERO = 'A  a.txt\n?? b.txt\n?? "\\303\\274\\303\\247gen.txt"\n'
  const SUBMODULE_SUMMARY = "On branch main\nYour branch is up to date with 'origin/main'.\n\nChanges to be committed:\n  (use \"git restore --staged <file>...\" to unstage)\n\tnew file:   .gitmodules\n\tnew file:   sub\n\nChanges not staged for commit:\n  (use \"git add <file>...\" to update what will be committed)\n  (use \"git restore <file>...\" to discard changes in working directory)\n\tmodified:   a.txt\n\nSubmodule changes to be committed:\n\n* sub 0000000...f72effb (3):\n  > third change\n\nYour stash currently has 1 entry\n"

  test('a file line the filter cannot place keeps the whole status', () => {
    for (const [raw, files] of [[TURKISH_STAGED, ['b.txt', 'alfa-dosyasi.txt', 'beta-dosyasi.txt']], [SHORT_INDENTED, ['modul-a.txt', 'modul-b.txt', 'modul-c.txt']]] as const) {
      const out = run('git status', raw).text
      for (const f of files) expect(out).toContain(f)
    }
  })

  test('only git saying there is nothing to commit reads as clean', () => {
    const tr = run('git status', TURKISH_CLEAN).text
    expect(tr).toContain('İşlenecek bir şey yok, çalışma ağacı temiz')
    expect(tr).not.toContain('clean, nothing to commit')
    expect(run('git status', SHORT_COLUMN_ZERO).text).toBe('A  a.txt\n?? b.txt\n?? "\\303\\274\\303\\247gen.txt"')
    expect(run('git status', 'On branch main\nnothing to commit (create/copy files and use "git add" to track)\n').text).toBe('* main\nclean, nothing to commit')
  })

  test('a heading the filter does not know ends the section above it, so its lines are not filed there', () => {
    const out = run('git status', SUBMODULE_SUMMARY).text
    expect(out.indexOf('> third change')).toBeGreaterThan(out.indexOf('* sub 0000000...f72effb (3):'))
    expect(out).toContain('Your stash currently has 1 entry')
  })
})

describe('git diff and show', () => {
  test('headers go, three lines of context stay before each change, and each file gets its count', () => {
    const r = run('git diff', DIFF)
    expect(r.text).toBe([
      'app.txt', '@@ -3,7 +3,7 @@ line 2', ' line 3', ' line 4', ' line 5', '-line 6', '+line six changed',
      '@@ -38,7 +38,7 @@ line 37', ' line 38', ' line 39', ' line 40', '-line 41', '+line forty-one changed', '  +2 -2',
      '', 'log.txt', '@@ -10,3 +10,4 @@ c9', ' c10', ' c11', ' c12', '+more', '  +1 -0',
    ].join('\n'))
    expect(r.elided).toBe(false)
  })

  test('a hunk over 100 changed lines is cut with a note, and the cut is marked for the full-output file', () => {
    const big = `diff --git a/f b/f\nnew file mode 100644\n--- /dev/null\n+++ b/f\n@@ -0,0 +1,300 @@\n${Array.from({ length: 300 }, (_, i) => `+l${i}`).join('\n')}\n`
    const r = run('git diff', big)
    expect(r.text.split('\n').slice(0, 3)).toEqual(['f', '  (new file)', '@@ -0,0 +1,300 @@'])
    expect(r.text).toContain('  ... (200 additions left out)\n  +300 -0')
    expect(r.elided).toBe(true)
    expect(saving(big, r.text)).toBeGreaterThanOrEqual(60)
  })

  test('a stat or name listing is git\'s own compact form', () => {
    expect(run('git diff', ' a.ts | 2 +-\n 1 file changed\n', ['--stat']).text).toBe(' a.ts | 2 +-\n 1 file changed')
  })

  test('show keeps the commit header and condenses its diff', () => {
    const text = 'commit 6fd94ea\nAuthor: Ada <a@b.c>\nDate:   Fri Sep 25 14:47:55 2026 +0300\n\n    feat: x\n\ndiff --git a/o b/o\nindex 1..2 100644\n--- a/o\n+++ b/o\n@@ -1 +1 @@\n-a\n+b\n'
    expect(run('git show', text).text).toBe('commit 6fd94ea\nAuthor: Ada <a@b.c>\nDate:   Fri Sep 25 14:47:55 2026 +0300\n\n    feat: x\n\no\n@@ -1 +1 @@\n-a\n+b\n  +1 -1')
  })
})

describe('git log', () => {
  test('the default format as one line per commit, the body cut to three lines without trailers', () => {
    const text = `${commitBlock('12364e4e433b97e35bca29f5aecd65a49e9cbb5a', 12)}commit 6fd94ea33e65f6377884dbdc41328c00870a8ad1 (HEAD -> main, origin/main)\nAuthor: Ada Lovelace <a@b.c>\nDate:   Fri Sep 25 14:47:55 2026 +0300\n\n    feat: initial import\n    \n    a\n    b\n    c\n    d\n    \n    Signed-off-by: Ada Lovelace <a@b.c>\n`
    expect(run('git log', text).text).toBe([
      '12364e4 fix: change number 12 (2026-09-25) <Ada Lovelace>',
      '6fd94ea (HEAD -> main, origin/main) feat: initial import (2026-09-25) <Ada Lovelace>',
      '  a', '  b', '  c', '  [+1 lines]',
    ].join('\n'))
  })

  test('a bare log asks for ten commits and says so when it got them; a bounded one asks nothing', () => {
    expect(GIT['git log']?.flags?.([])).toEqual(['-10'])
    for (const args of [['-5'], ['-n', '3'], ['--oneline'], ['main..feat'], ['--since=1.week']]) expect(GIT['git log']?.flags?.(args), args.join(' ')).toBe(undefined)
    const ten = Array.from({ length: 10 }, (_, i) => commitBlock(`${i}abcdef0123456789`, i)).join('')
    const r = run('git log', ten, ['-10'])
    expect(r.text.split('\n')).toHaveLength(11)
    expect(r.text.endsWith('(the 10 newest commits; pass -n <count> for more)')).toBe(true)
    // Measured 48% on these one-line commits: the saving is the author, date and blank lines alone.
    expect(saving(ten, r.text)).toBeGreaterThanOrEqual(45)
  })

  // A result that leaves something out must say so, or no full output file names where the rest is.
  test('a line cut short or body lines left out mark the result, so the full output stays in a file', () => {
    const long = 'x'.repeat(200)
    const header = 'commit 6fd94ea\nAuthor: Ada <a@b.c>\nDate:   Fri Sep 25 14:47:55 2026 +0300\n\n'
    const diff = 'diff --git a/o b/o\nindex 1..2 100644\n--- a/o\n+++ b/o\n@@ -1 +1 @@\n-a\n+b\n'
    expect(run('git show', `${header}    ${long}${long}\n\n${diff}`).elided).toBe(true)
    const commit = (message: string): string => `commit 6fd94ea33e65f6377884dbdc41328c00870a8ad1\nAuthor: Ada <a@b.c>\nDate:   Fri Sep 25 14:47:55 2026 +0300\n\n${message}\n`
    expect(run('git log', commit(`    fix: ${long}`)).elided).toBe(true)
    expect(run('git log', commit('    fix: x\n    \n    a\n    b\n    c\n    d')).elided).toBe(true)
    expect(run('git log', commit(`    fix: x\n    \n    ${long}`)).elided).toBe(true)
    expect(run('git log', `6fd94ea ${long}\n12364e4 fix: y\n`, ['--oneline']).elided).toBe(true)
    expect(run('git log', commit('    fix: x\n    \n    a')).elided).toBe(false)
    expect(run('git show', `${header}    feat: x\n\n${diff}`).elided).toBe(false)
  })

  test('the plan puts -10 after `log` and nowhere when the command is a pipeline', () => {
    expect(planFor('git log')?.flags).toEqual(['-10'])
    expect(planFor('git -C repo log')?.nameEnd).toBe(3)
    expect(planFor('git log | head')?.flags).toEqual([])
  })
})

describe('git remote and write operations', () => {
  test('push: progress goes and the ref move reads as one line', () => {
    const net = 'Enumerating objects: 5, done.\nCounting objects: 100% (5/5), done.\nDelta compression using up to 10 threads\nCompressing objects: 100% (3/3), done.\nWriting objects: 100% (3/3), 310 bytes | 310.00 KiB/s, done.\nTotal 3 (delta 2), reused 0 (delta 0), pack-reused 0\nremote: Resolving deltas: 100% (2/2), completed with 2 local objects.\nTo github.com:o/r.git\n   b001266..4c8824c  main -> main\n'
    expect(run('git push', net).text).toBe('ok push main (b001266..4c8824c)')
    expect(saving(net, run('git push', net).text)).toBeGreaterThanOrEqual(60)
    expect(run('git push', 'Everything up-to-date\n').text).toBe('ok push (up to date)')
    expect(run('git push', "To /r.git\n * [new branch]      main -> main\nbranch 'main' set up to track 'origin/main'.\n").text)
      .toBe("ok push main ([new branch])\nbranch 'main' set up to track 'origin/main'.")
    const rejected = 'To github.com:o/r.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs\n'
    expect(run('git push', rejected, [], 1).text).toContain('error: failed to push some refs')
  })

  test('pull and fetch', () => {
    expect(run('git pull', 'From /r\n   926d49f..6a6cd6b  main       -> origin/main\nUpdating 926d49f..6a6cd6b\nFast-forward\n app.txt | 1 +\n log.txt | 1 +\n 2 files changed, 2 insertions(+)\n').text)
      .toBe('ok pull 2 files changed, 2 insertions(+) (926d49f..6a6cd6b)')
    expect(run('git pull', 'Already up to date.\n').text).toBe('ok pull (up to date)')
    expect(run('git fetch', 'From /r\n * [new branch]      feat-a     -> origin/feat-a\n * [new branch]      feat-b     -> origin/feat-b\n').text)
      .toBe('ok fetch origin/feat-a ([new branch]), origin/feat-b ([new branch])')
  })

  test('commit, branch, stash and checkout', () => {
    expect(run('git commit', '[main 8ec0d66] feat: add w\n 1 file changed, 1 insertion(+)\n').text).toBe('ok 8ec0d66 main: feat: add w\n  1 file changed, 1 insertion(+)')
    expect(run('git commit', 'On branch main\nnothing to commit, working tree clean\n', [], 1).text).toBe('On branch main\nnothing to commit, working tree clean')
    expect(run('git branch', '* main\n  remotes/origin/HEAD -> origin/main\n  remotes/origin/feat-a\n  remotes/origin/feat-b\n  remotes/origin/main\n', ['-a']).text)
      .toBe('* main\n  remote-only (2):\n    feat-a\n    feat-b')
    expect(run('git stash', 'stash@{0}: WIP on main: 6a6cd6b z\nstash@{1}: On feat: 1a2b3c4 try\n', ['list']).text).toBe('stash@{0}: main: z\nstash@{1}: feat: try')
    expect(run('git checkout', "Switched to branch 'feat-a'\nYour branch is up to date with 'origin/feat-a'.\n").text).toBe("Switched to branch 'feat-a'")
  })

  // A repository on this machine lists 128 tags, sorted by name: v1.4.0 ... v2.0.97.
  test('a long tag list keeps both ends and the count through the plan; a tag written is left alone', () => {
    const tags = Array.from({ length: 128 }, (_, i) => `v2.0.${i}`)
    const plan = planFor('git tag -l')
    if (plan === undefined) throw new Error('no plan for git tag')
    const r = runFilter(plan, `${tags.join('\n')}\n`, 0, false)
    expect(r.text).toBe([...tags.slice(0, 10), '… +108 tags', ...tags.slice(-10), '128 tags'].join('\n'))
    expect(r.elided).toBe(true)
    expect(run('git tag', 'v1\nv2\n').text).toBe('v1\nv2')
    expect(run('git tag', 'fatal: tag \'v1\' already exists\n', ['v1']).text).toBe("fatal: tag 'v1' already exists")
    expect(run('git tag', `${tags.join('\n')}\n`, ['--contains', 'abc123']).elided).toBe(true)
  })

  // Captured from `git remote -v` in a repository with two remotes; the host names are made up.
  test('git remote -v writes a remote once when it fetches and pushes to the same URL', () => {
    const text = 'mirror\tssh://git@git.example.org/k/app.git (fetch)\nmirror\tssh://git@git.example.org/k/app.git (push)\norigin\thttps://github.com/k/app.git (fetch)\norigin\tssh://git@github.com/k/app.git (push)\n'
    expect(planFor('git remote -v')?.family).toBe('git remote')
    expect(run('git remote', text, ['-v']).text).toBe('mirror  ssh://git@git.example.org/k/app.git\norigin  https://github.com/k/app.git (fetch)\norigin  ssh://git@github.com/k/app.git (push)')
    expect(run('git remote', 'mirror\norigin\n').text).toBe('mirror\norigin')
  })
})

describe('gh', () => {
  test('pr list rows as `#n title [branch] state`, capped at 20', () => {
    const rows = Array.from({ length: 25 }, (_, i) => `${i + 1}\tFix thing ${i + 1}\tfix-${i + 1}\tOPEN\t2026-09-20T10:00:00Z`).join('\n')
    const r = run('gh pr', rows, ['list'])
    expect(r.text.split('\n')[0]).toBe('#1 Fix thing 1 [fix-1] OPEN')
    expect(r.text.split('\n').at(-1)).toBe('… +5 more')
    expect(r.elided).toBe(true)
  })

  // A title cut short leaves part of it out, so the full output must stay in a file.
  test('a list row cut short marks the result', () => {
    const rows = (title: string): string => `1\t${title}\tfix-1\tOPEN\t2026-09-20T10:00:00Z\n2\tFix\tfix-2\tOPEN\t2026-09-20T10:00:00Z\n`
    expect(run('gh pr', rows('x'.repeat(200)), ['list']).elided).toBe(true)
    expect(run('gh pr', rows('Fix thing'), ['list']).elided).toBe(false)
  })

  test('pr view keeps the fields that say something and a body without its noise', () => {
    const text = 'title:\tAdd a mod\nstate:\tOPEN\nauthor:\tkerem\nlabels:\t\nassignees:\t\nreviewers:\t\nprojects:\t\nmilestone:\t\nnumber:\t42\nurl:\thttps://github.com/o/r/pull/42\nadditions:\t10\ndeletions:\t2\nauto-merge:\tdisabled\n--\n<!-- template -->\n[![ci](https://x/b.svg)](https://x)\n\n## Summary\n\nDoes a thing.\n\n---\n\n```\n<!-- kept -->\n```\n'
    expect(run('gh pr', text, ['view', '42']).text).toBe('title: Add a mod\nstate: OPEN\nauthor: kerem\nnumber: 42\nurl: https://github.com/o/r/pull/42\nadditions: 10\ndeletions: 2\n\n## Summary\n\nDoes a thing.\n\n```\n<!-- kept -->\n```')
  })

  test('checks as a count and the failing ones by name; --json is left alone', () => {
    expect(run('gh pr', 'build\tpass\t1m\thttps://x/1\nlint\tfail\t20s\thttps://x/2\ntest\tpending\t0\thttps://x/3\n', ['checks']).text)
      .toBe('1 passed, 1 failing, 1 pending\n  ✗ lint https://x/2\n  … test')
    expect(run('gh pr', '[{"number":1}]\n', ['list', '--json', 'number']).text).toBe('[{"number":1}]')
    expect(markdownBody(['![img](a.png)', 'text', '', '', '***'])).toEqual(['text', ''])
  })

  test('pr view keeps a project and an enabled auto-merge, and drops a field with no value', () => {
    const head = 'title:\tAdd a mod\nstate:\tOPEN\nlabels:\t\nprojects:\tRoadmap (In progress)\nauto-merge:\tenabled\n--\nbody\n'
    expect(run('gh pr', head, ['view', '42']).text).toBe('title: Add a mod\nstate: OPEN\nprojects: Roadmap (In progress)\nauto-merge: enabled\n\nbody')
  })
})

/** What the mod shows for a whole command, as the pipeline runs it. */
function shown(command: string, text: string, exitCode = 0): FilterResult {
  const plan = planFor(command)
  if (plan === undefined) throw new Error(`no plan for ${command}`)
  return runFilter(plan, text, exitCode, false)
}

// README: whenever a filter leaves something out, the full output is kept, so a line that is neither shown
// nor marked is lost. Every output below was captured from git in a scratch repository.
describe('a line git writes is shown or marked as left out', () => {
  test('git diff shows a mode change, a missing newline and a warning after the diff', () => {
    expect(shown('git diff', 'diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n').text).toBe('run.sh\n  old mode 100644\n  new mode 100755')
    const newline = 'diff --git a/n b/n\nindex 2e65efe..7898192 100644\n--- a/n\n+++ b/n\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n'
    expect(shown('git diff', newline).text).toBe('n\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n  +1 -1')
    const warning = "warning: in the working copy of 'n', LF will be replaced by CRLF the next time Git touches it"
    expect(shown('git diff', `${newline}${warning}\n`).text).toBe(`n\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n  +1 -1\n${warning}`)
  })

  test('git diff keeps an error, and git stash show its file list', () => {
    const fatal = "fatal: ambiguous argument 'nosuchrev': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'"
    expect(shown('git diff nosuchrev', fatal, 128).text).toBe(fatal)
    expect(shown('git stash show', ' f | 1 +\n 1 file changed, 1 insertion(+)\n').text).toBe(' f | 1 +\n 1 file changed, 1 insertion(+)')
  })

  test('the diff of a merge keeps the marks of both sides', () => {
    const merge = 'diff --cc f\nindex cba1f6a,ff921c5..0000000\n--- a/f\n+++ b/f\n@@@ -1,3 -1,3 +1,7 @@@\n  one\n++<<<<<<< HEAD\n +main\n++=======\n+ side\n++>>>>>>> side\n  three'
    expect(shown('git diff', merge).text).toBe(merge)
    const commit = `commit f85d52b91b690a7ba7d15d533902e71448bc82bd\nMerge: bbab853 282b876\nAuthor: Ada <ada@example.com>\n\n    Merge branch side\n\n${merge}`
    expect(shown('git show', commit).text).toBe(commit)
  })

  test('git show of a file at a revision gives the file as it is', () => {
    const file = `one\n\n\n${'x'.repeat(400)}\nsame\nsame\n`
    expect(shown('git show HEAD:f', file)).toEqual({ text: file, elided: false })
  })

  test('git log keeps each patch it was asked for, and marks a merge whose parents it leaves out', () => {
    const commit = 'commit 0d7dd2c91b690a7ba7d15d533902e71448bc82bd\nAuthor: Ada <ada@example.com>\nDate:   Tue Dec 22 10:00:00 2026 +0300\n\n    fix: x\n\n'
    const patch = 'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n one\n-two\n+2\n three'
    for (const command of ['git log -L1,3:f', 'git log -U3 -1']) expect(shown(command, commit + patch).text, command).toContain(patch)
    const merge = 'commit f85d52b91b690a7ba7d15d533902e71448bc82bd\nMerge: bbab853 282b876\nAuthor: Ada <ada@example.com>\nDate:   Tue Dec 22 10:00:00 2026 +0300\n\n    Merge branch side\n'
    expect(shown('git log -5', merge).elided).toBe(true)
  })

  // README item 4: the flag is added when no count, range or format is given; a search or the oldest commits
  // cut to ten would answer another question.
  test('git log gets no count beside a search, a line range, the reverse order or a count of its own', () => {
    for (const command of ['git log --reverse', 'git log -Sfoo', 'git log -Gfoo', 'git log -L1,3:f', 'git log -n5']) expect(planFor(command)?.flags, command).toEqual([])
  })

  test('the files a pull or a commit names are marked as left out, and a list of remote branches stays', () => {
    const pull = 'Updating 0d7dd2c..5407a59\nFast-forward\n f     | 1 +\n y.txt | 1 +\n 2 files changed, 2 insertions(+)\n create mode 100644 y.txt\n'
    expect(shown('git pull', pull)).toEqual({ text: 'ok pull 2 files changed, 2 insertions(+) (0d7dd2c..5407a59)', elided: true })
    expect(shown('git commit -m x', '[main 0d7dd2c] swap files\n 2 files changed, 1 insertion(+), 1 deletion(-)\n delete mode 100644 s.txt\n create mode 100755 z.txt\n').elided).toBe(true)
    const remote = '  origin/HEAD -> origin/main\n  origin/main\n  origin/side'
    expect(shown('git branch -r', remote).text).toBe(remote)
  })

  test('git pull marks the refs it leaves out', () => {
    const tag = ' * [new tag]         v2         -> v2'
    const moved = '   926d49f..6a6cd6b  main       -> origin/main'
    const end = 'Updating 926d49f..6a6cd6b\nFast-forward\n 1 file changed, 1 insertion(+)\n'
    expect(shown('git pull', `From /r\n${tag}\nAlready up to date.\n`)).toEqual({ text: 'ok pull (up to date)', elided: true })
    expect(shown('git pull', `From /r\n${moved}\n${tag}\n${end}`).elided).toBe(true)
    expect(shown('git pull', `From /r\n${tag}\n${end}`).elided).toBe(true)
    expect(shown('git pull', `From /r\n${moved}\n${end}`).elided).toBe(false)
  })

  test('gh pr checks counts a skipped check apart from the passed ones', () => {
    expect(shown('gh pr checks 42', 'build\tpass\t1m\thttps://example.com/1\nlint\tskipping\t0\thttps://example.com/2\n').text).toBe('1 passed, 0 failing, 0 pending, 1 skipped')
  })
})
