import type { EngineInterface, Register, SessionState } from 'claude-code'
import { argvFor, askNotice, EVENTS, failNotice, NO_COMMAND_TEXT, permissionNotice, planNotice, platformOf, projectNameOf, settingOf, settingsOf, statusText, stopNotice, USAGE, type Desktop, type Event, type Notice } from './notice'

/** A notification command that runs longer than this is killed, so a hung daemon holds nothing up. */
const NOTIFY_TIMEOUT_MS = 5_000

/** A prompt that has waited this long is on the screen: a refused call comes back sooner. */
const WAITING_MS = 1_000

/** A timer that can still be called off. */
type Pending = { cancel(): void }

/**
 * The desktop and the project the notifications name, each undefined until it could be read, each event's
 * setting, the last failure of the notification command, and the last line each reading step wrote, so a
 * failure that repeats is written once. `isPlanOpen` holds while a plan waits for its approval, and
 * `permission` is the timer of a permission prompt that has just opened.
 */
type State = {
  desktop?: Desktop
  project?: string
  on: Record<Event, boolean>
  lastError?: string
  told: Map<string, string>
  isPlanOpen: boolean
  permission?: Pending
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Writes a failure of the notification command once, until another failure replaces it. */
function reportOnce($: EngineInterface, state: State, text: string): void {
  if (state.lastError === text) return
  state.lastError = text
  $.ui.log(text)
}

/** Writes a line of a reading step once; with every event off the mod is off and writes nothing. */
function tellOnce($: EngineInterface, state: State, step: string, text: string): void {
  if (state.told.get(step) === text || !EVENTS.some(ev => state.on[ev])) return
  state.told.set(step, text)
  $.ui.log(text)
}

/** Shows one notification; a command that fails or is missing says so once, unless its event went off since. */
async function send($: EngineInterface, state: State, event: Event, argv: string[]): Promise<void> {
  const failure = await runNotice($, argv)
  if (failure === undefined) state.lastError = undefined
  else if (state.on[event]) reportOnce($, state, `${argv[0]} ${failure}`)
}

/** Runs a notification command; what went wrong, or undefined when it showed the notification. */
async function runNotice($: EngineInterface, argv: string[]): Promise<string | undefined> {
  try {
    const r = await $.process.run(argv, { timeoutMs: NOTIFY_TIMEOUT_MS })
    return r.exitCode === 0 ? undefined : `exited ${r.exitCode}: ${r.stderr.trim()}`
  } catch (err) {
    return `did not run: ${errorText(err)}`
  }
}

/**
 * Sends the notification of one event while that event is on, as the store holds it now. It runs on a timer,
 * not in the calling dispatch: a process call still in flight when the dispatch closes is aborted, and a
 * turn's end notification would die that way. Every step catches its own failure, because nobody awaits it.
 */
function notifyLater($: EngineInterface, state: State, event: Event, notice: (project: string) => Notice, ms = 0): Pending {
  return $.clock.after(ms, () => void notify($, state, event, notice))
}

/**
 * Runs a call that waits for the person, and sends its notification once it has waited WAITING_MS. A call a
 * hook or the engine refuses comes back before that, so a question nobody sees is not announced.
 */
async function whileWaiting<R>($: EngineInterface, state: State, event: Event, notice: (project: string) => Notice, call: () => Promise<R>): Promise<R> {
  const timer = notifyLater($, state, event, notice, WAITING_MS)
  try {
    return await call()
  } finally {
    timer.cancel()
  }
}

/** Runs the approval of a plan, which the session's state names a permission prompt too. */
async function whilePlanWaits<R>($: EngineInterface, state: State, call: () => Promise<R>): Promise<R> {
  state.isPlanOpen = true
  try {
    return await whileWaiting($, state, 'plan', planNotice, call)
  } finally {
    state.isPlanOpen = false
  }
}

/**
 * Sends the notification of a permission prompt once it has waited WAITING_MS, unless the session moved on
 * before that: the person answered, or another prompt took its place. A plan has its own notification.
 */
function followPermission($: EngineInterface, state: State, now: SessionState): void {
  state.permission?.cancel()
  state.permission = undefined
  if (now.waitingFor !== 'permission prompt' || state.isPlanOpen) return
  state.permission = notifyLater($, state, 'permission', permissionNotice, WAITING_MS)
}

async function notify($: EngineInterface, state: State, event: Event, notice: (project: string) => Notice): Promise<void> {
  if (!(await isOnScreen($))) return
  await readSettings($, state)
  if (!state.on[event]) return
  const desktop = await readDesktop($, state)
  if (desktop === undefined || desktop === 'none') return
  await send($, state, event, argvFor(desktop, notice(await readProject($, state))))
}

/**
 * Whether the session is drawn anywhere: in a terminal, or in an app or on a phone that attached to it. A
 * `claude -p` run is drawn nowhere and waits for nobody. The start's `isInteractive` does not tell the two
 * apart, because it is false for every session an app runs through the SDK.
 */
async function isOnScreen($: EngineInterface): Promise<boolean> {
  return (await $.session.surfaces()).length > 0
}

/** The stdout of a git command, or '' where git answers that it has none, as outside a repository. */
async function gitOut($: EngineInterface, cwd: string, args: string[]): Promise<string> {
  const r = await $.process.run(['git', ...args], { cwd, timeoutMs: 3_000 })
  return r.exitCode === 0 ? r.stdout.trim() : ''
}

/**
 * The name of the project the session started in. Git is asked from `$.session.root()`, never from
 * `$.session.cwd()`: a Bash `cd` moves the shell's directory, and a reload runs the session start again
 * there, which would name another project. While git does not run, the directory's own name stands in and
 * the next notification asks git again.
 */
async function readProject($: EngineInterface, state: State): Promise<string> {
  if (state.project !== undefined) return state.project
  let root = ''
  try {
    root = await $.session.root()
    const commonDir = await gitOut($, root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    const top = commonDir === '' ? '' : await gitOut($, root, ['rev-parse', '--show-toplevel'])
    state.project = projectNameOf(commonDir, top, root)
    return state.project
  } catch (err) {
    tellOnce($, state, 'project', `git could not name the project, so notifications name the folder: ${errorText(err)}`)
    return projectNameOf('', '', root)
  }
}

/**
 * The desktop this session runs on, read once; `uname` is asked only where the Windows variable is absent.
 * Undefined when it could not be read, and then the next notification reads it again: one `uname` cut under
 * load must not silence the whole session.
 */
async function readDesktop($: EngineInterface, state: State): Promise<Desktop | undefined> {
  if (state.desktop !== undefined) return state.desktop
  try {
    const osVar = await $.env.get('OS')
    state.desktop = platformOf(osVar, osVar === 'Windows_NT' ? undefined : await unameOut($)) ?? 'none'
  } catch (err) {
    tellOnce($, state, 'desktop', `the desktop could not be read, so this notification is not sent: ${errorText(err)}`)
    return undefined
  }
  if (state.desktop === 'none') tellOnce($, state, 'desktop', NO_COMMAND_TEXT)
  return state.desktop
}

async function unameOut($: EngineInterface): Promise<string | undefined> {
  const r = await $.process.run(['uname', '-s'], { timeoutMs: 3_000 })
  return r.exitCode === 0 ? r.stdout : undefined
}

/**
 * Reads each event's on/off setting from the store, which every window shares, so a change made in
 * another window applies here at the next hook that acts on it. While the store cannot be read, the copy
 * the last read left holds, so a notification is not lost with it.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  try {
    const stored: Partial<Record<Event, unknown>> = {}
    for (const ev of EVENTS) stored[ev] = await $.store.get(ev)
    state.on = settingsOf(stored)
  } catch (err) {
    tellOnce($, state, 'settings', `the settings could not be read, so the last ones hold: ${errorText(err)}`)
  }
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  await readSettings($, state)
  const isStatus = args.trim() === '' || args.trim() === 'status'
  const setting = settingOf(args)
  if (!isStatus && setting === undefined) return USAGE
  if (setting !== undefined) {
    // Stored with every setting, so turning the other three off here leaves it as the status shows it.
    await $.store.set('permission', state.on.permission)
    await $.store.set(setting.event, setting.on)
    state.on[setting.event] = setting.on
  }
  return statusText(await readDesktop($, state), state.on)
}

export const register: Register = on => {
  const state: State = { on: settingsOf({}), told: new Map(), isPlanOpen: false }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({
      name: 'desk-notify',
      description: 'Desktop notifications for a question, a plan, a permission prompt and a turn end: status, ask|plan|permission|stop on|off (desk-notify)',
      argumentHint: '[<ask | plan | permission | stop> <on | off>]',
      immediate: true,
    })
    state.desktop = undefined
    state.project = undefined
    // An app attaches after the start; the first notification reads what is skipped here.
    if (!(await isOnScreen($))) return r
    await readSettings($, state)
    if (!EVENTS.some(ev => state.on[ev])) return r
    await readDesktop($, state)
    await readProject($, state)
    return r
  })

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'desk-notify' }, async ($, e) => ({ text: await runCommand($, state, String(e.args ?? '')) }))

  // The call blocks on the person until the question or the approval is answered.
  // RegExp literals, because a headless /plugin-types lists neither tool, so a string matcher does not type.
  on('tool.call', { tool: /^AskUserQuestion$/ }, ($, e, next) => whileWaiting($, state, 'ask', askNotice, () => next(e)))

  on('tool.call', { tool: /^ExitPlanMode$/ }, ($, e, next) => whilePlanWaits($, state, () => next(e)))

  // A subagent's permission prompt moves the session's state too, so it is announced as well.
  on('session.state', ($, e, next) => {
    followPermission($, state, e)
    return next(e)
  })

  // The main loop's end; a subagent's end is SubagentStop, so it never lands here.
  on('classic.Stop', async ($, e, next) => {
    const r = await next(e)
    // A Stop hook that blocks sends the model back to work, so the turn has not ended yet.
    if (r.block === undefined) notifyLater($, state, 'stop', stopNotice)
    return r
  })

  on('classic.StopFailure', async ($, e, next) => {
    notifyLater($, state, 'stop', project => failNotice(project, e.error_details ?? e.error, e.last_assistant_message))
    return next(e)
  })
}
