/** When a turn an API error killed is worth one continue prompt, and the texts the person reads. */

/** Continue prompts sent for one stretch of failures, until the person sets another limit. */
export const DEFAULT_MAX_POKES = 99

/** The band `/error-poke limit <n>` takes; a value outside it is refused, never clamped. */
export const MIN_LIMIT = 1
export const MAX_LIMIT = 999

/**
 * The prompt the mod sends. It names the cause and asks the model to carry on where it stopped, because
 * the interrupted turn's own work is still in the transcript and starting over would repeat it.
 */
export const POKE_TEXT =
  'The previous turn was cut off by an API error, not by me. Continue where you stopped; do not start over. ' +
  'If you cannot tell how far you got, say so and stop.'

/** What the mod does after one main-loop turn. */
export type Decision = 'idle' | 'poke' | 'limit' | 'blocked'

/**
 * The error kinds another try does not clear, because the account, the model or the request itself has to
 * change first. `authentication_failed` is not one of them: in real sessions most of the turns after it
 * were answered with nothing changed, for example once a gateway's own block page was gone.
 */
const NEEDS_PERSON: readonly string[] = ['invalid_request', 'model_not_found', 'billing_error', 'account_on_hold', 'verification_required', 'oauth_org_not_allowed']

/** Prompt origins the person sends: typed, over the bridge or the SDK, a Slack ping, or a follow-up to their UI action. */
const PERSON_KINDS: readonly string[] = ['composer', 'bridge', 'sdk', 'slack-ping', 'auto-continuation']

/** Plugins whose prompt is a press the person made on the plugin's own band. */
const PERSON_PLUGINS: readonly string[] = ['prompt-deck']

/**
 * Whether a prompt came from the person, which starts the count again and cancels a waiting continue
 * prompt. A plugin's prompt counts only from a plugin listed here by its exact name; an origin with no
 * kind is no person's.
 */
export function isPersonOrigin(origin: { kind?: string; name?: string } | undefined): boolean {
  if (origin?.kind === undefined) return false
  if (origin.kind === 'plugin') return origin.name !== undefined && PERSON_PLUGINS.includes(origin.name)
  return PERSON_KINDS.includes(origin.kind)
}

/** Whether a prompt is cache-warm's, which keeps the cache alive after a resume and tells the model to do no work. */
export function isKeepWarmOrigin(origin: { kind?: string; name?: string } | undefined): boolean {
  return origin?.kind === 'plugin' && origin.name === 'cache-warm'
}

/**
 * Whether the turn's end asks for a continue prompt. Only `error` counts: the engine reports a turn the
 * user interrupted as `aborted` and a model refusal as `refusal`, and neither is a failure to retry. `error`
 * is the kind the engine gave the failure, undefined when it named none.
 */
export function decide(reason: string, error: string | undefined, pokes: number, max: number): Decision {
  if (reason !== 'error') return 'idle'
  if (error !== undefined && NEEDS_PERSON.includes(error)) return 'blocked'
  return pokes >= max ? 'limit' : 'poke'
}

/** The limit a `/error-poke limit <word>` argument names, or undefined when it is not one. */
export function limitOf(arg: string): number | undefined {
  if (!/^\d{1,3}$/.test(arg)) return undefined
  const n = Number(arg)
  return n >= MIN_LIMIT && n <= MAX_LIMIT ? n : undefined
}

/** The answer of `/error-poke limit <n>`, or of an argument it cannot read. */
export function limitText(limit: number | undefined): string {
  if (limit === undefined) return `limit expects a whole number from ${MIN_LIMIT} to ${MAX_LIMIT}`
  return `limit ${limit}: at most ${limit} continue prompt(s) go out for one stretch of failures`
}

/** The wait before the first continue prompt of a stretch of failures, in milliseconds. */
export const FIRST_DELAY_MS = 5_000

/** The longest wait between two continue prompts, in milliseconds. */
export const MAX_DELAY_MS = 300_000

/**
 * The wait after a gateway passed on another provider's usage limit. The session holds no reading of that
 * limit, and the reset time in the text names no time zone, so the mod tries again now and then instead:
 * of 26 prompts sent after such an error with the usual waits, 23 only failed again.
 */
export const GATEWAY_LIMIT_DELAY_MS = 1_800_000

/** Another provider's limit as a gateway passes it on: `[1308][Usage limit reached for 5 hour. ...]`. */
const GATEWAY_LIMIT = /usage limit reached for \d+ hour/i

/**
 * The wait before the `pokes`-th continue prompt: 5 s, then three times the last one, up to 5 minutes, and
 * half an hour each after a gateway's usage limit, which `lastText` names. An overloaded API recovers in
 * seconds, while one that is down for hours would otherwise spend the whole limit of prompts back to back.
 */
export function pokeDelay(pokes: number, lastText = ''): number {
  if (GATEWAY_LIMIT.test(lastText)) return GATEWAY_LIMIT_DELAY_MS
  return Math.min(FIRST_DELAY_MS * 3 ** Math.max(pokes - 1, 0), MAX_DELAY_MS)
}

/** A usage limit as the session reports it. */
export type UsageLimit = { kind: string; percentUsed: number; resetsAt?: string }

/** A continue prompt held back until a usage limit resets: which limit, and when to send. */
export type LimitWait = { kind: string; until: number }

/** The limit Claude Code's own text names: `You've hit your session limit · resets 3:40pm`. */
const NAMED_LIMITS: readonly [kind: string, text: RegExp][] = [
  ['five_hour', /hit your (?:session|5-hour) limit/i],
  ['seven_day', /hit your weekly limit/i],
]

/**
 * Sent this long after the reset, because Claude Code continues by itself after a reset less than a day away
 * (measured: 35 to 110 s after it), and its prompt, which counts as the person's, cancels this one. Sent at
 * the same time, both went out and the work was continued twice.
 */
export const RESET_MARGIN_MS = 300_000

/**
 * Whether the turn died on a usage limit, and until when the continue prompt waits: the reset of the limit
 * Claude Code's own text names, because another full one, such as one model's weekly limit, may not stop
 * this session, and when it names none, of a limit at 100% or more (the latest, when several are full). A
 * retry before the reset only fails again, so the backoff's prompts would all be spent on it. Undefined for
 * any other error, for a limit whose reset is not in the future, and for a limit the session holds no
 * reading of, one it names or a gateway's: another limit's reset says nothing of it.
 */
export function limitWait(limits: readonly UsageLimit[], lastText: string, now: number): LimitWait | undefined {
  if (GATEWAY_LIMIT.test(lastText)) return undefined
  const future = limits.flatMap(l => {
    const at = l.resetsAt === undefined ? NaN : Date.parse(l.resetsAt)
    return Number.isFinite(at) && at > now ? [{ limit: l, at }] : []
  })
  const kind = NAMED_LIMITS.find(([, text]) => text.test(lastText))?.[0]
  const full = future.filter(x => x.limit.percentUsed >= 100).sort((a, b) => b.at - a.at)
  const holds = kind === undefined ? full[0] : future.find(x => x.limit.kind === kind)
  return holds === undefined ? undefined : { kind: holds.limit.kind, until: holds.at + RESET_MARGIN_MS }
}

/** A limit's short name: `5h`, `7d`, `spend`, or the engine's own word. */
function limitName(kind: string): string {
  return ({ five_hour: '5h', seven_day: '7d', spend_limit: 'spend' } as Record<string, string>)[kind] ?? kind.replaceAll('_', ' ')
}

const DAY_MS = 86_400_000

/** A local clock time, `15:41`, with its day (`Dec 24, 15:41`) once the hour alone could mean another one. */
function clockOf(at: number, now: number): string {
  const d = new Date(at)
  const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return at - now < DAY_MS ? clock : `${d.toLocaleString('en-US', { month: 'short', day: 'numeric' })}, ${clock}`
}

/** The line of a continue prompt held back until a limit resets: the limit red, the count as a poke's. */
export function limitWaitLines(w: LimitWait, now: number, pokes: number, max: number): Line[] {
  return [partsLine([
    part('the turn hit the ', undefined),
    part(`${limitName(w.kind)} usage limit`, 'error'),
    part(`, continuing at ${clockOf(w.until, now)} (in ${waitText(w.until - now)}) `, undefined),
    part(`(${pokes}/${max})`, countTone(pokes, max)),
  ])]
}

/** The wait as the person reads it: seconds under two minutes, whole minutes up to two hours, then hours and minutes. */
function waitText(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 120) return `${s} s`
  const m = Math.round(s / 60)
  return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

/** The line the person reads when a prompt is scheduled. The engine adds the mod name. */
export function pokeLog(pokes: number, max: number): string {
  return pokeLines(pokes, max).map(l => l.text).join('\n')
}

/** The line the person reads once the mod stops trying. */
export function limitLog(max: number): string {
  return limitLines(max).map(l => l.text).join('\n')
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A sidebar line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/** The count's colour: yellow once it is within 10% of the limit, faint before. */
export function countTone(pokes: number, max: number): Tone {
  return pokes >= max * 0.9 ? 'warn' : 'dim'
}

/** `pokeLog` as a sidebar line, with the wait the error's text asks for: `API error` red, the count faint or yellow near the limit. */
export function pokeLines(pokes: number, max: number, lastText = ''): Line[] {
  return [partsLine([
    part('the turn died on an ', undefined),
    part('API error', 'error'),
    part(`, continuing in ${waitText(pokeDelay(pokes, lastText))} `, undefined),
    part(`(${pokes}/${max})`, countTone(pokes, max)),
  ])]
}

/** `limitLog` as a sidebar line: the stop red, the way to reset faint. */
export function limitLines(max: number): Line[] {
  return [partsLine([part(`stopped after ${max} continue prompts`, 'error'), part('; the API keeps failing. ', undefined), part('Send a prompt to reset the count.', 'dim')])]
}

/** The line of a failure another try does not clear: the engine's word for it red, what the person can do faint. */
export function blockedLines(error: string): Line[] {
  return [partsLine([
    part('the turn died on an API error another try does not fix (', undefined),
    part(error.replaceAll('_', ' '), 'error'),
    part('), so no continue prompt goes out. ', undefined),
    part('Send a prompt once it is fixed.', 'dim'),
  ])]
}

/** A `<head>: <detail>` event as a sidebar line: the head red, the detail in the default colour. */
export function eventLines(head: string, detail: string): Line[] {
  return [partsLine([part(head, 'error'), part(`: ${detail}`, undefined)])]
}

/**
 * The `/error-poke` answer. `reason` is how the last main-loop turn ended, so the person can tell whether
 * the engine reported their own error as `error` at all; it is empty until a turn has ended.
 */
export function statusText(enabled: boolean, pokes: number, max: number, reason?: string): string {
  const last = reason === undefined ? 'no turn has ended yet' : `last turn: ${reason}`
  return `${enabled ? 'on' : 'off'} · ${pokes}/${max} continue prompts in a row · ${last}`
}
