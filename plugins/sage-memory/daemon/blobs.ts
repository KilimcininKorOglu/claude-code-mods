import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { unlessMissingAsync } from './files.ts'
import { messageOf } from './log.ts'
import { isInside } from './paths.ts'

/** The git blob hashes of files, by the absolute path an anchor names, and why git could not hash them. */
export type Blobs = { hashes: Map<string, string>; error?: string }

const GIT_TIMEOUT_MS = 30_000

/** The real path of a regular file inside the real root, or undefined. */
async function fileInside(realRoot: string, path: string): Promise<string | undefined> {
  const real = await unlessMissingAsync(() => realpath(path))
  if (real === undefined || !isInside(realRoot, real)) return undefined
  return (await stat(real)).isFile() ? real : undefined
}

/** Runs one git command in the root with the lines on its standard input, and answers its output lines; it fetches nothing. */
function gitLines(root: string, args: readonly string[], lines: readonly string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const options = { cwd: root, timeout: GIT_TIMEOUT_MS, env: { ...process.env, LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1' } }
    const child = execFile('git', [...args], options, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]} failed: ${stderr.trim() || err.message}`))
      else resolve(stdout.split('\n').map(line => line.trim()))
    })
    child.stdin?.on('error', reject)
    child.stdin?.end(`${lines.join('\n')}\n`)
  })
}

/**
 * Hashes the files in one `git hash-object --stdin-paths` run in the root, each through its real
 * path, since git hashes a link itself. Only regular files inside the root are passed: git prints
 * no line for a path it cannot read, which would shift every line after it.
 */
export async function gitBlobs(root: string, realRoot: string, paths: readonly string[]): Promise<Blobs> {
  const blobs: Blobs = { hashes: new Map() }
  try {
    const files: Array<{ path: string; real: string }> = []
    for (const path of new Set(paths)) {
      const real = await fileInside(realRoot, path)
      if (real !== undefined) files.push({ path, real })
    }
    if (files.length === 0) return blobs
    const lines = await gitLines(root, ['hash-object', '--stdin-paths'], files.map(file => file.real))
    files.forEach((file, index) => {
      const hash = lines[index]
      if (hash) blobs.hashes.set(file.path, hash)
    })
  } catch (err) {
    blobs.error = messageOf(err)
  }
  return blobs
}

/** The names that lead to a commit of the repository, whether each does, and why git could not tell. */
export type Commits = { found: Map<string, boolean>; error?: string }

/** A branch, tag or commit as an anchor names it: no option, no range and no revision operator. */
const REF = /^(?!.*\.\.)\w[\w./@+-]{0,254}$/

/** Looks the names up in one `git cat-file --batch-check` run, which prints one line for each, a missing one too. */
export async function gitCommits(root: string, names: readonly string[]): Promise<Commits> {
  const commits: Commits = { found: new Map() }
  const refs = [...new Set(names)].filter(name => REF.test(name))
  if (refs.length === 0) return commits
  try {
    const lines = await gitLines(root, ['cat-file', '--batch-check'], refs.map(ref => `${ref}^{commit}`))
    refs.forEach((ref, index) => commits.found.set(ref, / commit \d+$/.test(lines[index] ?? '')))
  } catch (err) {
    commits.error = messageOf(err)
  }
  return commits
}
