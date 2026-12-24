/** What each registry and OSV.dev answer about a package, read into one shape. */

import { pypiName, type Ecosystem, type Install } from './parse'

/**
 * A package as its registry lists it: the latest stable version, every published version, and when it was
 * first published. `module` is the Go module a package path was found in, the name OSV.dev knows. `count` is
 * the number of versions where the registry tells it apart from the list.
 */
export type Info = { latest: string; versions: string[]; created?: number; module?: string; count?: number }

type Json = Record<string, unknown>

const obj = (v: unknown): Json => (v !== null && typeof v === 'object' ? (v as Json) : {})
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const time = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isNaN(t) ? undefined : t
}
const earliest = (times: readonly (number | undefined)[]): number | undefined => {
  const known = times.filter((t): t is number => t !== undefined)
  return known.length === 0 ? undefined : Math.min(...known)
}

/** A release without a pre-release part: `1.2.3`, `v1.2.3`, `2.0`, `1.0.post1`. */
export const isStable = (v: string): boolean => /^v?\d+(\.\d+)*(\.post\d+)?$/.test(v)

/** The numeric parts of a version, `v` and any pre-release part dropped. */
const parts = (v: string): number[] => (/^v?(\d+(?:\.\d+)*)/.exec(v)?.[1] ?? '0').split('.').map(Number)

/** Compares two versions by their numeric parts; a stable release sorts after its pre-releases. */
export function compareVersions(a: string, b: string): number {
  const pa = parts(a)
  const pb = parts(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return Number(isStable(a)) - Number(isStable(b))
}

const newest = (versions: readonly string[]): string | undefined => [...versions].sort(compareVersions).at(-1)

/** The newest stable release with the same major part as `version`, when there is one. */
export function latestInMajor(versions: readonly string[], version: string): string | undefined {
  const major = parts(version)[0]
  return newest(versions.filter(v => isStable(v) && parts(v)[0] === major))
}

/** The registry URL of a package; a Go module path is case-encoded as the proxy expects. */
export function registryUrl(p: Pick<Install, 'ecosystem' | 'name'>): string {
  const urls: Record<Ecosystem, string> = {
    npm: `https://registry.npmjs.org/${p.name.replace('/', '%2F')}`,
    PyPI: `https://pypi.org/pypi/${p.name}/json`,
    Go: `https://proxy.golang.org/${p.name.replace(/[A-Z]/g, c => `!${c.toLowerCase()}`)}/@latest`,
    'crates.io': `https://crates.io/api/v1/crates/${p.name}`,
    Packagist: `https://repo.packagist.org/p2/${p.name}.json`,
  }
  return urls[p.ecosystem]
}

/**
 * The most of a body `$.http.fetch` hands back: it cuts the rest and still answers 200 with no sign of
 * the cut (measured on 2.1.282). npm documents pass it (webpack 5 MB, vite 39 MB).
 */
export const FETCH_BODY_LIMIT = 4 * 1024 * 1024

/** The UTF-8 length of a text: the unit the fetch limit counts in. */
function utf8Length(text: string): number {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
  }
  return n
}

/** Whether a body reached the fetch limit, and so may have been cut. */
export const reachedFetchLimit = (text: string): boolean => text.length >= FETCH_BODY_LIMIT / 4 && utf8Length(text) >= FETCH_BODY_LIMIT

/**
 * `npm view --json -- <name> time.created dist-tags.latest versions`: npm prints an array of one object; an
 * object is read the same way.
 */
export function npmViewInfo(json: unknown): Info | undefined {
  const row = obj(Array.isArray(json) ? json[0] : json)
  const latest = str(row['dist-tags.latest'])
  const versions = row['versions']
  if (latest === undefined || !Array.isArray(versions)) return undefined
  const created = time(row['time.created'])
  return { latest, versions: versions.filter((v): v is string => typeof v === 'string'), ...(created === undefined ? {} : { created }) }
}

/** Whether npm's document is of a package whose every version was unpublished: npm install answers 404 for it. */
export const isUnpublished = (json: unknown): boolean => obj(obj(json)['time'])['unpublished'] !== undefined

export function npmInfo(json: unknown): Info | undefined {
  const doc = obj(json)
  const latest = str(obj(doc['dist-tags'])['latest'])
  if (latest === undefined) return undefined
  const created = time(obj(doc['time'])['created'])
  return { latest, versions: Object.keys(obj(doc['versions'])), ...(created === undefined ? {} : { created }) }
}

export function pypiInfo(json: unknown): Info | undefined {
  const doc = obj(json)
  const latest = str(obj(doc['info'])['version'])
  if (latest === undefined) return undefined
  const releases = Object.entries(obj(doc['releases'])).filter(([, files]) => Array.isArray(files) && files.length > 0)
  const created = earliest(releases.flatMap(([, files]) => (files as unknown[]).map(f => time(obj(f)['upload_time_iso_8601']))))
  return { latest, versions: releases.map(([v]) => v), ...(created === undefined ? {} : { created }) }
}

/**
 * A Go module from the proxy's `@latest`, `@v/list` and the `.info` of its oldest version. A module without
 * one (golang.org/x/exp has no tag) has an unknown first publish time: the time of `@latest` is its last commit's.
 */
export function goInfo(latestJson: unknown, list: string, oldestJson?: unknown): Info | undefined {
  const latest = str(obj(latestJson)['Version'])
  if (latest === undefined) return undefined
  const versions = list.split('\n').map(v => v.trim()).filter(v => v !== '')
  const created = time(obj(oldestJson)['Time'])
  return { latest, versions: versions.length === 0 ? [latest] : versions, ...(created === undefined ? {} : { created }) }
}

/** The versions of a Go proxy `@v/list`, oldest first; the first whose `.info` answers gives the first publish time. */
export const goOldestFirst = (list: string): string[] => [...list.split('\n').map(v => v.trim()).filter(v => v !== '')].sort(compareVersions)

/**
 * A PyPI document cut at the fetch limit. `info` comes first in it, so the latest version is whole (measured on
 * ruff's 6 MB and grpcio's 10 MB), and the oldest upload before the cut is at or after the first one. The list
 * of versions is cut, so it is left out and only its length so far is told. A quote inside a text of the
 * document is escaped, so no text of the package's author reads as one of these keys.
 */
export function pypiCutInfo(text: string): Info | undefined {
  const latest = /[,{]"version":"([\w.!+-]+)"/.exec(text)?.[1]
  if (latest === undefined) return undefined
  const created = earliest([...text.matchAll(/"upload_time_iso_8601":"([^"]+)"/g)].map(m => time(m[1])))
  return { latest, versions: [], count: [...text.matchAll(/"\d[\w.!+-]*":\[/g)].length, ...(created === undefined ? {} : { created }) }
}

export function cratesInfo(json: unknown): Info | undefined {
  const doc = obj(json)
  const crate = obj(doc['crate'])
  const latest = str(crate['max_stable_version']) ?? str(crate['max_version'])
  if (latest === undefined) return undefined
  const versions = (Array.isArray(doc['versions']) ? doc['versions'] : []).map(obj).filter(v => v['yanked'] !== true).map(v => str(v['num']) ?? '')
  const created = time(crate['created_at'])
  const count = crate['num_versions']
  return { latest, versions: versions.filter(v => v !== ''), ...(typeof count === 'number' ? { count } : {}), ...(created === undefined ? {} : { created }) }
}

export function packagistInfo(json: unknown, name: string): Info | undefined {
  const list = obj(obj(json)['packages'])[name]
  const releases = (Array.isArray(list) ? list : []).map(obj).map(r => ({ version: (str(r['version']) ?? '').replace(/^v/, ''), time: time(r['time']) }))
  const versions = releases.map(r => r.version).filter(v => v !== '')
  const latest = newest(versions.filter(isStable)) ?? newest(versions)
  if (latest === undefined) return undefined
  const created = earliest(releases.map(r => r.time))
  return { latest, versions, ...(created === undefined ? {} : { created }) }
}

/** The known vulnerabilities OSV.dev lists for one version, and the versions that fix them. */
export type Vulns = { ids: string[]; fixed: string[] }

/** Whether an `affected` entry of a vulnerability is about this package: one vulnerability names every package it is in. */
function isAbout(affected: Json, name: string): boolean {
  const named = str(obj(affected['package'])['name'])
  return named === undefined || pypiName(named) === pypiName(name)
}

export function osvVulns(json: unknown, name: string): Vulns {
  const vulns = (Array.isArray(obj(json)['vulns']) ? (obj(json)['vulns'] as unknown[]) : []).map(obj)
  const ids = vulns.map(v => str(v['id']) ?? '?')
  const events = vulns.flatMap(v => (Array.isArray(v['affected']) ? v['affected'] : []).map(obj)).filter(a => isAbout(a, name))
    .flatMap(a => (Array.isArray(a['ranges']) ? a['ranges'] : []).map(obj))
    .flatMap(r => (Array.isArray(r['events']) ? r['events'] : []).map(obj))
  // A GIT range fixes at a commit hash, which is no version to install.
  const fixed = [...new Set(events.map(e => str(e['fixed'])).filter((f): f is string => f !== undefined && /^v?\d+\.\d+/.test(f)))].sort(compareVersions)
  return { ids, fixed }
}
