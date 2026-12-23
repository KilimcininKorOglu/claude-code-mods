/** The part of a manifest its lockfile follows, so two texts of one manifest say whether the lockfile has to change. */
import { baseName } from './pairs'

const JSON_DEPS = /^(dependencies|devDependencies|peerDependencies|optionalDependencies|bundledDependencies|bundleDependencies|overrides|resolutions|pnpm|require|require-dev|replace|conflict|provide)$/
const TOML_DEPS = /(^|\.)((dependencies|dev-dependencies|build-dependencies|patch)(\..+)?|dev-packages|packages|dependency-groups|optional-dependencies|project|uv(\.sources(\..+)?)?)$/
const YAML_DEPS = /^(dependencies|dev_dependencies|dependency_overrides)$/

/** The Cargo tables whose name and version the lockfile repeats. */
const CARGO_PACKAGE = /^(package|workspace\.package)$/

/** A TOML table's header, with a comment after it or none. */
const TOML_HEADER = /^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/

/** The lines that say something: no blank line and no line that is a comment as a whole. */
function saidLines(text: string): string[] {
  return text.split('\n').map(line => line.trimEnd()).filter(line => !/^\s*(?:#|\/\/|$)/.test(line))
}

/** The dependency keys of a JSON manifest; the whole text of one that does not parse, so any change of it counts. */
function jsonPart(text: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text === '' ? '{}' : text)
  } catch {
    // A manifest its package manager cannot read either proves nothing.
    return text
  }
  if (typeof parsed !== 'object' || parsed === null) return text
  return JSON.stringify(Object.entries(parsed).filter(([key]) => JSON_DEPS.test(key)))
}

/** Whether a line of a TOML table can change the lockfile; a line before the first table counts. */
function countsIn(table: string | undefined, line: string): boolean {
  if (table === undefined || TOML_DEPS.test(table)) return true
  return CARGO_PACKAGE.test(table) && /^\s*(?:name|version)\b/.test(line)
}

function tomlPart(text: string): string {
  let table: string | undefined
  return saidLines(text).filter(line => {
    table = TOML_HEADER.exec(line)?.[1]?.trim() ?? table
    return countsIn(table, line)
  }).join('\n')
}

/** The dependency blocks of a pubspec, each with all it nests. */
function yamlPart(text: string): string {
  let key = ''
  return saidLines(text).filter(line => {
    if (/^\S/.test(line)) key = /^([\w-]+)\s*:/.exec(line)?.[1] ?? ''
    return YAML_DEPS.test(key)
  }).join('\n')
}

/** The `require`, `replace`, `exclude` and `retract` lines of a go.mod and the lines of such blocks. */
function goPart(text: string): string {
  let isBlock = false
  return saidLines(text).filter(line => {
    if (/^\s*\)/.test(line)) isBlock = false
    const counts = isBlock || /^\s*(?:require|replace|exclude|retract)\b/.test(line)
    if (/^\s*(?:require|replace|exclude|retract)\s*\(/.test(line)) isBlock = true
    return counts
  }).join('\n')
}

const wholePart = (text: string): string => saidLines(text).join('\n')

/** Per manifest, the part of it its lockfile follows; a manifest without an entry is followed whole. */
const DEPENDENCY_PART: Record<string, (text: string) => string> = {
  'package.json': jsonPart,
  'composer.json': jsonPart,
  'Cargo.toml': tomlPart,
  'pyproject.toml': tomlPart,
  Pipfile: tomlPart,
  'go.mod': goPart,
  'pubspec.yaml': yamlPart,
}

/**
 * Whether two texts of one manifest differ in the part its lockfile follows. A text that is not there, as before the
 * commit that adds the manifest, is empty.
 */
export function touchesDependencies(manifest: string, before: string, after: string): boolean {
  const partOf = DEPENDENCY_PART[baseName(manifest)] ?? wholePart
  return partOf(before) !== partOf(after)
}
