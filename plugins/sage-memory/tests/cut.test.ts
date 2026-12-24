import { describe, expect, test, tier } from 'claude-code/testing'

import { captureOf } from '../hooks/capture'
import { candidatesText, memoryLine, refusedLine, tallySettled, type ImportTally } from '../hooks/commands'
import { additionsOf, anchorsOf, consolidatorPrompt, evidenceText, safeCommand } from '../hooks/consolidate'
import { curatorPrompt } from '../hooks/curate'
import { launchOf, nodeFailure, nodeProblem } from '../hooks/link'
import { queryOf } from '../hooks/remind'
import { settledLine } from '../hooks/rule'
import { editLine, resultText } from '../hooks/tools'
import { proposalInput, ratePrompt, ratingOf, reportText, type Report } from '../hooks/triage'
import type { Candidate, Memory } from '../hooks/shared/model'

tier('user')

const FLAG = '🇹🇷'

/**
 * A text whose first `at` code units end between the two letters of a flag. A plain cut there keeps
 * half the flag (no broken surrogate, but a broken character); a cut between characters keeps only
 * the `at - 2` letters before it.
 */
const split = (at: number): string => `${'a'.repeat(at - 2)}${FLAG}${'b'.repeat(at + 10)}`
const head = (at: number): string => 'a'.repeat(at - 2)

/** A long text that holds the whole-character head of `split(at)` and no part of the flag. */
function cutBefore(text: string, at: number): void {
  expect(text.includes(head(at))).toBe(true)
  expect(text.includes('🇹')).toBe(false)
}

function memory(id: string, text: string): Memory {
  return {
    id, revision: 1, scope: 'project', kind: 'fact', status: 'active', contextPolicy: 'auto', persistence: 'long_lived', text,
    importance: 0.6, confidence: 0.8, freshness: 1, tags: [], anchors: [], sources: [], createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
  }
}

const context = { sessionId: 's1', root: '/repo', existing: [], now: 0 }
const noTurn = { read: [], written: [], commands: [] }

describe('a text a memory stores is cut between characters', () => {
  test('a successful command shows its first 120 units, ended before a split character', () => {
    expect(captureOf(split(120), 'done', false, 's1')?.text).toBe(`Successful Bash: \`${head(120)}\` → done`)
  })

  test('a failed command keeps as much output as fits in 250 units, ended before a split character', () => {
    expect(captureOf('make test', split(225), true, 's1')?.text).toBe(`Error pattern from Bash: ${head(225)}`)
  })

  test('a command as evidence keeps 300 units, ended before a split character', () => {
    expect(safeCommand(split(300))).toBe(head(300))
  })

  test('a command that carries a credential is hidden, and one that only names the word is not', () => {
    const fake = 'x7'.repeat(12)
    for (const command of [
      `gh auth login --token ${fake}`, `deploy --access-token ${fake}`, `sshpass -p ${fake} ssh host.example.com`, `mysql -u root -p${fake} shop`, `curl -u admin:${fake} https://example.com`,
      `git clone https://me:${fake}@example.com/a.git`, `psql postgres://app:${fake}@db.example.com/app`, `curl -H "Authorization: Bearer ${fake}" https://example.com`, `echo ghp_${fake}`, `PGPASSWORD=${fake} psql`,
    ]) expect(safeCommand(command)).toBe('[redacted sensitive command]')
    for (const command of ['rg token src/auth.ts', 'npm run test -- --token-limit 5', 'mysql -u root shop', 'curl -u https://example.com', 'git clone https://example.com/a.git', 'mkdir -p /tmp/a && mysql --version', 'du -sh disk-usage-report-of-the-week', 'rg npm_config_user_agent src']) expect(safeCommand(command)).toBe(command)
  })

  // A key copied from a web page can carry characters nobody sees; the command goes to the job model.
  test('a command whose credential holds an invisible character is hidden too', () => {
    for (const hidden of ['\u200B', '\u00AD', '\u2060', '\uFEFF']) {
      expect(safeCommand(`echo ghp_x7x7x7x7${hidden}x7x7x7x7x7x7x7x7`)).toBe('[redacted sensitive command]')
      expect(safeCommand(`PGPASS${hidden}WORD=x7x7x7x7 psql`)).toBe('[redacted sensitive command]')
    }
  })

  test('a kept memory text from the model keeps 2000 units, ended before a split character', () => {
    const kept = additionsOf(JSON.stringify({ candidates: [{ is: 'keep', memory: { text: split(2000), kind: 'fact', anchors: [] } }] }), context)
    expect(kept.map(input => input.text)).toEqual([head(2000)])
  })

  test('a command anchor from the model keeps 300 units, ended before a split character', () => {
    expect(anchorsOf([{ type: 'command', command: split(300) }], 'project', '/repo')).toEqual([{ type: 'command', command: head(300) }])
  })

  test('a review proposal keeps 80 units of the memory, ended before a split character', () => {
    expect(proposalInput({ memory: memory('m1', split(80)), suggestedAction: 'update', reason: 'old' }).text).toBe(head(80))
  })

  test('a rating reason keeps 200 units, ended before a split character', () => {
    expect(ratingOf(`3 | ${split(200)}`)?.reason).toBe(head(200))
  })
})

describe('a text a job model reads is cut between characters', () => {
  test('a completed task in the evidence keeps 240 units, ended before a split character', () => {
    const evidence = JSON.parse(evidenceText('/repo', noTurn, [split(240)])) as { completedTasks: string[] }
    expect(evidence.completedTasks).toEqual([head(240)])
  })

  test('the evidence block keeps 6000 units, ended before a split character', () => {
    const turn = (path: string) => ({ ...noTurn, read: [path] })
    const probe = evidenceText('/repo', turn(FLAG), [])
    const lead = probe.indexOf(FLAG)
    // The flag starts two units before the block's 6000-unit limit, so the limit falls inside it.
    const path = `${'x'.repeat(6000 - lead - 2)}${FLAG}${'y'.repeat(7000)}`
    expect(evidenceText('/repo', turn(path), [])).toBe(`${probe.slice(0, lead)}${'x'.repeat(6000 - lead - 2)}`)
  })

  test('a prompt of the person keeps 1500 units, ended before a split character', () => {
    cutBefore(consolidatorPrompt([split(1500)], 'An answer.', '{}', []), 1500)
  })

  test('the answer keeps 3000 units, ended before a split character', () => {
    cutBefore(consolidatorPrompt([], split(3000), '{}', []), 3000)
  })

  test('a reminded memory keeps 400 units, ended before a split character', () => {
    cutBefore(consolidatorPrompt([], 'An answer.', '{}', [], [memory('m1', split(400))]), 400)
  })

  test('the session summary the curator reads keeps 800 units, ended before a split character', () => {
    cutBefore(curatorPrompt([], split(800), []), 800)
  })

  test('the memory the rating model reads keeps 297 units and the dots, ended before a split character', () => {
    expect(ratePrompt(memory('m1', split(297)), { total: 50 } as never, 0).split('\n')[0]).toBe(`TEXT: "${head(297)}..."`)
  })

  test('a reminder query keeps 2000 units, ended before a split character', () => {
    expect(queryOf([], [], [split(2000)], '/repo')).toBe(head(2000))
  })

  test('a long tool answer keeps 60000 units, ended before a split character', () => {
    // The JSON quote moves the text one unit right, so the flag starts two units before the limit.
    const text = resultText(split(59_999))
    expect(text.startsWith(`"${head(59_999)}\n[cut at 60000 of `)).toBe(true)
  })
})

describe('a text the person reads is cut between characters', () => {
  test('a memory line keeps 160 units, ended before a split character', () => {
    expect(memoryLine(memory('m1', split(160)))).toBe(`m1 [fact · project · active] ${head(160)}`)
  })

  test('a candidate line keeps 120 units, ended before a split character', () => {
    expect(candidatesText([{ id: 'c1', kind: 'fact', text: split(120) } as Candidate])).toBe(`c1 [fact] ${head(120)}`)
  })

  test('an import tally quotes 60 units of a bullet, ended before a split character', () => {
    const tally: ImportTally = { added: 0, exact: 0, extended: 0, covered: [], similar: [], refused: [] }
    tallySettled(tally, split(60), { outcome: 'same', id: 'm1' })
    tallySettled(tally, split(60), { outcome: 'unjudged' })
    expect([tally.covered, tally.similar]).toEqual([[`"${head(60)}" is stated by m1`], [`"${head(60)}": the job model gave no verdict on its related memories`]])
  })

  test('a refused bullet is quoted for 60 units, ended before a split character', () => {
    expect(refusedLine(split(60), 'too long')).toBe(`${head(60)}: too long`)
  })

  test('an extended memory is quoted for 80 units, ended before a split character', () => {
    expect(settledLine({ outcome: 'extended', id: 'm1', memory: memory('m2', split(80)) })?.text).toBe(`added to m1, now m2: ${head(80)}`)
  })

  test('a rewritten memory is quoted for 80 units, ended before a split character', () => {
    cutBefore(JSON.stringify(editLine('update', { id: 'm1', text: split(80) }, {})), 80)
  })

  test('a triage report quotes 60 units of a deleted and a merged memory, ended before a split character', () => {
    const report: Report = {
      total: 2, kept: 0, discarded: 0, gray: 0, rated: 0, unrated: 0, patches: [], proposals: [], overlaps: [], pairs: 1, unjudged: 0, misses: {}, judged: { notes: {}, pairs: {} },
      deletions: [{ memory: memory('m1', split(60)), reason: 'noise' }],
      merges: [{ keeper: memory('m2', 'Keeper.'), loser: memory('m3', split(60)) }],
    }
    const text = reportText(report, undefined)
    expect(text.includes(`delete: m1: "${head(60)}" (noise)`)).toBe(true)
    expect(text.includes(`merge: m3 into m2: "${head(60)}"`)).toBe(true)
    expect(text.includes('🇹')).toBe(false)
  })

  test('a Node probe without facts quotes 120 units of its output, ended before a split character', () => {
    expect(nodeProblem(split(120))).toBe(`node printed no facts: ${head(120)}`)
  })

  test('a Node probe that failed quotes 200 units of its error, ended before a split character', () => {
    expect(nodeFailure(split(200))).toBe(`node did not run: ${head(200)}`)
  })

  test('a launcher without an outcome quotes 200 units of its line, ended before a split character', () => {
    expect(launchOf(split(200))).toEqual({ ready: false, error: `the launcher printed no outcome: ${head(200)}` })
  })
})
