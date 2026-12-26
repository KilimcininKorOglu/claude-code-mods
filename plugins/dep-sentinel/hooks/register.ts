import type {} from '../types/sidebar'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'
import { planOf, type Install, type Plan } from './parse'
import { cratesInfo, FETCH_BODY_LIMIT, goInfo, goOldestFirst, isUnpublished, npmInfo, npmViewInfo, osvVulns, packagistInfo, pypiCutInfo, pypiInfo, reachedFetchLimit, registryUrl, type Info } from './registry'
import {
  bareError,
  checkedLog,
  denyText,
  doneLines,
  errorText,
  failsClosed,
  failureLines,
  failureText,
  gateCheckedLog,
  gateText,
  isGuarded,
  lateNote,
  lateReasonLog,
  missingReason,
  modeOf,
  openNote,
  reasonLines,
  registryReasonParts,
  skippedLines,
  skippedNote,
  targetVersion,
  textOf,
  uncheckedLog,
  uncheckedNote,
  vulnParts,
  type Failure,
  type Line,
  type Mode,
  type Reason,
} from './rules'

const ENABLED_KEY = 'enabled'
const MODE_KEY = 'mode'

const USAGE = 'expects nothing (the status), on, off or mode note | deny'

/** crates.io refuses a request without a User-Agent. */
const HEADERS = { 'User-Agent': 'dep-sentinel (Claude Code mod; github.com/KilimcininKorOglu/claude-code-mods)', Accept: 'application/json' }

/** A Go install names a package; its module is the path or one of its parents, of which this many are asked for. */
const GO_PARENT_TRIES = 16

/** One package's check: reasons to stop it, the known vulnerability among them, or why it could not be checked. */
type Outcome = { reasons: Reason[]; vuln?: Reason; failure?: Failure }

/**
 * The on/off setting and the mode as the store held them at the last read, and the packages an earlier
 * install could not check, each with the install it came from, so the check can be run again: by a later
 * install of the same package, by the gate itself and at each turn's end. A package is keyed by its
 * ecosystem and name (`openKey`), because npm and PyPI can each hold a package of one name. `closed` names
 * the packages of the open finding that were checked since, so the line that closes it names them all.
 * `owed` says the model is owed a note for the packages that were still open at the turn's end, `late` holds
 * what a late check found and the model has not read yet, and `lastErrors` holds the last failure line of
 * each step (`logOnce`).
 */
type State = { enabled: boolean; mode: Mode; open: Map<string, Install>; closed: Map<string, string>; owed: boolean; late: string[]; lastErrors: Map<string, string> }

/**
 * Reads the settings from the store, which every window shares, so a change made in another window applies
 * here at the next hook that acts on it. A failed `.catch` falls back on the copy this read left.
 */
async function readSettings($: EngineInterface, state: State): Promise<void> {
  state.enabled = (await $.store.get(ENABLED_KEY)) !== false
  state.mode = (await $.store.get(MODE_KEY)) === 'deny' ? 'deny' : 'note'
}

/**
 * Writes a failure line only when it differs from the last one of the same step, so a failure that repeats
 * at every turn's end is said once, and a new one is said at once. An off mod says nothing.
 */
async function logOnce($: EngineInterface, state: State, step: string, text: string): Promise<void> {
  if (!state.enabled || text === state.lastErrors.get(step)) return
  state.lastErrors.set(step, text)
  await toPerson($, 'failed', 'a step failed', [{ text, kind: 'warn' }], text)
}

/** A failed hook's error as the person reads it; a hook cut at its time limit carries no message. */
function failureLine(error: { message?: string }): string {
  return bareError(error.message ?? 'it took too long')
}

/**
 * A failed hook's `.catch`: the event goes on as it would without the mod, and the person reads the line
 * once until the step fails another way. An event that failed beneath the mod rejects the replay again, and
 * that rejection reaches the caller as it came, with no line from the mod.
 */
async function goOn<R>($: EngineInterface, state: State, step: string, line: string, replay: () => Promise<R>): Promise<R> {
  const r = await replay()
  await logOnce($, state, step, line)
  return r
}

/** The key of an open package: two ecosystems' packages of one name are two findings. */
function openKey(p: Install): string {
  return `${p.ecosystem}:${p.name}`
}

/** The names of the packages still open, as the texts name them. */
function openNames(state: State): string[] {
  return [...state.open.values()].map(p => p.name)
}

/** GETs a URL and answers its status and body; a network failure throws. */
async function fetchText($: EngineInterface, url: string): Promise<{ status: number; text: string }> {
  const r = await $.http.fetch(url, { headers: HEADERS })
  if (r.status !== 404 && r.status !== 410 && !r.ok) throw new Error(`${/^https:\/\/([^/]+)/.exec(url)?.[1] ?? url} answered HTTP ${r.status}`)
  return { status: r.status, text: r.text }
}

/** A Go module: the path, else the nearest parent the proxy knows, down to the bare host (go.starlark.net). */
async function goModule($: EngineInterface, p: Install): Promise<Info | undefined> {
  let path = p.name
  for (let i = 0; path !== ''; i++) {
    if (i === GO_PARENT_TRIES) throw new Error(`none of its first ${GO_PARENT_TRIES} parent paths is a module`)
    const base = registryUrl({ ecosystem: 'Go', name: path }).replace(/@latest$/, '')
    const latest = await fetchText($, `${base}@latest`)
    if (latest.status === 200) {
      const list = (await fetchText($, `${base}@v/list`)).text
      const info = goInfo(JSON.parse(latest.text), list, await goFirstInfo($, base, list))
      return info && { ...info, module: path }
    }
    path = path.slice(0, Math.max(0, path.lastIndexOf('/')))
  }
  return undefined
}

/** How many of the oldest versions are asked for their `.info` before the first publish time is given up. */
const GO_INFO_TRIES = 5

/**
 * The `.info` of the oldest version the proxy can describe. The proxy lists versions it answers 404 for
 * (a v2.1.0 whose go.mod lacks the `/v2` suffix answers `not found: ... invalid version`), so such a
 * version is skipped. None found leaves the time unknown rather than the latest's, which would read an old
 * module as a new one.
 */
async function goFirstInfo($: EngineInterface, base: string, list: string): Promise<unknown> {
  for (const version of goOldestFirst(list).slice(0, GO_INFO_TRIES)) {
    const r = await fetchText($, `${base}@v/${version}.info`)
    if (r.status === 200) return JSON.parse(r.text) as unknown
  }
  return undefined
}

/** How long `npm view` may take; it answers in about a second for next's 24 MiB document (measured). */
const NPM_VIEW_MS = 60_000

/** npm's own reading of a package whose registry document passed the fetch limit. */
async function npmView($: EngineInterface, p: Install): Promise<Info> {
  const r = await $.process.run(['npm', 'view', '--json', '--', p.name, 'time.created', 'dist-tags.latest', 'versions'], { timeoutMs: NPM_VIEW_MS })
  if (r.exitCode !== 0) throw new Error(`npm view exited ${r.exitCode}: ${r.stderr.split('\n')[0] ?? ''}`)
  const info = npmViewInfo(JSON.parse(r.stdout))
  if (info === undefined) throw new Error(`npm view answered for ${p.name} in a shape the check does not read`)
  return info
}

/** What is known of a package whose document was cut at the fetch limit; one no other way reads is named as such. */
async function cutInfo($: EngineInterface, p: Install, text: string): Promise<Info> {
  if (p.ecosystem === 'npm') return npmView($, p)
  // crates.io leaves the version list out when no include is asked for: 1 KB for swc_core's 10 MB (measured).
  const info = p.ecosystem === 'crates.io' ? cratesInfo(JSON.parse((await fetchText($, `${registryUrl(p)}?include=`)).text)) : pypiCutInfo(text)
  if (info === undefined || p.ecosystem === 'Packagist') throw new Error(`the ${p.ecosystem} document of ${p.name} passed the ${FETCH_BODY_LIMIT} bytes a fetch reads`)
  return info
}

/** The registry's answer for a package, or undefined when the registry does not know it. */
async function lookUp($: EngineInterface, p: Install): Promise<Info | undefined> {
  if (p.ecosystem === 'Go') return goModule($, p)
  const r = await fetchText($, registryUrl(p))
  if (r.status !== 200) return undefined
  if (reachedFetchLimit(r.text)) return cutInfo($, p, r.text)
  const json = JSON.parse(r.text) as unknown
  if (isUnpublished(json)) return undefined
  const read = { npm: npmInfo, PyPI: pypiInfo, 'crates.io': cratesInfo, Packagist: (j: unknown) => packagistInfo(j, p.name) }[p.ecosystem]
  const info = read(json)
  if (info === undefined) throw new Error(`${p.ecosystem} answered for ${p.name} in a shape the check does not read`)
  return info
}

/** What OSV.dev lists for the version an install would bring. It lists a Go vulnerability in full under the module alone. */
async function osvCheck($: EngineInterface, p: Install, info: Info): Promise<Reason | undefined> {
  const version = targetVersion(p, info)
  const name = info.module ?? p.name
  const body = JSON.stringify({ version: version.replace(/^v(?=\d)/, p.ecosystem === 'Go' ? 'v' : ''), package: { name, ecosystem: p.ecosystem } })
  const r = await $.http.fetch('https://api.osv.dev/v1/query', { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body })
  if (!r.ok) throw new Error(`api.osv.dev answered HTTP ${r.status}`)
  return vulnParts(p, version, osvVulns(JSON.parse(r.text), name))
}

async function checkOne($: EngineInterface, p: Install, now: number): Promise<Outcome> {
  try {
    const info = await lookUp($, p)
    // A package of the registry the command names is private to it: the public one has nothing to say about it.
    if (info === undefined) return { reasons: p.elsewhere === true ? [] : [missingReason(p)] }
    const vuln = await osvCheck($, p, info)
    return { reasons: [...registryReasonParts(p, info, now), ...(vuln === undefined ? [] : [vuln])], vuln }
  } catch (err) {
    return { reasons: [], failure: { name: p.name, why: errorText(err) } }
  }
}

/** How many packages are asked for at once: a registry document can hold several MiB. */
const CHECKS_AT_ONCE = 10

/** Checks every package, a few at once, in the packages' own order. */
async function checkAll($: EngineInterface, installs: readonly Install[], now: number): Promise<Outcome[]> {
  const out: Outcome[] = []
  for (let i = 0; i < installs.length; i += CHECKS_AT_ONCE) {
    out.push(...await Promise.all(installs.slice(i, i + CHECKS_AT_ONCE).map(p => checkOne($, p, now))))
  }
  return out
}

/**
 * The finding the person reads: an entry in the shared sidebar's stream while it is open, else the
 * transcript line, as before. The model's note is another channel and does not change here.
 */
async function toPerson($: EngineInterface, key: string, title: string, lines: readonly Line[], line: string): Promise<void> {
  try {
    const taken = await $.sidebar.set({ consumer: 'dep-sentinel', key, title, lines, until: 'stream' })
    if (taken) return
  } catch {
    // The sidebar mod is not installed.
  }
  $.ui.log(line)
}

/** Drops the sidebar entries of one finding, so a package that was checked leaves no warning behind. */
async function dropEntry($: EngineInterface, key: string): Promise<void> {
  try {
    await $.sidebar.clear({ consumer: 'dep-sentinel', key })
  } catch {
    // The sidebar mod is not installed.
  }
}

/** The installs whose check finished. */
function checkedOf(installs: readonly Install[], outcomes: readonly Outcome[]): Install[] {
  return installs.filter((_, i) => outcomes[i]?.failure === undefined)
}

/** Closes the unchecked finding once no package of it is open, naming every package checked since it opened. */
async function finishIfClosed($: EngineInterface, state: State, log: (names: readonly string[]) => string): Promise<void> {
  if (state.open.size > 0 || state.closed.size === 0) return
  const named = [...state.closed.values()]
  state.closed.clear()
  await dropEntry($, 'unchecked')
  await toPerson($, 'unchecked', 'packages checked after all', doneLines(named), log(named))
}

/**
 * Takes a package that was checked out of the open finding. It is kept by its key, so a package that opened
 * again and closed again is named once.
 */
function closePackage(state: State, p: Install): void {
  if (state.open.delete(openKey(p))) state.closed.set(openKey(p), p.name)
}

/**
 * Closes the packages a later install checked, and the finding once none is left. `before` holds the packages open
 * when that check began: one a subagent's install left unchecked meanwhile stays open.
 */
async function closeChecked($: EngineInterface, state: State, checked: readonly Install[], before: ReadonlyMap<string, Install>): Promise<void> {
  for (const p of checked) if (state.open.get(openKey(p)) === before.get(openKey(p))) closePackage(state, p)
  await finishIfClosed($, state, checkedLog)
}

/**
 * What a late answer has to say, written as its own finding, because the install it belongs to already ran.
 * The model reads it with the next prompt: it installed the package and is the one to replace it.
 */
async function reportLate($: EngineInterface, state: State, reasons: readonly Reason[]): Promise<void> {
  if (reasons.length === 0) return
  state.late.push(...reasons.map(textOf))
  await toPerson($, 'late', 'the late check has something to say', reasonLines(reasons), lateReasonLog(reasons.map(textOf)))
}

/**
 * Runs the owed check again for every package still open. A package the registry and OSV.dev answer for
 * closes at once, with what the answer has to say, so neither a package still open nor a hook cut later
 * keeps it unsaid. The finding closes once none is left; one they still do not answer for stays open. An
 * answer that comes once the person turned the mod off is dropped, and its package stays open. So is one for a
 * package another install opened again or another check closed meanwhile.
 */
async function recheckOpen($: EngineInterface, state: State, now: number): Promise<void> {
  for (const install of [...state.open.values()]) {
    const outcome = await checkOne($, install, now)
    if (!state.enabled) return
    if (outcome.failure !== undefined || state.open.get(openKey(install)) !== install) continue
    closePackage(state, install)
    await reportLate($, state, outcome.reasons)
  }
  await finishIfClosed($, state, gateCheckedLog)
}

/**
 * Checks the open packages at a turn's end and owes the model a note for what is left. A store that cannot
 * be read leaves the packages unchecked, yet they stay open, so their note is still owed. A turn that ends
 * while the mod is off owes nothing.
 */
async function recheckNow($: EngineInterface, state: State): Promise<void> {
  try {
    await readSettings($, state)
    if (state.enabled) await recheckOpen($, state, await $.clock.now())
  } finally {
    state.owed = state.enabled && state.open.size > 0
  }
}

/** The notes the next prompt carries to the model: the packages still open, and what a late check found. */
function owedNotes(state: State): string[] {
  const open = state.owed && state.open.size > 0 ? [openNote(openNames(state))] : []
  return state.late.length === 0 ? open : [...open, lateNote(state.late)]
}

/**
 * The gate of the `deny` mode. The owed check is run again first, in both modes, so a package the
 * registry did not answer for earlier closes its own finding instead of waiting for another install.
 * A package they still do not answer for stops the command.
 */
async function gate($: EngineInterface, state: State, command: string): Promise<string | undefined> {
  if (state.open.size === 0 || !isGuarded(command)) return undefined
  await readSettings($, state)
  if (!state.enabled) return undefined
  await recheckOpen($, state, await $.clock.now())
  return failsClosed(state.enabled, state.mode, state.open.size) ? gateText(openNames(state)) : undefined
}

/**
 * Opens the packages an install ran without a check, and tells the person and the model which and why. An
 * install stopped beneath the mod brought no package. A failed command may have: `npm i x && npm test` fails
 * after the install. A mod turned off by then says nothing.
 */
async function ranUnchecked($: EngineInterface, state: State, installs: readonly Install[], failures: readonly Failure[], r: ToolCallResult): Promise<ToolCallResult> {
  if (r.deny !== undefined || !state.enabled) return r
  for (const p of installs) state.open.set(openKey(p), p)
  // The note goes to the model, the finding to the person: neither reads the other's channel.
  const texts = failures.map(failureText)
  await toPerson($, 'unchecked', 'packages the install did not check', failureLines(failures), uncheckedLog(texts))
  return { ...r, context: [...(r.context ?? []), uncheckedNote(texts)] }
}

/**
 * Runs an install the DEP_SENTINEL_SKIP=1 prefix lets through, and checks its packages beside it, so nothing
 * stops the install and it waits for no check. The person reads which packages it brought, and the person and
 * the model read a known vulnerability of one. The other reasons stay unsaid, because the prefix answers them,
 * and a package that was not checked opens no finding.
 */
async function runSkipped($: EngineInterface, state: State, plan: Plan, run: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
  const now = await $.clock.now()
  const [r, outcomes] = await Promise.all([run(), checkAll($, plan.installs, now)])
  if (r.deny !== undefined || !state.enabled) return r
  const lines = skippedLines(plan.installs.map((p, i) => ({ name: p.name, vuln: outcomes[i]?.vuln, why: outcomes[i]?.failure?.why })))
  await toPerson($, 'skipped', 'installs skipped on request', lines, `skipped on request: ${lines.map(l => l.text).join(' · ')}`)
  const vulns = outcomes.flatMap(o => (o.vuln === undefined ? [] : [textOf(o.vuln)]))
  return vulns.length === 0 ? r : { ...r, context: [...(r.context ?? []), skippedNote(vulns)] }
}

/**
 * Checks an install before it runs: a reason stops it, and a package the registry or OSV.dev did not answer
 * for runs unchecked and stays open. A mod turned off while the check ran stops nothing. Only an install that
 * ran closes the package an earlier one left unchecked: one that was stopped replaced nothing, and one whose
 * command failed may not have.
 */
async function checkInstall($: EngineInterface, state: State, plan: Plan, run: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
  if (plan.skipped) return runSkipped($, state, plan, run)
  const before = new Map(state.open)
  const outcomes = await checkAll($, plan.installs, await $.clock.now())
  if (!state.enabled) return run()
  const reasons = outcomes.flatMap(o => o.reasons)
  if (reasons.length > 0) return { deny: denyText(reasons.map(textOf)) }
  const unchecked = plan.installs.filter((_, i) => outcomes[i]?.failure !== undefined)
  const r = await run()
  if (state.enabled && r.deny === undefined && r.isError !== true) await closeChecked($, state, checkedOf(plan.installs, outcomes), before)
  if (unchecked.length === 0) return r
  return ranUnchecked($, state, unchecked, outcomes.map(o => o.failure).filter((f): f is Failure => f !== undefined), r)
}

/**
 * A failed Bash hook. A guarded command in deny mode with a package open stops, because an unmeasured gate
 * must not let it run. Any other command runs; an install among them ran unchecked, so its packages open as
 * a finding with the failure as their reason, as a network failure would.
 */
async function bashFailed($: EngineInterface, state: State, command: string, why: string, run: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
  if (isGuarded(command) && failsClosed(state.enabled, state.mode, state.open.size)) {
    return { deny: `stopped: the gate could not measure the open packages (${why}). Run the command again; there is no way around this gate.` }
  }
  const r = await run()
  const plan = planOf(command)
  if (plan.skipped || plan.installs.length === 0) return r
  return ranUnchecked($, state, plan.installs, plan.installs.map(p => ({ name: p.name, why })), r)
}

/**
 * The session start's steps, each run whatever another one does: a store that cannot be read leaves the
 * command in place. Every failure is thrown afterwards in one error for the hook's `.catch` to report.
 */
async function startSteps($: EngineInterface, state: State): Promise<void> {
  const settled = await Promise.allSettled([
    $.command.register({ name: 'dep-sentinel', description: 'Package installs checked before they run: status, on, off, mode (dep-sentinel)', argumentHint: '[on | off | mode note | mode deny]' }),
    readSettings($, state),
  ])
  const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(f => failureLine(f.reason as { message?: string })).join('; '))
}

async function setMode($: EngineInterface, state: State, word: string): Promise<string> {
  const mode = modeOf(word)
  if (mode === undefined) return 'mode expects note or deny'
  await $.store.set(MODE_KEY, mode)
  state.mode = mode
  return mode === 'deny' ? 'mode deny: git commit, push and merge stop while a package stayed unchecked' : 'mode note: an unchecked package is only reported'
}

function statusText(state: State): string {
  const open = state.open.size === 0 ? 'no package is open' : `${state.open.size} package(s) still unchecked`
  return `${state.enabled ? 'on' : 'off'} · mode ${state.mode} · ${open}; npm, PyPI, Go, crates.io and Packagist installs are checked`
}

const NOT_YOURS_TEXT = 'ignored: only an off or a mode you run yourself works, not one from another plugin or an automated caller'

/**
 * Whether a run of the command would switch the gate off or change its mode without the person: the model runs
 * commands through other plugins, and the gate holds the model.
 */
function isRefused(args: string, originKind: string): boolean {
  return /^(?:off|mode(?:\s.*)?)$/s.test(args.trim()) && originKind !== 'composer' && originKind !== 'bridge'
}

async function runCommand($: EngineInterface, state: State, args: string): Promise<string> {
  // Every word after `mode` is the mode, so `mode deny now` is no mode, and `modedeny` is no command.
  const [head = '', ...rest] = args.trim().split(/\s+/)
  if (head === 'mode') return setMode($, state, rest.join(' '))
  const word = args.trim()
  if (word === 'on' || word === 'off') {
    await $.store.set(ENABLED_KEY, word === 'on')
    state.enabled = word === 'on'
    return word === 'on' ? 'on: each install is checked against its registry and OSV.dev' : 'off: installs run unchecked'
  }
  if (word !== '') return USAGE
  await readSettings($, state)
  return statusText(state)
}

export const register: Register = on => {
  const state: State = { enabled: true, mode: 'note', open: new Map(), closed: new Map(), owed: false, late: [], lastErrors: new Map() }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await startSteps($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'session start', `the session start step failed, ${failureLine(next.error)}`, () => next(e)))

  // The engine prints the plugin name in front of command text and log lines, so the texts do not repeat it.
  on('command.run', { command: 'dep-sentinel' }, async ($, e) => {
    const args = String(e.args ?? '')
    return { text: isRefused(args, e.origin.kind) ? NOT_YOURS_TEXT : await runCommand($, state, args) }
  })

  /*
   * The turn's end runs the owed check again and owes the model a note for the packages that are still
   * open, because a finding it did not close would otherwise stand in the pane and reach it never again.
   * The check asks the registry and OSV.dev, once per open package, and a package they answer for closes.
   */
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || state.open.size === 0) return r
    await recheckNow($, state)
    return r
  }).catch(($, e, next) => goOn($, state, 'turn end', `the turn end step failed, ${failureLine(next.error)}`, () => next(e)))

  // The note goes to the model alone; the person reads the pane, which carries the same finding.
  on('prompt.submit', async ($, e, next) => {
    if (owedNotes(state).length === 0) return next(e)
    // Another window may have turned the mod off since the turn ended: an off mod owes nothing.
    await readSettings($, state)
    if (!state.enabled) {
      state.owed = false
      state.late = []
      return next(e)
    }
    const carried = state.late.length
    const r = await next({ ...e, context: [...(e.context ?? []), ...owedNotes(state)] })
    // Only a prompt that went through carried the notes: one that failed or was dropped beneath leaves them owed.
    if (r.drop !== undefined) return r
    state.owed = false
    state.late.splice(0, carried)
    return r
  }).catch(($, e, next) => goOn($, state, 'prompt', `the prompt step failed, ${failureLine(next.error)}`, () => next(e)))

  /*
   * The gate and the install check. The engine skips a failed hook and runs the command, so a failed hook
   * answers in its `.catch`: closed for a guarded command in deny mode, unchecked for an install.
   */
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const stop = await gate($, state, e.command)
    if (stop !== undefined) return { deny: stop }
    const plan = planOf(e.command)
    if (plan.installs.length === 0) return next(e)
    await readSettings($, state)
    if (!state.enabled) return next(e)
    return checkInstall($, state, plan, () => next(e))
  }).catch(($, e, next) => {
    // A failure after the command ran keeps its result.
    if (next.called) return next(e)
    return bashFailed($, state, e.command, failureLine(next.error), () => next(e))
  })
}
