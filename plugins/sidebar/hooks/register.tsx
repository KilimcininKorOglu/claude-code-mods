import type {} from '../types/index'
import type { EngineInterface, Register } from 'claude-code'
import type { Sidebar, SidebarSection } from '../types/index.d'
import { buttonPrefix, clean, clearLineOf, cut, drawn, snapshotText, SNAPSHOT_COLUMNS, dropConsumers, dropTurn, offConsumers, appendLog, isLiveInLog, isLogOf, logFileAt, logLineOf, ordered, plainLine, projectOf, pushed, readLive, readLog, readSection, scrolledTo, shared, sectionId, tailText, type Board, type Drawn, type Kept, type LiveCache, type Row, EMPTY_TEXT, LOG_RESTORE, MAX_BOARD_LINES, RESTORE_DAYS, TURN_WAIT_MS } from './board'

type Elements = ReturnType<EngineInterface['ui']['resolve']>

const PANE_ID = 'sidebar'

const PANE_TITLE = 'Sidebar'

const OPEN_KEY = 'open'

/** The terminal width from which the engine seats a pane beside the transcript. */
const DOCK_COLUMNS = 110

const USAGE = 'expects nothing (open or close), on, off, status, log or snapshot'

/** The tool the model reads the pane through, listed while the sidebar is on. */
const READ_TOOL = 'read'

const READ_DESCRIPTION = [
  "Read the sidebar pane beside the transcript as plain text: the session's state, the mods' open findings and their stream of entries.",
  'Call it when the person refers to what the sidebar shows, instead of asking them to paste it.',
].join(' ')

const READ_SCHEMA = { type: 'object', properties: {} }

/** Where the logs of every project live, under the person's own Claude directory, named after the mod. */
const LOG_DIR = '.claude/sidebar'

/**
 * The answer of the last button pressed: the command, and its first line of text, or the error of a
 * command that did not run.
 */
type Answer = { command: string; text: string; failed: boolean }

/**
 * The standing sections other mods wrote, the stream under them (newest first), how many of its newest
 * entries the person scrolled past, the number that keeps each stream entry's id its own, whether the
 * pane takes sections, the last button's answer, and the log: the
 * directory of every project's logs and this project's name, read once at the session's start. The
 * file is picked by the day of each write, so a session that runs past midnight writes the new day's
 * file, and its lines are not held here: every write reads the file again, because another session
 * writes it too.
 */
export type State = {
  board: Board
  stream: Kept[]
  skip: number
  written: number
  open: boolean
  /** Whether this session wants the pane; one wanted and not `open` waits, undrawn, for a wider terminal. */
  wanted: boolean
  /** The plugins that had a command in this session. */
  known: Set<string>
  /** Whether the read tool is declared; a tool once declared stays. */
  hasTool: boolean
  /** Whether the engine was asked for the fullscreen layout. */
  asked: boolean
  /** The ids written since the pane was last drawn. */
  undrawn: Set<string>
  message?: Answer
  /** The side steps whose failure was already told in this session. */
  told: Set<string>
  /** The stored choice as this session last read or wrote it. */
  choice: boolean
  dir: string
  /** The directory the session started in: its name names the log file, and each line carries it. */
  root: string
  project: string
}

export function emptyState(): State {
  return { board: new Map(), stream: [], skip: 0, written: 0, open: false, wanted: false, known: new Set(), hasTool: false, asked: false, undrawn: new Set(), told: new Set(), choice: false, dir: '', root: '', project: '' }
}

/** Takes down every section and stream entry, because a closed sidebar keeps nothing. */
function forget(state: State): void {
  state.board.clear()
  state.stream = []
  state.skip = 0
  state.message = undefined
  state.undrawn.clear()
}

/** Drops what stays for a turn, the last button's answer among it; answers whether the pane changed. */
export function endTurn(state: State): boolean {
  const had = state.message !== undefined
  state.message = undefined
  return dropTurn(state.board) || had
}

/**
 * Moves the stream's own window by `by` entries, for the wheel and the scroll keys; the standing
 * sections never move. The answer carries no `next`, so the engine's window stays where it is: the
 * pane draws only as many rows as the body shows.
 */
function scrollStream($: EngineInterface, state: State, by: number): Record<string, never> {
  const skip = scrolledTo(state.skip, by, state.stream.length)
  if (skip !== state.skip) {
    state.skip = skip
    $.ui.invalidate('ui.render')
  }
  return {}
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The line that tells a failed side step, or undefined when this session already told that step. */
function failureLine(state: State, what: string, err: unknown): string | undefined {
  if (state.told.has(what)) return undefined
  state.told.add(what)
  return `${what}: ${errorText(err)}`
}

/** Tells a failed side step once a session; the pane goes on without it. */
function report($: EngineInterface, state: State, what: string, err: unknown): void {
  const line = failureLine(state, what, err)
  if (line !== undefined) $.ui.log(line)
}

/** The first line of a button's command, or why it did not run. */
async function answerOf($: EngineInterface, command: string, args: string | undefined): Promise<Answer> {
  try {
    const r = await $.command.run({ command, ...(args === undefined ? {} : { args }) })
    return { command, text: (r.text ?? '').trim().split('\n')[0] || 'ran', failed: false }
  } catch (err) {
    return { command, text: errorText(err), failed: true }
  }
}

/** Runs the slash command a button names, as the person would. A pane closed meanwhile keeps no answer. */
export async function pressButton($: EngineInterface, state: State, command: string, args: string | undefined): Promise<void> {
  const answer = await answerOf($, command, args)
  if (!state.open) return
  state.message = answer
  $.ui.invalidate('ui.render')
}

async function openPane($: EngineInterface, state: State): Promise<void> {
  if (!state.open) await takeSections($, state)
  await showPane($, state)
}

/**
 * Takes sections from now on, starting with what this project's log last held, because a closed
 * sidebar keeps nothing; a waiting one kept its own. The log is read first, so an entry written meanwhile is
 * not read back beside itself.
 */
async function takeSections($: EngineInterface, state: State): Promise<void> {
  try {
    if (!state.wanted) await restoreLog($, state)
  } catch (err) {
    report($, state, 'the log was not read back', err)
  }
  state.open = true
}

/**
 * Runs the engine's `/tui fullscreen`, because only the fullscreen layout seats panes beside the
 * transcript and the pane is a sidebar or nothing. The engine starts the session again in that layout, or
 * says in the transcript why it cannot; it is asked once, and again when the person asks for the pane.
 */
async function switchToFullscreen($: EngineInterface, state: State): Promise<void> {
  if (state.asked) return
  state.asked = true
  try {
    await $.command.run({ command: 'tui', args: 'fullscreen' })
  } catch (err) {
    // The pane's own stand-down holds the rule without the switch.
    $.ui.log(`fullscreen switch failed: ${errorText(err)}`)
  }
}

/** Whether the person's settings start every session in the fullscreen layout, so nothing is left to switch. */
async function startsFullscreen($: EngineInterface): Promise<boolean> {
  return (await $.settings.read()).tui === 'fullscreen'
}

/**
 * Opens the pane. One that does not open takes nothing, so every mod goes back to its own line, and neither
 * does one the terminal has no room for: the engine keeps that one waiting and draws it once there is.
 */
async function showPane($: EngineInterface, state: State): Promise<void> {
  state.wanted = true
  try {
    const opened = await $.ui.open({ id: PANE_ID, title: PANE_TITLE })
    if (!opened.isPlaced) for (const line of leaveScreen(state)) $.ui.log(line)
  } catch (err) {
    dismiss(state)
    throw err
  }
}

/** This session wants the pane no more. */
function dismiss(state: State): void {
  state.wanted = false
  state.open = false
  forget(state)
}

/**
 * Takes no more sections, and answers the transcript lines of what no drawing of the pane has shown yet: its
 * mod was told the line is on the screen.
 */
export function leaveScreen(state: State): string[] {
  state.open = false
  const unseen = [...ordered(state.board), ...state.stream].filter(one => state.undrawn.has(one.id))
  state.undrawn.clear()
  return unseen.map(plainLine)
}

/**
 * Takes the pane off a terminal that seats it above the prompt. The mods keep their own lines from this
 * moment on; the calls run on a timer, because a redraw cuts the render's own dispatch.
 */
export function standDown($: EngineInterface, state: State, isFullscreen: boolean): void {
  if (!state.open) return
  const unseen = leaveScreen(state)
  $.clock.after(0, () => {
    for (const line of unseen) $.ui.log(line)
    void unseat($, state, isFullscreen)
  })
}

/**
 * Closes the pane that stood above the prompt. In the fullscreen layout the terminal is only too narrow, so
 * the pane opens again unasked: the engine keeps it undrawn until the terminal is wide enough. On the main
 * screen no width seats it, so the session is asked to switch.
 */
async function unseat($: EngineInterface, state: State, isFullscreen: boolean): Promise<void> {
  try {
    await $.ui.close({ id: PANE_ID })
    if (!state.wanted) return
    if (isFullscreen) return await showPane($, state)
    dismiss(state)
    await switchToFullscreen($, state)
  } catch (err) {
    report($, state, 'the pane did not leave the prompt', err)
  }
}

/** The pane is drawn beside the transcript now, so what it holds is seen and it takes sections (again). */
function takeScreen(state: State): void {
  if (state.wanted) state.open = true
  state.undrawn.clear()
}

async function closePane($: EngineInterface, state: State): Promise<void> {
  dismiss(state)
  if ((await $.ui.panes()).some(p => p.id === PANE_ID)) await $.ui.close({ id: PANE_ID })
}

/** What the terminal shows the person who ran the command. */
type Screen = { isFullscreen: boolean; columns: number }

/** Where the pane the person asked for stands now, or what it waits for. */
function openedText(screen: Screen): string {
  if (!screen.isFullscreen) return 'on: the sidebar opens beside the transcript once the session is in the fullscreen layout'
  if (screen.columns < DOCK_COLUMNS) return `on: the sidebar opens once the terminal is ${DOCK_COLUMNS} columns wide`
  return 'on: the sidebar is open and every mod may write into it'
}

async function readChoice($: EngineInterface): Promise<boolean> {
  return (await $.store.get(OPEN_KEY)) === true
}

/**
 * Opens or closes the pane when another window changed the stored choice. A pane the person closed by its
 * own mark stays closed, because that left the choice as it was. The switch of the layout starts the session
 * again, so it is left to a window where the person asked for the pane.
 */
async function followChoice($: EngineInterface, state: State): Promise<void> {
  const choice = await readChoice($)
  if (choice === state.choice) return
  state.choice = choice
  state.asked = true
  if (choice) await openPane($, state)
  else await closePane($, state)
}

/** Turns the sidebar on or off and keeps the choice for the next session. */
async function setOpen($: EngineInterface, state: State, open: boolean, screen: Screen): Promise<string> {
  await $.store.set(OPEN_KEY, open)
  state.choice = open
  if (open) {
    // The first drawing of the pane tells where it was seated; on the main screen it asks for the switch,
    // from a timer, because a command.run from inside a command.run hook does not reach the engine.
    state.asked = false
    await openPane($, state)
    return openedText(screen)
  }
  await closePane($, state)
  return 'off: the sidebar is closed and each mod shows its own lines again'
}

/**
 * Where this project's logs live, and the project's name, taken from the directory the session started in: a reload
 * after a Bash `cd` starts the session in the shell's directory, which the start directory does not follow.
 */
async function openLog($: EngineInterface, state: State): Promise<void> {
  const home = (await $.env.get('HOME')) ?? ''
  if (home === '') return
  state.dir = `${home}/${LOG_DIR}`
  state.root = await $.session.root()
  state.project = projectOf(state.root)
}

/** A log file's text, empty when nothing was written that day. */
async function readLogFile($: EngineInterface, path: string): Promise<string> {
  return (await $.fs.exists(path)) ? String(await $.fs.read(path)) : ''
}

/** This project's log files, newest day first. */
async function logFiles($: EngineInterface, state: State): Promise<string[]> {
  if (!(await $.fs.exists(state.dir))) return []
  const names = (await $.fs.list(state.dir)).filter(e => e.kind === 'file' && isLogOf(state.project, e.name)).map(e => e.name)
  return names.sort().reverse()
}

/**
 * Takes entries of this project's newest logs back into the stream, shared between the mods that wrote them,
 * oldest first, each with the day and time it was first written. An entry a later clear took down stays out, even when the clear sits in
 * a newer day's file. A restored entry is never written to the log again, because it is put into the
 * stream directly rather than through `$.sidebar.set`.
 */
async function restoreLog($: EngineInterface, state: State): Promise<void> {
  if (state.dir === '') return
  const texts: string[] = []
  for (const name of (await logFiles($, state)).slice(0, RESTORE_DAYS)) texts.unshift(await readLogFile($, `${state.dir}/${name}`))
  const found = shared(readLive(texts.join('\n'), state.root), LOG_RESTORE)
  for (const one of found) {
    const kept = readSection(one.section)
    if (typeof kept === 'string') continue
    state.stream = pushed(state.stream, { ...kept, id: `${kept.id}#${++state.written}`, at: one.at })
  }
  if (found.length > 0) $.ui.invalidate('ui.render')
}

/**
 * Drops the standing sections of the plugins turned off or uninstalled since they wrote them. `/reload-plugins` keeps
 * this module and its board when the module did not change, and a plugin that is no longer loaded never
 * clears its own section. The stream keeps their entries as history.
 */
async function dropOff($: EngineInterface, state: State): Promise<void> {
  if (state.board.size === 0) return
  const { enabledPlugins } = await $.settings.read()
  const plugins = (await $.command.list()).flatMap(c => (c.plugin === undefined ? [] : [c.plugin]))
  if (dropConsumers(state.board, offConsumers(state.board, enabledPlugins, plugins, state.known))) $.ui.invalidate('ui.render')
}

/**
 * Declares the read tool once the sidebar is on: at the session's start, or at the next turn's start for one
 * turned on later, so the tool list the prompt cache holds changes at most once.
 */
async function declareTool($: EngineInterface, state: State): Promise<void> {
  if (state.hasTool || !state.wanted) return
  await $.tool.register({ name: READ_TOOL, description: READ_DESCRIPTION, inputSchema: READ_SCHEMA })
  state.hasTool = true
}

/** What the pane holds now, as plain text; a closed sidebar holds nothing. */
function snapshotOf(state: State): string {
  if (!state.open && state.wanted) return 'the terminal is too narrow for the sidebar, so nothing is on it now'
  if (!state.open) return 'the sidebar is closed, so it holds nothing; /sidebar on opens it'
  return snapshotText(drawn(state.board, state.stream, SNAPSHOT_COLUMNS, MAX_BOARD_LINES))
}

/** The newest entries of this project's log of today, or why there is no log. */
async function logText($: EngineInterface, state: State): Promise<string> {
  const file = logFileAt(state.dir, state.project, await $.clock.now())
  if (file === '') return 'no log file: HOME was not read'
  try {
    return tailText(file, readLog(await readLogFile($, file), state.root))
  } catch (err) {
    return `${file} was not read: ${errorText(err)}`
  }
}

/** Whether the pane is up, and what it holds. */
function statusText(state: State): string {
  if (state.open) return `on, ${state.board.size} section(s), ${state.stream.length} in the stream`
  return state.wanted ? 'on, but the terminal is too narrow for it, so each mod shows its own lines until it is wider' : 'off'
}

async function runCommand($: EngineInterface, state: State, args: string, screen: Screen): Promise<string> {
  const word = args.trim()
  if (word === 'on' || word === 'off') return setOpen($, state, word === 'on', screen)
  if (word === 'log') return logText($, state)
  if (word === 'snapshot') return snapshotOf(state)
  if (word === 'status') return statusText(state)
  return word === '' ? setOpen($, state, !state.wanted, screen) : USAGE
}

/**
 * The `$.sidebar` noun: what every other mod calls. A closed sidebar keeps nothing. `redraw` is the
 * engine call the `engine.create` hook closes over, because the validator refuses that engine as an
 * argument.
 */
export function createSidebar(redraw: () => void, now: () => Promise<number>, write: (line: string) => Promise<void>, state: State, isLive: (id: string) => Promise<boolean>): Sidebar {
  let last: Promise<unknown> = Promise.resolve()
  /** Writes one line after the ones before it: each write reads the file first, so two at once keep one line. */
  const log = (line: string): Promise<void> => {
    const mine = last.then(() => write(line))
    // The failure reaches this write's own caller; the next write starts all the same.
    last = mine.catch(() => undefined)
    return mine
  }
  return {
    set: async (section: SidebarSection) => {
      if (!state.open) {
        // A waiting pane still holds its sections; the one this write would replace is out of date now.
        if (section.until !== 'stream') state.board.delete(sectionId(section.consumer, section.key))
        return false
      }
      const kept = readSection(section)
      if (typeof kept === 'string') throw new Error(kept)
      // A stream entry never replaces another, so the same key twice reads as two entries of a log.
      // It also carries the time it was written, which its heading draws; a standing section does not,
      // because that one is rewritten at every measure and its time would say nothing.
      if (kept.until === 'stream') {
        const entry = { ...kept, id: `${kept.id}#${++state.written}`, at: await now() }
        state.stream = pushed(state.stream, entry)
        state.undrawn.add(entry.id)
        // A person reading older entries keeps them in view; the divider counts the new one.
        if (state.skip > 0) state.skip += 1
        await log(logLineOf(entry, state.root))
      } else {
        state.board.set(kept.id, kept)
        state.undrawn.add(kept.id)
      }
      redraw()
      return true
    },
    clear: async (input: { consumer: string; key: string }) => {
      const id = sectionId(input.consumer, input.key)
      const kept = state.stream.filter(s => !s.id.startsWith(`${id}#`))
      const dropped = kept.length < state.stream.length
      state.stream = kept
      if (state.board.delete(id) || dropped) redraw()
      // The log keeps the entries as history; this line keeps the next session from taking them back.
      // An entry this window does not hold (another window wrote it, or this pane was closed then) gets
      // the line too, but only while the log still holds it up, so a clear at every measure writes nothing.
      // A log that cannot be read gets no line: the log is a convenience, and a clear must not fail on it.
      if (dropped || (await isLive(id).catch(() => false))) await log(clearLineOf(input.consumer, input.key, await now(), state.root))
    },
    isOpen: async () => state.open,
  }
}

/** The colour of a line's tone; `dim` has none of its own and is drawn faint instead. */
function toneColor(tone: Row['tone']): string | undefined {
  return { ok: 'green', warn: 'yellow', error: 'red', info: 'blue' }[tone as 'ok' | 'warn' | 'error' | 'info']
}

/** A row's text, in its coloured pieces when it has parts. */
function rowBody(els: Elements, id: string, row: Row, i: number) {
  const { Text } = els
  if (row.parts === undefined) return row.text
  return row.parts.map((part, j) => (
    <Text key={`${id}:${i}:${j}`} color={toneColor(part.tone)} dimColor={part.tone === 'dim'}>
      {part.text}
    </Text>
  ))
}

/**
 * One line of a section. A line with a button is one pressable item: `[ label ]` in front, the line's own
 * colours after it, and a press anywhere on it runs the command. Its key names the command, not the row's
 * text, because a text that changes (an age) cannot address the button on a redraw.
 */
function rowTree(els: Elements, one: Drawn, row: Row, i: number, press: (command: string, args?: string) => void) {
  const { Button, Text } = els
  const text = (
    <Text key={`${one.id}:${i}`} color={toneColor(row.tone)} dimColor={row.tone === 'dim'}>
      {rowBody(els, one.id, row, i)}
    </Text>
  )
  const { button } = row
  if (button === undefined) return text
  return (
    <Button key={`${one.id}:${button.command} ${button.args ?? ''}`} plain hover={{ color: 'red' }} onPress={() => press(button.command, button.args)}>
      {buttonPrefix(button)}
      {text}
    </Button>
  )
}

function sectionTree(els: Elements, one: Drawn, gap: number, press: (command: string, args?: string) => void) {
  const { Box, Button, Text } = els
  return (
    <Box key={one.id} flexDirection="column" marginBottom={gap}>
      <Text weight="semibold">{one.head}</Text>
      {one.rows.map((row, i) => rowTree(els, one, row, i, press))}
      {one.buttons.map((b, i) => (
        // The label turns red under the pointer, because a button's own colour cannot be set. No hotkey:
        // the pane draws other mods' buttons, and a number in front of each one reads as a list index.
        <Button key={`${one.id}:b${i}`} plain hover={{ color: 'red' }} label={`[ ${b.label} ]`} onPress={() => press(b.command, b.args)} />
      ))}
    </Box>
  )
}

/**
 * The last button's answer on the one row the pane keeps for it, faint; `did not run` is red, so a failed
 * press stands out from a run one.
 */
function answerTree(els: Elements, answer: Answer, columns: number) {
  const { Text } = els
  const text = clean(answer.text)
  if (!answer.failed) return <Text dimColor>{cut(`/${answer.command}: ${text}`, columns)}</Text>
  const front = `/${answer.command} `
  return (
    <Text>
      <Text dimColor>{front}</Text>
      <Text color="red">did not run</Text>
      <Text dimColor>{cut(`: ${text}`, columns - front.length - 'did not run'.length)}</Text>
    </Text>
  )
}

export function paneTree(els: Elements, state: State, columns: number, rows: number, press: (command: string, args?: string) => void) {
  const { Box, Text } = els
  const sections = drawn(state.board, state.stream, columns, rows, state.skip)
  return (
    <Box flexDirection="column">
      {sections.length === 0 ? <Text dimColor>{EMPTY_TEXT}</Text> : null}
      {sections.map((one, i) => {
        const gap = i === sections.length - 1 ? 0 : 1
        if (one.divider === true || one.note === true) {
          return (
            <Box key={one.id} marginBottom={gap}>
              <Text dimColor>{one.head}</Text>
            </Box>
          )
        }
        return sectionTree(els, one, gap, press)
      })}
      {state.message === undefined ? null : answerTree(els, state.message, columns)}
    </Box>
  )
}

export const register: Register = on => {
  const state: State = emptyState()
  const liveCache: { live?: LiveCache } = {}

  on('engine.create', async (_, e, next) => {
    const below = await next(e)
    const tell = (what: string, err: unknown): void => {
      const line = failureLine(state, what, err)
      if (line !== undefined) below.ui.log(line)
    }
    /**
     * Writes one line to this project's log of today: a stream entry a later session takes back, or a
     * clear. The file is read again first, so the lines another session of the project wrote stay; a
     * file that is there and cannot be read is not written over.
     */
    const log = async (line: string): Promise<void> => {
      try {
        const file = logFileAt(state.dir, state.project, await below.clock.now())
        if (file === '') return
        // Each call is spelled at its own site, because the engine refuses a noun of $ passed as a value.
        const disk = {
          exists: (path: string) => below.fs.exists(path),
          read: async (path: string) => String(await below.fs.read(path)),
          claim: async (path: string) => (await below.fs.write(path, '', { ifVersion: 0 })).isSet,
          write: (path: string, text: string) => below.fs.write(path, text),
          rename: (from: string, to: string) => below.fs.rename(from, to),
          remove: (path: string) => below.fs.remove(path),
          wait: () => below.clock.sleep(TURN_WAIT_MS),
        }
        await appendLog(disk, file, line)
      } catch (err) {
        // The entry is drawn all the same; only a later session misses it.
        tell('an entry was not written to the log', err)
      }
    }
    /** Whether this project's log still holds up an entry of the section id; the days before today are read once a day. */
    const isLive = async (id: string): Promise<boolean> => {
      const fs = {
        list: (path: string) => below.fs.list(path),
        exists: (path: string) => below.fs.exists(path),
        read: async (path: string) => String(await below.fs.read(path)),
      }
      try {
        return await isLiveInLog({ fs, dir: state.dir, project: state.project, root: state.root, at: await below.clock.now(), cache: liveCache }, id)
      } catch (err) {
        tell('the log was not read for a closed entry', err)
        return false
      }
    }
    return { ...below, sidebar: createSidebar(() => below.ui.invalidate('ui.render'), () => below.clock.now(), log, state, isLive) }
  })

  /*
   * A plugin loaded after this one finishes its own session.start first, because the hooks nest. The
   * stored choice and the log are read before `next`, so a section such a plugin writes there is taken
   * and sits above the restored entries; the pane itself opens once the session is ready.
   */
  on('session.start', async ($, e, next) => {
    // First, so a failed read of the store leaves the person a command to run.
    await $.command.register({ name: 'sidebar', description: 'The shared sidebar pane every mod writes into: open or close it, on, off, status, log, snapshot (sidebar)', argumentHint: '[on | off | status | log | snapshot]' })
    await openLog($, state)
    const open = await readChoice($)
    state.choice = open
    // A run that draws nowhere, such as `claude -p`, has no screen to take a line for.
    if (open && e.surface !== null) await takeSections($, state)
    const r = await next(e)
    if (open) {
      if (state.open && !(await startsFullscreen($))) await switchToFullscreen($, state)
      await openPane($, state)
    }
    await declareTool($, state)
    return r
  })

  // A plugin's tool waits behind ToolSearch by default; this one is listed, so the model reads the pane at once.
  on('tool.describe', { tool: /^mcp__sidebar__read$/ }, async (_, e, next) => ({ ...(await next(e)), isDeferred: false }))

  on('tool.call', { tool: /^mcp__sidebar__read$/ }, async () => ({ result: snapshotOf(state) }))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'sidebar' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? ''), e.presentation) }))

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) return next(e)
    // A terminal that seats no pane beside the transcript seats it above the prompt instead; the
    // sidebar is a sidebar or nothing, so the pane stands down and every mod keeps its own line. Another
    // surface, such as a phone, draws the same pane its own way and says nothing about the terminal's.
    if (e.surface === 'terminal' && e.props.placement === 'inline') {
      standDown($, state, e.viewport?.isFullscreen === true)
      return next(e)
    }
    takeScreen(state)
    // The body's own rows are the stream's room; the button's answer takes the last one.
    const rows = (e.props.scroll.bodyRows || MAX_BOARD_LINES) - (state.message === undefined ? 0 : 1)
    return paneTree($.ui.resolve(e), state, e.props.bodyColumns, rows, (command, args) => void pressButton($, state, command, args))
  })

  on('ui.scroll', { component: 'Pane', requestId: PANE_ID }, async ($, e) => scrollStream($, state, e.by))

  // A close, by the pane's own button, ends the session's sections only: the stored choice belongs
  // to /sidebar alone, so the pane comes back with the session that follows.
  on('ui.close', async (_, e, next) => {
    if (e.id !== PANE_ID) return next(e)
    const r = await next(e)
    dismiss(state)
    return r
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    try {
      await followChoice($, state)
      await declareTool($, state)
      await dropOff($, state)
    } catch (err) {
      report($, state, "the pane was not brought up to date at the turn's start", err)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined && endTurn(state)) $.ui.invalidate('ui.render')
    return r
  })
}
