import type {} from '../types/sidebar'
import type { EngineInterface, HookFailure, Register, ToolCallResult } from 'claude-code'
import { bareError, DEFAULT_MINUTES, isNewFailure, minutesOf, pickedLine, pickedNote, picksOf, questionsOf, statusText, USAGE, waitsLine, type Line, type Question } from './pick'

const ENABLED_KEY = 'enabled'
const MINUTES_KEY = 'minutes'

/** Off until the person turns it on, and the wait in minutes. */
type Settings = { enabled: boolean; minutes: number }

/**
 * The on/off setting and the wait as the store holds them now. Every window shares the store, so a change
 * made in another window applies here at the next hook that acts on it. Each caller keeps its own copy: a
 * copy shared between hooks would let a command the store refused change what a waiting question reads.
 */
async function readSettings($: EngineInterface): Promise<Settings> {
  // Only a stored true turns the mod on, so a fresh install answers nothing for the person.
  const enabled = (await $.store.get(ENABLED_KEY)) === true
  const stored = await $.store.get(MINUTES_KEY)
  const minutes = typeof stored === 'number' && minutesOf(String(stored)) !== undefined ? stored : DEFAULT_MINUTES
  return { enabled, minutes }
}

/** Why a hook failed, as its `.catch` handler reads it, without the prefixes the engine adds. */
function hookFailureText(error: HookFailure): string {
  return error.message === undefined ? 'it took too long' : bareError(error.message)
}

/** What the person reads: an entry in the shared sidebar's stream while it is open, else one transcript line. */
async function toPerson($: EngineInterface, key: string, line: Line): Promise<void> {
  try {
    if (await $.sidebar.set({ consumer: 'ask-autopick', key, title: 'question answered for you', lines: [line], until: 'stream' })) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line.text)
}

/**
 * Leaves the open question to the person and says why at once, not once the person answers. Every question a
 * failure leaves unpicked gets its own line.
 */
function leaveToPerson($: EngineInterface, error: unknown, pending: Promise<ToolCallResult>): Promise<ToolCallResult> {
  $.ui.log(`the question step failed, ${bareError(error instanceof Error ? error.message : String(error))}`)
  return pending
}

/**
 * The person's answer, or the recommended options once the wait ran out. The dialog waits in `pending`; a
 * pick answers the call in its place, and the engine closes the dialog and settles `pending` as rejected
 * (measured on 2.1.339). A question with nothing to pick (`answers` undefined) stays for the person, who
 * reads once the wait ran out that it does; a question settled before then, also one the engine refused
 * at once as outside the tool's schema, gets no entry. A timer the engine refuses never reaches the mod:
 * the engine reports it and the wait does not run out, so the question stays for the person.
 */
async function answerOrPick($: EngineInterface, minutes: number, questions: Question[], answers: Record<string, string> | undefined, pending: Promise<ToolCallResult>): Promise<ToolCallResult> {
  let settled = false
  // Records that the person answered or closed the dialog, for the look after the settings read. Its
  // rejection branch also keeps the dialog a pick abandons handled; a rejection the call must see reaches it
  // through the race or a return of `pending`.
  const mark = (): void => { settled = true }
  pending.then(mark, mark)
  let timer: { cancel: () => void } | undefined
  const expired = new Promise<'expired'>(resolve => {
    timer = $.clock.after(minutes * 60_000, () => resolve('expired'))
  })
  // Cancelled on every way out, also when a dismissed dialog rejects `pending`.
  const first = await Promise.race([pending, expired]).finally(() => timer?.cancel())
  if (first !== 'expired') return first
  // Turned off in another window during the wait: the question stays for the person.
  let now: Settings
  try {
    now = await readSettings($)
  } catch (error) {
    return leaveToPerson($, error, pending)
  }
  // An answer or a close that landed while the settings were read is the person's, and reaches the call as it came.
  if (settled) return pending
  if (!now.enabled) return pending
  if (answers === undefined) {
    await toPerson($, 'waits', waitsLine(minutes))
    return pending
  }
  // The entry goes out on a timer, so no await stands between the last look at the dialog and the pick.
  const line = pickedLine(minutes, answers)
  $.clock.after(0, () => { void toPerson($, 'picked', line) })
  return { result: { questions, answers, annotations: {} }, context: [pickedNote(minutes)] } as never
}

/** Changes a setting and reports the status; a change the store refuses fails the command and reports nothing. */
async function runCommand($: EngineInterface, args: string): Promise<string> {
  const arg = args.trim()
  // The status after a change also shows the other setting as the store holds it.
  const settings = await readSettings($)
  if (arg === '') return statusText(settings.enabled, settings.minutes)
  if (arg === 'on' || arg === 'off') {
    const enabled = arg === 'on'
    await $.store.set(ENABLED_KEY, enabled)
    return statusText(enabled, settings.minutes)
  }
  const minutes = minutesOf(arg)
  if (minutes === undefined) return USAGE
  await $.store.set(MINUTES_KEY, minutes)
  return statusText(settings.enabled, minutes)
}

export const register: Register = on => {
  // The last session start line written, so a start that fails the same way again writes nothing.
  let lastStartFailure: string | undefined
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({
      name: 'ask-autopick',
      description: 'Pick the recommended option of a question left unanswered: status, on, off, <minutes> (ask-autopick)',
      argumentHint: '[on | off | <minutes>]',
      immediate: true,
    })
    return r
  }).catch(async ($, e, next) => {
    // `next` runs first, so the catch always comes after it: a replay that rejects is a failure beneath
    // the mod and the caller's as it came; one that resolves leaves the mod's own step to report.
    const r = await next(e)
    const line = `the session start step failed, ${hookFailureText(next.error)}`
    if (isNewFailure(lastStartFailure, line)) $.ui.log(line)
    lastStartFailure = line
    return r
  })

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'ask-autopick' }, async ($, e) => ({ text: await runCommand($, String(e.args ?? '')) }))

  // A RegExp literal, because a headless /plugin-types lists no AskUserQuestion, so a string matcher does not type.
  on('tool.call', { tool: /^AskUserQuestion$/ }, async ($, e, next) => {
    // Only the model's own question is the engine's to raise; a plugin's `$.ui.ask` waits for the person,
    // because its recommended mark is not one the model wrote.
    if (next.origin.plugin !== 'engine') return next(e)
    const settings = await readSettings($)
    if (!settings.enabled) return next(e)
    // A call outside the tool's schema is the engine's to refuse, with no entry from this mod.
    const questions = questionsOf(e)
    if (questions === undefined) return next(e)
    return answerOrPick($, settings.minutes, questions, picksOf(questions), next(e))
  }).catch(async ($, e, next) => {
    // The engine reports a failed hook only in its debug log, so the mod writes the line. The question
    // stays for the person either way.
    if (!next.called) {
      $.ui.log(`the question step failed, ${hookFailureText(next.error)}`)
      return next(e)
    }
    // A dialog that rejects beneath (a dismissed `$.ui.ask`) fails this hook too; that rejection is the
    // caller's as it came. Only a replay that resolves leaves a failure of the mod's own work.
    const r = await next(e)
    $.ui.log(`the question step failed, ${hookFailureText(next.error)}`)
    return r
  })
}
