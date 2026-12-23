import { describe, expect, test, tier } from 'claude-code/testing'
import {
  apply,
  appendTopic,
  buildPrompt,
  changeParts,
  changeText,
  contextText,
  errorParts,
  eventShort,
  fit,
  LANGUAGE_NOTE,
  inspect,
  isProjectName,
  noChangeParts,
  parseReply,
  projectNameFrom,
  repairSections,
  skeleton,
  skippedText,
  topicFiles,
  validate,
  type Op,
  type Reply,
} from '../hooks/memory'

tier('user')

/** The state line's text: the parts `changeParts` draws, read as one string. */
const shortText = (...args: Parameters<typeof changeParts>): string => changeParts(...args).map(p => p.text).join('')

const FILE = `# demo

## CRITICAL RULES

- Run \`make test\` before a commit.

## Architecture & Config Facts

- The API lives in \`api/\`.

## Active Warnings

- None yet.

## Topic Files

- None yet.
`

const reply = (r: Partial<Reply>): Reply => ({ ops: [], topics: [], refused: [], ...r })

describe('projectNameFrom', () => {
  test('names the repository from its .git directory', async () => {
    expect(projectNameFrom('/src/app/.git\n', '/src/app', '/src/app/pkg')).toBe('app')
  })

  test('names the primary repository inside a worktree', async () => {
    expect(projectNameFrom('/src/app/.git/worktrees/fix-1', '/tmp/wt/fix-1', '/tmp/wt/fix-1')).toBe('app')
  })

  test('falls back to the top level, then to the working directory', async () => {
    expect(projectNameFrom('', '/src/other', '/src/other/x')).toBe('other')
    expect(projectNameFrom('', '', '/home/u/notes')).toBe('notes')
  })

  test('takes any folder name and refuses one that would leave the memory root', async () => {
    for (const name of ['my-app.v2', 'My Project', 'çalışma (eski)', '...']) expect(isProjectName(name), name).toBe(true)
    for (const name of ['', '.', '..', 'a/b', 'a\\b', 'a\nb', 'a\u0000b']) expect(isProjectName(name), JSON.stringify(name)).toBe(false)
  })
})

describe('parseReply', () => {
  test('reads a bare object and one inside a code fence', async () => {
    const ok = parseReply('{"ops":[{"op":"remove","line":"- x"}]}')
    expect(ok).toEqual({ ok: true, reply: { ops: [{ op: 'remove', line: '- x' }], topics: [], refused: [] } })
    const fenced = parseReply('```json\n{"ops":[],"topics":[]}\n```')
    expect(fenced.ok).toBe(true)
  })

  test('keeps the section name as the fork wrote it, and apply matches it without regard to case', async () => {
    const r = parseReply('{"ops":[{"op":"add","section":"critical rules","text":"- a"}]}')
    expect(r).toEqual({ ok: true, reply: { ops: [{ op: 'add', section: 'critical rules', text: '- a' }], topics: [], refused: [] } })
  })

  test('refuses text that is not JSON', async () => {
    expect(parseReply('Nothing new.')).toEqual({ ok: false, error: 'reply has no JSON object with ops or topics' })
    expect(parseReply('{ops: }').ok).toBe(false)
  })

  test('refuses a reply cut short after a complete op, and an object that names neither ops nor topics', async () => {
    for (const cut of ['{"ops":[{"op":"add","section":"Active Warnings","text":"- a"},{"op":"remove","line":"- W."}', '{"ops":[],"topics":[{"file":"history.md","append":"x"}']) {
      const r = parseReply(cut)
      expect(r.ok, cut).toBe(false)
      if (!r.ok) expect(r.error).toContain('reply is not valid JSON')
    }
    expect(parseReply('{"answer":"done"}').ok).toBe(false)
  })

  test('a refused or skipped text of any length stays short in the transcript line and in the next prompt', async () => {
    const long = 'x'.repeat(100_000)
    const r = parseReply(JSON.stringify({
      ops: [{ op: long }, { op: 'add', section: `${long}\n`, text: '- a' }, { op: 'add', section: long, text: '- a' }, { op: 'remove', line: long }, { op: 'add', section: 'Active Warnings', text: '- Kept.' }],
      topics: [{ file: long, append: 'x' }],
    }))
    if (!r.ok) throw new Error(r.error)
    const applied = apply('demo', FILE, r.reply)
    if (!applied.ok || !applied.changed) throw new Error(JSON.stringify(applied))
    expect(applied.changes.refused).toHaveLength(4)
    expect(applied.changes.skipped).toHaveLength(1)
    expect(changeText(applied.changes, []).length).toBeLessThan(1000)
    const added = buildPrompt('demo', '/m/demo', FILE, applied.changes.skipped, applied.changes.refused).length - buildPrompt('demo', '/m/demo', FILE).length
    expect(added).toBeLessThan(5000)
  })

  test('names a multi-line bullet and an unknown op in refused, and keeps the other ops', async () => {
    const r = parseReply('{"ops":[{"op":"add","section":"Active Warnings","text":"- a\\n- b"},{"op":"move","line":"- a"},{"op":"remove","line":"- keep"}]}')
    if (!r.ok) throw new Error(r.error)
    expect(r.reply.ops).toEqual([{ op: 'remove', line: '- keep' }])
    expect(r.reply.refused).toEqual(['add: text is not one line', 'unknown op "move"'])
  })

  test('refuses a bullet with a hidden line break or an escape sequence, and still removes such a line', async () => {
    for (const hidden of ['\r', '\u2028', '\u2029', '\u0085', '\u001b[2J']) {
      const text = `- a${hidden}## Notes`
      const r = parseReply(JSON.stringify({ ops: [{ op: 'add', section: 'Active Warnings', text }, { op: 'replace', line: '- b', text }, { op: 'remove', line: text }] }))
      if (!r.ok) throw new Error(r.error)
      expect(r.reply.ops, JSON.stringify(hidden)).toEqual([{ op: 'remove', line: text }])
      expect(r.reply.refused).toHaveLength(2)
    }
  })

  test('reads the JSON after a sentence that holds braces of its own', async () => {
    const r = parseReply('A matcher is written `{ tool: \'Edit\' }`, never `{ tool: \'Update\' }`.\n{"ops":[{"op":"remove","line":"- x"}],"topics":[]}')
    if (!r.ok) throw new Error(r.error)
    expect(r.reply.ops).toEqual([{ op: 'remove', line: '- x' }])
  })

  test('names a topic file that could reach another file in refused', async () => {
    for (const file of ['../x.md', 'MEMORY.md', 'memory.md', 'notes.txt', 'a/b.md', 'memory.pre-migration.md', `${'x'.repeat(300)}.md`]) {
      const r = parseReply(`{"topics":[{"file":"${file}","append":"x"}]}`)
      if (!r.ok) throw new Error(r.error)
      expect(r.reply.topics, file).toEqual([])
      expect(r.reply.refused, file).toHaveLength(1)
    }
  })

})

describe('apply', () => {
  test('reports no change for an empty reply', async () => {
    expect(apply('demo', FILE, reply({}))).toEqual({ ok: true, changed: false, skipped: [], refused: [] })
  })

  test('adds a bullet at the end of its section and replaces the placeholder', async () => {
    const r = apply('demo', FILE, reply({
      ops: [
        { op: 'add', section: 'CRITICAL RULES', text: 'Use pnpm.' },
        { op: 'add', section: 'Active Warnings', text: '- The cache is stale after a rebase.' },
      ],
    }))
    if (!r.ok || !r.changed) throw new Error('expected a change')
    expect(r.text).toContain('- Run `make test` before a commit.\n- Use pnpm.\n\n## Architecture')
    expect(r.text).toContain('## Active Warnings\n\n- The cache is stale after a rebase.\n\n## Topic Files')
    expect(r.text).not.toContain('## Active Warnings\n\n- None yet.')
    expect(r.changes).toEqual({ added: 2, removed: 0, replaced: 0, created: false, skipped: [], refused: [], retired: [] })
  })

  test('removes and replaces exact lines', async () => {
    const r = apply('demo', FILE, reply({
      ops: [
        { op: 'replace', line: '- Run `make test` before a commit.', text: '- Run `make check` before a commit.' },
        { op: 'remove', line: '- The API lives in `api/`.' },
      ],
    }))
    if (!r.ok || !r.changed) throw new Error('expected a change')
    expect(r.text).toContain('- Run `make check` before a commit.')
    expect(r.text).not.toContain('api/')
  })

  test('finds a plain paragraph line the fork names as a bullet, and only when one line matches', async () => {
    const withParagraph = FILE.replace('## Active Warnings', '`scripts/test_*.py` are probe scripts.\n\n## Active Warnings')
    const r = apply('demo', withParagraph, reply({ ops: [{ op: 'remove', line: '- `scripts/test_*.py` are probe scripts.' }] }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).not.toContain('probe scripts')
    const twice = `${withParagraph}\n- \`scripts/test_*.py\` are probe scripts.\n`
    expect(apply('demo', twice, reply({ ops: [{ op: 'remove', line: '* `scripts/test_*.py` are probe scripts.' }] }))).toEqual({
      ok: true,
      changed: false,
      skipped: ['* `scripts/test_*.py` are probe scripts.'],
      refused: [],
    })
  })

  test('refuses a remove or replace that would take a section heading', async () => {
    const r = apply('demo', FILE, reply({
      ops: [
        { op: 'remove', line: '## Active Warnings' },
        { op: 'add', section: 'Active Warnings', text: '- Kept.' },
      ],
    }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).toContain('## Active Warnings')
    expect(r.text).toContain('- Kept.')
    expect(r.changes.refused).toEqual(['remove: the line is a section heading: ## Active Warnings'])
  })

  test('refuses a bullet over the character cap and writes the other ops', async () => {
    const long = `- ${'z'.repeat(700)}`
    const r = apply('demo', FILE, reply({
      ops: [
        { op: 'add', section: 'Active Warnings', text: long },
        { op: 'replace', line: '- The API lives in `api/`.', text: long },
        { op: 'add', section: 'Active Warnings', text: '- Short one.' },
      ],
    }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).not.toContain('zzz')
    expect(r.text).toContain('- Short one.')
    expect(r.text).toContain('- The API lives in `api/`.')
    expect(r.changes.refused).toEqual([
      `add: bullet of 702 characters, the limit is 600: ${long.slice(0, 60)}…`,
      `replace: bullet of 702 characters, the limit is 600: ${long.slice(0, 60)}…`,
    ])
    expect(shortText(r.changes, [])).toBe('+1 2 refused')
  })

  test('a refused bullet is quoted up to its 60th character, never inside one', async () => {
    // A two-part flag sits on the 60th character, so a cut in code units would split it.
    const long = `- ${'z'.repeat(57)}🇹🇷${'z'.repeat(700)}`
    const r = apply('demo', FILE, reply({ ops: [{ op: 'add', section: 'Active Warnings', text: long }] }))
    // The only op is refused, so nothing is written and the refusal stands on the unchanged result.
    if (!r.ok || r.changed) throw new Error(JSON.stringify(r))
    expect(r.refused).toEqual([`add: bullet of ${long.length} characters, the limit is 600: - ${'z'.repeat(57)}🇹🇷…`])
  })

  test('a skipped line is quoted up to its 60th character, never inside one', () => {
    const line = `- ${'a'.repeat(57)}🇹🇷${'b'.repeat(10)}`
    expect(skippedText([line])).toBe(`1 skipped, not in the file: - ${'a'.repeat(57)}🇹🇷…`)
  })

  test('the sidebar event line is cut to 120 characters, never inside one', () => {
    const event = `${'a'.repeat(118)}🇹🇷${'b'.repeat(10)}`
    expect(eventShort(`MEMORY.md: ${event}`)).toBe(`${'a'.repeat(118)}🇹🇷…`)
    expect(eventShort('MEMORY.md: a🇹🇷b')).toBe('a🇹🇷b')
  })

  test('skips a remove or replace whose line is not in the file, applies the rest, and names it', async () => {
    const r = apply('demo', FILE, reply({
      ops: [
        { op: 'remove', line: '- **Run `make test` before a commit.**' },
        { op: 'add', section: 'Active Warnings', text: '- New warning.' },
      ],
    }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).toContain('- Run `make test` before a commit.')
    expect(r.text).toContain('- New warning.')
    expect(r.changes).toEqual({ added: 1, removed: 0, replaced: 0, created: false, skipped: ['- **Run `make test` before a commit.**'], refused: [], retired: [] })
    expect(changeText(r.changes, [])).toBe('MEMORY.md: 1 added; 1 skipped, not in the file: - **Run `make test` before a commit.**')
    expect(shortText(r.changes, [])).toBe('+1 1 skipped')
  })

  const RULE = '- Keep `network_mode: host`, because the user chose it.'
  const WITH_RULE = FILE.replace('- Run `make test` before a commit.', `- Run \`make test\` before a commit.\n\n### Deploy\n\n${RULE}`)
  const RULE_OPS: Op[] = [
    { op: 'remove', line: RULE },
    { op: 'replace', line: '- Run `make test` before a commit.', text: '- Run `make check` before a commit.' },
    { op: 'remove', line: '- The API lives in `api/`.' },
  ]

  test('a save below the soft caps may retire a CRITICAL RULES bullet: history.md keeps it and both texts name it', async () => {
    const r = apply('demo', WITH_RULE, reply({ ops: RULE_OPS }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).not.toContain(RULE)
    expect(r.text).toContain('- Run `make check` before a commit.')
    expect(r.text).toContain('- `history.md`.')
    expect(r.topics).toEqual([{ file: 'history.md', append: `## Retired CRITICAL RULES\n\n${RULE}` }])
    expect(r.changes).toMatchObject({ removed: 2, replaced: 1, refused: [], retired: [RULE] })
    expect(changeText(r.changes, r.topics)).toBe(`MEMORY.md: 2 removed, 1 replaced; appended to history.md; retired from CRITICAL RULES, kept in history.md: ${RULE}`)
    expect(shortText(r.changes, r.topics)).toBe('-2 ~1 topic: history 1 rule(s) retired')
  })

  test('a save at the soft line cap only makes room, so it keeps every CRITICAL RULES bullet', async () => {
    const filler = Array.from({ length: 160 }, (_, i) => `- Fact ${i}.`).join('\n')
    const full = WITH_RULE.replace('- The API lives in `api/`.', `- The API lives in \`api/\`.\n${filler}`)
    const r = apply('demo', full, reply({ ops: RULE_OPS }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).toContain(RULE)
    expect(r.text).toContain('- Run `make check` before a commit.')
    expect(r.text).not.toContain('- The API lives in `api/`.')
    expect(r.topics).toEqual([])
    expect(r.changes).toMatchObject({ removed: 1, replaced: 1, retired: [] })
    expect(r.changes.refused).toEqual([`remove: the line is a CRITICAL RULES bullet, and this save only makes room: ${RULE}`])
  })

  test('adds a bullet under a subheading the file has, and refuses a heading it does not have', async () => {
    const withSub = FILE.replace('- The API lives in `api/`.', '- The API lives in `api/`.\n\n### i18n (translations)\n\n- Keys live in `locales/`.')
    const r = apply('demo', withSub, reply({
      ops: [
        { op: 'add', section: 'i18n (TRANSLATIONS)', text: '- Reuse the `common.*` namespace.' },
        { op: 'add', section: 'Misc', text: '- Lost.' },
        { op: 'add', section: 'Active Warnings', text: '- Kept.' },
      ],
    }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).toContain('### i18n (translations)\n\n- Keys live in `locales/`.\n- Reuse the `common.*` namespace.\n\n## Active Warnings')
    expect(r.text).toContain('- Kept.')
    expect(r.text).not.toContain('- Lost.')
    expect(r.changes.added).toBe(2)
    expect(r.changes.refused).toEqual(['add: unknown section "Misc"'])
    expect(shortText(r.changes, [])).toBe('+2 1 refused')
    expect(changeText(r.changes, [])).toBe('MEMORY.md: 2 added; refused: add: unknown section "Misc"')
  })

  test('adds a bullet of a section before its first subheading', async () => {
    const withSub = FILE.replace('- The API lives in `api/`.', '- The API lives in `api/`.\n\n### i18n (translations)\n\n- Keys live in `locales/`.')
    const r = apply('demo', withSub, reply({ ops: [{ op: 'add', section: 'Architecture & Config Facts', text: '- Node 22.' }] }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).toContain('- The API lives in `api/`.\n- Node 22.\n\n### i18n (translations)')
  })

  test('names the skipped lines to the next fork and asks for an exact copy', async () => {
    const prompt = buildPrompt('demo', '/m/demo', FILE, ['- **Walk a backfill.**'])
    expect(prompt).toContain('MANDATORY EXACT COPY')
    expect(prompt).toContain('  - - **Walk a backfill.**')
    expect(buildPrompt('demo', '/m/demo', FILE)).not.toContain('MANDATORY EXACT COPY')
  })

  test('names the refused ops to the next fork', async () => {
    const prompt = buildPrompt('demo', '/m/demo', FILE, [], ['add: unknown section "Misc"'])
    expect(prompt).toContain('MANDATORY OP SHAPE')
    expect(prompt).toContain('  - add: unknown section "Misc"')
    expect(buildPrompt('demo', '/m/demo', FILE)).not.toContain('MANDATORY OP SHAPE')
  })

  test('starts a missing file from the skeleton', async () => {
    const r = apply('demo', undefined, reply({ ops: [{ op: 'add', section: 'CRITICAL RULES', text: '- Use pnpm.' }] }))
    if (!r.ok || !r.changed) throw new Error('expected a change')
    expect(r.text).toBe(`${skeleton('demo').replace('## CRITICAL RULES\n', '## CRITICAL RULES\n\n- Use pnpm.\n')}`)
    expect(r.changes.created).toBe(true)
    expect(validate(r.text, r.newBullets)).toEqual([])
  })

  test('lists a new topic file under Topic Files once', async () => {
    const topics = [{ file: 'history.md', append: '- 2026-09-18: moved the API.' }]
    const r = apply('demo', FILE, reply({ topics }))
    if (!r.ok || !r.changed) throw new Error('expected a change')
    expect(r.text).toContain('## Topic Files\n\n- `history.md`.\n')
    if (!r.ok || !r.changed) return
    const again = apply('demo', r.text, reply({ topics }))
    if (!again.ok || !again.changed) throw new Error('expected a change')
    expect(again.text.split('history.md')).toHaveLength(2)
  })

  test('lists a topic file beside another one whose name ends the same, and knows its own name in a sentence', async () => {
    const topics = [{ file: 'history.md', append: '- a' }]
    const listed = (entry: string): string => FILE.replace(/- None yet\.\n$/, `${entry}\n`)
    const beside = apply('demo', listed('- `api-history.md`.'), reply({ topics }))
    if (!beside.ok || !beside.changed) throw new Error('expected a change')
    expect(beside.text).toContain('- `api-history.md`.\n- `history.md`.\n')
    for (const entry of ['- Old fixes are in history.md.', '- [History](./history.md): old fixes.', '- **history.md**: old fixes.']) {
      const r = apply('demo', listed(entry), reply({ topics }))
      if (!r.ok || !r.changed) throw new Error('expected a change')
      expect(r.text, entry).toBe(listed(entry))
    }
  })

})

describe('repairSections', () => {
  test('adds a missing section, puts the sections in order and merges a repeated one', async () => {
    const broken = '# demo\n\n## Topic Files\n\n- `a.md`.\n\n## CRITICAL RULES\n\n- One.\n\n## critical rules\n\n- Two.\n'
    expect(repairSections('demo', broken)).toBe(
      '# demo\n\n## CRITICAL RULES\n\n- One.\n\n- Two.\n\n## Architecture & Config Facts\n\n- None yet.\n\n## Active Warnings\n\n- None yet.\n\n## Topic Files\n\n- `a.md`.\n',
    )
  })

  test('keeps a section outside the template as an unsorted part of Architecture & Config Facts', async () => {
    const r = repairSections('demo', '# demo\n\n## Architecture & Config Facts\n\n- Fact.\n\n## Overview\n\n### Sub\n- Old.\n')
    expect(r).toContain('## Architecture & Config Facts\n\n- Fact.\n\n### Unsorted: Overview\n\n### Sub\n- Old.\n\n## Active Warnings')
  })

  test('asks the fork to sort the unsorted parts, and only when there are some', async () => {
    const r = repairSections('demo', `${FILE}\n## Overview\n\n- Old.\n`)
    expect(buildPrompt('demo', '/m/demo', r)).toContain("MANDATORY SORT: the mod moved sections outside the template under these headings: ### Unsorted: Overview.")
    expect(buildPrompt('demo', '/m/demo', FILE)).not.toContain('MANDATORY SORT')
  })

  test('the fork can remove an unsorted heading once its bullets moved', async () => {
    const r = repairSections('demo', `${FILE}\n## Overview\n\n- Old.\n`)
    const sorted = apply('demo', r, reply({
      ops: [
        { op: 'remove', line: '- Old.' },
        { op: 'add', section: 'Active Warnings', text: '- Old.' },
        { op: 'remove', line: '### Unsorted: Overview' },
      ],
    }))
    if (!sorted.ok || !sorted.changed) throw new Error('expected a change')
    expect(sorted.text).not.toContain('Unsorted')
    expect(validate(sorted.text, sorted.newBullets)).toEqual([])
  })

  test('puts a file of 20,000 headings into the template without holding the session', () => {
    const r = repairSections('demo', Array.from({ length: 20_000 }, (_, i) => `## h${i}\n- x\n`).join(''))
    expect(inspect(r).inFormat).toBe(true)
    expect(r).toContain('### Unsorted: h19998\n\n- x\n\n### Unsorted: h19999\n\n- x\n\n## Active Warnings')
  })

  test('gives a file without a title the project title, and every result passes the section check', async () => {
    for (const text of ['', '- stray\n', FILE, `${FILE}\n## Notes\n\n- n\n`, '## Active Warnings\n\n- w\n']) {
      const r = repairSections('demo', text)
      expect(inspect(r).inFormat, text).toBe(true)
      expect(validate(r, [])).toEqual([])
    }
    expect(repairSections('demo', '## Topic Files\n')).toMatch(/^# demo\n\n## CRITICAL RULES/)
  })
})

describe('validate', () => {
  test('accepts the four sections in order', async () => {
    expect(validate(FILE, [])).toEqual([])
  })

  test('refuses missing, extra or reordered sections', async () => {
    expect(validate('# x\n\n## CRITICAL RULES\n', [])).toHaveLength(1)
    expect(validate(`${FILE}\n## Notes\n`, [])).toHaveLength(1)
    const swapped = FILE.replace('## Active Warnings', '## TMP').replace('## Architecture & Config Facts', '## Active Warnings').replace('## TMP', '## Architecture & Config Facts')
    expect(validate(swapped, [])).toHaveLength(1)
  })

  test('refuses a file at the line or character limit and a long new bullet', async () => {
    const lines = `${FILE}${'- x\n'.repeat(200)}`
    expect(validate(lines, [])[0]).toContain('lines, the limit is under 200')
    const chars = FILE.replace('- None yet.\n', `- ${'y'.repeat(50_000)}\n`)
    expect(validate(chars, []).join()).toContain('characters, the limit is under 50000')
    expect(validate(FILE, [`- ${'z'.repeat(600)}`])).toEqual(['1 new bullet(s) over 600 characters'])
  })

  test('writes a step that shrinks a file already over the line limit, and refuses one that does not', async () => {
    const over = `${FILE}${'- x\n'.repeat(210)}`
    const smaller = `${FILE}${'- x\n'.repeat(205)}`
    expect(validate(smaller, [], over)).toEqual([])
    expect(validate(over, [], over)[0]).toContain('lines, the limit is under 200')
    expect(validate(`${FILE}${'- x\n'.repeat(215)}`, [], over)[0]).toContain('lines, the limit is under 200')
    // A file under the caps gets no step: a result over a cap is refused as before.
    expect(validate(`${FILE}${'- x\n'.repeat(200)}`, [], FILE)[0]).toContain('lines, the limit is under 200')
  })
})

describe('fit', () => {
  const big = FILE.replace('- None yet.\n\n## Topic Files', `${'- x\n'.repeat(198)}\n## Topic Files`)

  test('writes the save when the result is under the caps', async () => {
    const r = fit('demo', FILE, reply({ ops: [{ op: 'add', section: 'Active Warnings', text: '- New.' }] }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).toContain('- New.')
    expect(r.changes.refused).toEqual([])
  })

  test('drops the adds when the result is over a cap, and keeps the text of a removed bullet in its topic file', async () => {
    // The add is long enough that the result grows: a save that shrinks the file is written as it is.
    const topics = [{ file: 'history.md', append: '- The API lives in `api/`.' }]
    const r = fit('demo', big, reply({
      ops: [
        { op: 'add', section: 'Active Warnings', text: `- New ${'n'.repeat(200)}` },
        { op: 'remove', line: '- The API lives in `api/`.' },
        { op: 'remove', line: '- x' },
      ],
      topics,
    }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).not.toContain('- New ')
    expect(r.text).not.toContain('api/')
    expect(r.topics).toEqual(topics)
    expect(r.changes.refused[0]).toContain('1 add(s) dropped, the rest was written')
  })

  test('a bullet moved to another section is not lost when the adds of a save over a cap are dropped', async () => {
    const r = fit('demo', big, reply({
      ops: [
        { op: 'add', section: 'Active Warnings', text: `- New ${'n'.repeat(200)}` },
        { op: 'remove', line: '- The API lives in `api/`.' },
        { op: 'add', section: 'CRITICAL RULES', text: 'The API lives in `api/`.' },
        { op: 'remove', line: '- x' },
      ],
    }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text).not.toContain('- New ')
    expect(r.text).toContain('- Run `make test` before a commit.\n- The API lives in `api/`.\n')
  })

  test('a rule that may not leave its section is not copied by a save over a cap, and the other removes are written', async () => {
    const rule = '- Run `make test` before a commit.'
    const r = fit('demo', big, reply({
      ops: [
        { op: 'remove', line: rule },
        { op: 'add', section: 'Active Warnings', text: rule },
        { op: 'remove', line: '- x' },
      ],
    }))
    if (!r.ok || !r.changed) throw new Error(JSON.stringify(r))
    expect(r.text.split(rule)).toHaveLength(2)
    expect(r.text.split('- x\n')).toHaveLength(198)
  })

  test('reports the errors when even the shrinking pass stays over a cap', async () => {
    const r = fit('demo', big, reply({ ops: [{ op: 'add', section: 'Active Warnings', text: '- New.' }] }))
    expect(r.ok).toBe(false)
  })
})

describe('buildPrompt', () => {
  test('carries the current file and the reply format', async () => {
    const p = buildPrompt('demo', '/m/demo', FILE)
    expect(p).toContain('<memory_file>\n# demo')
    expect(p).toContain('{"ops": [...], "topics": [...]}')
  })

  test('asks for an offload near the limit and names long bullets', async () => {
    const big = FILE.replace('- None yet.\n', `${'- x\n'.repeat(180)}- ${'w'.repeat(700)}\n`)
    const p = buildPrompt('demo', '/m/demo', big)
    expect(p).toContain('MANDATORY OFFLOAD')
    expect(p).toContain('MANDATORY BULLET SPLIT')
    expect(p).toContain('Remove at least 38 line(s) in THIS save.')
    expect(p).not.toContain('SHRINK-ONLY')
    expect(inspect(big).longBullets).toHaveLength(1)
  })

  test('asks for a shrink-only save when the file is already over a cap', async () => {
    const p = buildPrompt('demo', '/m/demo', FILE.replace('- None yet.\n', '- x\n'.repeat(210)))
    expect(p).toContain('SHRINK-ONLY save: add NO new bullet, and remove at least 67 line(s)')
  })

  test("carries the user's classic hook rules word for word, without the stop wording", async () => {
    const p = buildPrompt('demo', '/m/demo', FILE)
    expect(p).toContain('you MUST record it in /m/demo/MEMORY.md in imperative mood')
    expect(p).toContain('Enforce this at WRITE time, not merely as an afterthought.')
    expect(p).toContain('Do NOT cram multiple ideas into one long line to dodge the line cap — the character cap catches that.')
    expect(p).toContain('4. Write in English ONLY. Rules 4 to 8 apply to MEMORY.md and to every topic file alike.')
    expect(p).not.toMatch(/before stopping|just stop|this same session|THIS session/)
    expect(p).not.toContain('MANDATORY MIGRATION')
    expect(buildPrompt('demo', '/m/demo', FILE.replace('## CRITICAL RULES', '## Rules'))).toContain('MANDATORY MIGRATION: MEMORY.md is MISSING')
    const fresh = buildPrompt('demo', '/m/demo', undefined)
    expect(fresh).toContain('You MUST create /m/demo/MEMORY.md following the template below')
    expect(fresh).toContain('MEMORY.md MUST use exactly these four sections, in this order:')
  })

  test('says so when the file does not exist', async () => {
    expect(buildPrompt('demo', '/m/demo', undefined)).toContain('MEMORY.md does not exist yet')
  })
})

describe('session context', () => {
  test('carries the reply language rule and the whole file under a project heading, and no instruction to write it', async () => {
    const text = contextText('demo', '/m/demo', FILE, [])
    expect(text).toBe(`[PROJECT MEMORY: demo]\n${LANGUAGE_NOTE}\n\n${FILE.trim()}`)
    expect(LANGUAGE_NOTE).toContain('also at the end of a long turn')
    expect(text).not.toMatch(/write|save/i)
  })

  test('names the topic files and their directory', async () => {
    expect(contextText('demo', '/m/demo', FILE, ['history.md', 'api.md'])).toEndWith('\n\nTopic files in /m/demo: history.md, api.md')
  })

  test('topicFiles keeps other markdown files, sorted, without MEMORY.md and the migration backup', async () => {
    const names = ['MEMORY.md', 'history.md', 'MEMORY.pre-migration.md', 'notes.txt', 'api.md']
    expect(topicFiles(names)).toEqual(['api.md', 'history.md'])
  })
})

describe('texts', () => {
  test('appendTopic titles a new file and appends to an old one', async () => {
    expect(appendTopic('demo', 'history.md', undefined, '- a')).toBe('# demo: history\n\n- a\n')
    expect(appendTopic('demo', 'history.md', '# t\n\n- a\n', '- b')).toBe('# t\n\n- a\n\n- b\n')
  })

  test('changeText and the state line name every change', async () => {
    const changes = { added: 12, removed: 1, replaced: 0, created: false, skipped: [], refused: [], retired: [] }
    const topics = [{ file: 'history.md', append: 'x' }]
    expect(changeText(changes, topics)).toBe('MEMORY.md: 12 added, 1 removed; appended to history.md')
    expect(shortText(changes, topics)).toBe('+12 -1 topic: history')
  })

  test('the state line names at most three topic files and counts the rest', async () => {
    const changes = { added: 0, removed: 0, replaced: 2, created: false, skipped: [], refused: [], retired: [] }
    const topics = ['history.md', 'api.md', 'history.md', 'deploy.md', 'ci.md'].map(file => ({ file, append: 'x' }))
    expect(shortText(changes, topics)).toBe('~2 topic: history, api, deploy +1')
  })

  test('changeParts colours what was written green and each part left out yellow', async () => {
    const changes = { added: 2, removed: 0, replaced: 0, created: false, skipped: ['a'], refused: ['b', 'c'], retired: ['d'] }
    expect(changeParts(changes, [])).toEqual([
      { text: '+2', kind: 'ok' },
      { text: ' ' },
      { text: '1 skipped', kind: 'warn' },
      { text: ' ' },
      { text: '2 refused', kind: 'warn' },
      { text: ' ' },
      { text: '1 rule(s) retired', kind: 'warn' },
    ])
    expect(shortText(changes, [])).toBe('+2 1 skipped 2 refused 1 rule(s) retired')
  })

  test('noChangeParts keeps no change faint and the counts yellow; errorParts colours only the front', async () => {
    expect(noChangeParts(0, 0)).toEqual([{ text: 'no change', kind: 'dim' }])
    expect(noChangeParts(1, 2)).toEqual([{ text: 'no change', kind: 'dim' }, { text: ', ' }, { text: '1 skipped, 2 refused', kind: 'warn' }])
    expect(errorParts('boom')).toEqual([{ text: 'error:', kind: 'error' }, { text: ' boom' }])
  })
})
