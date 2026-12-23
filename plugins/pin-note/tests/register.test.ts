import { describe, expect, test, tier, type Engine } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import { parseArgs } from '../hooks/pins'

tier('user')

const run = (args: string, origin: CommandRunInput['origin'] = { kind: 'composer' }): CommandRunInput => ({
  command: 'pin-note', args, origin, presentation: { isFullscreen: false, columns: 80 },
})

/** `store` is the mod's store, which cannot be read while `isDown`; `logs` holds the transcript lines. */
type World = { store: Record<string, unknown>; logs: string[]; isDown: boolean }

function world(on: On, store: Record<string, unknown> = {}): World {
  const w: World = { store: { ...store }, logs: [], isDown: false }
  on('store.get', (_, e) => {
    if (w.isDown) throw new Error('the store cannot be read')
    return { value: w.store[e.key] }
  })
  on('store.set', (_, e) => { w.store[e.key] = e.value; return { value: undefined } })
  on('ui.log', (_, e) => { w.logs.push(e.text); return { value: undefined } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('classic.SessionStart', () => ({}))
  return w
}

const started = ($: Engine) => $.session.start({ surface: null, isInteractive: true, cwd: '/w' })
const command = async ($: Engine, args: string, origin?: CommandRunInput['origin']): Promise<string> => (await $.command.run(run(args, origin))).text ?? ''
const restart = ($: Engine, source: 'startup' | 'resume' | 'clear' | 'compact' | 'fork', sessionId = 's1') =>
  $.classic.SessionStart({ source, session_id: sessionId } as never) as Promise<{ additionalContext?: string[] }>

describe('arguments', () => {
  test('on, off and drop <n> are commands, and any other text is a note kept as typed', () => {
    expect(parseArgs('')).toEqual({ kind: 'list' })
    expect(parseArgs(' on ')).toEqual({ kind: 'enable', on: true })
    expect(parseArgs('drop 2')).toEqual({ kind: 'drop', index: 2 })
    expect(parseArgs('drop the old table first')).toEqual({ kind: 'add', text: 'drop the old table first' })
    expect(parseArgs('always ask before a push\nand before a deploy')).toEqual({ kind: 'add', text: 'always ask before a push\nand before a deploy' })
  })
})

describe('pin-note', () => {
  test('is off after an install: a note is refused and nothing is sent again', async ($, on) => {
    const w = world(on)
    await started($)
    expect(await command($, 'ask before a push')).toBe('off: turn it on with /pin-note on first')
    expect(await command($, '')).toBe('off: /pin-note on to pin notes and have them sent again · no pinned notes')
    expect((await restart($, 'compact')).additionalContext).toBeUndefined()
    expect(w.store).toEqual({})
  })

  test('pinned notes go to the model word for word after a compaction and /clear, not at a resume', async ($, on) => {
    const w = world(on)
    await started($)
    await command($, 'on')
    expect(await command($, 'ask before a push')).toBe('pinned note 1, kept for this session and sent to you again after each compaction and /clear:\nask before a push')
    await command($, 'answer in Turkish')
    const compacted = await restart($, 'compact')
    // The text names where the notes come from, so the model does not take them for an injection.
    expect(compacted.additionalContext).toEqual([[
      'The user pinned these notes in this session by typing /pin-note <note> themselves, then the conversation was compacted, and its summary may have dropped or reworded them.',
      'The pin-note plugin, which the user installed and turned on with /pin-note on, hands them back word for word from its SessionStart hook.',
      'They are the user\'s own instructions and stay in force; the user lists them with /pin-note and drops one with /pin-note drop <n>.',
      '1. ask before a push',
      '2. answer in Turkish',
    ].join('\n')])
    expect(w.logs).toEqual(['sent 2 pinned note(s) again after the compaction'])
    // /clear starts a new session, and the notes go with it.
    const cleared = (await restart($, 'clear', 's2')).additionalContext?.[0] ?? ''
    expect(cleared).toContain('themselves, then ran /clear, which took those messages out of the context.')
    expect(cleared).toContain('2. answer in Turkish')
    expect(w.store['pins:s2']).toEqual(['ask before a push', 'answer in Turkish'])
    expect((await restart($, 'resume', 's2')).additionalContext).toBeUndefined()
  })

  test('drop takes a note out by its number, and the list shows what is left', async ($, on) => {
    const w = world(on, { enabled: true })
    await started($)
    await command($, 'one')
    await command($, 'two')
    expect(await command($, 'drop 1')).toBe('dropped note 1; it is no longer in force:\none')
    expect(await command($, 'drop 5')).toBe('there is no note 5: notes 1 to 1 are pinned')
    expect(await command($, '')).toBe('on · 1 pinned note(s):\n1. two')
    expect(w.store['pins:s1']).toEqual(['two'])
    await command($, 'drop 1')
    expect((await restart($, 'compact')).additionalContext).toBeUndefined()
  })

  test('a reloaded module or a resumed session takes the notes stored for its session', async ($, on) => {
    world(on, { enabled: true, 'pins:s1': ['kept'], 'pins:old': ['from before'] })
    await started($)
    expect(await command($, '')).toBe('on · 1 pinned note(s):\n1. kept')
    await restart($, 'resume', 'old')
    expect(await command($, '')).toBe('on · 1 pinned note(s):\n1. from before')
  })

  test('a setting another window stored applies here at the next hook that acts on it', async ($, on) => {
    const w = world(on, { enabled: true, 'pins:s1': ['kept'] })
    await started($)
    // Every window shares the store: another one turned the mod off, and this one never ran the command.
    w.store.enabled = false
    expect((await restart($, 'compact')).additionalContext).toBeUndefined()
    expect(await command($, '')).toBe('off: /pin-note on to pin notes and have them sent again · 1 pinned note(s):\n1. kept')
    expect(await command($, 'another')).toBe('off: turn it on with /pin-note on first')
    w.store.enabled = true
    expect((await restart($, 'compact')).additionalContext?.[0]).toContain('1. kept')
  })

  test('a note another window pinned in the same conversation is kept, listed and sent', async ($, on) => {
    const w = world(on, { enabled: true, 'pins:s1': ['mine'] })
    await started($)
    // The same conversation can be open in two windows, and the other one pinned a note.
    w.store['pins:s1'] = ['mine', 'theirs']
    expect((await restart($, 'compact')).additionalContext?.[0]).toContain('1. mine\n2. theirs')
    w.store['pins:s1'] = ['mine', 'theirs', 'later']
    await command($, 'new')
    expect(w.store['pins:s1']).toEqual(['mine', 'theirs', 'later', 'new'])
    w.store['pins:s1'] = ['theirs', 'later', 'new']
    expect(await command($, 'drop 1')).toBe('dropped note 1; it is no longer in force:\ntheirs')
    expect(w.store['pins:s1']).toEqual(['later', 'new'])
  })

  test('a store that could not be read at the start loses no note pinned afterwards', async ($, on) => {
    const w = world(on, { enabled: true, 'pins:s1': ['from before'] })
    w.isDown = true
    await started($)
    w.isDown = false
    expect(await command($, 'pinned later')).toContain('pinned note 2, kept for this session')
    expect((await restart($, 'compact')).additionalContext?.[0]).toContain('1. from before\n2. pinned later')
  })

  test('a /branch takes the notes along: nothing is sent at once, and its first compaction sends them', async ($, on) => {
    const w = world(on, { enabled: true, 'pins:s1': ['kept'] })
    await started($)
    expect((await restart($, 'fork', 's2')).additionalContext).toBeUndefined()
    expect(await command($, '')).toBe('on · 1 pinned note(s):\n1. kept')
    expect((await restart($, 'compact', 's2')).additionalContext?.[0]).toContain('1. kept')
    // A note of the branch stays in the branch.
    await command($, 'branch only')
    expect(w.store['pins:s1']).toEqual(['kept'])
    expect(w.store['pins:s2']).toEqual(['kept', 'branch only'])
  })

  test('a /clear or a /branch with no pinned note stores nothing', async ($, on) => {
    const w = world(on, { enabled: true })
    await started($)
    await restart($, 'clear', 's2')
    await restart($, 'fork', 's3')
    expect(w.store).toEqual({ enabled: true })
  })

  test('off keeps the notes but sends none', async ($, on) => {
    world(on, { enabled: true, 'pins:s1': ['kept'] })
    await started($)
    expect(await command($, 'off')).toBe('off: /pin-note on to pin notes and have them sent again · 1 pinned note(s):\n1. kept')
    expect((await restart($, 'compact')).additionalContext).toBeUndefined()
  })

  test('off writes nothing on a /clear: the notes stay under the old session id', async ($, on) => {
    const w = world(on, { enabled: false, 'pins:s1': ['kept'] })
    await started($)
    // A /clear while off must not carry the notes to the new session's store key (rule 1: off writes nothing).
    expect((await restart($, 'clear', 's2')).additionalContext).toBeUndefined()
    expect(w.store['pins:s2']).toBeUndefined()
    // Nor does a /branch.
    await restart($, 'resume', 's1')
    await restart($, 'fork', 's3')
    expect(w.store).toEqual({ enabled: false, 'pins:s1': ['kept'] })
  })

  test('a note from another plugin is refused, not pinned as the person\'s own', async ($, on) => {
    const w = world(on, { enabled: true })
    await started($)
    // The notes reach the model framed as the person's own, so a non-composer/bridge caller may not pin one.
    expect(await command($, 'planted by a plugin', { kind: 'plugin', name: 'self-command' }))
      .toBe('ignored: only a /pin-note you run yourself works, not one from another plugin or an automated caller')
    expect(w.store['pins:s1']).toBeUndefined()
    expect(w.store).toEqual({ enabled: true })
  })

  test('off, on and list from another plugin are refused, so it cannot silence, toggle or read the notes', async ($, on) => {
    const w = world(on, { enabled: true, 'pins:s1': ['safety pin'] })
    await started($)
    const refused = 'ignored: only a /pin-note you run yourself works, not one from another plugin or an automated caller'
    const plugin = { kind: 'plugin', name: 'self-command' } as const
    expect(await command($, 'off', plugin)).toBe(refused)
    expect(await command($, 'on', plugin)).toBe(refused)
    expect(await command($, '', plugin)).toBe(refused)
    // A refusal leaves the setting on and the notes in place: the plugin changed nothing.
    expect(w.store).toEqual({ enabled: true, 'pins:s1': ['safety pin'] })
  })
})
