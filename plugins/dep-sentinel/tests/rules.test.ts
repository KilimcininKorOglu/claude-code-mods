import { describe, expect, test, tier } from 'claude-code/testing'

import { distance, lookAlike } from '../hooks/popular'
import { compareVersions, cratesInfo, FETCH_BODY_LIMIT, goInfo, goOldestFirst, latestInMajor, npmInfo, npmViewInfo, osvVulns, packagistInfo, pypiInfo, reachedFetchLimit, registryUrl } from '../hooks/registry'
import { denyText, errorText, failureLines, gateText, isGuarded, modeOf, reasonLines, registryReasonParts, skippedLines, targetVersion, textOf, vulnParts, type Reason } from '../hooks/rules'

tier('user')

/** The registry reasons as the deny text joins them: each reason's parts read as one string. */
const registryReasons = (...args: Parameters<typeof registryReasonParts>): string[] => registryReasonParts(...args).map(textOf)

/** The vulnerability reason as one string, or undefined when there is none. */
const vulnReason = (...args: Parameters<typeof vulnParts>): string | undefined => {
  const parts: Reason | undefined = vulnParts(...args)
  return parts === undefined ? undefined : textOf(parts)
}

const NOW = Date.parse('2026-09-19T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000

describe('registry answers', () => {
  // Measured: rollup's document is cut at 4,194,304 bytes; npm view prints an array of one object.
  test('a body at the fetch limit reads as cut, counted in UTF-8 bytes, and npm view reads as the registry', () => {
    expect(reachedFetchLimit('x'.repeat(FETCH_BODY_LIMIT))).toBe(true)
    expect(reachedFetchLimit('x'.repeat(FETCH_BODY_LIMIT - 1))).toBe(false)
    expect(reachedFetchLimit('é'.repeat(FETCH_BODY_LIMIT / 2))).toBe(true)
    const view = [{ 'time.created': '2015-05-14T22:30:38.015Z', 'dist-tags.latest': '4.63.5', versions: ['0.1.0', '4.63.5'] }]
    expect(npmViewInfo(view)).toEqual({ latest: '4.63.5', versions: ['0.1.0', '4.63.5'], created: Date.parse('2015-05-14T22:30:38.015Z') })
    expect(npmViewInfo(view[0])).toEqual(npmViewInfo(view))
    expect(npmViewInfo([{ 'dist-tags.latest': '1.0.0' }])).toBe(undefined)
  })


  test('reads each registry into the latest version, the versions and the first publish time', async () => {
    expect(npmInfo({ 'dist-tags': { latest: '4.17.21' }, versions: { '4.17.15': {}, '4.17.21': {} }, time: { created: '2012-04-23T16:37:11.912Z' } }))
      .toEqual({ latest: '4.17.21', versions: ['4.17.15', '4.17.21'], created: Date.parse('2012-04-23T16:37:11.912Z') })
    expect(pypiInfo({ info: { version: '2.32.3' }, releases: { '0.1': [{ upload_time_iso_8601: '2011-02-14T00:00:00Z' }], '2.32.3': [{ upload_time_iso_8601: '2024-05-29T00:00:00Z' }], '9.9': [] } }))
      .toEqual({ latest: '2.32.3', versions: ['0.1', '2.32.3'], created: Date.parse('2011-02-14T00:00:00Z') })
    expect(goInfo({ Version: 'v1.12.0', Time: '2026-02-28T10:10:09Z' }, 'v1.9.0\nv1.3.0\n', { Version: 'v1.3.0', Time: '2018-08-14T00:00:00Z' }))
      .toEqual({ latest: 'v1.12.0', versions: ['v1.9.0', 'v1.3.0'], created: Date.parse('2018-08-14T00:00:00Z') })
    expect(goOldestFirst('v1.9.0\nv1.10.0\nv1.3.0\n')).toEqual(['v1.3.0', 'v1.9.0', 'v1.10.0'])
    expect(cratesInfo({ crate: { max_stable_version: '1.0.229', created_at: '2014-12-05T20:20:39Z' }, versions: [{ num: '1.0.229' }, { num: '1.0.1', yanked: true }] }))
      .toEqual({ latest: '1.0.229', versions: ['1.0.229'], created: Date.parse('2014-12-05T20:20:39Z') })
    expect(packagistInfo({ packages: { 'a/b': [{ version: '3.0.0-RC1', time: '2026-01-01T00:00:00+00:00' }, { version: 'v2.1.0', time: '2025-01-01T00:00:00+00:00' }, { version: '1.0.0', time: '2019-01-01T00:00:00+00:00' }] } }, 'a/b'))
      .toEqual({ latest: '2.1.0', versions: ['3.0.0-RC1', '2.1.0', '1.0.0'], created: Date.parse('2019-01-01T00:00:00Z') })
    expect(npmInfo({ error: 'x' })).toBe(undefined)
  })

  test('builds registry URLs, with a case-encoded Go path and an escaped npm scope', async () => {
    expect(registryUrl({ ecosystem: 'npm', name: '@types/node' })).toBe('https://registry.npmjs.org/@types%2Fnode')
    expect(registryUrl({ ecosystem: 'Go', name: 'github.com/BurntSushi/toml' })).toBe('https://proxy.golang.org/github.com/!burnt!sushi/toml/@latest')
  })

  test('compares versions and finds the newest in a major', async () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0-rc1', '2.0.0')).toBeLessThan(0)
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
    expect(latestInMajor(['2.0.0', '2.11.1', '3.12.0', '2.12.0-beta'], '2.0.0')).toBe('2.11.1')
  })

  test('reads OSV ids and the versions that fix them, not commit hashes', async () => {
    const osv = { vulns: [{ id: 'GHSA-1', affected: [{ ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }, { type: 'GIT', events: [{ fixed: '74ea7cf7a6a27a4eeb2ae24e162bcc942a6706d5' }] }] }] }, { id: 'GHSA-2', affected: [{ ranges: [{ events: [{ fixed: '4.17.19' }] }] }] }] }
    expect(osvVulns(osv, 'lodash')).toEqual({ ids: ['GHSA-1', 'GHSA-2'], fixed: ['4.17.19', '4.17.21'] })
    expect(osvVulns({}, 'lodash')).toEqual({ ids: [], fixed: [] })
  })

  // OSV schema: `affected` holds one entry per package, each with its own fixed version.
  test('names the versions that fix this package, not those of another package of the same vulnerability', () => {
    const affected = (name: string, fixed: string) => ({ package: { ecosystem: 'npm', name }, ranges: [{ events: [{ fixed }] }] })
    expect(osvVulns({ vulns: [{ id: 'GHSA-1', affected: [affected('lodash.omit', '4.18.0'), affected('lodash', '4.17.23')] }] }, 'lodash').fixed).toEqual(['4.17.23'])
    // The two names are one crate: crates.io reads `-` and `_` alike.
    expect(osvVulns({ vulns: [{ id: 'RUSTSEC-1', affected: [affected('serde_json', '1.0.1')] }] }, 'serde-json').fixed).toEqual(['1.0.1'])
  })
})

describe('rules', () => {
  const old = { latest: '4.18.1', versions: ['4.17.15', '4.17.21', '4.18.1'], created: NOW - 5000 * DAY }

  test('stops an old exact pin and names the latest, and lets a range or the latest through', async () => {
    expect(registryReasons({ ecosystem: 'npm', name: 'lodash', version: '4.17.15', exact: true }, old, NOW)).toEqual(['lodash@4.17.15 (npm) is not the latest version: the latest is 4.18.1'])
    expect(registryReasons({ ecosystem: 'npm', name: 'lodash', version: '^4.17.0', exact: false }, old, NOW)).toEqual([])
    const twoMajors = { latest: '3.12.0', versions: ['2.0.0', '2.11.1', '3.12.0'], created: NOW - 5000 * DAY }
    expect(registryReasons({ ecosystem: 'Packagist', name: 'monolog/monolog', version: '2.0.0', exact: true }, twoMajors, NOW)).toEqual(['monolog/monolog@2.0.0 (Packagist) is not the latest version: the latest is 3.12.0, the latest in its major version is 2.11.1'])
    expect(targetVersion({ ecosystem: 'npm', name: 'lodash', exact: false }, old)).toBe('4.18.1')
  })

  test('stops a package first published under 7 days ago, and a young look-alike name', async () => {
    const young = { latest: '1.0.0', versions: ['1.0.0'], created: NOW - 2 * DAY }
    expect(registryReasons({ ecosystem: 'npm', name: 'lodahs', exact: false }, young, NOW)).toEqual([
      'lodahs looks like the popular package lodash, and it is not that package; check the name',
      'lodahs was first published 2 day(s) ago, less than 7 days ago',
    ])
    expect(registryReasons({ ecosystem: 'npm', name: 'react-dnd', exact: false }, { latest: '16.0.1', versions: Array.from({ length: 40 }, (_, i) => `1.${i}.0`), created: NOW - 3000 * DAY }, NOW)).toEqual([])
    expect(lookAlike('PyPI', 'reqeusts')).toBe('requests')
    expect(lookAlike('npm', 'ms')).toBe(undefined)
    expect(lookAlike('npm', 'react')).toBe(undefined)
    expect(distance('lodash', 'lodahs')).toBe(1)
  })

  test('writes the vulnerability reason and the deny text', async () => {
    expect(vulnReason({ ecosystem: 'npm', name: 'lodash', exact: true }, '4.17.15', { ids: ['GHSA-1', 'GHSA-2'], fixed: ['4.17.12', '4.17.21'] }))
      .toBe('lodash@4.17.15 has 2 known vulnerability(ies) on OSV.dev: GHSA-1, GHSA-2; fixed in 4.17.21')
    expect(vulnReason({ ecosystem: 'npm', name: 'x', exact: false }, '1.0.0', { ids: [], fixed: [] })).toBe(undefined)
    expect(denyText(['a', 'b'])).toBe('dep-sentinel stopped this install: a · b. Install the latest version or the right name instead. If the user needs exactly this, tell them why, then run the same command again with the DEP_SENTINEL_SKIP=1 prefix.')
  })

  test('the sidebar colours the old version, the latest, the vulnerabilities, the fix and the age', async () => {
    const [oldPin] = registryReasonParts({ ecosystem: 'npm', name: 'lodash', version: '4.17.15', exact: true }, old, NOW)
    expect(oldPin).toEqual([
      { text: 'lodash@' },
      { text: '4.17.15', kind: 'error' },
      { text: ' (npm) is not the latest version: the latest is ' },
      { text: '4.18.1', kind: 'ok' },
    ])
    expect(vulnParts({ ecosystem: 'npm', name: 'lodash', exact: true }, '4.17.21', { ids: ['GHSA-1'], fixed: [] })).toEqual([
      { text: 'lodash@4.17.21 ' },
      { text: 'has 1 known vulnerability(ies)', kind: 'error' },
      { text: ' on OSV.dev: GHSA-1; ' },
      { text: 'no fixed version is listed', kind: 'warn' },
    ])
    expect(vulnParts({ ecosystem: 'npm', name: 'lodash', exact: true }, '4.17.15', { ids: ['GHSA-1'], fixed: ['4.17.21'] })?.at(-1)).toEqual({ text: 'fixed in 4.17.21', kind: 'ok' })
    const young = { latest: '1.0.0', versions: ['1.0.0'], created: NOW - 2 * DAY }
    expect(registryReasonParts({ ecosystem: 'npm', name: 'fresh-pkg', exact: false }, young, NOW)[0]?.[1]).toEqual({ text: '2 day(s) ago', kind: 'warn' })
    expect(reasonLines([oldPin ?? []])[0]?.text).toBe('lodash@4.17.15 (npm) is not the latest version: the latest is 4.18.1')
    expect(failureLines([{ name: 'lodash', why: 'api.osv.dev answered HTTP 503' }])).toEqual([
      { text: 'lodash (api.osv.dev answered HTTP 503)', parts: [{ text: 'lodash', kind: 'error' }, { text: ' (api.osv.dev answered HTTP 503)', kind: 'dim' }] },
    ])
    expect(skippedLines(['lodash'])).toEqual([{ text: 'lodash', kind: 'warn' }])
  })

  // The gate has no exception (README: "There is no bypass"): a commit, push or merge that only asks git stops
  // like any other, and a word elsewhere in the command does not open it.
  test('the gate stops a commit, a push and a merge, also one that only asks, and says why', () => {
    for (const command of [
      'git commit -m x', 'git push origin main', 'git merge main', 'cd app && git commit', 'npm t && git push origin main',
      'git commit --dry-run', 'git push --help', 'git merge -h', 'git commit -m x && npm --help',
    ]) {
      expect(isGuarded(command), command).toBe(true)
    }
    for (const command of ['git status', 'git log', 'gitcommit']) expect(isGuarded(command), command).toBe(false)
    expect(modeOf('note')).toBe('note')
    expect(modeOf('')).toBe(undefined)
    expect(gateText(['lodash'])).toBe(
      'stopped: 1 package(s) were installed unchecked: lodash. Run the install again so the registry and OSV.dev answer, then run the command again; there is no way around this gate.',
    )
  })

  // The reason an install ran unchecked names the failure the way every other failure line of the mod does,
  // without the engine's `HooksError: ` and mod-name prefix.
  test('an unchecked package names its failure without the engine prefix', () => {
    expect(errorText(new Error('HooksError: dep-sentinel: no implementation for http.fetch'))).toBe('no implementation for http.fetch')
    expect(errorText(new Error('network unreachable'))).toBe('network unreachable')
    expect(errorText('dep-sentinel: a thrown string')).toBe('a thrown string')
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
})
