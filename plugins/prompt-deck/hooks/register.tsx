import type { EngineInterface, PromptOrigin, Register } from 'claude-code'
import { BAND_SIZE, asCounts, asPins, band, countsKey, fit, listText, normalize, normalizePin, pinsKey, projectName, record, removeAt, type Counts } from './deck'

const ENABLED_KEY = 'enabled'

const USAGE = 'expects nothing (the band), list, add <text>, remove <n>, clear, on or off'

const NOT_YOURS = 'this runs only from your own prompt, not from a plugin or an automation'

type Elements = ReturnType<EngineInterface['ui']['resolve']>

/**
 * The deck of this project as last read or written, so a band draw reads no store; the project's name
 * the person reads, and its root path, which keys the store, so two checkouts of one name keep two decks.
 */
type State = { counts: Counts; pins: string[]; enabled: boolean; project: string; root: string; rootReported: boolean }

/** The person's own prompts: typed at the terminal or sent from a phone. */
function isPersons(origin: PromptOrigin): boolean {
  return origin.kind === 'composer' || origin.kind === 'bridge'
}

/**
 * The root of the project the session started in: its git top level, else the directory it started in. A
 * reload runs the session start again at the shell's directory, which a Bash `cd` moved, so git is asked
 * from `$.session.root()`, never from `$.session.cwd()`.
 */
async function resolveRoot($: EngineInterface): Promise<{ root: string; failed: boolean }> {
  const start = await $.session.root()
  try {
    const r = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start, timeoutMs: 10_000 })
    // A non-zero exit is git saying there is no repository: the session's directory is the project.
    return r.exitCode === 0 && r.stdout.trim() !== '' ? { root: r.stdout.trim(), failed: false } : { root: start, failed: false }
  } catch {
    // git is missing or the command could not run: the root is a guess, so the caller reports it.
    return { root: start, failed: true }
  }
}

/**
 * Reads the deck and the on/off setting from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it. The band's draw reads the copy this keeps.
 */
async function loadDeck($: EngineInterface, state: State): Promise<void> {
  state.counts = asCounts(await $.store.get(countsKey(state.root)))
  state.pins = asPins(await $.store.get(pinsKey(state.root)))
  const enabled = (await $.store.get(ENABLED_KEY)) !== false
  const flipped = enabled !== state.enabled
  state.enabled = enabled
  // Another window flipped the setting: redraw so the open band appears or goes, even on a read command.
  if (flipped) $.ui.invalidate('ui.render')
}

async function saveCounts($: EngineInterface, state: State, counts: Counts): Promise<void> {
  await $.store.set(countsKey(state.root), counts)
  state.counts = counts
  $.ui.invalidate('ui.render')
}

async function savePins($: EngineInterface, state: State, pins: string[]): Promise<void> {
  await $.store.set(pinsKey(state.root), pins)
  state.pins = pins
  $.ui.invalidate('ui.render')
}

/** `/prompt-deck add <text>`: pins a prompt of the person's own, drawn before the counted ones. */
async function addCommand($: EngineInterface, state: State, text: string): Promise<string> {
  const pin = normalizePin(text)
  if (pin === undefined) return 'add expects one line of text without control characters that does not start with /'
  if (state.pins.includes(pin)) return 'that prompt is already pinned'
  if (state.pins.length >= BAND_SIZE) return `the band holds ${BAND_SIZE} prompts and all of them are pinned; remove one first`
  await savePins($, state, [...state.pins, pin])
  return `pinned at ${state.pins.length} of ${BAND_SIZE}`
}

/** Counts one use, from the stored counts, so another session of the same project is kept. */
async function countUse($: EngineInterface, state: State, text: string): Promise<void> {
  const stored = asCounts(await $.store.get(countsKey(state.root)))
  await saveCounts($, state, record(stored, text, await $.clock.now()))
}

/** What the press is, in words for the engine, so the turn it starts counts as the person's own. */
const CONSENT = 'The person pressed this prompt in the band above the prompt box'

/**
 * Sends a pressed prompt as the person's own words (`asUser`), so the model reads the text alone, without
 * the `The prompt-deck plugin sent a message:` frame. The engine takes the consent only from a call made
 * inside the press, never from a timer. The call waits for the session to be idle and outlives the press,
 * so the press does not await it. A dropped or failed submit is logged.
 */
function sendPrompt($: EngineInterface, text: string): void {
  $.prompt.submit({ text, asUser: true, consent: CONSENT }).then(
    res => {
      if (res.drop !== undefined) $.ui.log(`the prompt was dropped: ${res.drop}`)
    },
    (err: unknown) => $.ui.log(`the prompt was not sent: ${String(err)}`),
  )
}

/**
 * Sends a pressed prompt and counts the press here, because the engine passes the plugin's own prompt
 * through every hook but this plugin's. A mod turned off in another window since the band was drawn
 * counts nothing, and the band goes.
 */
async function sendPressed($: EngineInterface, state: State, text: string): Promise<void> {
  sendPrompt($, text)
  try {
    await loadDeck($, state)
    if (state.enabled) await countUse($, state, text)
    else $.ui.invalidate('ui.render')
  } catch (err) {
    // Counting is secondary: a failed count is reported, and the pressed prompt has gone out.
    $.ui.log(`the press was not counted: ${String(err)}`)
  }
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  await $.store.set(ENABLED_KEY, on)
  state.enabled = on
  $.ui.invalidate('ui.render')
  return on ? 'on: prompts are counted and the band shows the top 5' : 'off: nothing is counted or drawn; the counts stay'
}

async function removeCommand($: EngineInterface, state: State, arg: string): Promise<string> {
  const rest = removeAt(state.counts, state.pins, Number(arg))
  if (!/^\d+$/.test(arg) || rest === undefined) return `no prompt at ${arg || '?'}; /prompt-deck list names the numbers`
  if (rest.pins.length !== state.pins.length) await savePins($, state, rest.pins)
  await saveCounts($, state, rest.counts)
  return `removed "${rest.text}"; ${rest.pins.length + Object.keys(rest.counts).length} prompt(s) left`
}

async function clearCommand($: EngineInterface, state: State): Promise<string> {
  await savePins($, state, [])
  await saveCounts($, state, {})
  return 'cleared: no prompt is pinned or counted'
}

/** The `/prompt-deck` and `/prompt-deck list` answer: the setting, the project and every prompt of it. */
function statusText(state: State): string {
  return `${state.enabled ? 'on' : 'off'} · project ${state.project}\n${listText(state.counts, state.pins)}`
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  await loadDeck($, state)
  const trimmed = args.trim()
  const [word = '', ...rest] = trimmed.split(/\s+/)
  if (word === 'add') return addCommand($, state, trimmed.slice(word.length))
  if (word === 'remove') return removeCommand($, state, rest.join(' '))
  // The rest take no words: `clear 3` is a person who wants one prompt gone, not all of them.
  if (trimmed === 'clear') return clearCommand($, state)
  if (trimmed === 'on' || trimmed === 'off') return setEnabled($, state, trimmed === 'on')
  return trimmed === '' || trimmed === 'list' ? statusText(state) : USAGE
}

/** The band's row; it wraps, because on a narrow screen a button past the edge is not drawn and its key still sends. */
function bandTree(els: Elements, prompts: readonly string[], columns: number, onPick: (text: string) => Promise<void>) {
  const { Box, Button } = els
  return (
    <Box flexDirection="row" flexWrap="wrap" columnGap={2} marginTop={1}>
      {prompts.map((text, i) => (
        <Button key={`deck:${i + 1}`} plain dimColor hotkey={String(i + 1)} label={fit(text, prompts.length, columns)} onPress={() => onPick(text)} />
      ))}
    </Box>
  )
}

export const register: Register = on => {
  const state: State = { counts: {}, pins: [], enabled: true, project: '', root: '', rootReported: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'prompt-deck', description: 'Prompts you send often in this project, on the keys 1-5: list, add <text>, remove <n>, clear, on, off (prompt-deck)', argumentHint: '[list | add <text> | remove <n> | clear | on | off]' })
    const resolved = await resolveRoot($)
    state.root = resolved.root
    state.project = projectName(state.root)
    await loadDeck($, state)
    // A root git could not find is a guess; report it once while on (rule 1), not again on a reload.
    if (!resolved.failed) state.rootReported = false
    else if (state.enabled && !state.rootReported) {
      $.ui.log(`could not find the project root; using the session directory ${state.project}`)
      state.rootReported = true
    }
    $.ui.invalidate('ui.render')
    return r
  })

  // The engine prints the plugin name in front of command text, so the texts do not repeat it. The
  // command runs only from the person's own hand, so a plugin or an automation cannot pin, toggle or read.
  on('command.run', { command: 'prompt-deck' }, async ($, e) => (
    isPersons(e.origin) ? { text: await runCommand($, state, String(e.args ?? '')) } : { text: NOT_YOURS }
  ))

  // Each prompt of the person reads the deck first, so the band after this turn draws what the store holds.
  on('prompt.submit', async ($, e, next) => {
    if (!isPersons(e.origin)) return next(e)
    await loadDeck($, state)
    // A press sends the text alone, so a prompt that carried an image or a file is no one-press prompt.
    const text = e.attachments === undefined ? normalize(e.text) : undefined
    if (state.enabled && text !== undefined) await countUse($, state, text)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const prompts = state.enabled ? band(state.counts, state.pins) : []
    const p = e.props
    if (prompts.length === 0 || p.hasSurvey || p.isWorking || p.view.agentId !== undefined) return next(e)
    return bandTree($.ui.resolve(e), prompts, p.bodyColumns, text => sendPressed($, state, text))
  })
}
