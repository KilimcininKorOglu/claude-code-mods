import type {} from '../types/sidebar'
import type { EngineInterface, Register } from 'claude-code'
import { ALL, configDirOf, installedOf, isComparable, isNewer, logText, marketplaceOf, marketplaceText, missingText, offStatusText, sidebarLines, sourcesOf, statusText, versionOf, type Installed, type Mod, type Source } from './doctor'

const ENABLED_KEY = 'enabled'
const MARKETPLACE_KEY = 'marketplace'

const USAGE = 'expects nothing (the status), on, off or marketplace <name | all>'

/** The section this mod owns in the shared sidebar. */
const SECTION = { consumer: 'mod-doctor', key: 'behind' }

/** How often an idle session measures again, so an update run in another window shows without a turn. */
const MEASURE_MS = 60_000

/**
 * How long the measure for a new conversation waits: a /resume and a /branch put the new transcript on the
 * screen after the hook that names them, and a line written before is gone.
 */
const NEW_TRANSCRIPT_MS = 1000

/**
 * The on/off setting, the scope read, how many plugins are installed in it, how many of them name no
 * version to compare, which are behind, the host's config directory, the directory the session started in,
 * what was last said to the person, whether a measure after the session's start is under way, and whether
 * the last one failed (so it is reported once).
 */
type State = { enabled: boolean; scope: string; count: number; skipped: number; behind: Mod[]; config: string; cwd: string; said: string; measuring: boolean; failed: boolean }

/** Where the host keeps the record of every installed plugin. */
function recordPath(config: string): string {
  return `${config}/plugins/installed_plugins.json`
}

/** Where the host keeps the clone of each marketplace. */
function clonePath(config: string, marketplace: string): string {
  return `${config}/plugins/marketplaces/${marketplace}`
}

/** A file's text, or undefined when it is missing or unreadable. */
async function readText($: EngineInterface, path: string): Promise<string | undefined> {
  try {
    return String(await $.fs.read(path))
  } catch {
    // The file is not there, or is larger than one read takes.
    return undefined
  }
}

/** The plugins installed inside the scope, or undefined when the host keeps no record of them. */
async function readInstalled($: EngineInterface, state: State): Promise<Installed[] | undefined> {
  const text = await readText($, recordPath(state.config))
  if (text === undefined) return undefined
  try {
    const mods = installedOf(text, state.scope, state.cwd)
    return mods.length === 0 ? undefined : mods
  } catch {
    // A record file of another shape.
    return undefined
  }
}

/**
 * Where each plugin of one marketplace sits inside its clone. The clone's own manifest is the answer,
 * because one marketplace holds its plugins under `plugins/` and another is one plugin at its root.
 */
async function readSources($: EngineInterface, state: State, marketplace: string): Promise<Map<string, Source>> {
  const text = await readText($, `${clonePath(state.config, marketplace)}/.claude-plugin/marketplace.json`)
  if (text === undefined) return new Map()
  try {
    return sourcesOf(text)
  } catch {
    // A manifest of another shape.
    return new Map()
  }
}

/**
 * The version the clone offers for one plugin, or undefined when the clone does not hold it. As for the
 * host, the plugin's own manifest decides, and the marketplace's entry when that one names no version.
 */
async function readOffered($: EngineInterface, state: State, mod: Installed, source: Source | undefined): Promise<string | undefined> {
  if (source === undefined) return undefined
  const text = await readText($, `${clonePath(state.config, mod.marketplace)}/${source.path}/.claude-plugin/plugin.json`)
  if (text === undefined) return source.version
  try {
    return versionOf(text) ?? source.version
  } catch {
    // A manifest of another shape.
    return undefined
  }
}

/** Measures every installed plugin against its own clone; answers the ones an update is waiting for. */
async function measure($: EngineInterface, state: State): Promise<Mod[] | undefined> {
  // With no config directory the record and the clones have no path; reading one would hit the filesystem root.
  if (state.config === '') return undefined
  const installed = await readInstalled($, state)
  if (installed === undefined) return undefined
  state.count = installed.length
  const sources = new Map<string, Map<string, Source>>()
  const behind: Mod[] = []
  // Counted here and stored at the end: the timer's measure can run beside the one the command asked for.
  let skipped = 0
  for (const mod of installed) {
    if (!sources.has(mod.marketplace)) sources.set(mod.marketplace, await readSources($, state, mod.marketplace))
    const offered = await readOffered($, state, mod, sources.get(mod.marketplace)?.get(mod.name))
    if (offered === undefined || !isComparable(offered, mod.version)) skipped += 1
    else if (isNewer(offered, mod.version)) behind.push({ ...mod, installed: mod.version, offered })
  }
  behind.sort((a, b) => a.name.localeCompare(b.name))
  state.behind = behind
  state.skipped = skipped
  return behind
}

/** What was reported last, so the same finding is not written to the transcript twice. */
function signOf(state: State): string {
  return JSON.stringify(state.behind)
}

/**
 * The finding the person reads: the sidebar while it is open, else one transcript line. The section is
 * written at every measure, because it replaces itself; the transcript line only when the finding
 * changed, so a second measure of the same finding says nothing.
 */
async function toPerson($: EngineInterface, state: State): Promise<void> {
  const lines = sidebarLines(state.behind)
  const sign = signOf(state)
  try {
    if (await $.sidebar.set({ ...SECTION, title: 'update available', lines, until: 'session', order: 20 })) {
      state.said = sign
      return
    }
  } catch {
    // The sidebar mod is not installed.
  }
  if (state.said === sign) return
  state.said = sign
  $.ui.log(logText(state.behind))
}

/** Takes the section down, because every installed plugin is at its clone's version. */
async function clearShown($: EngineInterface, state: State): Promise<void> {
  state.said = ''
  try {
    await $.sidebar.clear(SECTION)
  } catch {
    // The sidebar mod is not installed.
  }
}

/** Measures, then draws the finding or takes the old one down; answers what the measure found. */
async function check($: EngineInterface, state: State): Promise<Mod[] | undefined> {
  const behind = await measure($, state)
  // A measure that finished after the mod was turned off belongs to the state it started in; it draws nothing (rule 3).
  if (!state.enabled) return behind
  if (behind === undefined || behind.length === 0) await clearShown($, state)
  else await toPerson($, state)
  return behind
}

/** A thrown value's message, for one report line. */
function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Reports a failed settings read or measure once, until the next clean one, so a timer that fails every
 * minute writes one line, not sixty (rule 2, rule 8).
 */
async function reportFailure($: EngineInterface, state: State, err: unknown): Promise<void> {
  // While off the mod writes nothing, so a failed read on the last-known-off state is silent (rule 1).
  if (!state.enabled || state.failed) return
  state.failed = true
  const text = `could not measure the installed plugins: ${messageOf(err)}`
  if (!(await toStream($, text))) $.ui.log(text)
}

/** Writes one line into the sidebar's stream; false while the pane is closed or its mod is not installed. */
async function toStream($: EngineInterface, text: string): Promise<boolean> {
  try {
    return await $.sidebar.set({ consumer: SECTION.consumer, key: 'failure', title: 'mod-doctor', lines: [{ text, kind: 'error' }], until: 'stream' })
  } catch {
    // The sidebar mod is not installed.
    return false
  }
}

/**
 * The measure of a turn's end and of the timer: the settings read again, then a check while on. One runs
 * at a time, so a timer that fires during a turn end's measure does not stack a second one. It catches its
 * own failure, because a store read or a file read on the timer rejects with nobody awaiting it (rule 8).
 */
async function measureAgain($: EngineInterface, state: State): Promise<void> {
  if (state.measuring || state.config === '') return
  state.measuring = true
  try {
    await readSettings($, state)
    if (state.enabled) await check($, state)
    state.failed = false
  } catch (err) {
    await reportFailure($, state, err)
  } finally {
    state.measuring = false
  }
}

/** Writes the scope the person named; it holds across sessions, because it lives in $.store. */
async function setScope($: EngineInterface, state: State, arg: string): Promise<string> {
  const name = marketplaceOf(arg)
  if (name === undefined) return marketplaceText(undefined)
  state.scope = name
  await $.store.set(MARKETPLACE_KEY, name)
  // While off the scope is stored but nothing is measured or drawn (rule 1).
  if (state.enabled) await check($, state)
  return marketplaceText(name)
}

/** The stored scope, or every marketplace when nothing is stored and when the stored value is not one. */
async function readScope($: EngineInterface): Promise<string> {
  const stored = await $.store.get(MARKETPLACE_KEY)
  return typeof stored === 'string' && marketplaceOf(stored) !== undefined ? stored : ALL
}

/**
 * Reads the on/off setting and the scope from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it. A mod turned off there takes its section
 * down here too, as `off` does.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  const was = state.enabled
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.scope = await readScope($)
  if (was && !state.enabled) await clearShown($, state)
}

async function setEnabled($: EngineInterface, state: State, on: boolean): Promise<string> {
  state.enabled = on
  await $.store.set(ENABLED_KEY, on)
  if (on) await check($, state)
  else await clearShown($, state)
  return on ? 'on: the installed plugins are measured at each session start, at the end of each turn and every 60 s' : 'off: nothing is measured'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  const arg = args.trim()
  await readSettings($, state)
  if (arg === 'on' || arg === 'off') return setEnabled($, state, arg === 'on')
  if (/^marketplace(\s|$)/.test(arg)) return setScope($, state, arg.slice(11).trim())
  if (arg !== '' && arg !== 'status') return USAGE
  // While off the status answer measures and draws nothing; it names the setting and the scope (rule 1).
  if (!state.enabled) return offStatusText(state.scope)
  // The person asked, so the answer is measured now rather than read from the session's start.
  const behind = await check($, state)
  // An off that landed while the files were read is the state now.
  if (!state.enabled) return offStatusText(state.scope)
  if (behind === undefined) return missingText(state.scope)
  return statusText(state.enabled, state.scope, state.count, state.skipped, behind)
}

export const register: Register = on => {
  const state: State = { enabled: true, scope: ALL, count: 0, skipped: 0, behind: [], config: '', cwd: '', said: '', measuring: false, failed: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    // Register the command before the settings read, so a store read that throws leaves the command in place (rule 8).
    await $.command.register({
      name: 'mod-doctor',
      description: 'Which installed plugins are behind their marketplace clone: status, on, off, marketplace <name | all> (mod-doctor)',
      argumentHint: '[on | off | marketplace <name | all>]',
      immediate: true,
    })
    // The start directory: a reload after a Bash cd starts the session in the shell's directory.
    state.cwd = await $.session.root()
    state.config = configDirOf(await $.env.get('CLAUDE_CONFIG_DIR'), await $.env.get('HOME'))
    if (e.isInteractive) $.clock.every(MEASURE_MS, () => void measureAgain($, state))
    // The session's first measure; it reads the settings, guards an empty config, and catches its own failure.
    await measureAgain($, state)
    return r
  })

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'mod-doctor' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  /*
   * A measure at the end of each main-loop turn. It catches a plugin updated, or a marketplace updated,
   * while this session runs, and a sidebar whose own plugin had not opened its pane yet when this mod
   * measured at the session's start, where the first `set` answered false.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) await measureAgain($, state)
    return r
  })

  /*
   * A /clear, a resume or a fork begins a new conversation, which this mod reaches only here (the function
   * session.start does not fire again). Its count, findings and what was said belong to the one before and
   * must not reach the new one, so they are dropped and the finding is measured again (rule 13). A compaction
   * keeps the conversation, so its source is left alone.
   */
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    const source = (e as { source?: unknown }).source
    if (source === 'clear' || source === 'resume' || source === 'fork') {
      state.said = ''
      state.behind = []
      state.count = 0
      state.skipped = 0
      state.failed = false
      $.clock.after(NEW_TRANSCRIPT_MS, () => {
        // A measure of the 60 s timer in this second wrote its line to the transcript that was replaced.
        state.said = ''
        void measureAgain($, state)
      })
    }
    return r
  })
}
