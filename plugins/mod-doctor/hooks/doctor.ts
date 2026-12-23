/** What is installed of each marketplace, what its clone offers, and how the two texts read. */

/** The scope the mod reads until the person names one marketplace: every marketplace the host cloned. */
export const ALL = 'all'

/** A marketplace name as the install records spell it; anything else is refused. */
const NAME = /^[A-Za-z0-9._-]+$/

/** The longest a name or version may be; a longer value belongs to a hostile clone and is skipped. */
const MAX = 64

/** A plugin or marketplace name that is safe in a clone path: the name alphabet, bounded, and not `.` or `..`. */
function isSafeName(name: string): boolean {
  return NAME.test(name) && name.length <= MAX && name !== '.' && name !== '..'
}

/** A version is semver's own alphabet; a value with a space, a newline, any other character, or over the bound is not one. */
const SAFE_VERSION = /^[0-9A-Za-z.\-+]+$/
function isSafeVersion(version: string): boolean {
  return SAFE_VERSION.test(version) && version.length <= MAX
}

/** The rows the pane draws; the rest are counted. */
export const ROWS = 8

/**
 * The directory the host keeps its plugins under: `CLAUDE_CONFIG_DIR` when it is set, as the host reads it,
 * else `~/.claude`. Empty when neither is known, and then nothing is measured.
 */
export function configDirOf(configDir: string | undefined, home: string | undefined): string {
  if (configDir !== undefined && configDir !== '') return configDir
  return home !== undefined && home !== '' ? `${home}/.claude` : ''
}

/**
 * One plugin: where it comes from, the version installed, and the version its clone offers. `scope` is
 * there only when the update command has to name it.
 */
export type Mod = { name: string; marketplace: string; installed: string; offered: string; scope?: string }

/** One plugin as the install record names it, before its clone was read. */
export type Installed = { name: string; marketplace: string; version: string; scope?: string }

/**
 * One record `installed_plugins.json` keeps per `<plugin>@<marketplace>` and scope. A project or local
 * install names its project in `projectPath`; a user install names none.
 */
type Entry = { scope?: unknown; version?: unknown; projectPath?: unknown }

/** The scopes `claude plugin update --scope` takes; the record's own word reaches a command the person copies. */
const SCOPES: ReadonlySet<unknown> = new Set(['user', 'project', 'local', 'managed'])

/**
 * Whether a record is in force for a session started in `cwd`: a user install, or one of this very
 * directory. A session started in a subfolder of a project does not load the project's plugins.
 */
function appliesTo(entry: Entry, cwd: string): boolean {
  return typeof entry.projectPath !== 'string' || cwd === entry.projectPath
}

/**
 * The oldest version among the records in force for this session, so an old install is reported even when
 * another scope of the same plugin is up to date. A record of another project is not read. A plugin with
 * several records carries the scope of the one reported: without `--scope` the command picks a record by
 * the directory it runs in, and updates another one than the row names.
 */
function oldestOf(records: readonly Entry[], cwd: string): { version: string; scope?: string } | undefined {
  let oldest: { version: string; scope?: string } | undefined
  for (const entry of records) {
    // A version laced with other characters is skipped, so it reaches neither the displayed line nor the comparison.
    if (!appliesTo(entry, cwd) || typeof entry.version !== 'string' || !isSafeVersion(entry.version)) continue
    if (oldest !== undefined && !isNewer(oldest.version, entry.version)) continue
    oldest = { version: entry.version, ...(records.length > 1 && SCOPES.has(entry.scope) ? { scope: String(entry.scope) } : {}) }
  }
  return oldest
}

/**
 * One plugin from its install record id and records, or undefined when the id is not exactly
 * `<plugin>@<marketplace>` of two safe names, or no usable version is in force. A `..` name would build a
 * clone path outside the host's clones.
 */
function rowOf(id: string, records: Entry[], cwd: string): Installed | undefined {
  const segments = id.split('@')
  if (segments.length !== 2) return undefined
  const [name, marketplace] = segments
  const oldest = oldestOf(records, cwd)
  if (name === undefined || marketplace === undefined || oldest === undefined) return undefined
  if (!isSafeName(name) || !isSafeName(marketplace)) return undefined
  return { name, marketplace, ...oldest }
}

/**
 * The plugins installed, read from the install record of the host. `scope` is one marketplace's name, or
 * `all` for every one of them. `cwd` is the directory the session started in.
 */
export function installedOf(text: string, scope: string, cwd: string): Installed[] {
  const all = (JSON.parse(text) as { plugins?: Record<string, Entry[]> }).plugins ?? {}
  const out: Installed[] = []
  for (const [id, records] of Object.entries(all)) {
    const row = rowOf(id, records, cwd)
    if (row === undefined) continue
    if (scope !== ALL && row.marketplace !== scope) continue
    out.push(row)
  }
  return out
}

/** Whether a source is a path inside the clone: relative, with no `..` segment that would escape it. */
function isSafeSource(source: string): boolean {
  if (source.startsWith('/')) return false
  return !source.split('/').includes('..')
}

/** Where a plugin sits inside its clone, and the version the marketplace's own entry names for it. */
export type Source = { path: string; version: string | undefined }

/**
 * Where each plugin of one marketplace sits inside its clone, from that marketplace's own manifest. A
 * plugin whose source is not a path in the clone (a git subdirectory of another repository, or one that
 * escapes the clone with `..` or an absolute path) is left out, because its version is not on disk here.
 */
export function sourcesOf(text: string): Map<string, Source> {
  const { plugins, metadata } = JSON.parse(text) as { plugins?: unknown; metadata?: { pluginRoot?: unknown } }
  const out = new Map<string, Source>()
  if (!Array.isArray(plugins)) return out
  for (const one of plugins) {
    const { name, source, version } = (one ?? {}) as { name?: unknown; source?: unknown; version?: unknown }
    if (typeof name !== 'string' || typeof source !== 'string') continue
    const path = pathOf(source, metadata?.pluginRoot)
    if (isSafeSource(path)) out.set(name, { path, version: safeVersion(version) })
  }
  return out
}

/** A source as a path from the clone's root: a bare name sits under the marketplace's `pluginRoot`. */
function pathOf(source: string, pluginRoot: unknown): string {
  return typeof pluginRoot === 'string' && !/^\.{0,2}\//.test(source) ? `${pluginRoot}/${source}` : source
}

/** A version read from a file, or undefined for a value that is not one. */
function safeVersion(version: unknown): string | undefined {
  return typeof version === 'string' && isSafeVersion(version) ? version : undefined
}

/**
 * The version one `plugin.json` names, or undefined when the file does not name one or names a value that
 * is not a version, so a value laced with a newline never reaches the displayed update command.
 */
export function versionOf(text: string): string | undefined {
  return safeVersion((JSON.parse(text) as { version?: unknown }).version)
}

/**
 * The numbers and words of a version, so `0.10.0` sorts after `0.9.0`; a leading `v` and what stands after
 * a `+` do not decide.
 */
function parts(version: string): (number | string)[] {
  return version.replace(/^v(?=\d)/, '').replace(/\+.*$/, '').split(/[.-]/).map(p => (/^\d+$/.test(p) ? Number(p) : p))
}

/** Whether part `one` is above part `two`: a word is a pre-release, so it is below every number. */
function isAbove(one: number | string, two: number | string): boolean {
  if (typeof one === 'number') return typeof two === 'string' || one > two
  return typeof two === 'string' && one > two
}

/** The first part in which two versions differ, and whether the offered one is the higher there. */
function firstDifference(offered: string, installed: string): { at: number; isUp: boolean } | undefined {
  const a = parts(offered)
  const b = parts(installed)
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const one = a[at] ?? 0
    const two = b[at] ?? 0
    if (one !== two) return { at, isUp: isAbove(one, two) }
  }
  return undefined
}

/**
 * Whether two versions can be compared: each carries at least one dot. A dotless tag (a commit sha, a bare
 * number) is opaque, so a plugin the marketplace versions by commit sha is never reported.
 */
export function isComparable(offered: string, installed: string): boolean {
  return offered.includes('.') && installed.includes('.')
}

/** Whether `offered` is newer than `installed`, by the numbers and words of each part. */
export function isNewer(offered: string, installed: string): boolean {
  if (!isComparable(offered, installed)) return false
  return firstDifference(offered, installed)?.isUp === true
}

/** The scope a `/mod-doctor marketplace <word>` argument names, or undefined when it is not one. */
export function marketplaceOf(arg: string): string | undefined {
  return isSafeName(arg) ? arg : undefined
}

/** The answer of `/mod-doctor marketplace <name>`, or of an argument it cannot read. */
export function marketplaceText(name: string | undefined): string {
  if (name === undefined) return 'marketplace expects a name of 1-64 characters of letters, digits, . _ or -, or all'
  if (name === ALL) return 'marketplace all: every marketplace the host cloned is checked from now on'
  return `marketplace ${name}: that marketplace alone is checked from now on`
}

/** One row: the plugin, the version installed, and the version waiting for it. */
export function rowText(mod: Mod): string {
  return `${mod.name} ${mod.installed} → ${mod.offered}`
}

/**
 * The commands that bring the outdated plugins up to date, as one line. Each plugin gets its own, because
 * `claude plugin update` takes one name: of several it updates the first, ignores the rest and exits 0.
 */
export function fixText(mods: readonly Mod[]): string {
  return mods.map(m => `claude plugin update ${m.name}@${m.marketplace}${m.scope === undefined ? '' : ` --scope ${m.scope}`}`).join('; ')
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

const part = (text: string, kind: Tone | undefined): Part => (kind === undefined ? { text } : { text, kind })

/** A line made of parts, its `text` their texts joined. */
const partsLine = (parts: Part[]): Line => ({ text: parts.map(p => p.text).join(''), parts })

/** The colour of a jump by the first part that differs: a major red, a minor yellow, a patch or later green. */
export function jumpTone(installed: string, offered: string): Tone {
  const at = firstDifference(offered, installed)?.at
  if (at === 0) return 'error'
  return at === 1 ? 'warn' : 'ok'
}

/** One row in parts: the name, the version installed faint, and the version offered coloured by the jump. */
function rowLine(mod: Mod): Line {
  return partsLine([part(`${mod.name} `, undefined), part(mod.installed, 'dim'), part(' → ', undefined), part(mod.offered, jumpTone(mod.installed, mod.offered))])
}

/**
 * The pane's lines: one row per plugin that is behind, the update command faint under them. The rows
 * past the eighth are one faint line, so forty installed plugins still hold nine rows.
 */
export function sidebarLines(mods: readonly Mod[]): Line[] {
  const lines: Line[] = mods.slice(0, ROWS).map(rowLine)
  const rest = mods.length - ROWS
  if (rest > 0) lines.push({ text: `${rest} more plugin(s) behind`, kind: 'dim' })
  lines.push({ text: fixText(mods.slice(0, ROWS)), kind: 'dim' })
  return lines
}

/** The transcript line the person reads while the sidebar is closed: what the pane's rows say, in one line. */
export function logText(mods: readonly Mod[]): string {
  const named = mods.slice(0, ROWS)
  const rest = mods.length - named.length
  return `${mods.length} plugin(s) are behind their clone: ${named.map(rowText).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}. Run: ${fixText(named)}`
}

/** How the status text names what was read. */
function scopeText(scope: string): string {
  return scope === ALL ? 'every marketplace' : scope
}

/** What the measure saw; the plugins it could not compare are named, because nothing is known of them. */
function seenText(count: number, skipped: number, behind: number): string {
  const rest = skipped > 0 ? `, ${skipped} without a version to compare` : ''
  if (behind > 0) return `${behind} of ${count} plugin(s) behind${rest}`
  return `${count} plugin(s) installed, ${skipped > 0 ? 'none behind' : "each at its clone's version"}${rest}`
}

/** The `/mod-doctor` answer: the setting, the scope, and every plugin that is behind. */
export function statusText(enabled: boolean, scope: string, count: number, skipped: number, mods: readonly Mod[]): string {
  const head = `${enabled ? 'on' : 'off'} · ${scopeText(scope)} · ${seenText(count, skipped, mods.length)}`
  if (mods.length === 0) return head
  return `${head}\n${mods.map(rowText).join('\n')}\n${fixText(mods)}`
}

/** The `/mod-doctor` answer while the mod is off: the setting and the scope, with nothing measured. */
export function offStatusText(scope: string): string {
  return `off · ${scopeText(scope)}`
}

/** The answer when the host keeps no install record of what was asked for. */
export function missingText(scope: string): string {
  return `no installed plugin of ${scopeText(scope)} was read; the marketplace name may be another one`
}
