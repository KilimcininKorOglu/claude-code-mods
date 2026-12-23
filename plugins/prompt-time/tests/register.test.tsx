import { describe, expect, mock, test, tier, type Engine } from 'claude-code/testing'
import type { On, PromptSubmitInput, RenderPropsOf, SessionAppendInput } from 'claude-code'

tier('user')

// Noon in the machine's own time zone, so the minutes a test adds stay in the same day.
const START = new Date(2026, 8, 18, 12, 0).getTime()
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MIB = 1024 * 1024

const prompt = (text: string): PromptSubmitInput => ({ text, wait: false, origin: { kind: 'composer' } })

const message = (text: string): RenderPropsOf['UserMessage'] => ({ text, origin: { kind: 'composer' }, isExpanded: false })

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** The label of a message of the same day, in the machine's time zone. */
function label(at: number): string {
  return `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}`
}

/** The label of a message of an earlier day. */
function dated(at: number): string {
  const d = new Date(at)
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${label(at)}`
}

const LABEL = label(START)

interface World {
  /** The transcript file. */
  file: string
  /** What `$.fs.stat` says of the file. */
  size: number
  /** Whether `$.fs.read` fails. */
  isBroken?: boolean
  drop?: string
  reads: { offset: number; length: number }[]
  logs: string[]
}

const PATH = '/Users/u/.claude/projects/p/s1.jsonl'

/** What the engine answers for a ranged read; a file of ASCII text has one byte per character. */
function readOf(w: World, { offset = 0, length = w.file.length }: { offset?: number; length?: number }): string {
  if (w.isBroken || length > 4 * MIB) throw new Error('refused')
  w.reads.push({ offset, length })
  return w.file.slice(offset, offset + length)
}

// Beneath the plugins, the engine takes a prompt (or drops it), stores a row
// and draws a message as its text alone.
function world(on: On, opts: Partial<World> = {}) {
  const file = opts.file ?? ''
  const w: World = { file, size: file.length, reads: [], logs: [], ...opts }
  const clock = mock.clock(on, { now: START })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: PATH } }) as never)
  on('classic.SessionStart', () => ({}))
  on('fs.exists', () => ({ value: w.size > 0 }))
  on('fs.stat', () => ({ value: { kind: 'file', size: w.size, mtimeMs: START, isLink: false } }) as never)
  on('fs.read', (_, e) => ({ value: readOf(w, e as { offset?: number; length?: number }) }))
  on('ui.log', (_, e) => {
    if (e.to !== 'debug') w.logs.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => (w.drop === undefined ? { text: e.text } : { drop: w.drop }))
  on('session.append', (_, e, next) => next(e))
  on('ui.render', { component: 'UserMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })
  return { w, clock }
}

function draw($: Engine, id: string, text: string) {
  return $.ui.mount({ plugin: 'prompt-time', surface: 'terminal', component: 'UserMessage', requestId: id, props: message(text) })
}

function reply($: Engine, id: string, text: string) {
  return $.ui.mount({ plugin: 'prompt-time', surface: 'terminal', component: 'AssistantMessage', requestId: id, props: { text, isFirstOfReply: true } })
}

/** The engine keeps a row of the conversation. */
function store($: Engine, door: SessionAppendInput['door'], uuid: string, text: string) {
  return $.session.append({ door, uuid, origin: { kind: 'composer' }, message: { type: 'user', role: 'user', content: [{ type: 'text', text }] } })
}

/** The time under a drawn message; undefined when it has none. */
async function timeUnder(ui: Awaited<ReturnType<typeof draw | typeof reply>>): Promise<string | undefined> {
  const found = await ui.find({ type: 'Text', text: /^(?:\d\d\.\d\d\.\d{4} )?\d\d:\d\d$/ })
  return found?.text
}

const row = (type: string, uuid: string, at: number, more: object = {}): string => JSON.stringify({ type, uuid, timestamp: new Date(at).toISOString(), ...more })

const start = ($: Engine, source: string) => $.classic.SessionStart({ source, session_id: 's1', transcript_path: PATH, cwd: '/Users/u/p' } as never)

describe('prompt-time', () => {
  test('draws the send time under a message just submitted', async ($, on) => {
    world(on)
    await $.prompt.submit(prompt('hello'))
    const ui = await draw($, 'm1', 'hello')
    expect(await ui.find({ type: 'Text', text: 'hello' })).toBeDefined()
    expect(await timeUnder(ui)).toBe(LABEL)
  })

  test('leaves a message whose time it does not know as the engine drew it', async ($, on) => {
    world(on)
    const ui = await draw($, 'm1', 'old')
    expect(await ui.drawn()).toMatchObject({ type: 'Text' })
  })

  test('a message drawn before the prompt does not take its time', async ($, on) => {
    world(on)
    const old = await draw($, 'm1', 'old')
    await $.prompt.submit(prompt('new'))
    await old.redraw()
    expect(await timeUnder(old)).toBe(undefined)
    expect(await timeUnder(await draw($, 'm2', 'new'))).toBe(LABEL)
  })

  test('a dropped prompt leaves no time for the next new row', async ($, on) => {
    world(on, { drop: 'refused beneath' })
    const r = await $.prompt.submit(prompt('refused'))
    expect(r.drop).toBe('refused beneath')
    expect(await timeUnder(await draw($, 'm1', 'refused'))).toBe(undefined)
  })

  test('a prompt drawn under two ids shows the time under both', async ($, on) => {
    world(on)
    await $.prompt.submit(prompt('hello '))
    expect(await timeUnder(await draw($, 'placeholder', 'hello'))).toBe(LABEL)
    expect(await timeUnder(await draw($, 'm1', 'hello'))).toBe(LABEL)
  })

  test('a new row with another text does not take the prompt\'s time', async ($, on) => {
    world(on)
    await $.prompt.submit(prompt('hello'))
    expect(await timeUnder(await draw($, 'n1', 'a background task finished'))).toBe(undefined)
  })

  test('the row of a prompt that enters shows its own time, not the time of the one before', async ($, on) => {
    const { clock } = world(on)
    await $.prompt.submit(prompt('first'))
    const first = await draw($, 'placeholder', 'first')
    await store($, 'prompt', 'u1', 'first')
    await first.unmount()
    await clock.advance(5 * MINUTE)
    await $.prompt.submit(prompt('second'))
    expect(await timeUnder(await draw($, 'placeholder', 'second'))).toBe(label(START + 5 * MINUTE))
  })

  test('two prompts queued one after the other keep the time each was sent, also after a late delivery', async ($, on) => {
    const { clock } = world(on)
    await $.prompt.submit(prompt('one'))
    await clock.advance(2 * MINUTE)
    await $.prompt.submit(prompt('two'))
    await clock.advance(10 * MINUTE)
    await store($, 'delivery', 'q1', 'one')
    await store($, 'delivery', 'q2', 'two')
    expect(await timeUnder(await draw($, 'q1', 'one'))).toBe(LABEL)
    expect(await timeUnder(await draw($, 'q2', 'two'))).toBe(label(START + 2 * MINUTE))
  })

  test('a message keeps its time when the same text is sent again', async ($, on) => {
    const { clock } = world(on)
    await $.prompt.submit(prompt('go on'))
    await store($, 'prompt', 'u1', 'go on')
    const first = await draw($, 'u1', 'go on')
    await clock.advance(5 * MINUTE)
    await $.prompt.submit(prompt('go on'))
    await store($, 'prompt', 'u2', 'go on')
    await first.redraw()
    expect(await timeUnder(first)).toBe(LABEL)
    expect(await timeUnder(await draw($, 'u2', 'go on'))).toBe(label(START + 5 * MINUTE))
  })

  test('a notification, whose text no prompt had, shows when it came', async ($, on) => {
    world(on)
    await store($, 'delivery', 'n1', '<task-notification>raw</task-notification>')
    expect(await timeUnder(await draw($, 'n1', 'a background task finished'))).toBe(LABEL)
  })

  test('a reply block shows when it was written, however late it is first drawn', async ($, on) => {
    const { clock } = world(on)
    await store($, 'response', 'a1', 'Hi.')
    await clock.advance(5 * MINUTE)
    const ui = await reply($, 'a1', 'Hi.')
    expect(await ui.find({ type: 'Text', text: 'Hi.' })).toBeDefined()
    expect(await timeUnder(ui)).toBe(LABEL)
  })

  test('a reply block of unknown time first drawn while a turn runs does not take the time of that turn', async ($, on) => {
    world(on)
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    await $.turn.start({ text: 'hello', turnId: 't1' })
    expect(await timeUnder(await reply($, 'a0', 'old reply'))).toBe(undefined)
  })

  test('yesterday\'s rows show their date once the day changed', async ($, on) => {
    const { clock } = world(on)
    await $.prompt.submit(prompt('hello'))
    await store($, 'prompt', 'u1', 'hello')
    const ui = await draw($, 'u1', 'hello')
    expect(await timeUnder(ui)).toBe(LABEL)
    await clock.advance(DAY)
    await store($, 'response', 'a1', 'still working')
    expect(await timeUnder(ui)).toBe(dated(START))
  })
})

describe('the transcript', () => {
  test('a resumed session shows the times of its old messages, queued ones too', async ($, on) => {
    const at = START - 30 * MINUTE
    const queued = { attachment: { type: 'queued_command', prompt: 'and this' } }
    const { clock } = world(on, { file: `${row('user', 'u1', at)}\n${row('attachment', 'q1', at + MINUTE, queued)}\n${row('assistant', 'a1', at + 2 * MINUTE)}\n` })
    await start($, 'resume')
    await clock.settle()
    expect(await timeUnder(await draw($, 'u1', 'do it'))).toBe(label(at))
    expect(await timeUnder(await draw($, 'q1', 'and this'))).toBe(label(at + MINUTE))
    expect(await timeUnder(await reply($, 'a1', 'done'))).toBe(label(at + 2 * MINUTE))
  })

  test('a transcript over the read limit is read in pieces, also a row that two pieces share', async ($, on) => {
    const at = START - 30 * MINUTE
    // The middle row lies across the 4 MiB line that is counted from the end.
    const end = `${row('user', 'u3', at + 2 * MINUTE, { message: 'x'.repeat(4 * MIB - 1000) })}\n`
    const file = `${row('user', 'u1', at, { message: 'x'.repeat(MIB) })}\n${row('assistant', 'a2', at + MINUTE, { message: 'x'.repeat(3000) })}\n${end}`
    const { w, clock } = world(on, { file })
    await start($, 'resume')
    await clock.settle()
    expect(await timeUnder(await draw($, 'u1', 'one'))).toBe(label(at))
    expect(await timeUnder(await reply($, 'a2', 'two'))).toBe(label(at + MINUTE))
    expect(await timeUnder(await draw($, 'u3', 'three'))).toBe(label(at + 2 * MINUTE))
    expect(w.reads.length).toBe(2)
    expect(w.logs).toEqual([])
  })

  test('the read ends at the oldest message a compaction kept', async ($, on) => {
    const at = START - 30 * MINUTE
    const boundary = row('system', 'b1', at + 2 * MINUTE, { subtype: 'compact_boundary', compactMetadata: { preservedSegment: { headUuid: 'kept' } } })
    const file = `${row('user', 'gone', at, { message: 'x'.repeat(9 * MIB) })}\n${row('assistant', 'kept', at + MINUTE)}\n${boundary}\n${row('user', 'u9', at + 3 * MINUTE)}\n`
    const { w, clock } = world(on, { file })
    await start($, 'resume')
    await clock.settle()
    expect(await timeUnder(await reply($, 'kept', 'kept reply'))).toBe(label(at + MINUTE))
    expect(await timeUnder(await draw($, 'u9', 'after'))).toBe(label(at + 3 * MINUTE))
    expect(w.reads.length).toBe(1)
  })

  test('no more than the last 64 MiB are read', async ($, on) => {
    const { w, clock } = world(on, { file: '', size: 200 * MIB })
    await start($, 'resume')
    await clock.settle()
    expect(w.reads.length).toBe(16)
    expect(Math.min(...w.reads.map(r => r.offset))).toBe(136 * MIB)
  })

  test('a hooks reload, which raises session.start alone, takes the times from the transcript', async ($, on) => {
    const at = START - 30 * MINUTE
    const { clock } = world(on, { file: `${row('user', 'u1', at)}\n` })
    const ui = await draw($, 'u1', 'do it')
    await $.session.start({ cwd: '/Users/u/p', surface: 'terminal', isInteractive: true })
    await clock.settle()
    expect(await timeUnder(ui)).toBe(label(at))
  })

  test('a forked session, whose file comes with the first message, shows the old times from the first reply on', async ($, on) => {
    const at = START - 30 * MINUTE
    const { w, clock } = world(on)
    await start($, 'fork')
    await clock.settle()
    const ui = await draw($, 'u1', 'do it')
    expect(await timeUnder(ui)).toBe(undefined)
    w.file = `${row('user', 'u1', at)}\n${row('user', 'u2', START)}\n`
    w.size = w.file.length
    await store($, 'response', 'a2', 'done')
    await clock.settle()
    expect(await timeUnder(ui)).toBe(label(at))
    await store($, 'response', 'a3', 'and more')
    await clock.settle()
    expect(w.reads.length).toBe(1)
  })

  test('a transcript that cannot be read is reported once the new transcript is on the screen', async ($, on) => {
    const { w, clock } = world(on, { file: 'x', isBroken: true })
    await start($, 'resume')
    await clock.settle()
    expect(w.logs).toEqual([])
    await clock.advance(1000)
    expect(w.logs.length).toBe(1)
    expect(w.logs[0]).toMatch(/^earlier messages have no time, the transcript was not read: /)
  })
})
